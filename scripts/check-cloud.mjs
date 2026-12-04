// Isolated acceptance check: never connects to the user's Vika tables.
import {mkdtempSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const temp = mkdtempSync(join(tmpdir(),'jingju-cloud-'));
const fixture = join(temp,'vika.json'), fault = join(temp,'fault'), preload = join(temp,'mock.mjs');
// Vika creates blank rows in new tables; production has three in its journal.
writeFileSync(fixture,JSON.stringify({dstsystem:[
  {recordId:'recblank1',fields:{}},
  {recordId:'recblank2',fields:{}},
  {recordId:'recblank3',fields:{}}
]}));
writeFileSync(preload,`
import {readFileSync,writeFileSync,existsSync,unlinkSync} from 'node:fs';
const original = globalThis.fetch;
globalThis.fetch = async (url,options={}) => {
  if (!String(url).startsWith('https://vika.cn/')) return original(url,options);
  const table = new URL(url).pathname.split('/')[4], method = options.method || 'GET';
  const failAfterDelete = existsSync(process.env.CLOUD_FAULT) && readFileSync(process.env.CLOUD_FAULT,'utf8') === 'after-delete';
  if (table !== 'dstsystem' && method !== 'GET' && existsSync(process.env.CLOUD_FAULT) && !failAfterDelete) throw new Error('Injected outage');
  const state = JSON.parse(readFileSync(process.env.CLOUD_FIXTURE,'utf8'));
  const rows = state[table] ||= [];
  let records = rows;
  if (method === 'DELETE') {
    const ids = new URL(url).searchParams.getAll('recordIds[]');
    if (!ids.length) throw new Error('Missing recordIds[]');
    state[table] = rows.filter(r => !ids.includes(r.recordId));
    records = [];
    writeFileSync(process.env.CLOUD_FIXTURE,JSON.stringify(state));
    if (failAfterDelete) {unlinkSync(process.env.CLOUD_FAULT);throw new Error('Lost DELETE acknowledgement');}
  } else if (method !== 'GET') {
    records = JSON.parse(options.body).records.map(r => {
      if (method === 'PATCH') {
        const old = rows.find(x => x.recordId === r.recordId);
        if (!old) throw new Error('Missing remote record');
        old.fields = r.fields; return old;
      }
      const next = {recordId:'rec'+Math.random().toString(16).slice(2),fields:r.fields};
      rows.push(next); return next;
    });
    writeFileSync(process.env.CLOUD_FIXTURE,JSON.stringify(state));
  }
  return new Response(JSON.stringify({success:true,data:{records,total:rows.length}}),{status:200});
};
`);
let child, base, log = '';
async function start() {
  child = spawn(process.execPath,['--import',preload,'server.mjs'],{
    cwd:new URL('../',import.meta.url),env:{
      ...process.env,DEMO_MODE:'false',DATA_BACKEND:'vika',HOST:'127.0.0.1',PORT:'0',
      PUBLIC_BASE_URL:'http://127.0.0.1',ADMIN_TOKEN:'cloud-test-admin-token-long',
      AUTOMATION_TOKEN:'cloud-test-automation-token',VIKA_TOKEN:'mock-only',
      ...Object.fromEntries(['listings','demands','reports','rights','system'].map(k => [`VIKA_${k.toUpperCase()}_ID`,`dst${k}`])),
      CLOUD_FIXTURE:fixture,CLOUD_FAULT:fault,WECOM_WEBHOOK_URL:'',WECOM_ADMIN_WEBHOOK_URL:'',AI_API_KEY:''
    },stdio:['ignore','pipe','pipe']
  });
  child.stdout.on('data',d => {log += d;});
  child.stderr.on('data',d => {log += d;});
  for (let i=0; i<1000; i++) {
    const match = log.match(/LISTEN_PORT=(\d+)/);
    if (match) {base=`http://127.0.0.1:${match[1]}`; return;}
    if (child.exitCode != null) throw new Error(log);
    await new Promise(r => setTimeout(r,30));
  }
  throw new Error('Server startup timed out: '+log);
}
async function stop() {
  child.kill('SIGTERM'); await once(child,'exit'); log = '';
}
async function call(path,method='GET',data,token,owner,status=200) {
  const res = await fetch(base+path,{method,headers:{
    'Content-Type':'application/json',...(token ? {Authorization:`Bearer ${token}`} : {}),
    ...(owner ? {'X-Owner-Token':owner} : {})
  },...(data ? {body:JSON.stringify(data)} : {})});
  const value = await res.json();
  assert.equal(res.status,status,JSON.stringify(value)); return value;
}
const admin = 'cloud-test-admin-token-long';
const shareText = '隔离验收社区单间转租 https://xhslink.cn/o/cloudAcceptance 把这段复制下来，打开【小红书】就能看到精彩笔记。';
const originalCopy = '海淀区，隔离验收社区，月租4200元，步梯5楼，可养宠。';
try {
  await start();
  const listing = await call('/api/listings','POST',{
    consent:true,url:'https://xhslink.cn/o/cloudAcceptance',shareText,copy:originalCopy,
    manual:true,type:'房东直租',fields:{区域:'海淀',小区:'隔离验收数据',户型:'一室一厅',月租:4200,是否可养宠:'可',楼层:'5层/共6层',是否有电梯:'无'}
  },null,null,201);
  const owner = listing.manageUrl.split('/').at(-1);
  assert.equal((await call('/api/listings')).listings.length,0);
  let dash = await call('/api/admin/dashboard','GET',null,admin);
  assert.equal(dash.listings[0].楼层,'5层/共6层');
  assert.equal(dash.listings[0].是否有电梯,'无');
  assert.equal(dash.listings[0]['分享原文（管理员可见）'],shareText);
  assert.equal(dash.listings[0]['房源原文（管理员可见）'],originalCopy);
  await call(`/api/admin/listings/${listing.id}`,'PATCH',{status:'未出租',version:dash.listings[0]._version,fields:{楼层:'12层',是否有电梯:'有'}},admin);
  const demand = await call('/api/demands','POST',{
    consent:true,regions:['海淀'],budget:4500,layout:'一室一厅',pets:'需要养宠',
    contact:'https://www.xiaohongshu.com/user/profile/cloudTenant'
  },null,null,201);
  const demandOwner = demand.manageUrl.split('/').at(-1);
  await call('/api/admin/rights','POST',{type:'租客月会员',nickname:'隔离验收',
    demandId:demand.id,gift:true,note:'隔离验收赠送',paymentConfirmed:true},admin,null,201);
  dash = await call('/api/admin/dashboard','GET',null,admin);
  assert.equal(dash.pairs.length,1);
  const event = dash.events.find(e => e.type === 'review');
  await call('/api/admin/events/'+event.id,'PATCH',{sent:true},admin);
  await stop(); await start();
  assert.equal((await call('/api/owner/'+listing.id,'GET',null,null,owner)).listing.房源状态,'未出租');
  assert.ok((await call('/api/demand/'+demand.id,'GET',null,null,demandOwner)).member);
  dash = await call('/api/admin/dashboard','GET',null,admin);
  assert.equal(dash.events.filter(e => e.type === 'match').length,1);
  assert.ok(dash.events.find(e => e.id === event.id).sent_at);
  assert.equal((await call('/api/listings')).listings.length,1);
  assert.equal(dash.listings[0].楼层,'12层');
  assert.equal(dash.listings[0].是否有电梯,'有');
  assert.equal(dash.listings[0]['分享原文（管理员可见）'],shareText);
  assert.equal(dash.listings[0]['房源原文（管理员可见）'],originalCopy);
  const visible = (await call('/api/listings')).listings[0];
  assert.equal(visible.来源链接,'https://xhslink.cn/o/cloudAcceptance');
  assert.equal(visible['分享原文（管理员可见）'],undefined);
  assert.equal(visible['房源原文（管理员可见）'],undefined);
  console.log('PASS share text and full copy survive restart and remain private');
  console.log('PASS optional floor/elevator submission, admin editing and cloud restart persistence');
  console.log('PASS restart: Vika records, owner credentials, membership, notifications and matching survive');
  const remote = JSON.parse(readFileSync(fixture,'utf8'));
  remote.dstlistings[0].fields.小区 = '维格云更正';
  writeFileSync(fixture,JSON.stringify(remote));
  await stop(); await start();
  assert.equal((await call('/api/listings')).listings[0].小区,'维格云更正');
  console.log('PASS Vika business fields override stale cache on restart');
  writeFileSync(fault,'fault');
  await call('/api/owner/'+listing.id,'PATCH',{status:'已出租'},null,owner,500);
  await stop();
  const {unlinkSync} = await import('node:fs'); unlinkSync(fault);
  await start();
  assert.equal((await call('/api/owner/'+listing.id,'GET',null,null,owner)).listing.房源状态,'已出租');
  assert.equal((await call('/api/listings')).listings.length,0);
  console.log('PASS interrupted writes recover from Vika journal without exposing a false success');
  const ownerUrl = '/api/owner/'+listing.id;
  await call(ownerUrl,'GET',null,null,'invalid-owner-token',403);
  let mine = (await call(ownerUrl,'GET',null,null,owner)).listing;
  assert.equal(mine['房源原文（管理员可见）'],originalCopy);
  assert.equal(mine.内部备注,undefined);
  await call(ownerUrl,'PATCH',{fields:{来源链接:'https://xhslink.cn/o/other'},version:mine._version,consent:true},null,owner,400);
  await call(ownerUrl,'PATCH',{fields:{小区:'电话13812345678'},version:mine._version,consent:true},null,owner,400);
  await call(ownerUrl,'PATCH',{fields:{'月租（数字）':4300},version:mine._version},null,owner,400);
  const updatedCopy = '房东补充正文：月租4300元，电梯12层。';
  await call(ownerUrl,'PATCH',{version:mine._version,consent:true,fields:{
    '月租（数字）':4300,楼层:'12层/共18层',是否有电梯:'有','房源原文（管理员可见）':updatedCopy
  }},null,owner);
  await call(ownerUrl,'PATCH',{version:mine._version,consent:true,fields:{小区:'过期覆盖'}},null,owner,409);
  mine = (await call(ownerUrl,'GET',null,null,owner)).listing;
  assert.equal(mine.房源状态,'待审核');
  assert.equal(mine['分享原文（管理员可见）'],shareText);
  assert.equal(mine['房源原文（管理员可见）'],updatedCopy);
  await call(ownerUrl,'PATCH',{status:'洽谈中',version:mine._version},null,owner,400);
  await stop();await start();
  mine = (await call(ownerUrl,'GET',null,null,owner)).listing;
  assert.equal(mine['月租（数字）'],4300);
  assert.equal(mine.楼层,'12层/共18层');
  assert.equal(mine.房源状态,'待审核');
  await call(`/api/admin/listings/${listing.id}`,'PATCH',{version:mine._version,status:'未出租'},admin);
  mine = (await call(ownerUrl,'GET',null,null,owner)).listing;
  assert.equal((await call('/api/listings')).listings.length,1);
  await call(ownerUrl,'PATCH',{version:mine._version,consent:true,fields:{'月租（数字）':4400}},null,owner);
  assert.equal((await call('/api/listings')).listings.length,0);
  mine = (await call(ownerUrl,'GET',null,null,owner)).listing;
  const recoveryUrl = `/api/admin/listings/${listing.id}/owner-link`;
  await call(recoveryUrl,'POST',{identityVerified:true,version:mine._version},null,null,401);
  await call(recoveryUrl,'POST',{version:mine._version},admin,null,400);
  const renewed = await call(recoveryUrl,'POST',{identityVerified:true,version:mine._version},admin);
  const newOwner = renewed.manageUrl.split('/').at(-1);
  assert.notEqual(newOwner,owner);
  await call(ownerUrl,'GET',null,null,owner,403);
  await stop();await start();
  await call(ownerUrl,'GET',null,null,owner,403);
  mine = (await call(ownerUrl,'GET',null,null,newOwner)).listing;
  assert.equal(mine['月租（数字）'],4400);
  await call(`/api/admin/listings/${listing.id}`,'PATCH',{version:mine._version,status:'虚假下架'},admin);
  mine = (await call(ownerUrl,'GET',null,null,newOwner)).listing;
  await call(ownerUrl,'PATCH',{version:mine._version,consent:true,fields:{小区:'绕过下架'}},null,newOwner,403);
  console.log('PASS owner editing: permission, privacy, stale versions, re-review and cloud restart');
  console.log('PASS verified admin recovery: renewed owner credentials persist and old links are rejected');
  const deleteUrl = `/api/admin/listings/${listing.id}`;
  await call('/api/admin/rights','POST',{type:'文案优化',nickname:'保留台账',listingId:listing.id,
    note:'已核对收款',paymentConfirmed:true},admin,null,201);
  await call('/api/reports','POST',{listingId:listing.id,type:'其他',description:'隔离删除验收',nickname:'测试',consent:true},null,null,201);
  const reSubmit = {consent:true,url:'https://xhslink.cn/o/cloudAcceptance',shareText,copy:originalCopy,
    manual:true,type:'房东直租',fields:{区域:'海淀',小区:'隔离验收数据',户型:'一室一厅',月租:4200}};
  await call('/api/listings','POST',reSubmit,null,null,409);
  await call(deleteUrl,'DELETE',{confirm:true,version:mine._version},null,newOwner,401);
  await call(deleteUrl,'DELETE',{version:mine._version},admin,null,400);
  await call(deleteUrl,'DELETE',{confirm:true,version:mine._version-1},admin,null,409);
  assert.equal((await call('/api/admin/dashboard','GET',null,admin)).listings.length,1);
  // Simulate a remote DELETE that succeeds, but whose acknowledgement is lost.
  writeFileSync(fault,'after-delete');
  await call(deleteUrl,'DELETE',{confirm:true,version:mine._version},admin,null,500);
  await stop();await start();
  dash = await call('/api/admin/dashboard','GET',null,admin);
  assert.equal(dash.listings.length,0);
  assert.equal(dash.reports.length,0);
  assert.equal(dash.pairs.length,0);
  assert.ok(dash.rights.some(x => x.用户昵称 === '保留台账' && x.绑定房源 === '' && x.支付备注 === '已核对收款'));
  assert.equal(dash.events.some(x => x.message.includes(listing.id) || x.message.includes('cloudAcceptance')),false);
  await call(ownerUrl,'GET',null,null,newOwner,404);
  await call(deleteUrl,'DELETE',{confirm:true,version:mine._version},admin,null,404);
  const deletedState = JSON.parse(readFileSync(fixture,'utf8'));
  assert.equal(deletedState.dstlistings.length,0);
  assert.equal(deletedState.dstreports.length,0);
  for (const row of deletedState.dstsystem) {
    if (row.fields.内容 === undefined) {assert.deepEqual(row.fields,{});continue;}
    assert.equal(row.fields.内容.includes('cloudAcceptance'),false,'private originals remain in journal');
    assert.equal(row.fields.内容.includes(updatedCopy),false,'private copy remains in journal');
  }
  const replacement = await call('/api/listings','POST',reSubmit,null,null,201);
  assert.notEqual(replacement.id,listing.id);
  assert.notEqual(replacement.manageUrl,renewed.manageUrl);
  await stop();await start();
  dash = await call('/api/admin/dashboard','GET',null,admin);
  assert.equal(dash.listings.length,1);
  assert.equal(dash.listings[0].房源ID,replacement.id);
  assert.equal(dash.listings[0].房源状态,'待审核');
  const finalState = JSON.parse(readFileSync(fixture,'utf8'));
  assert.equal(finalState.dstsystem.filter(r => r.recordId.startsWith('recblank')).length,3);
  console.log('PASS three blank Vika journal rows: submissions, downlisting, deletion and recovery succeed without removing blank rows');
  console.log('PASS permanent delete: authorization, confirmation, stale versions, cascade, retained payments');
  console.log('PASS lost DELETE response recovery, original cleanup in both cloud journals and same-link resubmission');
  const complete = await call('/api/listings','POST',{...reSubmit,url:'https://xhslink.cn/o/batchComplete',
    shareText:'批量审核完整房源 https://xhslink.cn/o/batchComplete'},null,null,201);
  const incomplete = await call('/api/listings','POST',{consent:true,manual:true,
    url:'https://xhslink.cn/o/batchIncomplete',fields:{}},null,null,201);
  const changed = await call('/api/listings','POST',{...reSubmit,url:'https://xhslink.cn/o/batchChanged',
    shareText:'批量审核过期版本 https://xhslink.cn/o/batchChanged'},null,null,201);
  dash = await call('/api/admin/dashboard','GET',null,admin);
  const snapshots = dash.listings.filter(l => l.房源状态 === '待审核').map(l => ({id:l.房源ID,version:l._version}));
  const publishedBefore = dash.events.filter(e => e.type === 'published').length;
  const changedBefore = dash.listings.find(l => l.房源ID === changed.id);
  await call('/api/admin/listings/'+changed.id,'PATCH',{version:changedBefore._version,fields:{'月租（数字）':4800}},admin);
  await call('/api/admin/listings/approve-all','POST',{confirm:true,listings:snapshots},null,null,401);
  await call('/api/admin/listings/approve-all','POST',{listings:snapshots},admin,null,400);
  await call('/api/admin/listings/approve-all','POST',{confirm:true,listings:[snapshots[0],snapshots[0]]},admin,null,400);
  const batch = await call('/api/admin/listings/approve-all','POST',{confirm:true,listings:snapshots},admin);
  assert.deepEqual(new Set(batch.approved.map(l=>l.id)),new Set([replacement.id,complete.id,incomplete.id]));
  assert.equal(batch.skipped.length,1);
  assert.equal(batch.skipped.find(l=>l.id===changed.id).reason.includes('已更新'),true);
  const repeated = await call('/api/admin/listings/approve-all','POST',{confirm:true,listings:snapshots},admin);
  assert.equal(repeated.approved.length,0);
  dash = await call('/api/admin/dashboard','GET',null,admin);
  assert.equal(dash.listings.find(l=>l.房源ID===incomplete.id).房源状态,'未出租');
  assert.equal(dash.listings.find(l=>l.房源ID===changed.id).房源状态,'待审核');
  assert.equal(dash.events.filter(e=>e.type==='published').length,publishedBefore+3);
  const pinUrl = '/api/admin/listings/'+complete.id+'/pin';
  const current = dash.listings.find(l=>l.房源ID===complete.id);
  await call(pinUrl,'PATCH',{pinned:true,version:current._version},null,null,401);
  await call(pinUrl,'PATCH',{pinned:'true',version:current._version},admin,null,400);
  await call(pinUrl,'PATCH',{pinned:true,version:current._version-1},admin,null,409);
  const pendingPin = dash.listings.find(l=>l.房源ID===changed.id);
  await call('/api/admin/listings/'+changed.id+'/pin','PATCH',{pinned:true,version:pendingPin._version},admin,null,400);
  await call(pinUrl,'PATCH',{pinned:true,version:current._version},admin);
  let board = (await call('/api/listings')).listings;
  assert.equal(board[0].房源ID,complete.id);
  assert.equal(board[0]._pinned,true);
  assert.equal(board[0]._paidPinned,false);
  await call('/api/admin/rights','POST',{type:'置顶7天',nickname:'限时置顶验收',listingId:replacement.id,
    note:'隔离验收赠送',gift:true,paymentConfirmed:true},admin,null,201);
  board = (await call('/api/listings')).listings;
  assert.equal(board.find(l=>l.房源ID===replacement.id)._paidPinned,true);
  await stop();await start();
  dash = await call('/api/admin/dashboard','GET',null,admin);
  const pinned = dash.listings.find(l=>l.房源ID===complete.id);
  assert.equal(pinned.是否优选置顶,true);
  assert.equal(pinned.置顶有效期,'');
  assert.equal(dash.listings.find(l=>l.房源ID===incomplete.id).房源状态,'未出租');
  await call(pinUrl,'PATCH',{pinned:false,version:pinned._version},admin);
  board = (await call('/api/listings')).listings;
  assert.equal(board[0].房源ID,replacement.id);
  assert.equal(board.find(l=>l.房源ID===complete.id)._pinned,false);
  assert.equal(board.find(l=>l.房源ID===complete.id)._paidPinned,false);
  let row = (await call('/api/admin/dashboard','GET',null,admin)).listings.find(l=>l.房源ID===complete.id);
  await call(pinUrl,'PATCH',{pinned:true,version:row._version},admin);
  row = (await call('/api/admin/dashboard','GET',null,admin)).listings.find(l=>l.房源ID===complete.id);
  await call('/api/admin/listings/'+complete.id,'PATCH',{status:'已出租',version:row._version},admin);
  assert.equal((await call('/api/listings')).listings.some(l=>l.房源ID===complete.id),false);
  row = (await call('/api/admin/dashboard','GET',null,admin)).listings.find(l=>l.房源ID===complete.id);
  await call(pinUrl,'PATCH',{pinned:false,version:row._version},admin);
  await stop();await start();
  row = (await call('/api/admin/dashboard','GET',null,admin)).listings.find(l=>l.房源ID===complete.id);
  assert.equal(row.是否优选置顶,false);
  assert.equal(row.房源状态,'已出租');
  const emptyFields = {区域:'',小区:'',户型:'','月租（数字）':''};
  row = (await call('/api/admin/dashboard','GET',null,admin)).listings.find(l=>l.房源ID===changed.id);
  await call('/api/admin/listings/'+changed.id,'PATCH',{status:'未出租',version:row._version,fields:emptyFields},admin);
  row = (await call('/api/admin/dashboard','GET',null,admin)).listings.find(l=>l.房源ID===changed.id);
  for (const key of Object.keys(emptyFields)) assert.equal(row[key],'');
  await call('/api/admin/listings/'+changed.id,'PATCH',{status:'未出租',version:row._version,fields:{小区:'后续补充'}},admin);
  row = (await call('/api/admin/dashboard','GET',null,admin)).listings.find(l=>l.房源ID===changed.id);
  await call('/api/admin/listings/'+changed.id,'PATCH',{status:'未出租',version:row._version,fields:emptyFields},admin);
  await stop();await start();
  const emptyPublic = (await call('/api/listings')).listings.find(l=>l.房源ID===changed.id);
  assert.ok(emptyPublic);
  for (const key of Object.keys(emptyFields)) assert.equal(emptyPublic[key],'');
  const {pinInfo} = await import('../public/pinning.js');
  assert.equal(pinInfo({是否优选置顶:true,置顶有效期:'2000-01-01'}).active,false);
  assert.equal(pinInfo({是否优选置顶:true,置顶有效期:'invalid-date'}).active,false);
  console.log('PASS empty region/community/layout/rent: single approval, batch approval, clearing published fields and cloud restart');
  console.log('PASS batch approval: auth, confirmation, stale snapshots, retries and cloud restart');
  console.log('PASS admin pins: auth, stale versions, sorting, paid expiry, cancel, rented visibility and cloud restart');
  console.log('Cloud acceptance passed; isolated fixture: '+temp);
} finally {
  if (child && child.exitCode == null) await stop();
}
