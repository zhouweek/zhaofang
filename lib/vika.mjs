import {schema} from './schema.mjs';
import {InputError} from './domain.mjs';
export function configured(table) {
  return Boolean(process.env.VIKA_TOKEN && process.env[`VIKA_${table.toUpperCase()}_ID`]);
}
let nextRequest = 0;
export async function request(table, method = 'GET', body, query = '', attempt = 0) {
  if (!configured(table)) throw new InputError(`未配置维格表 ${table} 的凭据与表ID。`, 503);
  const id = process.env[`VIKA_${table.toUpperCase()}_ID`];
  if (!/^dst[a-zA-Z0-9]+$/.test(id)) throw new InputError('维格表ID格式无效。');
  // The current free Vika space allows two requests per second.
  const wait = Math.max(0,nextRequest-Date.now());
  nextRequest = Math.max(nextRequest,Date.now())+650;
  if (wait) await new Promise(resolve => setTimeout(resolve,wait));
  const res = await fetch(`https://vika.cn/fusion/v1/datasheets/${id}/records${query}`, {
    method, headers:{Authorization:`Bearer ${process.env.VIKA_TOKEN}`,'Content-Type':'application/json'},
    ...(body ? {body:JSON.stringify(body)} : {}), signal:AbortSignal.timeout(20000)
  });
  const j = await res.json();
  if ((res.status === 429 || j.code === 429) && attempt < 2) {
    await new Promise(resolve => setTimeout(resolve,1200));
    return request(table,method,body,query,attempt+1);
  }
  if (!res.ok || !j.success) throw new InputError(`维格表请求失败（${j.code || res.status}），请核对字段类型、选项与权限。`, 502);
  return j.data;
}
export async function readAll(table) {
  const all = [];
  for (let p = 1; p <= 100; p++) {
    const data = await request(table,'GET',null,`?fieldKey=name&pageSize=100&pageNum=${p}`);
    if (!Array.isArray(data.records)) throw new InputError('维格表响应格式异常。',502);
    all.push(...data.records);
    if (all.length >= data.total || data.records.length < 100) return all;
  }
  throw new InputError('同步超过10000条，请缩小导入范围。',400);
}
export function fromVika(table, fields) {
  const out = {};
  for (const f of schema[table].fields) {
    const v = fields[f.name];
    if (f.type === 'DateTime') out[f.name] = v ? new Date(v).toISOString() : '';
    else if (f.type === 'URL') out[f.name] = typeof v === 'object' && v ? v.text || v.url || '' : v || '';
    else out[f.name] = v ?? (f.type === 'Checkbox' ? false : f.type === 'MultiSelect' ? [] : '');
  }
  return out;
}
function toVika(table, fields) {
  return Object.fromEntries(schema[table].fields.map(f => {
    const v = fields[f.name];
    return [f.name, f.type === 'DateTime' ? (v ? Date.parse(v) : null) : v === '' ? null : v];
  }));
}
export async function upsert(table, fields, remoteId) {
  const record = {fields:toVika(table,fields), ...(remoteId ? {recordId:remoteId} : {})};
  const data = await request(table,remoteId ? 'PATCH':'POST',{fieldKey:'name',records:[record]});
  if (!data.records?.[0]?.recordId) throw new InputError('维格表未返回记录ID。',502);
  return data.records[0].recordId;
}
export async function remove(table, businessId, remoteId) {
  // Reading first makes replay safe after a successful DELETE whose response
  // was lost. Also remove duplicate remote rows carrying this business ID.
  const rows = (await readAll(table)).filter(r =>
    r.recordId === remoteId || r.fields[schema[table].id] === businessId);
  for (const row of rows) {
    await request(table,'DELETE',undefined,`?recordIds%5B%5D=${encodeURIComponent(row.recordId)}`);
  }
}
