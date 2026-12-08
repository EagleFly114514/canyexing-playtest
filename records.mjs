// The same allowlist runs in the browser before upload and at the server boundary.
const kinds = new Set('meta build room state pause mv aim key ptr cast hit cap dmg hurt kill ewind bstate emove telegraph proj row end ui'.split(' '));
const numbers = 'seq tick t x z y yaw dx dz mx mz ax az amount dealt hp qi maxHp phase duration depth rooms kills coins level time dist layer area count button'.split(' ');
const tags = 'kind phase state status result attackId castId projectileId targetId move type name action mode slot gate to'.split(' ');
const gameKeys = new Set('w a s d q e f r j k l i u o p z x c v b g h 1 2 3 4 5 space spacebar shift escape tab arrowup arrowdown arrowleft arrowright keyw keya keys keyd keyq keye keyf keyr digit1 digit2 digit3 digit4 shiftleft shiftright'.split(' '));
export const categories = ['战斗难度', '操作手感', '界面', '游戏异常', '其他'];
export const statuses = ['待查看', '验证中', '已采纳', '已发布', '已归档'];
export const versionPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
export const idPattern = /^[0-9a-f]{32}$/;
export function makeId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2,'0')).join('');
}

function short(value, max = 72) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 1e9;
}

function source(value) {
  if (typeof value === 'string') return short(value);
  if (!value || typeof value !== 'object') return undefined;
  const ref = {};
  for (const key of ['name','type','id']) if (short(value[key])) ref[key] = short(value[key]);
  for (const key of ['elite','boss']) if (typeof value[key] === 'boolean') ref[key] = value[key];
  return ref;
}

export function projectEvent(event) {
  if (!event || !kinds.has(event.k)) return null;
  const result = { k: event.k };
  if (event.k === 'meta') {
    result.automated = event.automated === true;
    result.flags = { escort3: event.flags?.escort3 === true, cap3: event.flags?.cap3 === true };
    for (const k of ['path','mode','r10']) if (short(event[k])) result[k] = short(event[k]);
    if (finite(event.seed)) result.seed = event.seed;
  }
  for (const key of numbers) if (finite(event[key])) result[key] = event[key];
  for (const key of tags) if (typeof event[key] === 'string' && short(event[key])) result[key] = short(event[key]);
  if (event.k === 'key') {
    const code = String(event.code ?? event.key ?? '').toLowerCase();
    if (!gameKeys.has(code) && !(/^key[a-z]$/.test(code) && gameKeys.has(code.slice(3)))) return null;
    result.code = code;
  }
  for (const key of ['aim','mv','player']) {
    if (!event[key] || typeof event[key] !== 'object') continue;
    const point = {};
    for (const axis of ['x','z','y']) if (finite(event[key][axis])) point[axis] = event[key][axis];
    if (Object.keys(point).length) result[key] = point;
  }
  for (const key of ['from','target','enemy']) if (event[key] != null) result[key] = source(event[key]);
  for (const key of ['down','heavy','boss','elite','parryable','accepted']) if (typeof event[key] === 'boolean') result[key] = event[key];
  if (event.k === 'room' && Array.isArray(event.enemies)) result.enemies = event.enemies.slice(0,100).map(source);
  if (event.k === 'build' && event.build) {
    const b = event.build;
    result.build = {};
    for (const key of ['level','xp','used','budget']) if (finite(b[key])) result.build[key] = b[key];
    if (short(b.path)) result.build.path = short(b.path);
    if (Array.isArray(b.moves)) result.build.moves = b.moves.slice(0,12).map(m => ({
      id: short(m?.id), name: short(m?.name), power: finite(m?.power) ? m.power : null
    }));
  }
  if (event.k==='end' && event.partial===true) result.partial=true;
  return result;
}

export function summarize(events) {
  const meta = events[0], end = events.at(-1);
  if (meta?.k !== 'meta' || end?.k !== 'end' || !['victory','result'].includes(end.result)
      || events.filter(e => e.k === 'meta').length !== 1 || events.filter(e => e.k === 'end').length !== 1) {
    throw new Error('需要一局包含开局和结算的完整记录');
  }
  const value = n => finite(n) && n >= 0 ? Math.floor(n) : 0;
  return { result: end.result, seconds: value(end.time), rooms: value(end.rooms), kills: value(end.kills),
    difficulty: meta.flags?.cap3 ? '全区高密度' : meta.flags?.escort3 ? '加强精英护卫' : '标准',
    automated: meta.automated === true, events: events.length, ...(end.partial===true ? {partial:true} : {}) };
}
