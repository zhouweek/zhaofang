import {readFileSync,writeFileSync,chmodSync} from 'node:fs';
if (!process.env.VIKA_TOKEN || !process.env.VIKA_SPACE_ID) throw new Error('缺少维格云配置。');
async function request(path,method='GET',body) {
  const res = await fetch(`https://vika.cn/fusion/v1${path}`,{
    method,headers:{Authorization:`Bearer ${process.env.VIKA_TOKEN}`,'Content-Type':'application/json'},
    ...(body ? {body:JSON.stringify(body)} : {}),signal:AbortSignal.timeout(120000)
  });
  const j = await res.json();
  if (!res.ok || !j.success) throw new Error(`系统表操作失败：${j.code || res.status}`);
  return j.data;
}
const name = '系统状态（勿公开）';
const nodes = (await request(`/spaces/${process.env.VIKA_SPACE_ID}/nodes`)).nodes;
const found = nodes.filter(n => n.name === name && n.type === 'Datasheet');
if (found.length > 1) throw new Error('系统表重名，停止创建。');
let tableId = process.env.VIKA_SYSTEM_ID || found[0]?.id;
if (!tableId) tableId = (await request(`/spaces/${process.env.VIKA_SPACE_ID}/datasheets`,'POST',{
  name,description:'私有系统状态：专属链接哈希、通知队列、匹配去重、写入恢复。禁止公开分享。',
  fields:[{name:'键',type:'SingleText',property:{defaultValue:''}},{name:'内容',type:'Text',property:null}]
})).id;
if (!tableId) throw new Error('未返回系统表ID。');
const filename = new URL('../.env',import.meta.url);
let env = readFileSync(filename,'utf8');
env = /^VIKA_SYSTEM_ID=.*$/m.test(env) ? env.replace(/^VIKA_SYSTEM_ID=.*$/m,`VIKA_SYSTEM_ID=${tableId}`) : `${env.trimEnd()}\nVIKA_SYSTEM_ID=${tableId}\n`;
writeFileSync(filename,env,{mode:0o600}); chmodSync(filename,0o600);
const fields = (await request(`/datasheets/${tableId}/fields`)).fields;
if (fields.length !== 2 || !fields.some(f => f.name === '键' && f.type === 'SingleText') || !fields.some(f => f.name === '内容' && f.type === 'Text'))
  throw new Error('系统表字段不一致。');
console.log('私有系统状态表已创建/复用并核验；配置已写入.env，未输出凭据。');
