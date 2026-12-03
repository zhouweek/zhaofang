import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes, createHash, timingSafeEqual} from 'node:crypto';
import {mkdirSync, readFileSync, existsSync, statSync} from 'node:fs';
import {resolve, join, extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {schema, publicFields, regions, statuses, types, elevatorStatuses} from './lib/schema.mjs';
import {InputError, clean, sourceLink, canonical, extract, date, number, choice, matches, normalizeExtraction, parseShare, originalText} from './lib/domain.mjs';
import * as vika from './lib/vika.mjs';
import {cloudStore} from './lib/cloud-store.mjs';
import {pinInfo} from './public/pinning.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const demo = process.env.DEMO_MODE === 'true';
const cloud = !demo && process.env.DATA_BACKEND === 'vika';
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 3210);
const base = (process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${port}`).replace(/\/$/,'');
const adminToken = demo ? 'demo-admin-local-only' : (process.env.ADMIN_TOKEN || '');
const automationToken = process.env.AUTOMATION_TOKEN || '';
if (!adminToken || adminToken.length < 16) {
  console.error('请先在 .env 设置至少16位 ADMIN_TOKEN；本地体验可运行 npm run demo。');
  process.exit(1);
}
if (demo && host !== '127.0.0.1' && host !== 'localhost') {
  console.error('演示模式仅可绑定本机。'); process.exit(1);
}
const dataDir = process.env.DATA_DIR || join(root,'data',demo ? 'demo' : 'production');
if (!cloud) mkdirSync(dataDir,{recursive:true, mode:0o700});
const db = new DatabaseSync(cloud ? ':memory:' : join(dataDir,'rentals.sqlite'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, fields TEXT NOT NULL,
  canonical TEXT UNIQUE, owner_hash TEXT, remote_id TEXT, version INTEGER NOT NULL DEFAULT 1, demo INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY, type TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL,
  sent_at TEXT, attempts INTEGER NOT NULL DEFAULT 0, error TEXT, lease_until INTEGER
);
CREATE TABLE IF NOT EXISTS match_pairs (
  listing_id TEXT NOT NULL REFERENCES records(id), demand_id TEXT NOT NULL REFERENCES records(id),
  created_at TEXT NOT NULL, PRIMARY KEY(listing_id,demand_id)
);
CREATE TABLE IF NOT EXISTS rights_users (
  right_id TEXT PRIMARY KEY REFERENCES records(id), demand_id TEXT REFERENCES records(id)
);
CREATE TABLE IF NOT EXISTS sync_jobs (
  record_id TEXT PRIMARY KEY REFERENCES records(id), error TEXT, last_try TEXT
);
CREATE TABLE IF NOT EXISTS delete_jobs (
  record_id TEXT PRIMARY KEY, kind TEXT NOT NULL, remote_id TEXT
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY, action TEXT NOT NULL, record_id TEXT, created_at TEXT NOT NULL
);`);
const now = () => new Date().toISOString();
const id = prefix => `${prefix}_${randomBytes(8).toString('hex')}`;
const secret = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('hex');
const same = (a,b) => Boolean(a && b && a.length === b.length && timingSafeEqual(Buffer.from(a),Buffer.from(b)));
const parse = r => r ? {...r,fields:JSON.parse(r.fields)} : null;
const one = rid => parse(db.prepare('SELECT * FROM records WHERE id=?').get(rid));
const all = kind => db.prepare('SELECT * FROM records WHERE kind=? ORDER BY rowid DESC').all(kind).map(parse);
function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; } catch(e) { db.exec('ROLLBACK'); throw e; }
}
function audit(action, rid = '') { db.prepare('INSERT INTO audit(action,record_id,created_at) VALUES(?,?,?)').run(action,rid,now()); }
function event(type, message) {
  db.prepare('INSERT INTO events(id,type,message,created_at) VALUES(?,?,?,?)').run(id('evt'),type,message,now());
}
function save(kind, fields, opts = {}) {
  const rid = fields[schema[kind].id];
  const previous = one(rid);
  if (previous) {
    if (previous.kind !== kind) throw new InputError('记录类型不匹配。');
    db.prepare('UPDATE records SET fields=?, version=version+1, remote_id=COALESCE(?,remote_id) WHERE id=?')
      .run(JSON.stringify(fields),opts.remoteId || null,rid);
  } else {
    db.prepare('INSERT INTO records(id,kind,fields,canonical,owner_hash,remote_id,demo) VALUES(?,?,?,?,?,?,?)')
      .run(rid,kind,JSON.stringify(fields),opts.canonical || null,opts.ownerHash || null,opts.remoteId || null,opts.demo ? 1 : 0);
  }
  if (!opts.noSync && !opts.demo && !previous?.demo) db.prepare('INSERT OR IGNORE INTO sync_jobs(record_id) VALUES(?)').run(rid);
  audit(previous ? '更新记录':'新建记录',rid);
  return one(rid);
}
function defaults(kind) {
  return Object.fromEntries(schema[kind].fields.map(f => [f.name,
    f.type === 'Checkbox' ? false : f.type === 'MultiSelect' ? [] : '']));
}
function publicListing(r) {
  const pin = pinInfo(r.fields);
  return {...Object.fromEntries(publicFields.map(k => [k,r.fields[k]])), _demo:Boolean(r.demo),
    _pinned:pin.active, _paidPinned:pin.paid};
}
const ownerEditableFields = ['区域','小区','地铁','户型','月租（数字）','楼层','是否有电梯','面积','付款方式','朝向','配套','是否可养宠','最早入住时间','房源类型','提交人联系方式（管理员可见）','房源原文（管理员可见）'];
function ownerListing(r) {
  return {...publicListing(r),...Object.fromEntries(ownerEditableFields.map(k => [k,r.fields[k]])),
    '分享原文（管理员可见）':r.fields['分享原文（管理员可见）'],_version:r.version};
}
function editOwnerFields(previous, values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new InputError('房源字段格式无效。');
  if (Object.keys(values).some(k => !ownerEditableFields.includes(k))) throw new InputError('包含不允许房东修改的字段。');
  const f = {...previous};
  for (const k of ['小区','地铁','户型','付款方式','朝向','配套']) if (Object.hasOwn(values,k)) f[k] = clean(values[k],500);
  if (Object.hasOwn(values,'区域')) f.区域 = choice(values.区域,regions,'');
  if (Object.hasOwn(values,'楼层')) f.楼层 = clean(values.楼层,50);
  if (Object.hasOwn(values,'是否有电梯')) f.是否有电梯 = choice(values.是否有电梯,elevatorStatuses,'');
  if (Object.hasOwn(values,'房源类型')) f.房源类型 = choice(values.房源类型,types);
  if (Object.hasOwn(values,'月租（数字）')) f['月租（数字）'] = number(values['月租（数字）']);
  if (Object.hasOwn(values,'面积')) f.面积 = number(values.面积,2000);
  if (Object.hasOwn(values,'是否可养宠')) f.是否可养宠 = choice(values.是否可养宠,['可','不可','未知']);
  if (Object.hasOwn(values,'最早入住时间')) f.最早入住时间 = date(values.最早入住时间);
  if (Object.hasOwn(values,'提交人联系方式（管理员可见）')) f['提交人联系方式（管理员可见）'] = sourceLink(values['提交人联系方式（管理员可见）'] || f.来源链接);
  if (Object.hasOwn(values,'房源原文（管理员可见）')) f['房源原文（管理员可见）'] = originalText(values['房源原文（管理员可见）'],'房源原文');
  return f;
}
function publicListings(query = new URLSearchParams()) {
  return all('listings').filter(r => {
    const f = r.fields;
    return f.房源状态 === '未出租' && f.房源类型 === '房东直租'
      && (!query.get('region') || f.区域 === query.get('region'))
      && (!query.get('budget') || (f['月租（数字）'] && f['月租（数字）'] <= Number(query.get('budget'))))
      && (!query.get('layout') || f.户型 === query.get('layout'))
      && (!query.get('metro') || (f.地铁 || '').includes(query.get('metro')))
      && (query.get('pets') !== 'true' || f.是否可养宠 === '可')
      && (!query.get('q') || `${f.小区} ${f.地铁} ${f.区域}`.includes(query.get('q')));
  }).map(publicListing).sort((a,b) => Number(b._pinned)-Number(a._pinned) || String(b.更新时间).localeCompare(String(a.更新时间)));
}
function requireRecord(rid, kind) {
  const r = one(rid);
  if (!r || r.kind !== kind) throw new InputError('记录不存在。',404);
  return r;
}
function owner(r, token) { if (!same(r.owner_hash, hash(String(token || '')))) throw new InputError('专属管理链接无效。',403); }
function membership(demandId) {
  return db.prepare('SELECT r.fields FROM rights_users u JOIN records r ON r.id=u.right_id WHERE u.demand_id=?').all(demandId)
    .map(x => JSON.parse(x.fields)).filter(x => x.权益类型 === '租客月会员' && Date.parse(x.生效时间) <= Date.now() && Date.parse(x.到期时间) > Date.now())
    .sort((a,b) => Date.parse(b.到期时间)-Date.parse(a.到期时间))[0] || null;
}
function matchAll() {
  let count = 0;
  tx(() => {
    for (const l of all('listings').filter(r => !r.demo && r.fields.房源类型 === '房东直租')) {
      for (const d of all('demands')) if (matches(l.fields,d.fields)) {
        const result = db.prepare('INSERT OR IGNORE INTO match_pairs VALUES(?,?,?)').run(l.id,d.id,now());
        if (result.changes) {
          count++;
          event('match',`供需匹配（需人工对接）${membership(d.id) ? ' · 会员优先':''}\n房源：${l.fields.小区} ${l.fields.户型} ¥${l.fields['月租（数字）']}/月\n房源ID：${l.id}\n需求ID：${d.id}\n请在管理员面板查看原平台私信链接，勿向群公开租客信息。`);
        }
      }
    }
  });
  return count;
}
function missingPublicationFields(fields) {
  return ['区域','小区','户型','月租（数字）'].filter(k => !fields[k]);
}
function updateStatus(r, status, actor = '管理员') {
  const previous = r.fields.房源状态;
  if (previous === status) return r;
  if (['未出租','洽谈中'].includes(status)) {
    if (missingPublicationFields(r.fields).length)
      throw new InputError('发布前需补齐区域、小区、户型和月租。');
  }
  r.fields.房源状态 = status; r.fields.更新时间 = now();
  const result = save('listings',r.fields);
  audit(`${actor}：${previous}→${status}`,r.id);
  if (!r.demo && status === '未出租' && r.fields.房源类型 === '房东直租') {
    event('published',`新房源｜${r.fields.小区}\n${r.fields.户型} · ¥${r.fields['月租（数字）']}/月\n地铁：${r.fields.地铁 || '待补充'}\n原帖：${r.fields.来源链接}\n总看板：${base}\n信息经人工审核，不代表真实性担保；看房请原平台私信。`);
  }
  if (!r.demo && ['已出租','虚假下架'].includes(status))
    event('published',`房源已下架｜${r.fields.小区}（${status}）\n房源ID：${r.id}\n总看板：${base}`);
  return result;
}
function deleteListing(r) {
  const removed = [r,...all('reports').filter(x => x.fields.关联房源 === r.id)];
  for (const right of all('rights').filter(x => x.fields.绑定房源 === r.id)) {
    right.fields.绑定房源 = '';
    save('rights',right.fields); // Retain the payment ledger, detach the listing.
  }
  db.prepare('DELETE FROM match_pairs WHERE listing_id=?').run(r.id);
  const markers = [r.id,r.fields.来源链接,...removed.map(x => x.id)].filter(Boolean);
  for (const e of db.prepare('SELECT id,message FROM events').all()) {
    if (markers.some(m => e.message.includes(m))) db.prepare('DELETE FROM events WHERE id=?').run(e.id);
  }
  for (const row of removed) {
    if (!row.demo && (cloud || row.remote_id))
      db.prepare('INSERT OR REPLACE INTO delete_jobs VALUES(?,?,?)').run(row.id,row.kind,row.remote_id);
    db.prepare('DELETE FROM sync_jobs WHERE record_id=?').run(row.id);
    db.prepare('DELETE FROM audit WHERE record_id=?').run(row.id);
    db.prepare('DELETE FROM records WHERE id=?').run(row.id);
  }
  audit('管理员永久删除房源',r.id);
}
async function listingInput(b) {
  const source = parseShare(b.shareText || b.url);
  const url = source.url;
  if (b.shareText && b.url && canonical(parseShare(b.url).url) !== canonical(url))
    throw new InputError('分享内容和来源链接不一致，请重新核对。');
  const copy = originalText(b.copy,'房源原文');
  if (db.prepare('SELECT id FROM records WHERE canonical=?').get(canonical(url)))
    throw new InputError('此来源链接已录入，无需重复提交。',409);
  const content = copy || source.title;
  const parsed = b.manual ? {fields:normalizeExtraction(b.fields), mode:'手动填写'}
    : content ? await extract(content) : {fields:normalizeExtraction({}),mode:'仅录入来源链接 · 待补齐信息'};
  const f = {...defaults('listings'),...parsed.fields};
  delete f.月租;
  Object.assign(f, {'房源ID':id('BJ'),'来源链接':url,'房源状态':'待审核',
    '房源类型':choice(b.type,types,'房东直租'),'月租（数字）':parsed.fields.月租,
    '提交人联系方式（管理员可见）':sourceLink(b.contact || url),
    '分享原文（管理员可见）':source.rawText,'房源原文（管理员可见）':copy,
    '内部备注':`${parsed.mode}；房源身份与字段需人工复核。`,'录入时间':now(),'更新时间':now()});
  const token = secret();
  tx(() => {
    save('listings',f,{canonical:canonical(url),ownerHash:hash(token)});
    event('review',`待审核房源｜${f.小区 || '小区待补充'}\n房源ID：${f.房源ID}\n${base}/#admin`);
  });
  return {id:f.房源ID,fields:parsed.fields,mode:parsed.mode,manageUrl:`${base}/#owner/${f.房源ID}/${token}`};
}
let pushBusy = false;
async function syncPush() {
  if (cloud) return {synced:0,errors:[],pending:db.prepare('SELECT count(*) AS n FROM sync_jobs').get().n,mode:'维格云直接持久化'};
  if (pushBusy) return {synced:0,errors:[],pending:db.prepare('SELECT count(*) AS n FROM sync_jobs').get().n,busy:true};
  pushBusy = true;
  try {
  let synced = 0; const errors = [];
  for (const job of db.prepare('SELECT * FROM sync_jobs LIMIT 40').all()) {
    const r = one(job.record_id);
    if (!vika.configured(r.kind)) continue;
    try {
      let remoteId = r.remote_id;
      if (!remoteId) {
        // Recover from a timed-out successful POST without creating duplicate remote records.
        const found = (await vika.readAll(r.kind)).filter(x => x.fields[schema[r.kind].id] === r.id);
        if (found.length > 1) throw new InputError('远端存在重复业务ID，请管理员先处理。',409);
        remoteId = found[0]?.recordId;
      }
      const sentVersion = r.version;
      remoteId = await vika.upsert(r.kind,r.fields,remoteId);
      tx(() => {
        db.prepare('UPDATE records SET remote_id=? WHERE id=?').run(remoteId,r.id);
        if (one(r.id).version === sentVersion) db.prepare('DELETE FROM sync_jobs WHERE record_id=?').run(r.id);
      });
      synced++;
    } catch (e) {
      const message = e instanceof InputError ? e.message : '远端连接失败，请稍后重试。';
      db.prepare('UPDATE sync_jobs SET error=?,last_try=? WHERE record_id=?').run(message,now(),r.id);
      errors.push({id:r.id,error:message});
    }
  }
  return {synced,errors,pending:db.prepare('SELECT count(*) AS n FROM sync_jobs').get().n};
  } finally { pushBusy = false; }
}
let syncBusy = false;
function blankVikaRow(record) {
  return !record.fields || Object.values(record.fields).every(v =>
    v == null || v === '' || v === false || (Array.isArray(v) && v.length === 0));
}
async function vikaPull() {
  if (syncBusy) throw new InputError('同步正在执行，请稍后。',409);
  syncBusy = true;
  try {
    const rows = await vika.readAll('listings'); let imported = 0, updated = 0, skippedBlank = 0; const errors = [];
    for (const remote of rows) {
      if (blankVikaRow(remote)) {skippedBlank++;continue;}
      try {
        const f = vika.fromVika('listings',remote.fields);
        const shared = parseShare(f['分享原文（管理员可见）'] || f.来源链接);
        const source = shared.url;
        if (f.来源链接 && canonical(sourceLink(f.来源链接)) !== canonical(source))
          throw new InputError('维格表的分享原文与来源链接不一致。');
        const local = parse(db.prepare('SELECT * FROM records WHERE canonical=?').get(canonical(source)));
        if (local) {
          if (local.remote_id && local.remote_id !== remote.recordId) throw new InputError('远端重复来源链接。',409);
          // Local pending writes win. Only consume audited status transitions from the remote admin.
          if (db.prepare('SELECT 1 FROM sync_jobs WHERE record_id=?').get(local.id)) continue;
          const nextStatus = choice(f.房源状态,statuses);
          if (local.fields.房源状态 !== nextStatus) {
            tx(() => updateStatus(local,nextStatus,'维格管理员')); updated++;
          }
          continue;
        }
        if (f.房源状态 && f.房源状态 !== '待审核') throw new InputError('首次导入只能为待审核，禁止绕过本地审核。');
        const copy = originalText(f['房源原文（管理员可见）'] || f.内部备注,'房源原文');
        const result = copy ? await extract(copy) : shared.title ? await extract(shared.title) : {fields:normalizeExtraction({...f,月租:f['月租（数字）']}),mode:'结构化字段'};
        const fields = {...defaults('listings'),...result.fields}; delete fields.月租;
        Object.assign(fields,{
          '房源ID':id('BJ'),'来源链接':source,'房源状态':'待审核',
          '房源类型':choice(f.房源类型,types,'房东直租'),
          '楼层':clean(f.楼层 || result.fields.楼层,50),
          '是否有电梯':choice(f.是否有电梯 || result.fields.是否有电梯,elevatorStatuses,''),
          '月租（数字）':result.fields.月租,
          '提交人联系方式（管理员可见）':sourceLink(f['提交人联系方式（管理员可见）'] || source),
          '分享原文（管理员可见）':shared.rawText,'房源原文（管理员可见）':copy,
          '内部备注':`${result.mode}；维格表导入，需人工复核。`,'录入时间':now(),'更新时间':now()
        });
        tx(() => { save('listings',fields,{canonical:canonical(source),remoteId:remote.recordId}); event('review',`维格表新房源待审核｜${fields.房源ID}`); });
        imported++;
      } catch(e) { errors.push({recordId:remote.recordId,error:e instanceof InputError ? e.message : '导入失败，请检查字段。'}); }
    }
    for (const kind of ['demands','reports']) {
      if (!vika.configured(kind)) continue;
      for (const remote of await vika.readAll(kind)) {
        if (blankVikaRow(remote)) {skippedBlank++;continue;}
        try {
          if (db.prepare('SELECT 1 FROM records WHERE kind=? AND remote_id=?').get(kind,remote.recordId)) continue;
          const f = vika.fromVika(kind,remote.fields);
          if (kind === 'demands') {
            const rs = f['意向区域（多选）'];
            if (!Array.isArray(rs) || !rs.length || rs.some(r => !regions.includes(r))) throw new InputError('意向区域无效。');
            f.需求ID = id('NEED'); f.需求状态 = '待匹配'; f.提交时间 = now();
            f['预算上限（数字）'] = number(f['预算上限（数字）']);
            if (!f['预算上限（数字）']) throw new InputError('预算不能为空。');
            f.意向地铁 = clean(f.意向地铁);
            f.期望户型 = clean(f.期望户型) || '不限';
            f.是否接受合租 = f.是否接受合租 === true;
            f.宠物要求 = choice(f.宠物要求,['无宠物','需要养宠'],'无宠物');
            f.期望入住时间 = date(f.期望入住时间);
            f.租客联系方式 = sourceLink(f.租客联系方式);
            tx(() => save(kind,f,{remoteId:remote.recordId}));
          } else {
            const l = requireRecord(f.关联房源,'listings');
            if (l.demo) throw new InputError('示例房源不可举报。');
            f.反馈ID = id('REPORT'); f.处理状态 = '待复核'; f.反馈时间 = now();
            f.反馈类型 = choice(f.反馈类型,['已租','中介伪装','价格虚假','其他']);
            f.反馈描述 = clean(f.反馈描述,2000); f.反馈人昵称 = clean(f.反馈人昵称) || '匿名';
            tx(() => { save(kind,f,{remoteId:remote.recordId}); event('report',`维格举报待复核｜${f.关联房源}\n类型：${f.反馈类型}\n反馈ID：${f.反馈ID}`); });
          }
          imported++;
        } catch(e) {errors.push({recordId:remote.recordId,error:e instanceof InputError ? e.message : '导入失败，请检查字段。'});}
      }
    }
    const push = await syncPush();
    matchAll();
    return {imported,updated,skippedBlank,errors,push};
  } finally { syncBusy = false; }
}
async function dispatch(type) {
  const configuredHook = type === 'published' ? process.env.WECOM_WEBHOOK_URL : process.env.WECOM_ADMIN_WEBHOOK_URL;
  if (!configuredHook) return {sent:0,mode:'人工复制模式：未配置对应的企业微信群机器人',pending:db.prepare('SELECT count(*) AS n FROM events WHERE sent_at IS NULL').get().n};
  const hook = new URL(configuredHook);
  if (type !== 'published' && configuredHook === process.env.WECOM_WEBHOOK_URL)
    throw new InputError('管理员通知必须使用独立的内部群Webhook，不能与公开房源群共用。');
  if (hook.protocol !== 'https:' || hook.hostname !== 'qyapi.weixin.qq.com' || hook.pathname !== '/cgi-bin/webhook/send')
    throw new InputError('仅支持官方企业微信群机器人 HTTPS webhook。');
  const rows = tx(() => {
    const rows = db.prepare('SELECT * FROM events WHERE type=? AND sent_at IS NULL AND (lease_until IS NULL OR lease_until<?) ORDER BY created_at LIMIT 10').all(type,Date.now());
    for (const row of rows) db.prepare('UPDATE events SET lease_until=?,attempts=attempts+1 WHERE id=?').run(Date.now()+120000,row.id);
    return rows;
  });
  let sent = 0;
  for (const row of rows) {
    try {
      const res = await fetch(hook,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({msgtype:'text',text:{content:row.message}}),signal:AbortSignal.timeout(10000)});
      const data = await res.json();
      if (!res.ok || data.errcode !== 0) throw new Error('企业微信投递失败');
      db.prepare('UPDATE events SET sent_at=?,error=NULL,lease_until=NULL WHERE id=?').run(now(),row.id); sent++;
    } catch {
      db.prepare('UPDATE events SET error=?,lease_until=? WHERE id=?').run('投递失败，可稍后重试；超时可能已送达，请人工核对。',Date.now()+60000,row.id);
    }
  }
  return {sent,attempted:rows.length};
}
if (demo && !all('listings').length) {
  const seeds = [
    ['海淀','学院路·示例公寓','昌平线 学院桥','一室一厅',42,4200,'可'],
    ['海淀','上地·示例社区','13号线 上地','两室一厅',68,5800,'不可'],
    ['朝阳','望京·示例公寓','14号线 望京南','一室一厅',45,4800,'可'],
    ['昌平','回龙观·示例社区','13号线 龙泽','主卧',22,2200,'未知'],
    ['通州','运河·示例公寓','6号线 北运河西','两室一厅',72,3900,'可'],
    ['丰台','方庄·示例社区','14号线 方庄','开间',35,3200,'不可']
  ];
  tx(() => seeds.forEach((s,i) => save('listings',{...defaults('listings'),'房源ID':`DEMO_${i+1}`,
    '来源链接':'','房源状态':'未出租','房源类型':'房东直租','区域':s[0],'小区':s[1],'地铁':s[2],
    '户型':s[3],'面积':s[4],'月租（数字）':s[5],'付款方式':'押一付三','朝向':'南',
    '配套':'空调、冰箱、洗衣机、暖气','是否可养宠':s[6],'最早入住时间':'',
    '是否优选置顶':i === 0,'置顶有效期':i === 0 ? new Date(Date.now()+86400000).toISOString() : '',
    '内部备注':'仅用于界面演示，无真实房源，不可看房。','录入时间':now(),'更新时间':now()
  },{demo:true,noSync:true})));
}
const rates = new Map();
function limit(req) {
  const key = req.socket.remoteAddress;
  const current = rates.get(key);
  if (!current || current.reset < Date.now()) {
    if (rates.size > 10000) rates.clear();
    rates.set(key,{n:1,reset:Date.now()+60000}); return;
  }
  if (++current.n > 40) throw new InputError('操作频繁，请一分钟后再试。',429);
}
async function body(req) {
  let size = 0, chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > 100000) throw new InputError('提交内容过长。',413); chunks.push(chunk); }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw new InputError('JSON格式无效。'); }
}
const auth = req => {
  const token = req.headers.authorization?.replace(/^Bearer /,'') || '';
  if (!same(token,adminToken)) throw new InputError('管理员密钥无效。',401);
};
const autoAuth = req => {
  const token = req.headers.authorization?.replace(/^Bearer /,'') || '';
  if (!automationToken || !same(token,automationToken)) throw new InputError('自动化密钥无效或未配置。',401);
};
const headers = {
  'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'Permissions-Policy':'camera=(), microphone=(), geolocation=()'
};
function json(res,data,status = 200) { res.writeHead(status,{...headers,'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}); res.end(JSON.stringify(data)); }
async function api(req,res,url) {
  const path = url.pathname; const method = req.method;
  if (path.startsWith('/api/admin/')) auth(req);
  if (path.startsWith('/api/integrations/')) autoAuth(req);
  if (method !== 'GET') {
    const origin = req.headers.origin;
    if (origin && origin !== new URL(base).origin && origin !== `http://${req.headers.host}`) throw new InputError('跨站提交被拒绝。',403);
    limit(req);
  }
  if (path === '/api/config' && method === 'GET') return json(res,{demo,regions,ai:process.env.AI_API_KEY ? 'AI解析':'免费规则提取',
    demoAdmin:demo ? 'demo-admin-local-only' : null,base});
  if (path === '/api/listings' && method === 'GET') return json(res,{listings:publicListings(url.searchParams)});
  if (path === '/api/parse' && method === 'POST') {
    const b = await body(req);
    const source = b.shareText ? parseShare(b.shareText) : null;
    const content = originalText(b.copy,'房源原文') || source?.title;
    const parsed = !content && source ? {fields:normalizeExtraction({}),mode:'仅识别到链接 · 可手工补齐信息'} : await extract(content);
    return json(res,{...parsed,...(source ? {source:{url:source.url,title:source.title}} : {})});
  }
  if (path === '/api/listings' && method === 'POST') {
    const b = await body(req); if (b.consent !== true) throw new InputError('请确认有权提交文案，并同意信息审核规则。');
    const result = await listingInput(b); return json(res,result,201);
  }
  if (path === '/api/demands' && method === 'POST') {
    const b = await body(req); if (b.consent !== true) throw new InputError('请同意需求审核与联系规则。');
    const selected = b.regions;
    if (!Array.isArray(selected) || !selected.length || selected.some(x => !regions.includes(x))) throw new InputError('至少选择一个意向区域。');
    const budget = number(b.budget); if (!budget) throw new InputError('请填写预算上限。');
    const f = {...defaults('demands'),'需求ID':id('NEED'),'需求状态':'待匹配','意向区域（多选）':[...new Set(selected)],
      '意向地铁':clean(b.metro),'期望户型':clean(b.layout) || '不限','预算上限（数字）':budget,
      '是否接受合租':b.shared === true,'宠物要求':choice(b.pets,['无宠物','需要养宠'],'无宠物'),
      '期望入住时间':date(b.moveIn),'租客联系方式':sourceLink(b.contact),'提交时间':now()};
    const token = secret();
    tx(() => save('demands',f,{ownerHash:hash(token)})); matchAll();
    return json(res,{id:f.需求ID,manageUrl:`${base}/#demand/${f.需求ID}/${token}`},201);
  }
  if (path === '/api/reports' && method === 'POST') {
    const b = await body(req); const listing = requireRecord(b.listingId,'listings');
    if (listing.demo) throw new InputError('示例房源不可举报。');
    if (b.consent !== true) throw new InputError('请确认按实际情况反馈。');
    const f = {...defaults('reports'),'反馈ID':id('REPORT'),'关联房源':listing.id,
      '反馈类型':choice(b.type,['已租','中介伪装','价格虚假','其他']),
      '反馈描述':clean(b.description,2000),'反馈人昵称':clean(b.nickname) || '匿名',
      '处理状态':'待复核','反馈时间':now()};
    tx(() => {save('reports',f);event('report',`举报待复核｜${listing.fields.小区}\n房源ID：${listing.id}\n反馈类型：${f.反馈类型}\n反馈ID：${f.反馈ID}\n${base}/#admin`);});
    return json(res,{id:f.反馈ID,message:'已进入复核队列，管理员核实后处理。'},201);
  }
  const ownerPath = path.match(/^\/api\/owner\/([^/]+)$/);
  if (ownerPath) {
    const r = requireRecord(ownerPath[1],'listings');
    owner(r,req.headers['x-owner-token']);
    if (method === 'GET') return json(res,{listing:ownerListing(r)});
    if (method === 'PATCH') {
      const b = await body(req);
      if ((b.fields || b.version !== undefined) && b.version !== r.version) throw new InputError('房源已被更新，请刷新后重新修改。',409);
      if (b.fields) {
        if (b.consent !== true) throw new InputError('请确认修改的信息真实且不含私人联系方式。');
        if (r.fields.房源状态 === '虚假下架') throw new InputError('房源已被管理员下架，请先联系管理员复核。',403);
        const fields = editOwnerFields(r.fields,b.fields);
        tx(() => {
          fields.房源状态 = '待审核'; fields.更新时间 = now();
          save('listings',fields); audit('房东修改信息，重新待审核',r.id);
          event('review',`房东更新房源，待重新审核｜${fields.小区 || '小区待补充'}\n房源ID：${r.id}\n${base}/#admin`);
        });
        matchAll(); return json(res,{ok:true,status:'待审核'});
      }
      const s = choice(b.status,['洽谈中','已出租','待审核']);
      if (['待审核','虚假下架'].includes(r.fields.房源状态) && s !== '待审核')
        throw new InputError('房源尚未通过审核，无法更新出租状态。');
      tx(() => updateStatus(r,s,'房东')); return json(res,{ok:true});
    }
  }
  const recoverOwnerPath = path.match(/^\/api\/admin\/listings\/([^/]+)\/owner-link$/);
  if (recoverOwnerPath && method === 'POST') {
    const b = await body(req), r = requireRecord(recoverOwnerPath[1],'listings');
    if (b.identityVerified !== true) throw new InputError('请先通过原平台核验申请人确为该房源提交人。');
    if (b.version !== r.version) throw new InputError('记录已被更新，请刷新后操作。',409);
    const token = secret();
    tx(() => {
      db.prepare('UPDATE records SET owner_hash=?,version=version+1 WHERE id=?').run(hash(token),r.id);
      audit('管理员核验身份并重发房东管理链接（旧凭证失效）',r.id);
    });
    return json(res,{id:r.id,manageUrl:`${base}/#owner/${r.id}/${token}`});
  }
  const demandPath = path.match(/^\/api\/demand\/([^/]+)$/);
  if (demandPath) {
    const r = requireRecord(demandPath[1],'demands'); owner(r,req.headers['x-owner-token']);
    if (method === 'GET') {
      const active = membership(r.id);
      return json(res,{demand:r.fields,member:active || null,matches:all('listings').filter(l => matches(l.fields,{...r.fields,需求状态:'待匹配'}) && !l.demo).map(publicListing)});
    }
    if (method === 'PATCH') {
      const b = await body(req); r.fields.需求状态 = choice(b.status,['待匹配','意向对接','已找到房子','失效']);
      tx(() => save('demands',r.fields)); matchAll(); return json(res,{ok:true});
    }
  }
  if (path === '/api/admin/dashboard' && method === 'GET') {
    const recordData = Object.fromEntries(Object.keys(schema).map(kind => [kind,all(kind).map(r => ({...r.fields,_demo:Boolean(r.demo),_version:r.version}))]));
    recordData.demands = recordData.demands.map(d => ({...d,_member:Boolean(membership(d.需求ID))})).sort((a,b) => Number(b._member)-Number(a._member));
    const pairs = db.prepare('SELECT * FROM match_pairs ORDER BY created_at DESC').all().filter(p => {
      const l = one(p.listing_id), d = one(p.demand_id);
      return l && d && matches(l.fields,d.fields);
    });
    const events = db.prepare('SELECT * FROM events ORDER BY created_at DESC LIMIT 200').all();
    const jobs = db.prepare('SELECT * FROM sync_jobs').all();
    return json(res,{...recordData,pairs,events,syncJobs:jobs,integrations:{ai:Boolean(process.env.AI_API_KEY),
      vika:Object.fromEntries(Object.keys(schema).map(k => [k,vika.configured(k)])),wecom:Boolean(process.env.WECOM_WEBHOOK_URL),
      wecomAdmin:Boolean(process.env.WECOM_ADMIN_WEBHOOK_URL),
      automation:Boolean(automationToken)},audit:db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 50').all()});
  }
  if (path === '/api/admin/listings/approve-all' && method === 'POST') {
    const b = await body(req);
    if (b.confirm !== true) throw new InputError('请确认已核对本批房源，可以批量审核。');
    if (!Array.isArray(b.listings) || !b.listings.length ||
        b.listings.some(l => !l || typeof l.id !== 'string' || !l.id || l.id.length > 200 ||
          !Number.isInteger(l.version) || l.version < 1) ||
        new Set(b.listings.map(l => l.id)).size !== b.listings.length)
      throw new InputError('请刷新列表后提交有效且不重复的房源编号与版本。');
    const approved = [], skipped = [];
    for (const item of b.listings) {
      const r = one(item.id);
      const name = r?.fields.小区 || '小区待补充';
      let reason;
      if (!r || r.kind !== 'listings') reason = '房源已不存在。';
      else if (r.version !== item.version) reason = '房源已更新，请重新核对。';
      else if (r.fields.房源状态 !== '待审核') reason = '当前不是待审核状态。';
      else {
        const missing = missingPublicationFields(r.fields);
        if (missing.length) reason = `缺少${missing.map(k => k === '月租（数字）' ? '月租' : k).join('、')}，请补齐后审核。`;
      }
      if (reason) {skipped.push({id:item.id,name,reason});continue;}
      tx(() => updateStatus(r,'未出租','管理员批量审核'));
      approved.push({id:r.id,name});
    }
    if (approved.length) matchAll();
    return json(res,{total:b.listings.length,approved,skipped});
  }
  const pinPath = path.match(/^\/api\/admin\/listings\/([^/]+)\/pin$/);
  if (pinPath && method === 'PATCH') {
    const b = await body(req), r = requireRecord(pinPath[1],'listings');
    if (typeof b.pinned !== 'boolean') throw new InputError('请明确选择置顶或取消置顶。');
    if (b.version !== r.version) throw new InputError('房源已更新，请刷新后操作。',409);
    if (b.pinned && (r.fields.房源状态 !== '未出租' || r.fields.房源类型 !== '房东直租'))
      throw new InputError('请先审核通过为未出租的房东直租房源，再设置置顶。');
    tx(() => {
      r.fields.是否优选置顶 = b.pinned;
      r.fields.置顶有效期 = '';
      r.fields.更新时间 = now();
      save('listings',r.fields);
      audit(b.pinned ? '管理员置顶房源（持续至取消）' : '管理员取消房源置顶',r.id);
    });
    return json(res,{ok:true,pinned:b.pinned});
  }
  const editPath = path.match(/^\/api\/admin\/listings\/([^/]+)$/);
  if (editPath && method === 'DELETE') {
    const b = await body(req), r = requireRecord(editPath[1],'listings');
    if (b.confirm !== true) throw new InputError('请先确认永久删除。');
    if (b.version !== r.version) throw new InputError('记录已被更新，请刷新后操作。',409);
    if (!cloud && !r.demo && r.remote_id) throw new InputError('请在维格云持久化部署中执行永久删除。',409);
    tx(() => deleteListing(r));
    return json(res,{ok:true,deletedId:r.id});
  }
  if (editPath && method === 'PATCH') {
    const b = await body(req); const r = requireRecord(editPath[1],'listings');
    if (b.version !== r.version) throw new InputError('记录已被更新，请刷新后操作。',409);
    const s = choice(b.status,statuses,r.fields.房源状态);
    tx(() => {
      if (b.fields) {
        const v = b.fields;
        for (const k of ['小区','地铁','户型','付款方式','朝向','配套','内部备注']) if (Object.hasOwn(v,k)) r.fields[k] = clean(v[k],2000);
        if (Object.hasOwn(v,'楼层')) r.fields.楼层 = clean(v.楼层,50);
        if (Object.hasOwn(v,'是否有电梯')) r.fields.是否有电梯 = choice(v.是否有电梯,elevatorStatuses,'');
        if (Object.hasOwn(v,'区域')) r.fields.区域 = choice(v.区域,regions);
        if (Object.hasOwn(v,'房源类型')) r.fields.房源类型 = choice(v.房源类型,types);
        if (Object.hasOwn(v,'月租（数字）')) r.fields['月租（数字）'] = number(v['月租（数字）']);
        if (Object.hasOwn(v,'面积')) r.fields.面积 = number(v.面积,2000);
        if (Object.hasOwn(v,'是否可养宠')) r.fields.是否可养宠 = choice(v.是否可养宠,['可','不可','未知']);
        if (Object.hasOwn(v,'最早入住时间')) r.fields.最早入住时间 = date(v.最早入住时间);
      }
      if (s === r.fields.房源状态) {
        if (s === '未出租' && (!r.fields.区域 || !r.fields.小区 || !r.fields.户型 || !r.fields['月租（数字）'])) throw new InputError('已发布房源不可清空关键字段。');
        r.fields.更新时间 = now(); save('listings',r.fields);
      } else updateStatus(r,s);
    });
    matchAll(); return json(res,{ok:true});
  }
  const reportPath = path.match(/^\/api\/admin\/reports\/([^/]+)$/);
  if (reportPath && method === 'PATCH') {
    const b = await body(req); const r = requireRecord(reportPath[1],'reports');
    if (r.fields.处理状态 !== '待复核') throw new InputError('举报已处理。',409);
    const status = choice(b.status,['确认下架','核验正常']);
    tx(() => {
      r.fields.处理状态 = status; save('reports',r.fields);
      if (status === '确认下架') {
        const l = requireRecord(r.fields.关联房源,'listings');
        if (r.fields.反馈类型 === '中介伪装') {
          l.fields.房源类型 = '中介'; save('listings',l.fields);
        }
        updateStatus(l,r.fields.反馈类型 === '已租' ? '已出租':'虚假下架');
      }
    });
    return json(res,{ok:true});
  }
  if (path === '/api/admin/rights' && method === 'POST') {
    const b = await body(req);
    const type = choice(b.type,['租客月会员','置顶7天','置顶14天','文案优化']);
    const nickname = clean(b.nickname); if (!nickname) throw new InputError('请填写用户昵称。');
    if (b.paymentConfirmed !== true) throw new InputError('请确认已核对线下收款或赠送依据。');
    const note = clean(b.note,1000); if (!note) throw new InputError('请填写支付备注或赠送依据。');
    const listing = b.listingId ? requireRecord(b.listingId,'listings') : null;
    const demand = b.demandId ? requireRecord(b.demandId,'demands') : null;
    if (type.startsWith('置顶') && (!listing || listing.fields.房源状态 !== '未出租' || listing.fields.房源类型 !== '房东直租' || listing.demo))
      throw new InputError('置顶仅可绑定已审核且未出租的真实直租房源。');
    if (type === '租客月会员' && !demand) throw new InputError('月会员必须绑定需求ID，支持3天UGC赠送。');
    const start = now(); let days = type === '置顶7天' ? 7 : type === '置顶14天' ? 14 : 30;
    if (b.gift === true && type === '租客月会员') days = 3;
    const existingEnd = listing && type.startsWith('置顶') ? Date.parse(listing.fields.置顶有效期) : NaN;
    const end = type === '文案优化' ? '' : new Date(Math.max(Date.now(),Number.isFinite(existingEnd) ? existingEnd : 0)+days*86400000).toISOString();
    const f = {...defaults('rights'),'权益ID':id('RIGHT'),'用户昵称':nickname,'权益类型':type,
      '生效时间':start,'到期时间':end,'绑定房源':listing?.id || '','支付备注':`${b.gift ? '赠送；':''}${note}`};
    tx(() => {
      save('rights',f);
      if (demand) db.prepare('INSERT INTO rights_users(right_id,demand_id) VALUES(?,?)').run(f.权益ID,demand.id);
      if (type.startsWith('置顶')) {
        listing.fields.是否优选置顶 = true; listing.fields.置顶有效期 = end; listing.fields.更新时间 = now(); save('listings',listing.fields);
      }
    });
    return json(res,{id:f.权益ID},201);
  }
  const sentPath = path.match(/^\/api\/admin\/events\/([^/]+)$/);
  if (sentPath && method === 'PATCH') {
    const b = await body(req); if (b.sent !== true) throw new InputError('请确认已手动发送。');
    const result = db.prepare('UPDATE events SET sent_at=?,error=NULL WHERE id=? AND sent_at IS NULL').run(now(),sentPath[1]);
    if (!result.changes) throw new InputError('消息不存在或已发送。',404);
    audit('管理员确认手工发送',sentPath[1]); return json(res,{ok:true});
  }
  if (path === '/api/admin/sync' && method === 'POST') return json(res,await vikaPull());
  if (path === '/api/admin/digest' && method === 'POST') {
    const list = publicListings().filter(l => !l._demo);
    const message = `北京直租日报｜${new Date().toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})}\n当前可看 ${list.length} 套\n` +
      list.slice(0,8).map(l => `${l.区域} · ${l.小区} · ${l.户型} · ¥${l['月租（数字）']}/月`).join('\n') +
      `\n完整看板：${base}\n看房请通过原帖私信，租金与状态以现场核验为准。`;
    tx(() => event('published',message)); return json(res,{message});
  }
  if (path === '/api/integrations/ingest' && method === 'POST') return json(res,await listingInput(await body(req)),201);
  if (path === '/api/integrations/vika/pull' && method === 'POST') return json(res,await vikaPull());
  if (path === '/api/integrations/sync' && method === 'POST') return json(res,await syncPush());
  if (path === '/api/integrations/match' && method === 'POST') return json(res,{newMatches:matchAll()});
  if (path === '/api/integrations/dispatch' && method === 'POST') {
    const b = await body(req); const type = choice(b.type,['review','published','match','report']);
    if (type === 'match') matchAll();
    const sync = await syncPush();
    return json(res,{...await dispatch(type),sync});
  }
  throw new InputError('接口不存在。',404);
}
const mime = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml'};
const store = cloud ? cloudStore(db) : null;
let queue = Promise.resolve(), lastRefresh = Date.now(), recoveryRequired = false;
if (store) {
  await store.init();
  await vikaPull();
  await store.commit();
}
async function cloudApi(req,res,url) {
  // Serialize readers and writers: never expose a mutation before Vika has
  // acknowledged the journal and business records.
  let status, responseHeaders, payload;
  const buffered = {writeHead(s,h) {status=s;responseHeaders=h;},end(b) {payload=b;}};
  try {
    if (recoveryRequired) { await store.recover(); recoveryRequired = false; }
    if (Date.now()-lastRefresh > 60000) {
      await store.refresh((rid,status) => tx(() => updateStatus(one(rid),status,'维格管理员')));
      lastRefresh = Date.now();
    }
    await api(req,buffered,url);
    await store.commit();
  } catch(e) {
    recoveryRequired = true;
    throw e;
  }
  res.writeHead(status,responseHeaders); res.end(payload);
}
const server = http.createServer(async (req,res) => {
  try {
    const url = new URL(req.url,base);
    if (url.pathname.startsWith('/api/')) {
      if (!store) return await api(req,res,url);
      const next = queue.then(() => cloudApi(req,res,url));
      queue = next.catch(() => {});
      return await next;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new InputError('请求方式不支持。',405);
    const requested = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/,'');
    const filename = resolve(root,'public',requested);
    if (!filename.startsWith(join(root,'public')+'/') || !existsSync(filename) || !statSync(filename).isFile()) throw new InputError('页面不存在。',404);
    res.writeHead(200,{...headers,'Content-Type':mime[extname(filename)] || 'application/octet-stream','Cache-Control':'no-cache'});
    res.end(req.method === 'HEAD' ? undefined : readFileSync(filename));
  } catch(e) {
    if (e.code === 'ERR_SQLITE_ERROR' && /UNIQUE/.test(e.message)) return json(res,{error:'来源链接已存在，请勿重复提交。'},409);
    json(res,{error:e instanceof InputError ? e.message : '服务暂不可用，请稍后重试。'},e instanceof InputError ? e.status : 500);
  }
});
server.listen(port,host,() => console.log(`北京租房看板：http://${host}:${server.address().port}\nLISTEN_PORT=${server.address().port}\n模式：${demo ? '本地演示（示例房源）':'正式（需人工录入真实房源）'}\n存储：${cloud ? '维格云（本机仅内存索引）':dataDir}`));
process.on('SIGTERM',() => server.close(() => {db.close();process.exit(0);}));
process.on('SIGINT',() => server.close(() => {db.close();process.exit(0);}));
