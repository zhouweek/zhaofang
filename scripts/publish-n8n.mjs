import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {readFileSync,writeFileSync} from 'node:fs';
const root = fileURLToPath(new URL('../',import.meta.url));
if (!process.env.N8N_ENCRYPTION_KEY || !process.env.VIKA_TOKEN) throw new Error('需要先配置n8n与维格云。');
process.env.N8N_USER_FOLDER = `${root}data/n8n`;
process.env.N8N_DIAGNOSTICS_ENABLED = 'false';
const runtime = `${root}data/n8n-runtime/node_modules/n8n`;
const require = createRequire(`${runtime}/bin/n8n`);
require('reflect-metadata');
require(`${runtime}/dist/config`);
const {BaseCommand} = require(`${runtime}/dist/commands/base-command`);
const {Container} = require('@n8n/di');
const {WorkflowRepository,WorkflowHistoryRepository} = require('@n8n/db');
const {OwnershipService} = require(`${runtime}/dist/services/ownership.service`);
const {WorkflowHistoryService} = require(`${runtime}/dist/workflows/workflow-history/workflow-history.service`);
const command = new BaseCommand();
try {
  await command.init();
  const owner = await Container.get(OwnershipService).getInstanceOwner();
  const workflows = JSON.parse(readFileSync(`${root}data/n8n-import/imported.json`,'utf8')).workflows;
  const workflowRepo = Container.get(WorkflowRepository);
  const historyRepo = Container.get(WorkflowHistoryRepository);
  const historyService = Container.get(WorkflowHistoryService);
  const published = [];
  for (const item of workflows) {
    const w = await workflowRepo.findOneBy({id:item.id});
    if (!w || w.name !== item.name) throw new Error('本项目工作流记录不匹配，停止发布。');
    // n8n 2.0 CLI import does not create workflow_history. Save through the
    // same service used by n8n's editor before calling its publication API.
    const version = await historyRepo.findOneBy({workflowId:w.id,versionId:w.versionId});
    if (!version) await historyService.saveVersion(owner,w,w.id);
    if (!await historyRepo.findOneBy({workflowId:w.id,versionId:w.versionId}))
      throw new Error(`版本保存未确认成功：${w.name}`);
    await workflowRepo.publishVersion(w.id,w.versionId);
    const saved = await workflowRepo.findOneBy({id:w.id});
    if (!saved.active || saved.activeVersionId !== w.versionId) throw new Error(`发布未确认成功：${w.name}`);
    published.push({id:w.id,name:w.name,active:true,versionId:w.versionId});
    console.log(`已发布：${w.name}`);
  }
  writeFileSync(`${root}deliverables/n8n发布结果.json`,JSON.stringify({
    publishedAt:new Date().toISOString(),workflows:published,restartRequired:true
  },null,2));
  console.log('4个工作流发布状态已核验。需重启n8n才能注册每分钟调度。');
  await command.exitSuccessFully();
} catch(e) {
  console.error(e.message);
  if (command.dbConnection) await command.dbConnection.close();
  process.exit(1);
}
