import {readFileSync,writeFileSync,mkdirSync,existsSync,chmodSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
const root = fileURLToPath(new URL('../',import.meta.url));
const folder = `${root}data/n8n-import`;
const marker = `${folder}/imported.json`;
const appBase = (process.env.N8N_APP_BASE_URL || 'http://127.0.0.1:3210').replace(/\/$/,'');
const target = new URL(appBase);
if (target.protocol !== 'https:' && !['localhost','127.0.0.1'].includes(target.hostname))
  throw new Error('n8n公网目标必须使用HTTPS。');
if (!process.env.AUTOMATION_TOKEN || !process.env.N8N_ENCRYPTION_KEY) throw new Error('缺少本地自动化或n8n加密密钥。');
if (existsSync(marker) && !process.argv.includes('--refresh')) {
  console.log('工作流已经导入，跳过重复导入，保留后续在n8n界面作出的修改。');
  process.exit(0);
}
mkdirSync(folder,{recursive:true,mode:0o700});
const credentialId = createHash('sha256').update('jingju-header-auth').digest('hex').slice(0,16);
const credential = [{id:credentialId,name:'京居本地自动化授权',type:'httpHeaderAuth',
  data:{name:'Authorization',value:`Bearer ${process.env.AUTOMATION_TOKEN}`}}];
const credentialFile = `${folder}/credentials.json`;
writeFileSync(credentialFile,JSON.stringify(credential),{mode:0o600});chmodSync(credentialFile,0o600);
const workflows = [];
for (let index = 1; index <= 4; index++) {
  const prefix = String(index).padStart(2,'0');
  const w = JSON.parse(readFileSync(`${root}deliverables/n8n/${prefix}-workflow.json`,'utf8'));
  w.id = createHash('sha256').update(`jingju-workflow-${prefix}`).digest('hex').slice(0,16);
  w.versionId = randomUUID();
  w.active = false;
  for (const node of w.nodes.filter(n => n.type === 'n8n-nodes-base.httpRequest')) {
    node.parameters.url = node.parameters.url.replace('http://app:3210',appBase);
    node.credentials = {httpHeaderAuth:{id:credentialId,name:'京居本地自动化授权'}};
  }
  workflows.push(w);
}
writeFileSync(`${folder}/workflows.json`,JSON.stringify(workflows,null,2),{mode:0o600});
const env = {...process.env,N8N_USER_FOLDER:`${root}data/n8n`,N8N_DIAGNOSTICS_ENABLED:'false',N8N_RUNNERS_ENABLED:'false'};
const binary = `${root}data/n8n-runtime/node_modules/n8n/bin/n8n`;
for (const [command,input] of [['import:credentials',credentialFile],['import:workflow',`${folder}/workflows.json`]]) {
  const result = spawnSync(process.execPath,[binary,command,`--input=${input}`],{env,encoding:'utf8'});
  const log = (result.stdout || '')+(result.stderr || '');
  writeFileSync(`${folder}/${command.replace(':','-')}.log`,log,{mode:0o600});
  // Some n8n CLI commands log failures with an exit code of zero: require positive evidence.
  const count = command === 'import:credentials' ? 1 : 4;
  if (result.status !== 0 || !new RegExp(`Successfully imported ${count} `).test(log)) {
    console.error(`${command}未确认成功，请查看私有data/n8n-import中的日志。`);
    process.exit(1);
  }
  console.log(`${command}：导入${count}项成功。`);
}
const record = {importedAt:new Date().toISOString(),credentialId,
  workflows:workflows.map(w => ({id:w.id,name:w.name,active:false})),
  appBase,note:'实际凭据已绑定并由n8n加密保存；工作流默认未启用，外部服务配置后再启用。'};
writeFileSync(marker,JSON.stringify(record,null,2),{mode:0o600});
writeFileSync(`${root}deliverables/n8n本地导入结果.json`,JSON.stringify(record,null,2));
// Remove plaintext credential from the import file after n8n encrypts it.
writeFileSync(credentialFile,'[]\n',{mode:0o600});
console.log('4个工作流均已导入并绑定本地凭据，保持停用。首次进入n8n界面需由你设置管理员账户。');
