const key = 'jingju.ownerLinks.v1';
export function parseOwnerLink(value, origin) {
  let url;
  try {url = new URL(String(value).trim(),origin);} catch {throw new Error('请粘贴完整的专属房源管理链接。');}
  if (url.origin !== new URL(origin).origin || url.username || url.password || url.pathname !== '/' || url.search)
    throw new Error('请使用本站的专属房源管理链接。');
  const match = url.hash.match(/^#owner\/(BJ_[a-f0-9]{16})\/([A-Za-z0-9_-]{43})$/);
  if (!match) throw new Error('这不是房源管理链接。原帖链接不能用于编辑房源。');
  return {id:match[1],token:match[2],href:url.hash};
}
export function savedOwners(storage, origin) {
  try {
    const values = JSON.parse(storage.getItem(key) || '[]');
    if (!Array.isArray(values)) return [];
    const seen = new Set();
    return values.slice(0,100).flatMap(value => {
      try {
        const entry = parseOwnerLink(value,origin);
        if (seen.has(entry.id)) return [];
        seen.add(entry.id);return [entry];
      } catch {return [];}
    });
  } catch {return [];}
}
export function rememberOwner(storage, link, origin) {
  const entry = parseOwnerLink(link,origin);
  const values = savedOwners(storage,origin).filter(x=>x.id!==entry.id);
  storage.setItem(key,JSON.stringify([entry.href,...values.map(x=>x.href)].slice(0,100)));
  return entry;
}
export function forgetOwner(storage, id, origin) {
  storage.setItem(key,JSON.stringify(savedOwners(storage,origin).filter(x=>x.id!==id).map(x=>x.href)));
}
