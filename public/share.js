export const shareHosts = ['xiaohongshu.com','www.xiaohongshu.com','xhslink.com','www.xhslink.com','xhslink.cn','www.xhslink.cn'];

// Parse only the pasted text. Never resolve short links or download a note.
export function readShare(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('请粘贴小红书分享内容或完整链接。');
  if (value.length > 10000) throw new Error('分享内容不能超过10000个字符。');
  const rawText = value.trim();
  const found = new Map();
  for (const match of rawText.matchAll(/https?:\/\/[^\s<>"`‘’“”\u4e00-\u9fff]+/gi)) {
    const candidate = match[0].replace(/[。，、；！？，)\]}>】）』」]+$/g,'');
    let url;
    try {url = new URL(candidate);} catch {continue;}
    if (!shareHosts.includes(url.hostname)) continue;
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname === '/')
      throw new Error('请使用指向具体笔记或主页的小红书 HTTPS 链接。');
    url.hash = '';
    const postId = url.pathname.match(/\/(?:explore|discovery\/item)\/([a-zA-Z0-9]+)/)?.[1];
    const key = postId ? `xhs:${postId}` : `${url.hostname.replace(/^www\./,'')}${url.pathname.replace(/\/$/,'')}`;
    if (!found.has(key)) found.set(key,{url:url.toString(),index:match.index});
  }
  if (!found.size) throw new Error('没有识别到小红书链接，请粘贴包含 HTTPS 链接的完整分享内容。');
  if (found.size > 1) throw new Error('分享内容包含多个不同的小红书链接，请只保留对应房源的一条。');
  const source = [...found.values()][0];
  const prefix = rawText.slice(0,source.index).trim().replace(/[`“”‘’]+$/g,'').trim();
  const firstLine = prefix.split(/\r?\n/)[0];
  const title = (firstLine.match(/^(.+?)\s+【/)?.[1] || firstLine).slice(0,300).trim();
  return {url:source.url,title,rawText};
}
