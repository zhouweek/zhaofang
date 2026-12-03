import assert from 'node:assert/strict';
import {fallbackParse} from '../lib/domain.mjs';

const expected = '地铁呼家楼站（6号线、10号线），地铁金台路站（6号线、14号线）';
const cases = [
  ['地址：金台西路2号院，紧邻地铁呼家楼站（6号线、10号线）和地铁金台路站（6号线、14号线）。',expected],
  ['地铁：呼家楼站（6号线、10好线），金台路站（6号线、14号线）',expected],
  ['地铁呼家楼站（六号线、十号线）\n地铁金台路站（六号线、十四号线）',expected],
  ['地铁金台路站（14号线、6号线），地铁呼家楼站（10号线、6号线）',
    '地铁金台路站（14号线、6号线），地铁呼家楼站（10号线、6号线）'],
  ['地铁呼家楼站（6号线），地铁呼家楼站（10号线、6号线）','地铁呼家楼站（6号线、10号线）'],
  ['6/10号线呼家楼站，6号线、14号线金台路站',expected],
  ['13号线 上地站','地铁上地站（13号线）'],
  ['地铁呼家楼站','地铁呼家楼站'],
  ['地铁：6号线，10好线，6号线、14号线','6号线、10号线、14号线'],
  ['昌平线、13号线','昌平线、13号线'],
  ['月租7200，6层，14号楼，10路公交，65平方米',''],
  ['附近无地铁信息','']
];
for (const [input,output] of cases) assert.equal(fallbackParse(input).地铁,output,input);
const full = fallbackParse(`${cases[0][0]}\n两居，65㎡，6层，有电梯，月租7200`);
assert.equal(full.月租,7200);
assert.equal(full.面积,65);
assert.equal(full.楼层,'6层');
assert.equal(full.是否有电梯,'有');
console.log(`通过 ${cases.length} 个地铁提取案例及完整房源字段验证。`);
