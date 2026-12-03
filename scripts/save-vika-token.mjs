import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,chmodSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const root = fileURLToPath(new URL('../',import.meta.url));
try {
  const token = execFileSync('pbpaste',[],{encoding:'utf8',maxBuffer:4096}).trim();
  if (!/^[A-Za-z0-9_-]{20,200}$/.test(token)) throw new Error('剪贴板不是有效格式的API令牌，请在维格云开发者配置中复制令牌。');
  const response = await fetch('https://vika.cn/fusion/v1/spaces',{
    headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(30000)
  });
  const j = await response.json();
  if (!response.ok || !j.success || !Array.isArray(j.data?.spaces))
    throw new Error('API令牌校验失败；尚未保存，请核对复制内容与API权限。');
  const spaces = j.data.spaces.filter(s => s.name === '北京直租信息看板' && s.isAdmin);
  if (spaces.length !== 1) throw new Error('令牌未对应唯一的“北京直租信息看板”管理员空间；尚未保存。');
  const filename = `${root}.env`;
  let source = readFileSync(filename,'utf8');
  for (const [key,value] of [['VIKA_TOKEN',token],['VIKA_SPACE_ID',spaces[0].id]]) {
    const pattern = new RegExp(`^${key}=.*$`,'m');
    source = pattern.test(source) ? source.replace(pattern,`${key}=${value}`) : `${source.trimEnd()}\n${key}=${value}\n`;
  }
  writeFileSync(filename,source,{mode:0o600});chmodSync(filename,0o600);
  console.log('令牌已验证并私有保存，目标空间权限正确；没有输出令牌。');
} catch(e) {
  console.error(e.message.includes('剪贴板') || e.message.includes('令牌') ? e.message : '令牌读取或网络校验失败，未完成保存。');
  process.exitCode = 1;
}
