import {readShare} from './share.js';
import {parseOwnerLink,savedOwners,rememberOwner,forgetOwner} from './owner-links.js';
import {pinInfo} from './pinning.js';
const $ = s => document.querySelector(s);
const app = $('#app');
const esc = v => String(v ?? '').replace(/[&<>"']/g,c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let config, listings = [], adminData, adminBatchResult, activeTab = 'listings', refreshTimer, toastTimer;
const fmt = v => v ? new Date(v).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}) : '待确认';
const listingSourceNote = '房源信息可能不完整，信息均来自对应的小红书帖子。感兴趣请前往原帖，私信联系作者了解详情。';
const options = (values, selected = '', empty = '') => (empty ? `<option value="">${esc(empty)}</option>` : '') + values.map(x => `<option${x === selected ? ' selected':''}>${esc(x)}</option>`).join('');
const field = (label,name,type = 'text',value = '',extra = '') => `<div><label class="field-label" for="${esc(name)}">${esc(label)}</label><input id="${esc(name)}" name="${esc(name)}" type="${esc(type)}" value="${esc(value)}" ${extra}></div>`;
const select = (label,name,values,value = '',extra = '') => `<div><label class="field-label" for="${esc(name)}">${esc(label)}</label><select id="${esc(name)}" name="${esc(name)}" ${extra}>${options(values,value)}</select></div>`;
const consent = label => `<label class="check consent"><input name="consent" type="checkbox" required><span>${esc(label)}</span></label>`;
async function api(path,opts = {}) {
  const {admin,owner,...rest} = opts;
  const headers = {'Content-Type':'application/json',...rest.headers};
  if (admin) headers.Authorization = `Bearer ${sessionStorage.getItem('adminToken') || ''}`;
  if (owner) headers['X-Owner-Token'] = owner;
  const res = await fetch(path,{...rest,headers,body:rest.body ? JSON.stringify(rest.body) : undefined});
  const data = await res.json();
  if (!res.ok) {const error = new Error(data.error || '请求失败');error.status = res.status;throw error;}
  return data;
}
function toast(message) { clearTimeout(toastTimer); $('#toast').textContent = message; $('#toast').classList.add('show'); toastTimer = setTimeout(() => $('#toast').classList.remove('show'),4000); }
async function copy(value,message = '已复制') {
  try { await navigator.clipboard.writeText(value); toast(message); }
  catch { toast('当前浏览器无法自动复制，请长按或选中文本复制。'); }
}
function submitForm(form,fn) {
  form.addEventListener('submit',async e => {
    e.preventDefault(); const button = form.querySelector('[type=submit]'); const before = button.textContent;
    button.disabled = true; button.textContent = '正在提交…';
    let error = form.querySelector('.error'); if (!error) { error = document.createElement('p'); error.className = 'error'; error.setAttribute('role','alert'); form.append(error); }
    error.textContent = '';
    try { await fn(new FormData(form)); }
    catch(e) { error.textContent = e.message; }
    finally { button.disabled = false; button.textContent = before; }
  });
}
function head(title,description) { return `<div class="page-head"><div class="eyebrow">BEIJING RENTAL / 京居</div><h1>${title}</h1><p>${description}</p></div>`; }
function notice() { return config.demo ? '<div class="notice">当前为本地演示模式，标注“示例”的房源均为虚构测试数据，不可联系或看房。正式模式从空库开始。</div>' : ''; }
function home() {
  app.innerHTML = `<section class="entry-page">
    <div class="entry-heading"><div class="eyebrow">北京直租 · 从这里开始</div>
      <h1>好房源与合适的人，<br><em>在这里相遇。</em></h1>
      <p>一个入口，连接出租与找房。选择你需要的服务。</p></div>
    ${notice()}
    <div class="entry-grid" aria-label="房东和租客入口">
      <a class="entry-card landlord" href="#submit" aria-label="我是房东，提交房源">
        <span class="entry-symbol" aria-hidden="true">＋</span><span class="entry-kicker">出租房屋</span>
        <h2>我是房东</h2><p>录入房源信息，审核后展示，<br>让合适的租客找到你的房子。</p>
        <span class="entry-action">提交房源 <span aria-hidden="true">↗</span></span>
      </a>
      <a class="entry-card tenant" href="#board" aria-label="我是租客，查询房源">
        <span class="entry-symbol" aria-hidden="true">⌕</span><span class="entry-kicker">寻找下一站生活</span>
        <h2>我是租客</h2><p>按区域、预算、地铁筛选，<br>查看在架房源，通过原帖联系。</p>
        <span class="entry-action">查询房源 <span aria-hidden="true">↗</span></span>
      </a>
    </div>
    <div class="entry-notes"><span>人工审核后展示</span><span>原平台私信联系</span><span>失效信息可举报</span></div>
    <p class="entry-secondary">已发布或提交房源？<a href="#my-listings">查看我的房源 ↗</a></p>
    <p class="entry-secondary">想让合适的房子找到你？<a href="#demand">登记求租偏好 ↗</a></p>
  </section>`;
}
const elevatorLabel = value => ({有:'有电梯',无:'无电梯（步梯）',未知:'待确认'}[value] || '');
const buildingSummary = l => [l.楼层,elevatorLabel(l.是否有电梯)].filter(Boolean).join(' · ');
function listingState(l) {
  const states = {
    待审核:['pending','等待管理员核对，租客暂不可见。'],
    未出租:['published',l.房源类型 === '房东直租' ? '已上架，租客可在公开看板查看。' : '当前类型不是房东直租，不进入公开看板。'],
    洽谈中:['negotiating','正在洽谈，暂时退出公开看板。'],
    已出租:['rented','已退出公开看板；再次出租需重新核对。'],
    虚假下架:['downlisted','已下架，租客不可见；管理员复核后可重新上架。']
  };
  const [tone,description] = states[l.房源状态] || ['pending','请联系管理员核对状态。'];
  return `<div class="listing-state state-${tone}" role="group" aria-label="当前房源状态"><div class="listing-state-heading"><span>当前状态</span><strong>${esc(l.房源状态 || '待确认')}</strong></div><div class="listing-state-description">${esc(description)}</div></div>`;
}
function card(l) {
  const tags = [buildingSummary(l),l.付款方式,l.朝向 ? `朝${l.朝向}` : '',l.是否可养宠 === '可' ? '可养宠' : '',...(l.配套 || '').split(/[、,，]/).slice(0,2)].filter(Boolean);
  return `<article class="listing-card"><div class="card-top"><div class="pill-group"><span class="badge">${l._demo ? '示例房源':'直租 · 人工审核'}</span>${l._pinned ? `<span class="badge pin">${l._paidPinned ? '付费置顶' : '管理员置顶'}</span>`:''}</div><span class="card-region">${l.区域 ? `${esc(l.区域)}区` : '区域待补充'}</span></div>
    <h3>${esc(l.小区 || '小区待补充')}</h3><div class="specs"><span>${esc(l.户型 || '户型待补充')}</span><span>${l.面积 ? `${esc(l.面积)} m²`:'面积待补充'}</span></div>
    <div class="metro">${esc(l.地铁 || '地铁信息待补充')}</div><div class="tags">${tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div>
    <div class="card-bottom"><div class="price">${l['月租（数字）'] ? `¥${esc(l['月租（数字）'])} <small>/ 月</small>` : '租金待确认'}</div><button class="card-button" data-detail="${esc(l.房源ID)}">查看详情 ↗</button></div>
    <div class="card-date">${l._demo ? '界面演示数据' : `更新于 ${esc(fmt(l.更新时间).split(' ')[0])} · 原平台私信`}</div>${l._demo ? '' : `<p class="listing-source-note">${listingSourceNote}</p>`}</article>`;
}
function detail(l) {
const items = [['区域',l.区域 ? `${l.区域}区` : '待补充'],['户型',l.户型],['楼层',l.楼层 || '未填写'],['电梯',elevatorLabel(l.是否有电梯) || '未填写'],['面积',l.面积 ? `${l.面积}㎡` : '待补充'],['付款方式',l.付款方式],['地铁',l.地铁],['朝向',l.朝向],['宠物',l.是否可养宠],['入住',l.最早入住时间 ? fmt(l.最早入住时间).split(' ')[0]:'需向发布者确认']];
  $('#detail-content').innerHTML = `<span class="badge">${l._demo ? '示例房源':'人工审核 · 未出租'}</span><h2 class="detail-title">${esc(l.小区 || '小区待补充')}</h2>
    <div class="price">${l['月租（数字）'] ? `¥${esc(l['月租（数字）'])} <small>/ 月</small>` : '租金待确认'}</div><dl class="detail-grid">${items.map(([k,v]) => `<div><dt>${k}</dt><dd>${esc(v || '待补充')}</dd></div>`).join('')}</dl>
    <p class="field-help">配套：${esc(l.配套 || '待补充')}</p><div class="detail-bottom">${l._demo ? '<div class="notice">仅为演示，没有对应原帖或可租房源。</div>' :
      `<p class="listing-source-note">${listingSourceNote}</p><a class="button dark space" href="${esc(l.来源链接)}" target="_blank" rel="noopener noreferrer">前往原帖 · 私信联系 ↗</a><button class="button space" data-report="${esc(l.房源ID)}">举报房源</button>`}
    <p>审核仅核对提交信息，不担保产权、租金或房源实时状态。请现场核验，不在未核验前支付订金。${l._paidPinned ? '此房源有付费展示权益。' : l._pinned ? '此房源由管理员置顶展示。' : ''}</p></div>`;
  $('[data-report]')?.addEventListener('click',e => {$('#detail-dialog').close(); location.hash = `report/${e.currentTarget.dataset.report}`;});
  $('#detail-dialog').showModal();
}
function wireCards() { document.querySelectorAll('[data-detail]').forEach(button => button.addEventListener('click',() => detail(listings.find(l => l.房源ID === button.dataset.detail)))); }
async function board() {
  const data = await api('/api/listings'); listings = data.listings;
  const real = listings.filter(l => !l._demo).length;
  app.innerHTML = `<section class="hero"><div><div class="eyebrow">少刷无效信息，多一点确定</div><h1>在北京，<br>找到<em>安心住下的地方。</em></h1><p>让分散的直租信息变得清晰。人工审核、及时更新，<br>预算、地铁与生活偏好，一次筛选。</p><div class="hero-note"><span>人工审核后展示</span><span>原平台私信联系</span><span>失效信息可举报</span></div></div>
    <div class="city-card"><div class="city-top"><span>BEIJING / 北京</span><span>信息持续更新</span></div><div class="city-title">下一站，生活。</div><div class="city-bottom"><strong>${config.demo ? listings.length:real}</strong><span>${config.demo ? '套界面示例':'套在架直租'}<br>${config.regions.map(esc).join(' · ')}</span></div></div></section>${notice()}
    <section class="filter-panel" aria-label="房源筛选"><div class="filter-head"><strong>你的下一站，想住哪里？</strong><button id="reset-filters" class="text-button">重置筛选 ↺</button></div>
      <form id="filters" class="filter-grid"><div class="filter-field"><label for="f-region">意向区域</label><select id="f-region" name="region">${options(config.regions,'','全部区域')}</select></div>
      <div class="filter-field"><label for="f-budget">月租预算</label><select id="f-budget" name="budget"><option value="">不限预算</option><option value="2500">2500元以内</option><option value="3500">3500元以内</option><option value="5000">5000元以内</option><option value="7000">7000元以内</option></select></div>
      <div class="filter-field"><label for="f-layout">户型偏好</label><select id="f-layout" name="layout">${options([...new Set(listings.map(l => l.户型))].filter(Boolean),'','全部户型')}</select></div>
      <div class="filter-field"><label for="f-metro">地铁线路 / 站点</label><input id="f-metro" name="metro" placeholder="例如：13号线、上地"></div>
      <label class="check filter-check"><input type="checkbox" name="pets">只看可养宠</label></form></section>
    <div class="board-layout"><section><div class="results-head"><h2>正在出租 <span id="results-count">${listings.length} 套可筛选房源</span></h2><span class="sort-label">置顶优先 · 最近更新 ↓</span></div><div class="cards" id="cards"></div></section>
      <aside><div class="side-card green"><div class="eyebrow">让合适的房子找到你</div><h3>没找到心仪房源？<br>登记你的求租偏好</h3><p>留下区域和预算，有合适的房源，管理员通过原平台精准对接。</p><a href="#demand" class="button">登记求租需求 ↗</a></div>
      <div class="side-card"><span class="badge muted">看房小贴士</span><h3 class="space">好信息，也要核实</h3><ul class="mini-list"><li><span class="side-step">01</span>先确认房源是否仍可租</li><li><span class="side-step">02</span>联系与看房走原平台</li><li><span class="side-step">03</span>现场核验身份与租赁合同</li></ul></div><div class="side-footer">发现已租或信息不实？<br><a href="#report">提交反馈，帮助大家少走弯路 ↗</a></div></aside></div>`;
  function render() {
    const values = new FormData($('#filters'));
    const filtered = listings.filter(l => (!values.get('region') || l.区域 === values.get('region')) &&
      (!values.get('budget') || l['月租（数字）'] <= Number(values.get('budget'))) &&
      (!values.get('layout') || l.户型 === values.get('layout')) &&
      (!values.get('metro') || l.地铁.includes(values.get('metro').trim())) &&
      (!values.get('pets') || l.是否可养宠 === '可'));
    $('#cards').innerHTML = filtered.length ? filtered.map(card).join('') : `<div class="empty"><strong>暂时没有符合条件的房源</strong>试试调整预算或区域，也可以登记求租偏好。<br><a class="button space" href="#demand">登记求租</a></div>`;
    $('#results-count').textContent = `${filtered.length} 套${config.demo ? '（含示例）':''}可筛选房源`; wireCards();
  }
  $('#filters').addEventListener('input',render);
  $('#filters').addEventListener('submit',e => e.preventDefault());
  $('#reset-filters').addEventListener('click',() => {$('#filters').reset();render();});
  render();
}
function success(result,title) {
  let remembered = false;
  if (result.manageUrl?.includes('/#owner/')) {
    try {rememberOwner(localStorage,result.manageUrl,location.origin);remembered = true;} catch {}
  }
  $('.form-card').innerHTML = `<div class="success"><h2>${title}</h2><p>记录编号：<span class="mono">${esc(result.id)}</span></p>
    ${result.manageUrl ? `<p>请复制并私下保存以下专属管理链接。持有有效链接的人可以查看和修改对应记录，请勿发到群里或转交他人。</p><input aria-label="专属管理链接" readonly value="${esc(result.manageUrl)}"><button id="copy-manage" class="button dark">复制管理链接</button><a class="button" href="${esc(result.manageUrl)}">进入管理页面</a>` : ''}
    ${result.manageUrl?.includes('/#owner/') ? `<p>${remembered ? '已加入本浏览器的「我的房源」。':'本浏览器无法保存管理凭证，请务必复制专属链接。'}本站未绑定微信身份，同一微信换手机或浏览器也不会自动找回房源。请将链接保存到个人收藏；换设备后直接打开，或在「我的房源」→「导入已有房源」中验证并导入。</p><a class="button" href="#my-listings">我的房源</a>` : ''}
    <p>${result.mode ? `${esc(result.mode)}。` : ''}${result.message ? esc(result.message) : '信息已保存，管理员审核或匹配后通过原平台联系。'}</p><a class="inline-link" href="#board">返回看板</a></div>`;
  $('#copy-manage')?.addEventListener('click',() => copy(result.manageUrl,'管理链接已复制，请保存到个人收藏，勿发到群里。'));
}
function extractionFields(data = {}) {
  return `<div class="form-grid">${select('区域','区域',['',...config.regions],data.区域)}
    ${field('小区','小区','text',data.小区)}${field('地铁','地铁','text',data.地铁)}
    ${field('户型（如一室一厅 / 主卧）','户型','text',data.户型)}${field('月租（元/月）','月租','number',data.月租,'min="1" max="100000"')}
    ${field('所在楼层（选填）','楼层','text',data.楼层,'maxlength="50" placeholder="如5层、12层/共18层、地下1层"')}
    <div><label class="field-label" for="是否有电梯">有无电梯（选填）</label><select id="是否有电梯" name="是否有电梯">${[{value:'',label:'未填写'},{value:'有',label:'有电梯'},{value:'无',label:'无电梯（步梯）'},{value:'未知',label:'待确认'}].map(o => `<option value="${o.value}"${o.value === (data.是否有电梯 || '') ? ' selected':''}>${o.label}</option>`).join('')}</select></div>
    ${field('面积（㎡）','面积','number',data.面积,'min="1" max="2000" step="0.1"')}
    ${field('付款方式','付款方式','text',data.付款方式)}${field('朝向','朝向','text',data.朝向)}
    ${field('配套','配套','text',data.配套)}${select('宠物政策','是否可养宠',['未知','可','不可'],data.是否可养宠)}
    ${field('最早入住日期','最早入住时间','date',data.最早入住时间?.slice(0,10))}</div>`;
}
function submitListing() {
  app.innerHTML = `<div class="form-wrap">${head('提交一条直租信息','粘贴你有权提交的原帖文案，提取后核对字段。提交不会直接公开，需经管理员审核。')}<p class="space"><a class="inline-link" href="#my-listings">已提交过？进入我的房源 ↗</a></p>${notice()}
    <form id="listing-form" class="form-card"><div class="form-grid">
    <div class="full"><label class="field-label" for="url">小红书分享内容或原帖链接 *</label><textarea id="url" name="url" maxlength="10000" required placeholder="直接粘贴小红书整段分享内容，包含标题和 https://xhslink.cn/… 链接"></textarea><p class="field-help">自动识别标题和链接，分享原文仅供管理员核对。</p><p id="share-error" class="error" role="status"></p></div>
    <div class="full">${field('识别到的原帖链接','source-url','url','','readonly')}<p id="share-title" class="field-help"></p></div>
    ${select('房源身份（仍需人工核验）','type',['房东直租','二房东','中介'])}
    ${field('联系链接（选填，默认原帖）','contact','url','','placeholder="小红书原帖或个人主页"')}
    <div class="full"><label class="field-label" for="copy">租房完整文案（选填）</label><textarea id="copy" name="copy" maxlength="10000" placeholder="可手工粘贴完整笔记正文，补充分享中省略的信息。&#10;海淀区，小区：…&#10;一室一厅，月租4200元，押一付三…"></textarea><p class="field-help">分享原文和补充正文会保存为管理员可见字段。请先删除手机号、微信号等私人信息。不会自动抓取笔记正文。</p></div></div>
    <div class="form-actions"><button type="button" id="parse-button" class="button">提取并预填字段</button><span class="field-help">${esc(config.ai)} · 提取结果需核对</span></div>
    <h2 class="section-label">核对房源字段</h2><div id="extraction">${extractionFields()}</div>
    <p class="field-help">只提供分享标题也可提交待审核。区域、小区、户型和月租可留空，由管理员审核后发布；未填写的信息显示为待补充或待确认。</p>
    ${consent('我有权提交此信息，已移除手机号与微信号，同意保存分享原文和补充正文供管理员核对，并展示审核后的非隐私房源字段。')}
    <div class="form-actions"><button type="submit" class="button dark">提交审核</button><a class="button ghost" href="#board">返回看板</a></div><p class="error" role="alert"></p></form></div>`;
  function detectShare() {
    try {
      const source = readShare($('#url').value);
      $('#source-url').value = source.url;
      $('#share-title').textContent = source.title ? `识别标题：${source.title}` : '已识别链接，可补充完整文案。';
      $('#share-error').textContent = '';
      return source;
    } catch(e) {
      $('#source-url').value = '';$('#share-title').textContent = '';
      $('#share-error').textContent = $('#url').value.trim() ? e.message : '';
      return null;
    }
  }
  $('#url').addEventListener('input',detectShare);
  $('#parse-button').addEventListener('click',async e => {
    const button = e.currentTarget; button.disabled = true; button.textContent = '正在提取…';
    try {detectShare();const parsed = await api('/api/parse',{method:'POST',body:{copy:$('#copy').value,shareText:$('#url').value}});$('#extraction').innerHTML = extractionFields(parsed.fields);toast(parsed.mode);}
    catch(e) {$('#listing-form .error').textContent = e.message;}
    finally {button.disabled = false;button.textContent = '提取并预填字段';}
  });
  submitForm($('#listing-form'),async f => {
    const values = Object.fromEntries([...$('#extraction').querySelectorAll('[name]')].map(el => [el.name,el.value]));
    for (const k of ['月租','面积']) values[k] = values[k] ? Number(values[k]):'';
    const source = detectShare();if (!source) throw new Error('请粘贴包含有效小红书链接的分享内容。');
    const result = await api('/api/listings',{method:'POST',body:{url:source.url,shareText:f.get('url'),copy:f.get('copy'),contact:f.get('contact'),type:f.get('type'),
      manual:true,fields:values,consent:f.get('consent') === 'on'}});
    success(result,'房源已提交，等待审核');
  });
}
function demandForm() {
  app.innerHTML = `<div class="form-wrap">${head('登记你的下一站','选择区域、预算和生活偏好。管理员只通过你提供的原平台链接联系，不收集手机号或微信号。')}
    <form id="demand-form" class="form-card"><h2>我的租房偏好</h2><label class="field-label">意向区域 *</label><div class="checks">${config.regions.map(r => `<label class="check"><input type="checkbox" name="region" value="${esc(r)}">${esc(r)}区</label>`).join('')}</div>
    <div class="form-grid space">${field('预算上限（元/月） *','budget','number','','min="1" max="100000" required placeholder="例如 4500"')}
    ${select('期望户型','layout',['不限','开间','一室一厅','两室一厅','三室一厅','主卧','次卧','单间'])}
    ${field('意向地铁（选填）','metro','text','','placeholder="例如 上地"')}
    ${select('宠物要求','pets',['无宠物','需要养宠'])}${field('期望入住日期','moveIn','date')}
    ${field('小红书原帖或主页私信链接 *','contact','url','','required placeholder="https://www.xiaohongshu.com/user/profile/…"')}</div>
    <label class="check space"><input name="shared" type="checkbox">可以接受合租</label>
    ${consent('同意保存求租偏好与原平台联系链接，供管理员人工匹配；可以通过专属链接随时标记需求失效。')}
    <div class="form-actions"><button type="submit" class="button dark">保存求租需求</button></div></form></div>`;
  submitForm($('#demand-form'),async f => {
    const result = await api('/api/demands',{method:'POST',body:{regions:f.getAll('region'),budget:f.get('budget'),
      layout:f.get('layout'),metro:f.get('metro'),pets:f.get('pets'),moveIn:f.get('moveIn'),contact:f.get('contact'),
      shared:f.get('shared') === 'on',consent:f.get('consent') === 'on'}});
    success(result,'求租偏好已保存');
  });
}
function reportForm(rid = '') {
  app.innerHTML = `<div class="form-wrap">${head('让失效信息及时退场','已租、中介伪装、价格不实，都可以反馈。举报先进入人工复核队列，不会未经核实自动下架。')}
    <form id="report-form" class="form-card"><div class="form-grid">${field('房源ID *','listingId','text',rid,'required placeholder="看板详情中点击举报可自动填写"')}
    ${select('反馈类型','type',['已租','中介伪装','价格虚假','其他'])}${field('昵称（可匿名）','nickname','text','','placeholder="匿名"')}
    <div class="full"><label class="field-label" for="description">情况描述</label><textarea id="description" name="description" maxlength="2000" placeholder="请说明发现的问题，不要填写手机号或微信号。"></textarea></div></div>
    ${consent('我按实际情况提交，理解管理员将复核后处理。')}<div class="form-actions"><button type="submit" class="button dark">提交反馈</button></div></form></div>`;
  submitForm($('#report-form'),async f => success(await api('/api/reports',{method:'POST',body:{...Object.fromEntries(f),consent:true}}),'反馈已收到'));
}
function services() {
  app.innerHTML = `${head('让找房与出租，更有章法','以下是计划运营价格。当前通过管理员线下核对收款后开通权益，页面不提供在线支付。')}
    <div class="service-grid"><article class="service-card featured"><span class="badge">租客会员</span><h2>让新房源主动来找你</h2><div class="price">¥29 <small>/ 30天</small></div><p>管理员优先对接 · 需求页自动刷新匹配结果。<br>需先登记需求，再由管理员开通。新房源提醒目前由管理员通过原平台对接，微信群实时订阅尚未接入。</p><a class="button dark" href="#demand">先登记求租需求</a></article>
    <article class="service-card"><span class="badge muted">房东置顶</span><h2>让房源有更多曝光</h2><div class="price">¥39 <small>/ 7天</small></div><p>14天 ¥69。只接受审核通过的在架直租房源；到期自动恢复普通排序，已租立即退出公开看板。置顶会明确标注为付费展示。</p><a class="button" href="#submit">先提交房源审核</a></article>
    <article class="service-card"><span class="badge muted">文案服务</span><h2>把房子的优点说清楚</h2><div class="price">¥29 <small>/ 次</small></div><p>人工梳理区域、交通、配套和入住条件。管理员收到订单后人工交付，不夸大房源信息。权益台账可记录此服务。</p><a class="button" href="#submit">提交文案与房源</a></article></div>
    <div class="form-card"><h2>运营服务与后续计划</h2><p class="field-help">单套信息核对 ¥9.9、合同模板 ¥19.9，暂为人工服务计划，当前未接入在线下单或交付。信息核对不提供真假保证，合同需结合具体情况审阅。</p><p class="field-help">公开看板基础筛选免费。有效UGC奖励由管理员核验后开通3天会员。保洁、搬家与保险合作尚未接入。</p></div>`;
}
function rules() {
  app.innerHTML = `<div class="form-wrap">${head('群规则与信息说明','统一提交、人工审核、原平台联系。')}
    <section class="form-card"><h2>复制到微信群的置顶规则</h2><div id="group-rules"><ol class="rule-list"><li>禁止刷屏发布房源文案；房源与求租统一走表单。</li><li>看板只展示审核后的未出租直租房源；审核不代表真实性担保。</li><li>所有联系跳转小红书原帖或主页私信，不在群内传播手机号或微信号。</li><li>发现已租或虚假信息请举报，管理员核验后下架；违规成员由群主人工处理。</li></ol></div>
    <button id="copy-rules" class="button">复制群规则与固定链接</button><h2 class="section-label">群内关键词回复</h2><p class="field-help">普通微信群需管理员手工回复。企业微信官方群机器人可发送通知；接收成员消息、关键词自动回复与进群欢迎语不在本版接入范围。</p>
    <ul class="rule-list"><li>看板：${esc(config.base)}</li><li>房源：${esc(config.base)}/#submit</li><li>求租：${esc(config.base)}/#demand</li><li>举报：${esc(config.base)}/#report</li></ul>
    <h2 class="section-label">数据与审核</h2><p class="field-help">不抓取小红书，不保存手机号与微信号。联系字段只接受原平台链接，服务端从公开接口移除联系、内部备注与管理凭证。求租与房源管理链接是私人凭证，请自行保存，不转发。需求可标记失效；需删除或更正记录时请通过原平台联系管理员。管理员应按运营实际定期清理失效数据。</p>
    <h2 class="section-label">每天的运营动作</h2><ol class="rule-list"><li>人工获取授权并录入种子房源，目标30条，不生成虚构真实房源。</li><li>核对文案、原帖、身份声明与租金，审核后发布。</li><li>复核举报与匹配结果，通过原平台联系双方。</li><li>在管理面板生成日报，复制到群，确认后标记已发送。</li></ol></section></div>`;
  $('#copy-rules').addEventListener('click',() => copy(`${$('#group-rules').innerText}\n看板：${config.base}\n房源：${config.base}/#submit\n求租：${config.base}/#demand\n举报：${config.base}/#report`));
}
async function myListings() {
  const current = navigation;
  let entries = [], storageAvailable = true;
  try {entries = savedOwners(localStorage,location.origin);} catch {storageAvailable = false;}
  const rows = [];
  for (const entry of entries) {
    try {
      const {listing} = await api(`/api/owner/${encodeURIComponent(entry.id)}`,{owner:entry.token});
      rows.push({entry,listing});
    } catch(e) {rows.push({entry,error:e.message});}
    if (current !== navigation) return;
  }
  app.innerHTML = `<div class="form-wrap">${head('我的房源','查看本浏览器保存的房源，包括待审核和已下架记录。修改信息后需重新审核。')}
    <div class="notice"><strong>房源管理依靠专属链接</strong><p>房源数据保存在云端，管理凭证保存在当前浏览器。本站未绑定微信身份，同一微信换手机或浏览器也不会自动找回房源。</p><p>换设备或清理浏览器数据后，直接打开保存的专属管理链接，或在下方「导入已有房源」中粘贴链接并验证。持有有效链接的人可以查看和修改该房源，请私下保存，勿发到群里或转交他人。</p></div>
    ${storageAvailable ? '' : '<p class="error">当前浏览器无法保存管理凭证，请使用专属管理链接直接打开房源。</p>'}
    <div class="form-actions"><a class="button dark" href="#submit">发布新房源</a><button class="button" id="refresh-mine">刷新房源</button></div>
    <section class="space" aria-label="已保存的房源">${rows.length ? rows.map(({entry,listing:l,error})=>`<article class="admin-card">
      ${l ? `${listingState(l)}<h3 class="space">${esc(l.小区 || '小区待补充')} · ${esc(l.户型 || '户型待补充')}</h3><p>月租：${l['月租（数字）'] ? `¥${esc(l['月租（数字）'])}`:'待补充'} · ${esc(buildingSummary(l))}<br>更新：${esc(fmt(l.更新时间))}</p><a class="button" href="${esc(entry.href)}">查看 / 编辑房源</a>` : `<h3>暂时无法读取房源</h3><p>${esc(error)}</p>`}
      <p class="mono">房源编号：${esc(entry.id)}</p><button class="text-button" data-forget="${esc(entry.id)}">从本浏览器移除管理凭证</button></article>`).join('') : '<div class="empty">本浏览器尚未保存房源。<br>新提交会自动加入；已提交的房源请在下方导入管理链接。</div>'}</section>
    <form class="form-card" id="import-owner"><h2>导入已有房源</h2><label class="field-label" for="owner-link">专属房源管理链接</label><textarea id="owner-link" name="link" required maxlength="1500" placeholder="粘贴提交成功时保存的完整专属管理链接"></textarea><p class="field-help">验证后，这条房源会加入当前浏览器的「我的房源」。每条房源分别保存和导入对应链接；小红书原帖链接不能用于编辑。丢失管理链接且原浏览器也无法使用时，请通过原平台联系管理员核验后重发，旧链接会失效。</p><div class="form-actions"><button type="submit" class="button dark">验证并导入</button></div><p class="error" role="alert"></p></form></div>`;
  $('#refresh-mine').addEventListener('click',()=>route());
  document.querySelectorAll('[data-forget]').forEach(b=>b.addEventListener('click',()=>{
    try {forgetOwner(localStorage,b.dataset.forget,location.origin);route();} catch {toast('无法更新本浏览器的管理凭证');}
  }));
  submitForm($('#import-owner'),async f=>{
    const entry = parseOwnerLink(f.get('link'),location.origin);
    await api(`/api/owner/${encodeURIComponent(entry.id)}`,{owner:entry.token});
    try {rememberOwner(localStorage,entry.href,location.origin);} catch {toast('无法保存在本浏览器，请保留专属链接');}
    location.hash = entry.href;
  });
}
async function ownerPage(rid,token) {
  const {listing:l} = await api(`/api/owner/${encodeURIComponent(rid)}`,{owner:token});
  let remembered = false;
  try {rememberOwner(localStorage,`${location.origin}/#owner/${rid}/${token}`,location.origin);remembered = true;} catch {}
  app.innerHTML = `<div class="form-wrap">${head('管理我的房源','查看、修改房源信息或更新出租状态。保存信息后重新进入待审核，审核通过才会公开。')}
    <p><a class="inline-link" href="#my-listings">返回我的房源 ↗</a></p>
    ${remembered ? '' : '<p class="error">本浏览器无法保存凭证，请保留本页专属链接。</p>'}
    <div class="form-card">${listingState(l)}<h2 class="space">${esc(l.小区 || '小区待补充')}</h2><p class="field-help">房源编号：${esc(rid)}<br>最近更新：${esc(fmt(l.更新时间))}</p>
    <div class="form-actions">
    ${['未出租','洽谈中'].includes(l.房源状态) ? '<button class="button" data-owner-status="洽谈中">正在洽谈</button><button class="button dark" data-owner-status="已出租">已出租，下架</button>':''}
    ${['洽谈中','已出租'].includes(l.房源状态) ? '<button class="button" data-owner-status="待审核">申请重新审核</button>':''}
    <button class="button" id="copy-owner-link">复制专属管理链接</button></div><p class="field-help">请将专属管理链接保存到个人收藏。换手机或浏览器后，直接打开链接，或进入「我的房源」→「导入已有房源」恢复管理；同一微信不会自动同步。持有有效链接的人可以查看和修改该房源，请勿发到群里或转交他人。修改信息会暂时退出公开看板。</p><p class="error" role="alert"></p></div>
    ${l.房源状态 === '虚假下架' ? '<div class="notice">房源已被管理员下架，请通过原平台联系管理员复核后再修改。</div>' : `<form id="owner-edit" class="form-card"><h2>编辑房源信息</h2>
    <p class="field-help">原帖链接：<a class="inline-link" href="${esc(l.来源链接)}" target="_blank" rel="noopener noreferrer">${esc(l.来源链接)}</a></p>
    ${extractionFields({...l,月租:l['月租（数字）']})}<div class="form-grid space">${select('房源身份（仍需人工核验）','房源类型',['房东直租','二房东','中介'],l.房源类型)}
    ${field('原平台联系链接','owner-contact','url',l['提交人联系方式（管理员可见）'],'placeholder="留空默认原帖"')}</div>
    <div class="space"><label class="field-label" for="owner-copy">完整房源文案（选填）</label><textarea id="owner-copy" name="copy" maxlength="10000">${esc(l['房源原文（管理员可见）'])}</textarea><p class="field-help">文案仅供持有本房源管理凭证的人和管理员核对，请移除手机号和微信号。保存文案不会自动覆盖上方字段，请一起核对。</p></div>
    <details class="space"><summary>查看提交时的分享原文</summary><p class="owner-original">${esc(l['分享原文（管理员可见）'] || '未提供')}</p></details>
    ${consent('我有权修改此房源，已核对信息并移除手机号、微信号，同意重新提交管理员审核。')}
    <div class="form-actions"><button type="submit" class="button dark">保存修改，重新提交审核</button></div><p class="error" role="alert"></p></form>`}</div>`;
  $('#copy-owner-link').addEventListener('click',()=>copy(`${location.origin}/#owner/${rid}/${token}`,'管理链接已复制，请保存到个人收藏，勿发到群里。'));
  if ($('#owner-edit')) submitForm($('#owner-edit'),async f=>{
    const fields = Object.fromEntries(f);
    fields['月租（数字）'] = fields.月租;delete fields.月租;
    fields['提交人联系方式（管理员可见）'] = fields['owner-contact'];delete fields['owner-contact'];
    fields['房源原文（管理员可见）'] = fields.copy;delete fields.copy;delete fields.consent;
    await api(`/api/owner/${encodeURIComponent(rid)}`,{method:'PATCH',owner:token,body:{fields,version:l._version,consent:f.get('consent')==='on'}});
    await ownerPage(rid,token);toast('修改已保存，等待管理员重新审核');
  });
  document.querySelectorAll('[data-owner-status]').forEach(b => b.addEventListener('click',async () => {
    b.disabled = true;
    try {await api(`/api/owner/${encodeURIComponent(rid)}`,{method:'PATCH',owner:token,body:{status:b.dataset.ownerStatus,version:l._version}});await ownerPage(rid,token);toast('状态已更新');}
    catch(e) {$('.error').textContent = e.message;b.disabled = false;}
  }));
}
async function demandPage(rid,token) {
  const result = await api(`/api/demand/${encodeURIComponent(rid)}`,{owner:token});
  const d = result.demand; listings = result.matches;
  app.innerHTML = `${head('我的求租与匹配','匹配仅基于已填写字段，不代表房源一定可租，请通过原平台确认。')}
    <div class="form-card"><span class="badge">${esc(d.需求状态)}</span>${result.member ? '<span class="badge pin">会员权益生效中</span>':''}
      <h2 class="space">${esc(d['意向区域（多选）'].join(' / '))} · 预算 ¥${esc(d['预算上限（数字）'])}</h2><p class="field-help">需求ID：${esc(rid)}${result.member ? ` · 权益至 ${esc(fmt(result.member.到期时间))}`:''}</p>
      <div class="form-actions"><button class="button" data-demand-status="待匹配">恢复匹配</button><button class="button" data-demand-status="意向对接">正在对接</button><button class="button dark" data-demand-status="已找到房子">已找到房子</button><button class="button" data-demand-status="失效">不再找房</button></div></div>
    <div class="results-head"><h2>符合偏好的房源 <span>${listings.length} 套</span></h2><span class="sort-label">${result.member ? '会员页面每分钟刷新':'重新打开页面可刷新'}</span></div>
    <div class="cards">${listings.length ? listings.map(card).join(''):'<div class="empty">暂无符合条件的在架房源。管理员会持续录入与匹配。</div>'}</div><div class="space"></div>`;
  wireCards();
  document.querySelectorAll('[data-demand-status]').forEach(b => b.addEventListener('click',async () => {
    try {await api(`/api/demand/${encodeURIComponent(rid)}`,{method:'PATCH',owner:token,body:{status:b.dataset.demandStatus}});await demandPage(rid,token);toast('需求状态已更新');}
    catch(e) {toast(e.message);}
  }));
  clearTimeout(refreshTimer);
  if (result.member && d.需求状态 === '待匹配') refreshTimer = setTimeout(() => {
    if (location.hash.includes(`demand/${rid}/`)) demandPage(rid,token).catch(e => toast(e.message));
  },60000);
}
async function admin() {
  if (!sessionStorage.getItem('adminToken')) {
    app.innerHTML = `<div class="form-wrap">${head('管理员工作台','审核房源、复核举报、处理匹配与权益。管理员密钥仅在当前浏览器会话保存。')}
      <form id="login-form" class="form-card">${config.demo ? '<div class="notice">本地演示使用公开演示密钥，正式模式必须配置独立随机密钥。</div>':''}
      ${field('管理员密钥','token','password',config.demoAdmin || '','required autocomplete="off"')}<div class="form-actions"><button type="submit" class="button dark">进入工作台</button></div></form></div>`;
    submitForm($('#login-form'),async f => {
      sessionStorage.setItem('adminToken',f.get('token'));
      try {await admin();} catch(e) {sessionStorage.removeItem('adminToken');throw e;}
    });
    return;
  }
  adminData = await api('/api/admin/dashboard',{admin:true});
  app.innerHTML = `<div class="top-actions">${head('管理员工作台','房源人工审核，匹配结果人工对接。消息队列可复制发送，外部服务接入状态可在设置中查看。')}<button id="logout" class="button space">退出</button></div>${notice()}
    <div class="metrics"><div class="metric"><span>待审核房源</span><strong>${adminData.listings.filter(l => l.房源状态 === '待审核').length}</strong></div>
    <div class="metric"><span>待复核举报</span><strong>${adminData.reports.filter(r => r.处理状态 === '待复核').length}</strong></div>
    <div class="metric"><span>待匹配需求</span><strong>${adminData.demands.filter(d => d.需求状态 === '待匹配').length}</strong></div><div class="metric"><span>待发送通知</span><strong>${adminData.events.filter(e => !e.sent_at).length}</strong></div></div>
    <p id="admin-feedback" role="status" aria-live="polite"></p><div class="admin-tabs">${[['listings','房源审核'],['demands','供需匹配'],['reports','举报复核'],['events','群消息队列'],['rights','权益台账'],['settings','接入设置']].map(([key,title]) => `<button data-tab="${key}" class="${activeTab === key ? 'active':''}">${title}</button>`).join('')}</div><div id="admin-content"></div>`;
  $('#logout').addEventListener('click',() => {sessionStorage.removeItem('adminToken');adminBatchResult = null;admin().catch(e => toast(e.message));});
  document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click',() => {activeTab = b.dataset.tab;renderAdminTab();document.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('active',x.dataset.tab === activeTab));}));
  renderAdminTab();
}
async function refreshStale(error) {
  if (error.status !== 409 && error.status !== 404) return;
  try {await admin();error.message += ' 列表已刷新，请关闭弹窗并核对当前记录后重试。';}
  catch {error.message += ' 刷新失败，请重新加载页面后核对。';}
}
async function adminAction(fn,button,message = '已保存') {
  const before = button?.textContent;
  if (button) {button.disabled = true;button.textContent = '正在处理…';}
  try {
    await fn();
    try {await admin();} catch {message += '，列表刷新失败，请重新加载页面。';}
    if ($('#admin-feedback')) $('#admin-feedback').textContent = message;
    toast(message);
  } catch(e) {
    await refreshStale(e);
    if ($('#admin-feedback')) {$('#admin-feedback').className = 'error';$('#admin-feedback').textContent = e.message;}
    toast(e.message);
  } finally {if (button) {button.disabled = false;button.textContent = before;}}
}
function confirmListingAction(l,permanent = false) {
  const title = permanent ? '永久删除房源' : '确认下架房源';
  $('#detail-content').innerHTML = `<h2>${title}</h2><p>${esc(l.小区 || '小区待补充')} · ${esc(l.房源ID)}</p>
    <p>${permanent ? '将从维格云永久删除这条房源及相关举报，清理匹配和旧通知。收款台账保留，旧房东管理链接失效，此操作无法撤销。删除成功后，同一原帖链接可以重新提交，仍需审核。' : '下架后租客无法在公开看板看到这条房源，记录仍保留。同一原帖链接仍不能重复提交；需要重新展示时由管理员复核并改回“未出租”。'}</p>
    <form id="confirm-listing-action">${permanent ? consent('我确认永久删除此房源，理解删除后无法恢复。') : ''}
      <div class="form-actions"><button type="button" class="button" id="cancel-listing-action">取消</button><button type="submit" class="button danger">${permanent ? '确认永久删除' : '确认下架'}</button></div><p class="error" role="alert"></p></form>`;
  $('#detail-dialog').showModal();
  $('#cancel-listing-action').addEventListener('click',() => $('#detail-dialog').close());
  submitForm($('#confirm-listing-action'),async () => {
    try {
      await api(`/api/admin/listings/${encodeURIComponent(l.房源ID)}`,{admin:true,method:permanent ? 'DELETE' : 'PATCH',
        body:permanent ? {confirm:true,version:l._version} : {status:'虚假下架',version:l._version}});
    } catch(e) {await refreshStale(e);throw e;}
    $('#detail-dialog').close();
    let message = permanent ? '已从维格云永久删除，可使用同一原帖链接重新提交审核。' : '房源已下架，记录仍保留。';
    try {await admin();} catch {message += ' 列表刷新失败，请重新加载页面。';}
    if ($('#admin-feedback')) $('#admin-feedback').textContent = message;
    toast(message);
  });
}
function confirmBatchApproval() {
  const pending = adminData.listings.filter(l => l.房源状态 === '待审核');
  if (!pending.length) return toast('当前没有待审核房源。');
  const snapshots = pending.map(l => ({id:l.房源ID,version:l._version}));
  $('#detail-content').innerHTML = `<h2>一键审核全部待审核房源</h2><p>本次共 ${pending.length} 条待审核房源，审核通过后变为「未出租」；其中房东直租房源会对租客公开。</p>
    <p>区域、小区、户型和月租均可留空，不影响审核通过。操作期间新增或修改的房源需另行核对。</p>
    <form id="batch-approval-form">${consent('我已核对本批房源及发布人身份或转租授权，确认批量审核。')}
      <div class="form-actions"><button type="button" class="button" id="cancel-batch-approval">取消</button><button type="submit" class="button dark">确认一键审核</button></div>
      <p class="field-help">正在处理时请等待结果；成功与跳过的数量会显示在审核列表。</p><p class="error" role="alert"></p></form>`;
  $('#detail-dialog').showModal();
  $('#cancel-batch-approval').addEventListener('click',() => $('#detail-dialog').close());
  submitForm($('#batch-approval-form'),async () => {
    const result = await api('/api/admin/listings/approve-all',{admin:true,method:'POST',body:{confirm:true,listings:snapshots}});
    adminBatchResult = result;
    $('#detail-dialog').close();
    let message = `审核通过 ${result.approved.length} 条，跳过 ${result.skipped.length} 条。`;
    try {await admin();} catch {renderAdminTab();message += ' 列表刷新失败，请重新加载。';}
    if ($('#admin-feedback')) $('#admin-feedback').textContent = message;
    toast(message);
  });
}
function renderAdminTab() {
  const target = $('#admin-content');
  if (activeTab === 'listings') {
    const list = [...adminData.listings].sort((a,b) => Number(b.房源状态 === '待审核')-Number(a.房源状态 === '待审核') || Number(pinInfo(b).active)-Number(pinInfo(a).active));
    const pendingCount = list.filter(l => l.房源状态 === '待审核').length;
    const batchResult = adminBatchResult ? `<div class="admin-batch-result" role="status"><strong>本次审核通过 ${adminBatchResult.approved.length} 条，跳过 ${adminBatchResult.skipped.length} 条</strong>
      ${adminBatchResult.skipped.length ? `<ul>${adminBatchResult.skipped.map(r => `<li>${esc(r.name)}（${esc(r.id)}）：${esc(r.reason)}</li>`).join('')}</ul>` : '<p>本批房源全部审核通过。</p>'}</div>` : '';
    target.innerHTML = `<div class="admin-review-tools"><div><strong>待审核 ${pendingCount} 条</strong><p class="field-help">区域、小区、户型和月租均可为空；已被修改的房源需重新核对。</p></div>
      <button id="approve-all" class="button dark" ${pendingCount ? '' : 'disabled'}>一键审核全部待审核房源</button></div>${batchResult}` + (list.map(l => `<article class="admin-card">${listingState(l)}<div class="admin-status"><span class="badge muted">${esc(l.房源类型)}</span>${l._demo ? '<span class="badge pin">示例</span>':''}${l.是否优选置顶 ? `<span class="badge pin">${esc(pinInfo(l).label)}${pinInfo(l).active ? l.置顶有效期 ? ` · 至 ${esc(fmt(l.置顶有效期))}` : ' · 持续至取消' : ''}</span>` : ''}</div>
      <h3 class="space">${esc(l.小区 || '小区待补充')} · ¥${esc(l['月租（数字）'] || '—')}</h3><p>${esc(l.区域)} · ${esc(l.户型)} · ${esc(l.地铁)}<br>房源ID：${esc(l.房源ID)}<br>备注：${esc(l.内部备注)}</p>
      ${l['分享原文（管理员可见）'] || l['房源原文（管理员可见）'] ? `<details class="space"><summary>查看原始分享和房源文案</summary><p>分享原文：</p><pre>${esc(l['分享原文（管理员可见）'] || '未提供')}</pre><p>完整房源文案：</p><pre>${esc(l['房源原文（管理员可见）'] || '未提供；分享标题不代表完整正文')}</pre></details>` : ''}
      ${l.来源链接 ? `<a href="${esc(l.来源链接)}" target="_blank" rel="noopener noreferrer">核对原帖 ↗</a>`:''}<div class="actions"><button class="button small" data-edit="${esc(l.房源ID)}">核对 / 修改字段</button>
      <button class="button dark small" data-status="未出租" data-id="${esc(l.房源ID)}" ${l.房源状态 === '未出租' ? 'disabled' : ''}>${l.房源状态 === '未出租' ? '已上架' : ['虚假下架','已出租','洽谈中'].includes(l.房源状态) ? '重新上架' : '审核通过'}</button><button class="button small" data-status="已出租" data-id="${esc(l.房源ID)}" ${l.房源状态 === '已出租' ? 'disabled' : ''}>标记已租</button>
      <button class="button small danger" data-status="虚假下架" data-id="${esc(l.房源ID)}" ${l.房源状态 === '虚假下架' ? 'disabled' : ''}>${l.房源状态 === '虚假下架' ? '已下架' : '下架'}</button>
      <button class="button small" data-pin="true" data-id="${esc(l.房源ID)}" ${pinInfo(l).active || l.房源状态 !== '未出租' || l.房源类型 !== '房东直租' ? 'disabled' : ''} title="审核通过的在架直租房源可置顶，持续至管理员取消">置顶展示</button>
      <button class="button small" data-pin="false" data-id="${esc(l.房源ID)}" ${l.是否优选置顶 ? '' : 'disabled'}>取消置顶</button>
      <button class="button small danger" data-delete="${esc(l.房源ID)}">永久删除</button><button class="button small" data-recover-owner="${esc(l.房源ID)}">重发房东管理链接</button></div></article>`).join('') || '<div class="empty">还没有房源。请先提交真实房源。</div>');
    $('#approve-all').addEventListener('click',confirmBatchApproval);
    document.querySelectorAll('[data-pin]').forEach(b => b.addEventListener('click',() => {
      const l = adminData.listings.find(l => l.房源ID === b.dataset.id);
      const pinned = b.dataset.pin === 'true';
      adminAction(() => api(`/api/admin/listings/${encodeURIComponent(l.房源ID)}/pin`,{admin:true,method:'PATCH',body:{pinned,version:l._version}}),b,pinned ? '房源已置顶，将优先展示。' : '已取消置顶，恢复普通排序。');
    }));
    document.querySelectorAll('[data-status]').forEach(b => b.addEventListener('click',() => {
      const l = adminData.listings.find(l => l.房源ID === b.dataset.id);
      if (b.dataset.status === '虚假下架') return confirmListingAction(l);
      if (b.dataset.status === '未出租' && ['虚假下架','已出租','洽谈中'].includes(l.房源状态)) return editListing(l,true);
      adminAction(() => api(`/api/admin/listings/${l.房源ID}`,{admin:true,method:'PATCH',body:{status:b.dataset.status,version:l._version}}),b);
    }));
    document.querySelectorAll('[data-delete]').forEach(b=>b.addEventListener('click',()=>confirmListingAction(adminData.listings.find(l=>l.房源ID===b.dataset.delete),true)));
    document.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click',() => editListing(adminData.listings.find(l => l.房源ID === b.dataset.edit))));
    document.querySelectorAll('[data-recover-owner]').forEach(b=>b.addEventListener('click',()=>recoverOwnerLink(adminData.listings.find(l=>l.房源ID===b.dataset.recoverOwner))));
  }
  if (activeTab === 'reports') {
    target.innerHTML = adminData.reports.map(r => {
      const l = adminData.listings.find(l => l.房源ID === r.关联房源);
      return `<article class="admin-card"><span class="badge">${esc(r.处理状态)}</span><h3 class="space">${esc(r.反馈类型)} · ${esc(l?.小区 || r.关联房源)}</h3><p>${esc(r.反馈描述 || '未填写描述')}<br>${esc(r.反馈人昵称)} · ${esc(fmt(r.反馈时间))}</p>${l?.来源链接 ? `<a href="${esc(l.来源链接)}" target="_blank" rel="noopener noreferrer">查看原帖</a>`:''}
      ${r.处理状态 === '待复核' ? `<div class="actions"><button class="button dark small" data-resolve="确认下架" data-id="${esc(r.反馈ID)}">确认下架</button><button class="button small" data-resolve="核验正常" data-id="${esc(r.反馈ID)}">核验正常</button></div>`:''}</article>`;
    }).join('') || '<div class="empty">目前没有举报反馈。</div>';
    document.querySelectorAll('[data-resolve]').forEach(b => b.addEventListener('click',() => adminAction(() => api(`/api/admin/reports/${b.dataset.id}`,{admin:true,method:'PATCH',body:{status:b.dataset.resolve}}))));
  }
  if (activeTab === 'demands') {
    target.innerHTML = adminData.demands.map(d => {
      const pair = adminData.pairs.filter(p => p.demand_id === d.需求ID);
      return `<article class="admin-card"><span class="badge">${esc(d.需求状态)}</span>${d._member ? '<span class="badge pin">会员优先对接</span>':''}<h3 class="space">${esc(d['意向区域（多选）'].join('/'))} · 预算 ¥${esc(d['预算上限（数字）'])}</h3>
      <p>${esc(d.期望户型)} · ${d.是否接受合租 ? '接受合租':'不接受合租'} · ${esc(d.宠物要求)} · ${esc(d.意向地铁 || '地铁不限')}<br>需求ID：${esc(d.需求ID)}</p>
      <a href="${esc(d.租客联系方式)}" target="_blank" rel="noopener noreferrer">原平台联系租客 ↗</a><p>匹配房源：${pair.length ? pair.map(p => esc(adminData.listings.find(l => l.房源ID === p.listing_id)?.小区 || p.listing_id)).join('、'):'暂无'}</p></article>`;
    }).join('') || '<div class="empty">还没有求租需求。</div>';
  }
  if (activeTab === 'events') {
    target.innerHTML = `<div class="form-actions"><button id="digest" class="button dark">生成今日房源汇总</button><span class="field-help">普通微信群：复制文案 → 手动发送 → 标记已发送</span></div><div class="space"></div>` +
      adminData.events.map(e => `<article class="admin-card"><span class="badge ${e.sent_at ? 'muted':''}">${e.sent_at ? '已发送':'待发送'}</span><pre>${esc(e.message)}</pre>${e.error ? `<p class="urgent">${esc(e.error)}</p>`:''}<div class="actions"><button class="button small" data-copy-event="${esc(e.id)}">复制文案</button>${!e.sent_at ? `<button class="button small dark" data-sent="${esc(e.id)}">确认已手工发送</button>`:''}</div></article>`).join('');
    $('#digest').addEventListener('click',() => adminAction(() => api('/api/admin/digest',{admin:true,method:'POST'})));
    document.querySelectorAll('[data-copy-event]').forEach(b => b.addEventListener('click',() => copy(adminData.events.find(e => e.id === b.dataset.copyEvent).message)));
    document.querySelectorAll('[data-sent]').forEach(b => b.addEventListener('click',() => adminAction(() => api(`/api/admin/events/${b.dataset.sent}`,{admin:true,method:'PATCH',body:{sent:true}}))));
  }
  if (activeTab === 'rights') {
    target.innerHTML = `<form id="rights-form" class="form-card"><h2>开通已收款 / 赠送权益</h2><div class="form-grid">
      ${field('用户昵称 *','nickname','text','','required')}${select('权益类型','type',['租客月会员','置顶7天','置顶14天','文案优化'])}
      ${field('绑定房源ID（置顶必填）','listingId')}${field('绑定需求ID（月会员必填）','demandId')}
      <div class="full">${field('支付备注 / 赠送依据 *','note','text','','required placeholder="线下收款流水别名或有效UGC依据，不含私人信息"')}</div></div>
      <label class="check space"><input type="checkbox" name="gift">有效UGC赠送3天会员（仅月会员）</label>
      ${consent('已人工核对收款或赠送依据，确认开通权益。')}<div class="form-actions"><button type="submit" class="button dark">登记并开通</button></div></form>
      <div class="form-card table-wrap"><table><thead><tr><th>用户</th><th>权益</th><th>生效时间</th><th>到期时间</th><th>房源</th><th>备注</th></tr></thead><tbody>${adminData.rights.map(r => `<tr><td>${esc(r.用户昵称)}</td><td>${esc(r.权益类型)}</td><td>${esc(fmt(r.生效时间))}</td><td>${r.到期时间 ? esc(fmt(r.到期时间)):'单次服务'}</td><td>${esc(r.绑定房源 || '—')}</td><td>${esc(r.支付备注)}</td></tr>`).join('')}</tbody></table></div>`;
    submitForm($('#rights-form'),async f => {await api('/api/admin/rights',{admin:true,method:'POST',body:{...Object.fromEntries(f),gift:f.get('gift') === 'on',paymentConfirmed:f.get('consent') === 'on'}});await admin();toast('权益已开通');});
  }
  if (activeTab === 'settings') {
    const i = adminData.integrations;
    target.innerHTML = `<div class="form-card"><h2>外部服务状态</h2>
      ${[['信息提取',i.ai ? 'AI解析已配置（须实测密钥）':'免费规则提取已启用，无需AI密钥'],['维格表',`${Object.values(i.vika).filter(Boolean).length}/4 张表已配置（须实测权限）`],['n8n自动化密钥',i.automation ? '已配置，需导入并启用工作流':'未配置'],['企业微信群机器人',i.wecom ? '已配置（须实测Webhook）':'未配置，普通微信群人工复制发送']].map(([name,status]) => `<div class="integration-row"><strong>${esc(name)}</strong><span>${esc(status)}</span></div>`).join('')}
      <div class="form-actions"><button id="sync-vika" class="button dark">拉取维格房源并同步四表</button></div><p class="field-help">Vika作为运营镜像与表单入口；SQLite承担权限、去重与可靠消息队列。首次远端导入强制待审核，本地待同步修改优先。远端只回读房源状态，字段更正请在本工作台操作。</p><p id="sync-result" class="field-help"></p>
      <h2 class="section-label">待同步 / 失败记录</h2>${adminData.syncJobs.length ? adminData.syncJobs.map(j => `<p class="field-help">${esc(j.record_id)} · ${esc(j.error || '等待接入维格表后同步')}</p>`).join(''):'<p class="field-help">无待同步记录。</p>'}
      <h2 class="section-label">最近操作记录</h2>${adminData.audit.slice(0,15).map(a => `<p class="field-help">${esc(fmt(a.created_at))} · ${esc(a.action)} · ${esc(a.record_id)}</p>`).join('')}</div>`;
    $('#sync-vika').addEventListener('click',async e => {
      e.currentTarget.disabled = true;
      try {const r = await api('/api/admin/sync',{admin:true,method:'POST'});$('#sync-result').textContent = `新增 ${r.imported} 条，更新 ${r.updated} 条；推送 ${r.push.synced} 条；失败 ${r.errors.length+r.push.errors.length} 条。${r.errors.map(x => x.error).join('；')}`;}
      catch(e) {$('#sync-result').textContent = e.message;}
      finally {$('#sync-vika').disabled = false;}
    });
  }
}
function recoverOwnerLink(l) {
  $('#detail-content').innerHTML = `<h2>重发房东管理链接</h2><p class="field-help">${esc(l.小区)} · ${esc(l.房源ID)}</p><p>先通过原平台私信核验申请人确为该房源提交人。生成新链接后，旧链接及旧设备保存的凭证立即失效。</p><form id="recover-owner-form">${consent('我已通过原平台核验申请人身份，确认可以重发该房源管理链接。')}<div class="form-actions"><button type="submit" class="button dark">核验完成，生成新链接</button></div><p class="error" role="alert"></p></form>`;
  $('#detail-dialog').showModal();
  submitForm($('#recover-owner-form'),async f=>{
    const result = await api(`/api/admin/listings/${l.房源ID}/owner-link`,{admin:true,method:'POST',body:{identityVerified:f.get('consent')==='on',version:l._version}});
    await admin();
    $('#detail-content').innerHTML = `<h2>新管理链接已生成</h2><p>仅通过原平台私信交给已核验的房东，并提醒其私下保存。持有有效链接的人可以管理此房源，请勿发到群里；旧链接已失效。</p><input aria-label="新房东管理链接" readonly value="${esc(result.manageUrl)}"><div class="form-actions"><button class="button dark" id="copy-recovered-owner">复制新链接</button></div>`;
    $('#copy-recovered-owner').addEventListener('click',()=>copy(result.manageUrl));
  });
}
function editListing(l,relist = false) {
  $('#detail-content').innerHTML = `<h2>${relist ? '核对并重新上架' : '核对房源字段'}</h2>${listingState(l)}
    ${relist ? '<p>请先核验房源仍真实可租。区域、小区、户型和月租可留空。保存后状态改为“未出租”，保留原房源编号；房东直租会重新出现在公开看板。</p>' : ''}
    <form id="edit-form">${extractionFields({...l,月租:l['月租（数字）']})}<div class="form-grid space">
    ${select('房源类型','房源类型',['房东直租','二房东','中介'],l.房源类型)}${select('状态','房源状态',['待审核','未出租','洽谈中','已出租','虚假下架'],relist ? '未出租' : l.房源状态,relist ? 'disabled' : '')}
    <div class="full">${field('内部备注（仅管理员）','内部备注','text',l.内部备注)}</div></div>${relist ? consent('我已核验房源真实且仍可出租，确认以上信息准确，同意重新上架。') : ''}<div class="form-actions"><button type="submit" class="button dark">${relist ? '确认重新上架' : '保存审核结果'}</button></div></form>`;
  $('#detail-dialog').showModal();
  submitForm($('#edit-form'),async f => {
    const fields = Object.fromEntries(f); fields['月租（数字）'] = fields.月租; delete fields.月租;
    delete fields.consent;
    try {await api(`/api/admin/listings/${l.房源ID}`,{admin:true,method:'PATCH',body:{fields,status:relist ? '未出租' : fields.房源状态,version:l._version}});}
    catch(e) {await refreshStale(e);throw e;}
    $('#detail-dialog').close();await admin();
    const message = relist ? (fields.房源类型 === '房东直租' ? '已重新上架，当前状态：未出租。' : '当前状态已改为未出租；非房东直租不进入公开看板。') : '已保存审核结果';
    $('#admin-feedback').textContent = message;toast(message);
  });
}
let navigation = 0;
async function route() {
  const current = ++navigation;
  clearTimeout(refreshTimer);
  if ($('#detail-dialog').open) $('#detail-dialog').close();
  const [rawPage,rid,token] = location.hash.slice(1).split('/');
  const page = rawPage || 'home';
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('active',a.dataset.nav === page));
  app.innerHTML = '<div class="loading">正在加载…</div>';
  window.scrollTo(0,0);
  try {
    if (page === 'home') home();
    else if (page === 'board') await board();
    else if (page === 'submit') submitListing();
    else if (page === 'my-listings') await myListings();
    else if (page === 'demand' && rid && token) await demandPage(rid,token);
    else if (page === 'demand') demandForm();
    else if (page === 'report') reportForm(rid);
    else if (page === 'services') services();
    else if (page === 'rules') rules();
    else if (page === 'owner' && rid && token) await ownerPage(rid,token);
    else if (page === 'admin') await admin();
    else app.innerHTML = '<div class="empty">页面不存在。<br><a class="button space" href="#board">返回看板</a></div>';
  } catch(e) {
    if (navigation !== current) return;
    app.innerHTML = `<div class="empty"><strong>暂时无法打开</strong>${esc(e.message)}<br><a class="button space" href="#board">返回看板</a>${page === 'admin' ? '<button class="button space" id="retry-login">重新登录</button>':''}</div>`;
    $('#retry-login')?.addEventListener('click',() => {sessionStorage.removeItem('adminToken');admin().catch(e => toast(e.message));});
  }
}
$('.dialog-close').addEventListener('click',() => $('#detail-dialog').close());
$('#detail-dialog').addEventListener('click',e => {if (e.target === $('#detail-dialog')) $('#detail-dialog').close();});
window.addEventListener('hashchange',route);
try {config = await api('/api/config');await route();} catch(e) {app.innerHTML = `<div class="empty">服务连接失败：${esc(e.message)}</div>`;}
