import { makeId, projectEvent, summarize } from './records.mjs';

const pages=document.querySelector('script[data-pages-version]');
const cloud=pages ? await import('./cloud.mjs') : null;
const version=pages?.dataset.pagesVersion??decodeURIComponent(location.pathname.split('/').at(-1));
let autoShare=false;
if(!pages && location.hash.startsWith('#share')){
  try {
    const intent=JSON.parse(sessionStorage.getItem('night-share-next')||'null');
    sessionStorage.removeItem('night-share-next');
    autoShare=Boolean(intent && Date.now()>=intent.at && Date.now()-intent.at<180000 && location.hash==='#share-'+intent.token);
  } catch { /* Manual opt-in remains available. */ }
  history.replaceState(null,'',location.pathname+location.search);
}
const destination=cloud?'试玩服务器':document.querySelector('script[data-managed-playtest]')?'托管试玩站':'试玩站';
const game = window.__r10, recorder = game?.recorder;
if(recorder) install();

function install() {
  const feedbackUrl=()=> '/?v='+encodeURIComponent(version)+(current?.sent?'&run='+current.id:'')+'#ideas';
  const style=document.createElement('style');
  style.textContent=`.pt-return,.pt-box{font:13px/1.45 "Microsoft YaHei",sans-serif;color:#e8dcc4}.pt-return{display:inline-block;margin:4px 0;text-decoration:underline;color:#e5ba7f}.pt-box{display:grid;gap:6px;padding:9px 11px;margin:8px 0;border:1px solid #69664e;border-radius:5px;background:#192626}.pt-box [type=checkbox]{accent-color:#b7593f}.pt-box button,.pt-box a{font:inherit;color:#f9e4bd;border:1px solid #847957;background:#263735;border-radius:3px;padding:6px 10px;cursor:pointer;display:inline-block;text-decoration:none}.pt-box p{margin:0}.pt-box button:disabled{opacity:.6}.pt-row{display:flex;flex-wrap:wrap;gap:7px}.pt-note{color:#c9cabc;font-size:12px}`;
  document.head.append(style);
  if(cloud)style.textContent+='.pt-dialog{box-sizing:border-box;width:min(92vw,420px);max-height:85dvh;border:1px solid #857c65;border-radius:8px;background:#172124;color:#f2e5cc;padding:18px;text-align:left}.pt-dialog::backdrop{background:#050a10b8}.pt-dialog form,.pt-dialog label{display:grid;gap:6px}.pt-dialog form{gap:12px}.pt-dialog h2,.pt-dialog p{margin:0}.pt-dialog p{font-size:13px}.pt-dialog select,.pt-dialog textarea,.pt-dialog button,.pt-outbox button{font:inherit;color:inherit;border:1px solid #82775e;border-radius:4px;background:#263133;padding:6px}.pt-dialog textarea{resize:vertical}.pt-dialog .pt-row{justify-content:flex-end}.pt-dialog [type=submit]{background:#843b32}.pt-dialog button,.pt-outbox button{cursor:pointer}.pt-outbox{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.pt-outbox[hidden],.pt-outbox button[hidden]{display:none}.pt-box>label{cursor:pointer}.pt-box .pt-feedback{justify-self:start}.pt-box{text-align:left}.pt-dialog select,.pt-dialog textarea{box-sizing:border-box;width:100%;min-width:0}';
  let current=null, consentRun=null, sending=false, statusNode=null, sendButton=null;
  function link(text) {
    if(cloud) {
      const button=document.createElement('button');button.type='button';button.className='pt-feedback';
      button.textContent=text;button.onclick=()=>cloud.openFeedback(version,current?.sent?current.id:null);
      return button;
    }
    const a=document.createElement('a'); a.textContent=text; a.href=feedbackUrl(); a.target='_blank'; a.rel='noopener'; a.className='pt-feedback';
    a.addEventListener('click',()=>{a.href=feedbackUrl();});
    return a;
  }
  function setStatus(message){ if(statusNode) statusNode.textContent=message; }
  cloud?.onReceipt(receipt=>{
    if(receipt.kind==='run' && current?.id===receipt.id) {
      current.sent=true;if(sendButton)sendButton.disabled=true;setStatus('本局记录已保存到服务器。');
    }
  });
  function capture() {
    const run=recorder.run;
    if(!run||recorder.status!=='done') throw new Error('请在开局前或游戏中开启操作记录，完成一局后提交。');
    const signature=version+'|'+run.startedAt+'|'+run.number;
    if(current?.signature!==signature) current={signature,id:makeId(),sent:false,events:null};
    if(!current.events) {
      const events=recorder.exportText().trim().split('\n').filter(Boolean).map(line=>projectEvent(JSON.parse(line))).filter(Boolean);
      summarize(events); current.events=events;
    }
    return current;
  }
  async function submit(){
    if(sending)return;
    let entry;
    try{entry=capture();}catch(e){setStatus(e.message);return;}
    if(entry.sent){setStatus(cloud?'本局记录已保存到服务器。':'本局已共享。');return;}
    sending=true; if(sendButton)sendButton.disabled=true; setStatus('正在提交本局记录…');
    try{
      if(cloud) {
        const state=await cloud.submit({kind:'run',version,id:entry.id,consent:true,events:entry.events});
        entry.sent=state.saved;
        if(current===entry)setStatus(state.saved?'本局记录已保存到服务器。':state.message);
        return;
      }
      const response=await fetch('/api/runs',{method:'POST',headers:{'Content-Type':'application/json','X-Night-Playtest':'1'},
        body:JSON.stringify({version,id:entry.id,consent:true,events:entry.events})});
      const data=await response.json();
      if(!response.ok)throw new Error(data.error||'提交失败');
      entry.sent=true;
      if(current===entry){setStatus('本局已共享，欢迎留下建议。'); for(const a of document.querySelectorAll('.pt-feedback'))a.href=feedbackUrl();}
    }catch(e){setStatus('尚未收到回执，可点击重试或在下方导出。'+(e.message==='Failed to fetch'?'':e.message));}
    finally{sending=false;if(sendButton)sendButton.disabled=Boolean(current?.sent);}
  }
  function settings() {
    const container=document.createElement('div');container.className='pt-box';
    const label=document.createElement('label'), box=document.createElement('input');box.type='checkbox';box.checked=autoShare;
    label.append(box,cloud?' 结算后保存本局记录到服务器':' 结算后共享本局操作记录');
    const note=document.createElement('p');note.className='pt-note';note.textContent='自愿向'+destination+'提交本局移动、技能、受击和结算，供开发组与 GLM 分析。';
    box.addEventListener('change',()=>{
      autoShare=box.checked;
      consentRun=autoShare&&['playing','paused'].includes(window.__game?.state)?window.__game.run:null;
      if(autoShare)recorder.setEnabled(true);
      document.querySelectorAll('.pt-box input[type=checkbox]').forEach(other=>{other.checked=autoShare;});
    });
    container.append(label,note,link('给试玩版提建议'));
    if(cloud)container.append(cloud.outboxControls());
    return container;
  }
  function mount(){
    const title=document.querySelector(cloud?'#screen-title .title-wrap':'#screen-title .r12-title-more');
    if(title&&!title.querySelector('.pt-box')){
      if(cloud && title.querySelector('#btnStart'))title.querySelector('#btnStart').after(settings());
      else title.append(settings());
    }
    const pause=document.querySelector('#screen-pause #settingsBox');
    if(pause&&!pause.querySelector('.pt-box'))pause.append(settings());
    const result=document.querySelector('#screen-result .r10-result');
    if(result&&!result.querySelector('.pt-box')){
      const box=document.createElement('section');box.className='pt-box';
      const head=document.createElement('b');head.textContent=cloud?'保存试玩记录':'共享试玩记录';
      statusNode=document.createElement('p');statusNode.className='pt-note';statusNode.setAttribute('role','status');
      statusNode.textContent='自愿把本局战斗操作与结算提交到'+destination+'，供开发组与 GLM 分析。';
      const row=document.createElement('div');row.className='pt-row';
      sendButton=document.createElement('button');sendButton.type='button';sendButton.textContent=cloud?'保存本局记录到服务器':'提交本局记录';sendButton.addEventListener('click',submit);
      row.append(sendButton,link('给本局提建议'));box.append(head,statusNode,row);result.prepend(box);
      if(cloud)box.append(cloud.outboxControls());
    }
    for(const el of document.querySelectorAll('.r10-result-note,.r10-toggle-hint')) {
      if(el.textContent.includes('不上传')||el.textContent.includes('只在本机')||el.textContent.includes('仅在本机')||el.textContent.includes('只保存在')) {
        el.textContent='记录先保存在本机，结算时可以共享或导出。';
      }
    }
  }
  if(autoShare)recorder.setEnabled(true);
  mount();
  const observer=new MutationObserver(mount);
  for(const id of ['screen-title','screen-pause','screen-result']) {
    const el=document.getElementById(id);if(el)observer.observe(el,{childList:true,subtree:true});
  }
  game.on(event=>{
    if(event.k==='meta'){
      if(autoShare && consentRun && consentRun!==window.__game.run) {
        autoShare=false;document.querySelectorAll('.pt-box input[type=checkbox]').forEach(box=>{box.checked=false;});
      }
      consentRun=autoShare?window.__game.run:null;
      current=null; if(sendButton)sendButton.disabled=false;
      setStatus('自愿把本局战斗操作与结算提交到'+destination+'，供开发组与 GLM 分析。');
    }
    if(event.k==='end'&&autoShare){
      autoShare=false;consentRun=null;
      document.querySelectorAll('.pt-box input[type=checkbox]').forEach(box=>{box.checked=false;});
      queueMicrotask(submit);
    }
  });
}
