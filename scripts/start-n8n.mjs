import {existsSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root = fileURLToPath(new URL('../',import.meta.url));
const binary = `${root}data/n8n-runtime/node_modules/n8n/bin/n8n`;
if (!existsSync(binary)) {
  console.error('请先安装：npm install --prefix data/n8n-runtime --no-audit --no-fund n8n@2.0.0');
  process.exit(1);
}
if (!process.env.N8N_ENCRYPTION_KEY) {
  console.error('缺少N8N_ENCRYPTION_KEY，请先运行 npm run setup。');
  process.exit(1);
}
const child = spawn(process.execPath,[binary,'start'],{stdio:'inherit',env:{
  ...process.env,N8N_USER_FOLDER:`${root}data/n8n`,N8N_LISTEN_ADDRESS:'127.0.0.1',
  N8N_HOST:'localhost',N8N_PORT:'5678',N8N_PROTOCOL:'http',N8N_SECURE_COOKIE:'false',
  GENERIC_TIMEZONE:'Asia/Shanghai',N8N_DIAGNOSTICS_ENABLED:'false',
  N8N_PERSONALIZATION_ENABLED:'false',N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS:'true',
  N8N_RUNNERS_BROKER_LISTEN_ADDRESS:'127.0.0.1'
}});
for (const signal of ['SIGTERM','SIGINT']) process.on(signal,() => child.kill(signal));
child.on('exit',code => process.exit(code ?? 1));
