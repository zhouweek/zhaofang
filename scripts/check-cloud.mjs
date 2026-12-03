// Isolated acceptance check: never connects to the user's Vika tables.
import {mkdtempSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const temp = mkdtempSync(join(tmpdir(),'jingju-cloud-'));
const fixture = join(temp,'vika.json'), fault = join(temp,'fault'), preload = join(temp,'mock.mjs');
writeFileSync(fixture,'{}');
writeFileSync(preload,`
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
const original = globalThis.fetch;
globalThis.fetch = async (url,options={}) => {
  if (!String(url).startsWith('https://vika.cn/')) return original(url,options);
  const table = new URL(url).pathname.split('/')[4], method = options.method || 'GET';
  if (table !== 'dstsystem' && method !== 'GET' && existsSync(process.env.CLOUD_FAULT)) throw new Error('Injected outage');
  const state = JSON.parse(readFileSync(process.env.CLOUD_FIXTURE,'utf8'));
  const rows = state[table] ||= [];
  let records = rows;
  if (method !== 'GET') {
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
  console.log('Cloud acceptance passed; isolated fixture: '+temp);
} finally {
  if (child && child.exitCode == null) await stop();
}
