import {mkdirSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {schema,aiPrompt,publicFields} from '../lib/schema.mjs';
const root = fileURLToPath(new URL('../',import.meta.url));
mkdirSync(`${root}deliverables/n8n`,{recursive:true});
writeFileSync(`${root}deliverables/vika-schema.json`,JSON.stringify({tables:schema,publicFields,forms:[
  {name:'房源提交',fields:['来源链接','房源类型','分享原文（管理员可见）','房源原文（管理员可见）','提交人联系方式（管理员可见）','楼层','是否有电梯'],note:'分享原文和房源原文保留，仅管理员可见；楼层与是否有电梯为选填。不要公开原表。'},
  {name:'求租需求',fields:['意向区域（多选）','意向地铁','期望户型','预算上限（数字）','是否接受合租','宠物要求','期望入住时间','租客联系方式']},
  {name:'房源举报',fields:['关联房源','反馈类型','反馈描述','反馈人昵称']}
]},null,2));
writeFileSync(`${root}deliverables/AI提取提示词.txt`,aiPrompt+'\n');
if (process.argv.includes('--schema-only')) {
  console.log('已更新维格表字段配置与提取提示词。');process.exit(0);
}
const workflows = [
  ['01','维格三表提交 → 解析去重入库 → 审核提醒','/api/integrations/vika/pull',{},'review'],
  ['02','审核通过 / 已租下架 → 群通知','/api/integrations/dispatch',{type:'published'}],
  ['03','新房源与需求 → 匹配 → 管理员通知','/api/integrations/dispatch',{type:'match'}],
  ['04','举报提交 → 管理员复核通知','/api/integrations/dispatch',{type:'report'}]
];
function httpNode(name,path,body,position) {
  return {id:name,name,type:'n8n-nodes-base.httpRequest',typeVersion:4.2,position,
    parameters:{method:'POST',url:`http://app:3210${path}`,authentication:'genericCredentialType',
      genericAuthType:'httpHeaderAuth',sendBody:true,specifyBody:'json',jsonBody:JSON.stringify(body),
      options:{timeout:180000}},
    retryOnFail:false,onError:'stopWorkflow'};
}
for (const [index,name,path,body,follow] of workflows) {
  const trigger = {id:'schedule',name:'每分钟检查',type:'n8n-nodes-base.scheduleTrigger',typeVersion:1.2,position:[0,0],
    parameters:{rule:{interval:[{field:'minutes',minutesInterval:1}]}}};
  const call = httpNode('执行租房工作流',path,body,[280,0]);
  const manual = {id:'manual-check',name:'手动验收 / 子流程入口',
    type:'n8n-nodes-base.executeWorkflowTrigger',typeVersion:1.1,position:[0,180],
    parameters:{inputSource:'passthrough'}};
  const nodes = [trigger,manual,call];
  const connections = {'每分钟检查':{main:[[{node:call.name,type:'main',index:0}]]}};
  connections[manual.name] = {main:[[{node:call.name,type:'main',index:0}]]};
  if (follow) {
    const notify = httpNode('通知管理员','/api/integrations/dispatch',{type:follow},[560,0]);
    nodes.push(notify);
    connections[call.name] = {main:[[{node:notify.name,type:'main',index:0}]]};
  }
  const workflow = {name:`北京租房 ${index}｜${name}`,versionId:randomUUID(),nodes,connections,active:false,
    settings:{executionOrder:'v1',timezone:'Asia/Shanghai',saveDataSuccessExecution:'none',
      saveDataErrorExecution:'none',saveManualExecutions:false},
    pinData:{},tags:[],meta:{templateCredsSetupCompleted:false}};
  writeFileSync(`${root}deliverables/n8n/${index}-workflow.json`,JSON.stringify(workflow,null,2));
}
console.log('已生成维格表字段配置、AI提示词与4个n8n工作流。');
