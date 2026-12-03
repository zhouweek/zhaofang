import {readFileSync,writeFileSync,mkdirSync,chmodSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const root = fileURLToPath(new URL('../',import.meta.url));
const required = ['ADMIN_TOKEN','AUTOMATION_TOKEN','VIKA_TOKEN','VIKA_LISTINGS_ID',
  'VIKA_DEMANDS_ID','VIKA_REPORTS_ID','VIKA_RIGHTS_ID','VIKA_SYSTEM_ID'];
const missing = required.filter(k => !process.env[k]);
if (missing.length) throw new Error(`缺少本地配置项：${missing.join('、')}`);
const common = {
  NODE_VERSION:'22.22.1',SKIP_INSTALL_DEPS:'true',HOST:'0.0.0.0',PORT:'10000',
  DATA_BACKEND:'vika',DEMO_MODE:'false'
};
const optional = ['AI_BASE_URL','AI_API_KEY','AI_MODEL','WECOM_WEBHOOK_URL','WECOM_ADMIN_WEBHOOK_URL'];
const entries = {...common};
for (const key of [...required,...optional]) if (process.env[key]) entries[key] = process.env[key];
for (const value of Object.values(entries)) if (/[\r\n]/.test(value)) throw new Error('环境变量值包含换行，请先核对配置。');
mkdirSync(`${root}data`,{recursive:true,mode:0o700});
const filename = `${root}data/render-env.txt`;
writeFileSync(filename,Object.entries(entries).map(([key,value]) => `${key}=${value}`).join('\n')+'\n',{mode:0o600});
chmodSync(filename,0o600);
console.log(`Render环境变量包已在私有data目录准备好（${Object.keys(entries).length}项），未上传、未输出密钥。`);
