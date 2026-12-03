import {readFileSync,writeFileSync,chmodSync} from 'node:fs';
const base = new URL(process.argv[2]);
if (base.protocol !== 'https:' || base.pathname !== '/' || base.username || base.password)
  throw new Error('请提供不含凭据的HTTPS站点根地址。');
const value = base.origin;
const filename = new URL('../.env',import.meta.url);
let text = readFileSync(filename,'utf8');
for (const key of ['PUBLIC_BASE_URL','N8N_APP_BASE_URL']) {
  const pattern = new RegExp(`^${key}=.*$`,'m');
  text = pattern.test(text) ? text.replace(pattern,`${key}=${value}`) : `${text.trimEnd()}\n${key}=${value}\n`;
}
writeFileSync(filename,text,{mode:0o600}); chmodSync(filename,0o600);
console.log(`本地运行配置与n8n目标已设置：${value}；未输出凭据。`);
