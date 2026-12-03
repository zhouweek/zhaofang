export function pinInfo(listing, at = Date.now()) {
  const configured = Boolean(listing.是否优选置顶);
  const until = listing.置顶有效期;
  const active = configured && (!until || Date.parse(until) > at);
  return {
    active,
    paid:active && Boolean(until),
    label:active ? (until ? '付费置顶' : '管理员置顶') : configured ? '置顶已到期' : '未置顶'
  };
}
