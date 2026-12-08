import { categories, makeId } from './records.mjs';

const endpoint='https://canyexing-records.vercel.app/api/storage';
const memory=new Map(), flights=new Map(), updates=new EventTarget();
let dbPromise,flushPromise,lastMessage='',cachedPasses;
const spent=new Set();
function database() {
  if (!dbPromise) dbPromise=new Promise((resolve,reject)=>{
    const request=indexedDB.open('canyexing-server-outbox',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('pending',{keyPath:'id'});
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  }).catch(error=>{dbPromise=null;throw error;});
  return dbPromise;
}
async function operation(mode,fn) {
  const db=await database();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('pending',mode),request=fn(tx.objectStore('pending'));
    tx.oncomplete=()=>resolve(request.result);
    tx.onabort=tx.onerror=()=>reject(tx.error??request.error);
  });
}
async function pending() {
  const saved=await operation('readonly',store=>store.getAll()).catch(()=>[]);
  return [...new Map([...saved,...memory.values()].map(entry=>[entry.id,entry])).values()];
}
async function remember(entry) {
  try {await operation('readwrite',store=>store.put(entry));memory.delete(entry.id);return true;}
  catch {memory.set(entry.id,entry);return false;}
}
async function forget(id) {
  memory.delete(id);
  await operation('readwrite',store=>store.delete(id)).catch(()=>{});
}
function announce(message,receipt=null) {
  lastMessage=message;
  updates.dispatchEvent(new CustomEvent('update',{detail:{message,receipt}}));
}
export function onReceipt(listener) {
  updates.addEventListener('update',event=>{if(event.detail.receipt)listener(event.detail.receipt);});
}
async function request(url,options,ms) {
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),ms);
  try {
    const response=await fetch(url,{...options,credentials:'omit',referrerPolicy:'no-referrer',signal:controller.signal});
    const data=await response.json().catch(()=>null);
    return {response,data};
  } finally {clearTimeout(timer);}
}
async function wireBody(payload) {
  const raw=new Blob([JSON.stringify(payload)],{type:'application/json'});
  if (raw.size>48000 && typeof CompressionStream==='function') {
    const zipped=await new Response(raw.stream().pipeThrough(new CompressionStream('gzip'))).blob();
    return new Blob([zipped],{type:'application/gzip'});
  }
  return raw;
}
async function directUpload(entry,body) {
  if(!cachedPasses || cachedPasses.until<=Date.now()+60000) {
    const {data}=await request(new URL('upload-passes.json',import.meta.url),{cache:'no-cache'},10000);
    if(!data || !Number.isFinite(data.until) || data.until<=Date.now() || !Array.isArray(data[entry.kind])) throw new Error('直传暂不可用');
    cachedPasses=data;
  }
  const tickets=cachedPasses[entry.kind].filter(value=>!spent.has(value));
  for(let attempt=0;attempt<8 && tickets.length;attempt++){
    const index=Math.floor(Math.random()*tickets.length),[value]=tickets.splice(index,1);
    const url=new URL(value),pathname=url.searchParams.get('pathname');
    if(url.origin!=='https://vercel.com' || url.pathname!=='/api/blob/' || !pathname?.startsWith('inbox/'+entry.kind+'/')) continue;
    const {response,data}=await request(url,{method:'PUT',headers:{'Content-Type':body.type,'X-Content-Type':body.type,'X-Vercel-Blob-Access':'private'},body},25000);
    if(response.ok && data?.pathname===pathname) {spent.add(value);return;}
    if([409,412].includes(response.status) || /already exists/i.test(JSON.stringify(data?.error??''))) {spent.add(value);continue;}
    throw new Error('直传没有收到回执');
  }
  throw new Error('这一批直传位置暂已用完');
}
async function transmit(entry) {
  if (flights.has(entry.id)) return flights.get(entry.id);
  const task=(async()=>{
    const body=await wireBody(entry.payload);
    let result;
    try {
      if (!navigator.onLine || body.size>4*1024*1024) throw new Error('use direct upload');
      result=await request(endpoint,{method:'POST',headers:body.type==='application/gzip'
        ? {'Content-Type':'application/octet-stream','X-Night-Encoding':'gzip','X-Night-Playtest':'1'}
        : {'Content-Type':'application/json','X-Night-Playtest':'1'},body},6500);
    } catch { /* The provider's direct PUT route is reachable on additional networks. */ }
    if(result?.response.ok && result.data?.stored===true && result.data?.id===entry.id) {
      // The function confirms the private canonical record.
    } else if(!result || result.response.status>=500 || (result.response.ok && !result.data?.stored)) {
      if(!navigator.onLine) throw new Error('当前离线');
      await directUpload(entry,body);
    } else {
      const error=new Error(result.data?.error??'服务器未确认保存');
      error.permanent=[400,403,409,413,415].includes(result.response.status);
      throw error;
    }
    await forget(entry.id);
    const receipt={id:entry.id,kind:entry.kind};
    announce((entry.kind==='run'?'本局记录':'建议')+'已保存到服务器。',receipt);
    return receipt;
  })();
  flights.set(entry.id,task);
  try {return await task;} finally {flights.delete(entry.id);}
}
async function attempt(entry,durable) {
  try {return {saved:true,receipt:await transmit(entry)};}
  catch(error) {
    if(error.permanent){entry.blocked=true;await remember(entry);}
    const message=error.permanent ? error.message+'。可取消这条待发送记录。'
      : durable ? '已留在本机，联网后会重试。' : '暂未送达，请保留本页并重试。';
    announce(message);
    return {saved:false,message};
  }
}
export async function submit(payload) {
  const entry={id:payload.id,kind:payload.kind,payload,created:Date.now()};
  const durable=await remember(entry);
  announce('正在保存到服务器…');
  return attempt(entry,durable);
}
async function flush(manual=false) {
  if(flushPromise) return flushPromise;
  flushPromise=(async()=>{
    const entries=await pending();
    entries.sort((a,b)=>(a.kind==='run'?0:1)-(b.kind==='run'?0:1)||a.created-b.created);
    for(const entry of entries) {
      if(entry.blocked&&!manual)continue;
      if(!(await attempt(entry,!memory.has(entry.id))).saved&&!entry.blocked) break;
    }
  })();
  try {await flushPromise;} finally {flushPromise=null;}
}
export function outboxControls() {
  const el=document.createElement('div'),info=document.createElement('span');
  const retry=document.createElement('button'),cancel=document.createElement('button');
  el.className='pt-outbox';info.setAttribute('role','status');
  retry.type=cancel.type='button';retry.textContent='重试';cancel.textContent='取消待发送';
  retry.onclick=()=>flush(true);
  cancel.onclick=async()=>{
    for(const entry of await pending()) if(!flights.has(entry.id)) await forget(entry.id);
    announce('已取消等待中的提交。');
  };
  async function refresh() {
    const count=(await pending()).length;
    if(!el.isConnected){updates.removeEventListener('update',refresh);return;}
    info.textContent=(count?'待发送 '+count+' 条。':'')+lastMessage;
    el.hidden=!count&&!lastMessage;retry.hidden=cancel.hidden=!count;
  }
  updates.addEventListener('update',refresh);
  el.append(info,retry,cancel);refresh();
  return el;
}
let dialog;
export function openFeedback(version,runId) {
  if(!dialog) {
    dialog=document.createElement('dialog');
    dialog.className='pt-dialog';
    dialog.setAttribute('aria-labelledby','pt-idea-title');
    dialog.innerHTML='<form><h2 id="pt-idea-title">试玩建议</h2><p class="pt-context"></p><label>类别<select></select></label><label>建议<textarea minlength="2" maxlength="800" required rows="4"></textarea></label><p>提交后保存在服务器，供开发组和 GLM 查看。</p><p role="status" class="pt-status"></p><div class="pt-row"><button type="submit">提交建议</button><button type="button">关闭</button></div></form>';
    for(const category of categories)dialog.querySelector('select').add(new Option(category,category));
    document.body.append(dialog);
    const form=dialog.querySelector('form'),text=form.querySelector('textarea'),status=form.querySelector('.pt-status'),send=form.querySelector('[type=submit]');
    let ideaId;
    form.addEventListener('input',()=>{ideaId=null;status.textContent='';});
    form.querySelector('[type=button]').onclick=()=>dialog.close();
    form.onsubmit=async event=>{
      event.preventDefault();
      const comment=text.value.trim();
      if(comment.length<2){status.textContent='请至少写两个字。';return;}
      ideaId ||= makeId();send.disabled=true;status.textContent='正在提交…';
      try {
        const result=await submit({kind:'feedback',id:ideaId,version:dialog.dataset.version,consent:true,
          category:form.querySelector('select').value,comment,automated:navigator.webdriver===true||window.__r10?.recorder?.automated===true,
          runId:dialog.dataset.runId||null});
        status.textContent=result.saved?'建议已保存到服务器。':result.message;
        if(result.saved || !result.message.includes('可取消')){text.value='';ideaId=null;}
      } finally {send.disabled=false;}
    };
  }
  dialog.dataset.version=version;dialog.dataset.runId=runId??'';
  dialog.querySelector('.pt-context').textContent=version+(runId?' · 将关联已保存的本局记录':'');
  dialog.querySelector('.pt-status').textContent='';
  dialog.showModal();
}
window.addEventListener('online',()=>flush());
document.addEventListener('visibilitychange',()=>{if(!document.hidden)flush();});
setInterval(()=>{if(!document.hidden && navigator.onLine)flush();},60000);
flush();
