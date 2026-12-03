import {readFileSync,writeFileSync,existsSync,chmodSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const root = fileURLToPath(new URL('../',import.meta.url));
const filename = `${root}.env`;
let source = readFileSync(existsSync(filename) ? filename : `${root}.env.example`,'utf8');
for (const key of ['ADMIN_TOKEN','AUTOMATION_TOKEN','N8N_ENCRYPTION_KEY']) {
  const pattern = new RegExp(`^${key}=(.*)$`,'m');
  const match = source.match(pattern);
  if (match && match[1].trim()) continue;
  const entry = `${key}=${randomBytes(32).toString('hex')}`;
  source = match ? source.replace(pattern,entry) : `${source.trimEnd()}\n${entry}\n`;
}
writeFileSync(filename,source,{mode:0o600});
chmodSync(filename,0o600);
console.log('本地正式配置已准备，3项独立密钥保存在.env，未输出密钥。已有配置保持不变。');
