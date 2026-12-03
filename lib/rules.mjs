import {regions} from './schema.mjs';

const words = {'1':'一','2':'两','3':'三','4':'四','5':'五','6':'六','7':'七','8':'八','9':'九'};
const numeric = String.raw`(\d+(?:,\d{3})*(?:\.\d+)?)\s*(千|[kK]|万|[wW])?`;
const unique = values => {
  const items = [...new Set(values.filter(v => v !== '' && v != null))];
  return items.length === 1 ? items[0] : '';
};
const amount = (number, unit) => Number(number.replace(/,/g,'')) * (/千|k/i.test(unit || '') ? 1000 : /万|w/i.test(unit || '') ? 10000 : 1);
const nonRent = /(?:押金|定金|转租费|转让费|服务费|中介费|物业费|取暖费|管理费|水费|电费|网费|停车费|日租|年租|预算)[^，,。；;\n\d]{0,10}$/;
const rangeEnd = /\d\s*[-~—至到]\s*$|(?:^|\s|[:：])-\s*$/;

function monthlyRent(raw) {
  const candidates = [];
  const patterns = [
    new RegExp(String.raw`(?:月租(?:金)?|每月(?:租金|房租)?|租金|房租)\s*[:：为是约]?\s*[¥￥]?\s*${numeric}\s*(?:元|块)?`,'g'),
    new RegExp(String.raw`[¥￥]?\s*${numeric}\s*(?:元|块)?\s*(?:\/\s*月|每月|一个月)`,'g')
  ];
  for (const pattern of patterns) for (const m of raw.matchAll(pattern)) {
    const before = raw.slice(Math.max(0,m.index-24),m.index);
    const after = raw.slice(m.index+m[0].length,m.index+m[0].length+16);
    // Do not interpret fees, ranges, daily rates or yearly totals as monthly rent.
    if (nonRent.test(before) || rangeEnd.test(before)
        || /^\s*(?:[-~—至到]\s*\d|\/\s*(?:天|日|年)|(?:元)?(?:每天|每日|每年))/.test(after)) continue;
    const value = amount(m[1],m[2]);
    if (value > 0 && value <= 100000) candidates.push(value);
  }
  return unique(candidates);
}

function community(raw) {
  const labelled = raw.match(/(?:小区|社区|公寓|楼盘|地址|位置)\s*[:：]\s*([^\n，,。;；]+)/)?.[1];
  const named = raw.match(/[\p{Script=Han}A-Za-z0-9·]{2,24}(?:小区|社区|公寓|家园|花园)/u)?.[0];
  let value = labelled || named || '';
  value = value.split(/\s+(?:地铁|户型|面积|月租|租金|朝向)\s*[:：]/)[0]
    .replace(/^(?:(?:房源)?(?:位于|坐标|位置|地址)|个人直租|房东直租|出租|转租|合租|求租|北京(?:市)?)+/,'')
    .replace(/^(?:海淀|朝阳|昌平|通州|丰台)区?/,'')
    .replace(/^.*(?:附近|旁边)/,'')
    .replace(/\s*\d+号楼.*$/,'').trim();
  return /^(?:未知|待补充|暂无|不详)$/.test(value) || value.length > 40 ? '' : value;
}

function housingLayout(raw) {
  for (const match of raw.matchAll(/主卧|次卧|单间|开间/g)) {
    const before = raw.slice(Math.max(0,match.index-8),match.index);
    if (!/(?:不是|非|不接受|不出租|不转租)\s*$/.test(before)) return match[0];
  }
  const match = raw.match(/([一二两三四五六七八九\d]+)(?:室|居室|居)(?:\s*([一二两三四五六七八九\d]+)厅)?/);
  if (!match) return '';
  const count = value => words[value] || (value === '二' ? '两':value);
  return `${count(match[1])}室${match[2] ? `${count(match[2])}厅`:''}`;
}

function metro(raw) {
  const labelled = raw.match(/地铁\s*[:：]\s*([^\n，,。;；]+)/)?.[1];
  if (labelled) return labelled.split(/\s+(?:户型|面积|月租|租金|朝向)\s*[:：]/)[0].trim();
  return raw.match(/\d+(?:\s*[\/、]\s*\d+)*号线(?:\s*[\p{Script=Han}]{2,10}站)?/u)?.[0] || '';
}

function floorArea(raw) {
  const values = [];
  for (const m of raw.matchAll(/(\d+(?:\.\d+)?)\s*(?:平方米|平米|㎡|m2|平方|平)(?![层方])/gi)) {
    const before = raw.slice(Math.max(0,m.index-24),m.index);
    const after = raw.slice(m.index+m[0].length);
    if (rangeEnd.test(before) || /^\s*[-~—至到]\s*\d/.test(after)) continue;
    const value = Number(m[1]);
    if (value > 0 && value <= 2000) values.push(value);
  }
  return unique(values);
}

function facilities(raw) {
  const names = ['空调','洗衣机','冰箱','电梯','暖气','独卫','燃气','停车位','热水器','床','衣柜','宽带'];
  return names.filter(name => {
    for (const m of raw.matchAll(new RegExp(name,'g'))) {
      const before = raw.slice(Math.max(0,m.index-10),m.index);
      const after = raw.slice(m.index+name.length,m.index+name.length+8);
      if (!/(?:无|没有|不带|不含|未配|不配|缺少|不提供)\s*$/.test(before)
          && !/^\s*(?:均|都)?(?:没有|不提供|未配)/.test(after)) return true;
    }
    return false;
  }).join('、');
}

function pets(raw) {
  const negative = /(?:不(?:可(?:以)?|能|允许|接受)|禁止|禁|谢绝)(?:携带|带|养)?(?:宠物?|猫|狗)|不养宠/g;
  const hasNegative = negative.test(raw);
  const positiveText = raw.replace(negative,'');
  const hasPositive = /可(?:以)?(?:携带|带|养)(?:宠物?|猫|狗)|允许(?:携带|带|养)?(?:宠物?|猫|狗)|接受宠物|宠物友好/.test(positiveText);
  return hasNegative && hasPositive ? '未知' : hasNegative ? '不可' : hasPositive ? '可' : '未知';
}

function moveIn(raw) {
  const fullDate = String.raw`(20\d{2})[-/年](\d{1,2})[-/月](\d{1,2})(?:日|号)?`;
  const patterns = [
    new RegExp(String.raw`(?:起租(?:时间|日期)?|入住(?:时间|日期)?|最早入住|可入住|可住|交房)\s*[:：为从]?\s*${fullDate}(?!\d)`,'g'),
    new RegExp(String.raw`${fullDate}(?!\d)\s*(?:起(?:租)?|可入住|入住|可租)`,'g')
  ];
  const dates = [];
  for (const pattern of patterns) for (const m of raw.matchAll(pattern)) {
    const value = `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`;
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10) === value) dates.push(value);
  }
  return unique(dates);
}

function buildingAccess(raw) {
  const count = String.raw`[一二两三四五六七八九十百零〇\d]+`;
  const toNumber = value => {
    if (/^\d+$/.test(value)) return String(Number(value));
    const digits = {零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
    if (!/[十百]/.test(value)) return String(Number([...value].map(c => digits[c]).join('')));
    let total = 0, digit = 0;
    for (const c of value) {
      if (c === '十' || c === '百') {total += (digit || 1)*(c === '十' ? 10 : 100);digit = 0;}
      else digit = digits[c];
    }
    return String(total+digit);
  };
  const normalize = (prefix,value) => `${prefix ? '地下':''}${toNumber(value)}层`;
  const floors = [], totals = [];
  for (const m of raw.matchAll(new RegExp(String.raw`(B|地下|负|-)?\s*(${count})\s*(?:层|楼|F)`,'gi'))) {
    const before = raw.slice(Math.max(0,m.index-12),m.index).trimEnd();
    const after = raw.slice(m.index+m[0].length);
    if (/\d\s*[-~至到]$/.test(before) || (m[1] === '-' && /\d$/.test(before))) continue;
    if (/(?:共有?|总(?:共|高|楼层|层数)?|楼高)\s*[:：]?$/.test(before)
        || /[一二两三四五六七八九十百零〇\d层楼]\s*\/\s*(?:共)?$/.test(before)
        || /^(?:楼房|住宅楼)/.test(after)) {
      totals.push(`${toNumber(m[2])}层`); continue;
    }
    floors.push(normalize(m[1],m[2]));
  }
  // Fractions without a unit require an explicit floor label, never a date.
  const fraction = raw.match(new RegExp(String.raw`(?:所在楼层|楼层)\s*[:：]?\s*(${count})\s*\/\s*(?:共)?(${count})`))
    || raw.match(new RegExp(String.raw`(${count})\s*\/\s*(${count})\s*(?:层|楼)`));
  if (fraction) {floors.push(normalize('',fraction[1]));totals.push(`${toNumber(fraction[2])}层`);}
  const labelled = raw.match(new RegExp(String.raw`(?:所在楼层|楼层)\s*[:：]?\s*(地下|负|-)?(${count})(?=$|[\s，,。；;])`));
  if (labelled) floors.push(normalize(labelled[1],labelled[2]));
  let floor = unique(floors);
  if (!floor && !floors.length && /(?:顶层|底层)/.test(raw)) floor = raw.match(/顶层|底层/)[0];
  const total = unique(totals);
  if (floor && total) floor += `/共${total}`;

  const negative = /(?:无|没有|没|不带|不设|未安装|不配备|不是|非)\s*电梯|(?:是否有电梯|电梯)\s*(?:[:：]\s*)?(?:无|没有)|步梯/g;
  const uncertain = /(?:是否有电梯|电梯)\s*[:：]\s*(?:未知|待确认|不详)|有无电梯|有没有电梯|带不带电梯/;
  const hasNegative = negative.test(raw);
  const hasPositive = /电梯/.test(raw.replace(negative,'').replace(uncertain,''));
  const elevator = uncertain.test(raw) || (hasNegative && hasPositive) ? '未知' : hasNegative ? '无' : hasPositive ? '有' : '';
  return {楼层:floor,是否有电梯:elevator};
}

export function extractRules(input) {
  const raw = input.normalize('NFKC');
  const districts = regions.filter(r => raw.includes(r));
  const payment = raw.match(/押[一二两三四五六七八九\d]+付[一二两三四五六七八九年\d]+|押[一二两三四五六七八九\d]+月付|半年付|季付|年付|月付/)?.[0] || '';
  return {
    区域:unique(districts),小区:community(raw),地铁:metro(raw),户型:housingLayout(raw),
    月租:monthlyRent(raw),面积:floorArea(raw),...buildingAccess(raw),
    付款方式:payment.replace(/[1-9两]/g,x => x === '两' ? '二':words[x] === '两' ? '二':words[x]),
    朝向:raw.match(/(?:朝向|朝)\s*[:：]?\s*(南北|东南|西南|东北|西北|南|北|东|西)/)?.[1]
      || raw.match(/南北通透/)?.[0].replace('通透','') || raw.match(/(东南|西南|东北|西北|南|北|东|西)向/)?.[1] || '',
    配套:facilities(raw),是否可养宠:pets(raw),最早入住时间:moveIn(raw)
  };
}
