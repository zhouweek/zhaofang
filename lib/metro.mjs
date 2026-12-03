const number = String.raw`(?:\d{1,2}|[一二两三四五六七八九十]{1,3})`;
const lineGroup = String.raw`${number}(?:\s*[/、,，和及]\s*${number})*\s*[号好]线|(?:首都机场|大兴机场|机场快轨|昌平|房山|燕房|亦庄|八通|西郊|S2)线`;
const digits = {一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
function lineNumber(value) {
  if (/^\d+$/.test(value)) return String(Number(value));
  const [tens, units] = value.split('十');
  return value.includes('十') ? String((digits[tens] || 1)*10+(digits[units] || 0)) : String(digits[value]);
}
function lines(text) {
  const result = [];
  for (const match of text.matchAll(new RegExp(lineGroup,'g'))) {
    if (/[号好]线$/.test(match[0])) {
      for (const n of match[0].matchAll(new RegExp(number,'g'))) result.push(`${lineNumber(n[0])}号线`);
    } else result.push(match[0]);
  }
  return [...new Set(result)];
}

// Keep each station's own lines; a shared interchange line belongs to both stations.
export function extractMetro(input) {
  const raw = input.normalize('NFKC');
  const stations = [];
  const name = String.raw`[\p{Script=Han}A-Za-z0-9·]{2,16}?站`;
  const add = (match, station, routes) => stations.push({index:match.index,station,lines:lines(routes || '')});
  const parenthesized = new RegExp(String.raw`(?:地铁\s*)?(${name})\s*\(([^()\n]*)\)`,'gu');
  for (const m of raw.matchAll(parenthesized)) {
    if (!lines(m[2]).length) continue;
    // Explicit markers delimit prose such as “紧邻地铁呼家楼站”.
    const station = m[1].split('地铁').at(-1).replace(/^(?:紧邻|邻近|靠近|附近|距离|步行至|和|及)+/,'');
    add(m,station,m[2]);
  }
  const before = new RegExp(String.raw`((?:${lineGroup})(?:\s*[/、,，和及]\s*(?:${lineGroup}))*)\s*(?:地铁\s*)?(${name})`,'gu');
  for (const m of raw.matchAll(before)) add(m,m[2],m[1]);
  const explicit = new RegExp(String.raw`地铁\s*[:：]?\s*(${name})`,'gu');
  for (const m of raw.matchAll(explicit)) add(m,m[1],'');
  const merged = new Map();
  for (const item of stations.sort((a,b) => a.index-b.index)) {
    if (!merged.has(item.station)) merged.set(item.station,[]);
    const routes = merged.get(item.station);
    for (const route of item.lines) if (!routes.includes(route)) routes.push(route);
  }
  if (merged.size) return [...merged].map(([station,routes]) =>
    `地铁${station}${routes.length ? `（${routes.join('、')}）` : ''}`).join('，');
  return lines(raw).join('、');
}
