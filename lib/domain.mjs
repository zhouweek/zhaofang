import {aiFields, aiPrompt, regions, elevatorStatuses} from './schema.mjs';
import {extractRules} from './rules.mjs';
import {readShare, shareHosts} from '../public/share.js';
export class InputError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
export function text(v, max = 200) {
  if (typeof v !== 'string') return '';
  return v.trim().slice(0, max);
}
export function clean(v, max = 200) {
  const s = text(v, max);
  if (/(?:\+?86[\s-]*)?1[3-9](?:[\s-]*\d){9}|(?:微信|wechat|wx|电话|手机号)\s*[:：号]?\s*[a-zA-Z0-9_-]{5,}/i.test(s))
    throw new InputError('请移除手机号、微信号；联系仅填写原平台私信链接。');
  return s;
}
export function originalText(value, label = '原文') {
  if (value == null || value === '') return '';
  if (typeof value !== 'string') throw new InputError(`${label}应为文本。`);
  if (value.length > 10000) throw new InputError(`${label}不能超过10000个字符。`,413);
  return clean(value,10000);
}
export function parseShare(value) {
  const raw = originalText(value,'分享内容');
  try {return readShare(raw);} catch(e) {throw new InputError(e.message);}
}
export function sourceLink(v, optional = false) {
  const s = text(v, 1500);
  if (!s && optional) return '';
  let u; try { u = new URL(s); } catch { throw new InputError('请填写完整的小红书 HTTPS 原帖或主页链接。'); }
  if (u.protocol !== 'https:' || u.username || u.password ||
      !shareHosts.includes(u.hostname))
    throw new InputError('仅接受小红书、xhslink.com 或 xhslink.cn 的 HTTPS 链接。');
  if (u.pathname === '/') throw new InputError('请填写具体原帖或主页链接。');
  u.hash = '';
  return u.toString();
}
export function canonical(v) {
  const u = new URL(sourceLink(v));
  const id = u.pathname.match(/\/(?:explore|discovery\/item)\/([a-zA-Z0-9]+)/)?.[1];
  return id ? `xhs:${id}` : `${u.hostname.replace(/^www\./,'')}${u.pathname.replace(/\/$/,'')}`;
}
export function date(v) {
  if (!v) return '';
  const s = text(v);
  if (!/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(s) || !Number.isFinite(Date.parse(s))) throw new InputError('日期格式应为 YYYY-MM-DD。');
  const d = new Date(s);
  if (s.slice(0,10) !== d.toISOString().slice(0,10)) throw new InputError('日期不存在。');
  return s;
}
export function number(v, max = 100000) {
  if (v === '' || v == null) return '';
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > max) throw new InputError(`数字必须大于0且不超过${max}。`);
  return n;
}
export function choice(v, values, fallback) {
  if ((v === '' || v == null) && fallback !== undefined) return fallback;
  if (!values.includes(v)) throw new InputError(`选项应为：${values.join('、')}`);
  return v;
}
export function normalizeExtraction(data = {}) {
  const o = Object.fromEntries(aiFields.map(k => [k, '']));
  for (const k of aiFields) {
    if (['月租','面积'].includes(k)) {
      const v = data[k]; o[k] = typeof v === 'number' && v > 0 && v <= (k === '面积' ? 2000 : 100000) ? v : '';
    } else o[k] = clean(Array.isArray(data[k]) ? data[k].join('、') : data[k], 500);
  }
  o.区域 = regions.includes(o.区域.replace(/区$/,'')) ? o.区域.replace(/区$/,'') : '';
  o.楼层 = clean(typeof data.楼层 === 'number' ? String(data.楼层) : data.楼层,50);
  o.是否有电梯 = choice(data.是否有电梯,elevatorStatuses,'');
  o.是否可养宠 = ['可','不可'].includes(o.是否可养宠) ? o.是否可养宠 : '未知';
  try { o.最早入住时间 = date(o.最早入住时间); } catch { o.最早入住时间 = ''; }
  return o;
}
export function fallbackParse(raw) {
  return normalizeExtraction(extractRules(raw));
}
export async function extract(raw) {
  raw = clean(raw, 10000);
  if (!raw) throw new InputError('请粘贴租房文案。');
  if (!process.env.AI_API_KEY) return {fields:fallbackParse(raw), mode:'免费规则提取 · 请核对后提交'};
  const base = process.env.AI_BASE_URL || 'https://api.openai.com/v1';
  const response = await fetch(`${base.replace(/\/$/,'')}/chat/completions`, {
    method:'POST', signal:AbortSignal.timeout(25000),
    headers:{'Content-Type':'application/json', Authorization:`Bearer ${process.env.AI_API_KEY}`},
    body:JSON.stringify({model:process.env.AI_MODEL || 'gpt-4o-mini', temperature:0,
      response_format:{type:'json_object'}, messages:[{role:'system',content:aiPrompt},{role:'user',content:raw}]})
  });
  if (!response.ok) throw new InputError('AI服务暂不可用，请稍后重试或手动填写字段。', 502);
  try {
    const res = await response.json();
    return {fields:normalizeExtraction(JSON.parse(res.choices[0].message.content)), mode:'AI提取·待人工核对'};
  } catch { throw new InputError('AI返回格式异常，请手动填写字段。', 502); }
}
function layout(s) { return String(s).replace(/[一二两三四五]/g, x => ({一:1,二:2,两:2,三:3,四:4,五:5}[x])).replace(/居室?/g,'室'); }
export function matches(l, d) {
  if (l.房源状态 !== '未出租' || d.需求状态 !== '待匹配') return false;
  if (!d['意向区域（多选）'].includes(l.区域) || !l['月租（数字）'] || d['预算上限（数字）'] < l['月租（数字）']) return false;
  const shared = /合租|主卧|次卧|单间/.test(l.户型);
  if (shared && !d.是否接受合租) return false;
  if (d.期望户型 && d.期望户型 !== '不限' && layout(d.期望户型) !== layout(l.户型)) return false;
  if (d.宠物要求 === '需要养宠' && l.是否可养宠 !== '可') return false;
  if (d.意向地铁 && !l.地铁.includes(d.意向地铁)) return false;
  if (d.期望入住时间 && l.最早入住时间 && Date.parse(l.最早入住时间) > Date.parse(d.期望入住时间)) return false;
  return true;
}
