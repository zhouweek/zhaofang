import {schema} from '../lib/schema.mjs';
import {readFileSync,writeFileSync,chmodSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const root = fileURLToPath(new URL('../',import.meta.url));
const apiBase = 'https://vika.cn/fusion/v1';
if (!process.env.VIKA_TOKEN) {
  console.error('请先在私有.env配置VIKA_TOKEN。浏览器登录不等于已授权API访问。');
  process.exit(1);
}
let nextRequest = 0;
async function request(path,method = 'GET',body,attempt = 0) {
  const wait = Math.max(0,nextRequest-Date.now());
  nextRequest = Math.max(nextRequest,Date.now())+750;
  if (wait) await new Promise(resolve => setTimeout(resolve,wait));
  let response;
  try {
    response = await fetch(apiBase+path,{method,headers:{
      Authorization:`Bearer ${process.env.VIKA_TOKEN}`,'Content-Type':'application/json'
    },...(body ? {body:JSON.stringify(body)} : {}),signal:AbortSignal.timeout(method === 'POST' ? 120000 : 45000)});
  } catch {
    throw new Error(`维格云请求超时或连接中断：${method} ${path}。下次执行会先检查已有表，避免重复创建。`);
  }
  const j = await response.json();
  if ((response.status === 429 || j.code === 429) && attempt < 2) {
    await new Promise(resolve => setTimeout(resolve,1500));
    return request(path,method,body,attempt+1);
  }
  if (!response.ok || !j.success) {
    const diagnostic = JSON.stringify({path,method,httpStatus:response.status,response:j},null,2)
      .split(process.env.VIKA_TOKEN).join('[redacted]');
    mkdirSync(`${root}data`,{recursive:true,mode:0o700});
    writeFileSync(`${root}data/vika-api-error.json`,diagnostic,{mode:0o600});
    const message = String(j.message || '详见私有诊断记录').split(process.env.VIKA_TOKEN).join('[redacted]');
    throw new Error(`维格云API失败（${j.code || response.status}）${method} ${path}：${message}`);
  }
  return j.data;
}
function fieldsFor(table) {
  return schema[table].fields.map(field => {
    const f = {name:field.name,type:field.type,property:null};
    if (field.type === 'SingleText') f.property = {defaultValue:''};
    if (field.options) f.property = {options:field.options.map(name => ({name}))};
    if (field.type === 'Number') f.property = {precision:field.name === '面积' ? 1 : 2};
    if (field.type === 'DateTime') f.property = {dateFormat:'YYYY-MM-DD',timeFormat:'HH:mm',includeTime:true,autoFill:false};
    if (field.type === 'Checkbox') f.property = {icon:'white_check_mark'};
    return f;
  });
}
function saveEnv(key,value) {
  const filename = `${root}.env`;
  let source = readFileSync(filename,'utf8');
  const pattern = new RegExp(`^${key}=.*$`,'m');
  source = pattern.test(source) ? source.replace(pattern,`${key}=${value}`) : `${source.trimEnd()}\n${key}=${value}\n`;
  writeFileSync(filename,source,{mode:0o600});chmodSync(filename,0o600);
  process.env[key] = value;
}
try {
  const spaces = (await request('/spaces')).spaces;
  if (!Array.isArray(spaces)) throw new Error('空间站列表响应格式异常。');
  const found = spaces.filter(s => s.name === '北京直租信息看板');
  if (found.length !== 1) throw new Error('需要唯一的“北京直租信息看板”空间站；请先确认空间，不自动选择其他账号空间。');
  const space = found[0];
  if (!space.isAdmin) throw new Error('当前Token不是目标空间管理员，不能建表。');
  saveEnv('VIKA_SPACE_ID',space.id);
  const nodes = (await request(`/spaces/${space.id}/nodes`)).nodes;
  if (!Array.isArray(nodes)) throw new Error('文件节点列表响应格式异常。');
  const created = [];
  for (const kind of Object.keys(schema)) {
    const spec = schema[kind];
    console.log(`正在核对/创建：${spec.name}`);
    const key = `VIKA_${kind.toUpperCase()}_ID`;
    const existing = nodes.filter(n => n.name === spec.name && n.type === 'Datasheet');
    if (existing.length > 1) throw new Error(`${spec.name}存在重名表，请先人工选择；不继续新建。`);
    let tableId = process.env[key] || existing[0]?.id;
    if (!tableId) {
      const data = await request(`/spaces/${space.id}/datasheets`,'POST',{
        name:spec.name,description:'北京直租信息看板业务表。非公开；联系字段仅用于管理员对接。',fields:fieldsFor(kind)
      });
      if (!data.id) throw new Error(`${spec.name}未返回表ID。`);
      tableId = data.id;
      // Persist each successful table immediately, so a partial run is resumable.
      saveEnv(key,tableId);
      nodes.push({id:tableId,name:spec.name,type:'Datasheet'});
    }
    let remote = (await request(`/datasheets/${tableId}/fields`)).fields;
    if (!Array.isArray(remote)) throw new Error(`${spec.name}字段读取失败。`);
    if (kind === 'listings' && (process.argv.includes('--add-floor-fields') || process.argv.includes('--add-source-fields'))) {
      const allowed = [
        ...(process.argv.includes('--add-floor-fields') ? ['楼层','是否有电梯'] : []),
        ...(process.argv.includes('--add-source-fields') ? ['分享原文（管理员可见）','房源原文（管理员可见）'] : [])
      ];
      const incorrect = spec.fields.filter(f => {
        const r = remote.find(r => r.name === f.name);
        return r ? r.type !== f.type : !allowed.includes(f.name);
      });
      if (incorrect.length || remote.some(r => !spec.fields.some(f => f.name === r.name)))
        throw new Error('房源表原有字段不一致，停止添加新字段。');
      for (const f of fieldsFor(kind).filter(f => allowed.includes(f.name))) {
        if (remote.some(r => r.name === f.name)) continue;
        console.log(`正在增加选填字段：${f.name}`);
        await request(`/spaces/${space.id}/datasheets/${tableId}/fields`,'POST',f);
        remote = (await request(`/datasheets/${tableId}/fields`)).fields;
        if (!remote.some(r => r.name === f.name && r.type === f.type)) throw new Error('新字段创建未确认。');
      }
    }
    const mismatches = spec.fields.filter(f => !remote.some(r => r.name === f.name && r.type === f.type));
    const extras = remote.filter(r => !spec.fields.some(f => f.name === r.name));
    if (mismatches.length || extras.length) {
      writeFileSync(`${root}data/vika-fields-diagnostic.json`,JSON.stringify({table:spec.name,tableId,expected:spec.fields,actual:remote},null,2),{mode:0o600});
      throw new Error(`${spec.name}字段合同不一致：${mismatches.map(f => `${f.name}=${remote.find(r => r.name === f.name)?.type || '缺失'}`).join('、')}${extras.length ? `；额外字段：${extras.map(f => f.name).join('、')}` : ''}；不删除或改写已有字段。`);
    }
    for (const f of spec.fields.filter(f => f.options)) {
      const opts = remote.find(r => r.name === f.name).property?.options?.map(o => o.name) || [];
      if (f.options.length !== opts.length || f.options.some(o => !opts.includes(o)))
        throw new Error(`${spec.name}/${f.name}选项不一致，需人工核对。`);
    }
    saveEnv(key,tableId);
    created.push({name:spec.name,id:tableId,fields:remote.length,url:`https://vika.cn/workbench/${tableId}`});
    console.log(`${spec.name}：字段核验通过（${remote.length}列）。`);
  }
  const report = {space:{name:space.name,id:space.id},tables:created,verifiedAt:new Date().toISOString(),
    note:'业务表与字段已核验；Vika收集表与分享权限仍需通过官方UI创建与核对。'};
  writeFileSync(`${root}deliverables/维格云接入结果.json`,JSON.stringify(report,null,2));
  console.log('四张业务表已创建/复用并核验，表ID写入.env；Token未输出。请重启应用后执行同步。');
} catch(e) {console.error(e.message);process.exitCode = 1;}
