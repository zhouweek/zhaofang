import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {sourceLink,clean,choice,fallbackParse} from '../lib/domain.mjs';
import {types} from '../lib/schema.mjs';
const root = fileURLToPath(new URL('../',import.meta.url));
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const filename = args.find(a => !a.startsWith('--'));
if (!filename) {
  console.log('用法：npm run seeds:import -- <真实房源JSON文件> [--dry-run]');
  process.exit(0);
}
try {
  const input = readFileSync(resolve(filename),'utf8');
  if (Buffer.byteLength(input) > 1500000) throw new Error('文件超过1.5MB，请分批导入。');
  const rows = JSON.parse(input);
  if (!Array.isArray(rows) || !rows.length || rows.length > 100)
    throw new Error('文件必须为包含1～100条真实房源的JSON数组。');
  const normalized = rows.map((row,index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`第${index+1}条不是房源对象。`);
    if (typeof row.copy !== 'string' || row.copy.length > 10000) throw new Error(`第${index+1}条文案格式或长度无效。`);
    const copy = clean(row.copy,10000);
    if (!copy) throw new Error(`第${index+1}条缺少租房文案。`);
    return {url:sourceLink(row.url),copy,type:choice(row.type,types,'房东直租'),
      contact:sourceLink(row.contact || row.url)};
  });
  if (dryRun) {
    for (const [index,row] of normalized.entries()) {
      const f = fallbackParse(row.copy);
      const missing = ['区域','小区','户型','月租'].filter(k => !f[k]);
      console.log(`第${index+1}条：格式合格${missing.length ? `；保守预填缺少${missing.join('、')}，需人工补齐`:'；关键字段可预填'}。`);
    }
    console.log(`共${normalized.length}条格式检查通过。未发送文案到AI，未写入本地或云端数据库。`);
    process.exit(0);
  }
  if (!process.env.AUTOMATION_TOKEN) throw new Error('请先配置本地AUTOMATION_TOKEN。');
  const base = (process.env.PUBLIC_BASE_URL || 'http://localhost:3210').replace(/\/$/,'');
  const details = [];
  for (const [index,row] of normalized.entries()) {
    try {
      const response = await fetch(`${base}/api/integrations/ingest`,{
        method:'POST',headers:{Authorization:`Bearer ${process.env.AUTOMATION_TOKEN}`,'Content-Type':'application/json'},
        body:JSON.stringify(row),signal:AbortSignal.timeout(60000)
      });
      const result = await response.json();
      if (response.status === 409) {
        details.push({index:index+1,url:row.url,status:'重复跳过'});
        console.log(`第${index+1}条：来源重复，跳过。`);
      } else {
        if (!response.ok) throw new Error(result.error || '提交失败');
        details.push({index:index+1,url:row.url,status:'待审核',id:result.id,manageUrl:result.manageUrl});
        console.log(`第${index+1}条：已入库待审核，编号${result.id}。`);
      }
    } catch(e) {
      details.push({index:index+1,url:row.url,status:'失败/待重试',error:e.name === 'TimeoutError' ? '请求超时；重跑会按来源链接去重。' : e.message});
      console.log(`第${index+1}条：未确认成功，详情记录在私有导入结果中。`);
    }
    if (index < normalized.length-1) await pause(2100);
  }
  mkdirSync(`${root}data`,{recursive:true,mode:0o700});
  writeFileSync(`${root}data/seed-import-result.json`,JSON.stringify({importedAt:new Date().toISOString(),details},null,2),{mode:0o600});
  const summary = {
    processed:details.length,added:details.filter(r => r.status === '待审核').length,
    duplicates:details.filter(r => r.status === '重复跳过').length,
    failed:details.filter(r => r.status === '失败/待重试').length,
    note:'新房源全部待审核；私人管理链接仅保存在data/seed-import-result.json。维格云同步由每分钟工作流处理。'
  };
  writeFileSync(`${root}deliverables/种子房源批量录入结果.json`,JSON.stringify(summary,null,2));
  console.log(JSON.stringify(summary));
  if (summary.failed) process.exitCode = 1;
} catch(e) {console.error(e.message);process.exitCode = 1;}
