import { $, $$, state, api, escapeHTML, list, tags, facetLabel, niceText, sourceLink, toast, message, busy, empty, openDialog, closeDialog } from './core.js';
import { currentPayload } from './studio.js';

const kindNames = { plugin: '咨询插件', product: '实体商品', work: '香气作品' };
const statusNames = { draft: '草稿', pending: '待审核', approved: '已通过', rejected: '已退回', withdrawn: '已撤下' };
const market = { items: [], official: null, mine: [], mineLoaded: false, mineFailed: false, orders: [], review: [], entitlements: new Set(), request: 0, editing: null, checkout: null, consultation: null, consultRequest: 0, inviteRequest: 0, latestInvite: null, producerVisible: false, ready: false };
const isOPC = () => ['/opc', '/opc/'].includes(location.pathname);
const canProduce = () => isOPC() && state.user?.opc_access === true;
const canReview = () => canProduce() && state.user?.role === 'manager';
const currentAccount = () => ({ version: state.accountVersion, user: state.user?.id || '', opcAccess: state.user?.opc_access === true, openDemo: Boolean(state.openDemo) });
const isCurrent = token => token.version === state.accountVersion && token.user === (state.user?.id || '') && token.opcAccess === (state.user?.opc_access === true) && token.openDemo === Boolean(state.openDemo);
const money = cents => `¥${(Number(cents || 0) / 100).toFixed(2)}`;
const date = value => value ? new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
const getItem = id => market.items.find(item => item.id === id);
const getOwned = id => market.mine.find(item => item.id === id);
const setHTML = (selector, html) => { const node = $(selector); if (node) node.innerHTML = html; };
const action = (name, id, label, style = 'secondary') => `<button type="button" class="button ${style}" data-market-action="${name}" data-id="${escapeHTML(id)}">${escapeHTML(label)}</button>`;

function card(item, preview = false) {
  const official = item.id === 'official';
  const entitled = market.entitlements.has(item.id);
  const label = official ? '官方插件 · 免费' : kindNames[item.kind] || '作品';
  const glyph = item.kind === 'plugin' ? (official ? '案' : '咨') : item.kind === 'product' ? '香' : '作';
  let buttons = '';
  if (!preview) {
    if (official) buttons = '<button type="button" class="button primary" data-go="studio">打开官方调香台</button>';
    else if (item.kind === 'plugin') buttons = action('use-plugin', item.id, entitled ? '打开咨询工具' : Number(item.price_cents) > 0 ? '选择并购买插件' : '打开咨询工具', 'primary');
    else if (item.kind === 'product') buttons = action('buy', item.id, '选购这件商品', 'primary');
    else buttons = action('view-work', item.id, '查看作品', 'secondary');
  }
  const priceLabel = item.kind === 'work' ? '数字设计' : Number(item.price_cents) > 0 ? `${money(item.price_cents)}${item.kind === 'plugin' ? ' / 当前版本' : ''}` : item.kind === 'plugin' ? '免费体验' : '¥0.00';
  return `<article class="market-card ${preview ? 'preview' : ''} ${official ? 'official-card' : ''}"><div class="market-art ${item.kind === 'plugin' ? 'plugin' : 'physical'}" aria-hidden="true">${glyph}</div><div class="market-card-body"><div class="market-card-head"><span class="market-kind">${escapeHTML(label)}</span>${entitled && !preview ? '<span class="market-status approved">已购当前版本</span>' : ''}</div><h3>${escapeHTML(item.title || '未命名')}</h3><p>${escapeHTML(item.summary || '作者还未填写介绍。')}</p><div class="market-meta">${tags(item.facets)}<span class="market-author">${escapeHTML(item.author || item.owner_name || '创作者')}</span></div><div class="market-card-head"><span class="market-price">${escapeHTML(priceLabel)}</span>${preview ? '<span class="subtle">公开卡片预览</span>' : ''}</div>${buttons ? `<div class="market-actions">${buttons}</div>` : ''}</div></article>`;
}

function renderPublic() {
  const official = market.official || { id: 'official', kind: 'plugin', title: '官方调香台', summary: '挑选材料，调整主次与偏好，再比较两份构图。', author: '合香', price_cents: 0, facets: [] };
  setHTML('#plugin-grid', card(official) + market.items.filter(item => item.kind === 'plugin').map(item => card(item)).join(''));
  const products = market.items.filter(item => item.kind === 'product');
  const works = market.items.filter(item => item.kind === 'work');
  const legacy = $('#home-products'); if (legacy) { legacy.dataset.hasMarketProducts = String(products.length > 0); legacy.closest('section').hidden = !state.products.length && products.length > 0; }
  setHTML('#market-products', products.length ? products.map(item => card(item)).join('') : empty('商品还在准备中', '创作者上架后，会出现在这里。'));
  setHTML('#market-works', works.length ? works.map(item => card(item)).join('') : empty('等一份新作品', '创作者可以公开设计介绍，并关联已经上架的商品。'));
  const picks = ['product', 'plugin', 'work'].map(kind => market.items.find(item => item.kind === kind)).filter(Boolean);
  setHTML('#home-market-picks', picks.length ? picks.map(item => card(item)).join('') : empty('从官方调香台开始', '市场作品上架后，这里会展示可体验的插件与商品。', '<button type="button" class="button secondary" data-go="studio">开始体验</button>'));
}

export function renderMarketRecommendations(items) {
  const products = list(items).filter(item => item.kind === 'product' && item.published);
  for (const item of products) { const index = market.items.findIndex(current => current.id === item.id); if (index < 0) market.items.push(item); else market.items[index] = item; }
  return products.length ? `<section><h3>相关香品 · 模拟选购</h3><p class="fine-note">按公开资料方向推荐；配方和实际气味未验证，不能保证满足所有排除条件。</p><div class="market-grid">${products.map(item => card(item)).join('')}</div></section>` : '';
}

export function renderMarketplaceAccess() {
  const loggedIn = Boolean(state.user);
  const producer = canProduce();
  if (!producer && market.producerVisible) clearProducerState();
  market.producerVisible = producer;
  const auth = $('#opc-auth-message');
  if (auth) {
    auth.hidden = Boolean(state.openDemo) || !isOPC() || loggedIn;
    auth.innerHTML = state.openDemo ? '' : '<h2>进入开发者工作台</h2><p>先登录你的账号，再通过邀请码开通开发者权限。</p><button type="button" class="button primary" data-action="login">登录 / 注册</button>';
  }
  if ($('#opc-activation')) $('#opc-activation').hidden = Boolean(state.openDemo) || !isOPC() || !loggedIn || producer;
  if ($('#opc-content')) $('#opc-content').hidden = !producer;
  if ($('#opc-review')) $('#opc-review').hidden = !canReview();
  if (!canReview()) { market.review = []; market.latestInvite = null; setHTML('#opc-review', ''); }
  if (state.openDemo) { market.latestInvite = null; setHTML('#opc-invite-created', ''); }
  if (!loggedIn) setHTML('#market-orders', state.openDemo ? empty('演示购买记录正在加载', '用户端入口准备完成后，可以继续模拟选购。') : empty('你的演示订单', '登录后查看模拟购买记录与插件使用权限。', '<button type="button" class="button primary" data-action="login">登录 / 注册</button>'));
  renderProducerSummary();
}

export function renderMarketplaceAssets() {
  if (!state.user) {
    setHTML('#me-plugin-assets', state.openDemo ? empty('用户端资产正在加载', '入口准备完成后，会在这里显示已购咨询插件。') : empty('登录后查看你的插件', '已购买的咨询工具会集中在这里。', '<button type="button" class="button primary" data-action="login">登录 / 注册</button>'));
    setHTML('#me-order-summary', state.openDemo ? '<p class="fine-note">演示购买记录正在加载。</p>' : '<p class="fine-note">登录后查看个人演示购买记录。</p>');
    return;
  }
  const plugins = market.items.filter(item => item.kind === 'plugin' && Number(item.price_cents) > 0 && market.entitlements.has(item.id));
  setHTML('#me-plugin-assets', plugins.length ? plugins.map(item => card(item)).join('') : empty('还没有可用的已购插件', state.openDemo ? '用户端完成模拟购买后，会在这里显示当前版本的使用入口。' : '选购专业咨询工具后，会在这里显示当前版本的使用入口。', '<button type="button" class="button secondary" data-go="plugins">浏览咨询插件</button>'));
  const paid = market.orders.filter(order => order.status === 'paid').length;
  const pending = market.orders.filter(order => order.status === 'pending').length;
  setHTML('#me-order-summary', `<div class="market-meta"><span>模拟已支付 ${paid} 笔</span><span>待模拟支付 ${pending} 笔</span></div>${market.orders.slice(0, 3).map(order => `<article class="opc-record"><div class="opc-record-head"><h3>${escapeHTML(order.title)}</h3><span class="market-status ${order.status === 'paid' ? 'approved' : 'pending'}">${order.status === 'paid' ? '模拟已支付' : '待模拟支付'}</span></div><div class="market-meta"><span>${money(order.price_cents)}</span><span>${escapeHTML(date(order.created_at))}</span></div></article>`).join('')}${market.orders.length ? '' : '<p class="fine-note">还没有演示订单，可以从一件香品或咨询插件开始。</p>'}<button type="button" class="button secondary" data-go="orders">查看全部购买记录</button>`);
}

function itemState(item) {
  return `<span class="market-status ${escapeHTML(item.status || 'draft')}">${escapeHTML(item.published ? item.kind === 'work' ? '已公开' : '已上架' : statusNames[item.status] || '草稿')}</span>`;
}

function renderMine() {
  renderProducerSummary();
  if (!canProduce()) { setHTML('#opc-items', ''); return; }
  setHTML('#opc-items', market.mine.length ? market.mine.map(item => {
    let controls = action('preview-item', item.id, '公开预览', 'quiet') + action('edit-item', item.id, '编辑', 'quiet');
    if (item.published) controls += action('withdraw', item.id, item.kind === 'work' ? '撤下作品' : '撤下', 'secondary');
    else if (item.kind !== 'plugin' || item.status === 'approved') controls += action('publish', item.id, item.kind === 'work' ? '公开作品' : '上架', 'primary');
    else if (item.status !== 'pending') controls += action('submit', item.id, '提交插件审核', 'primary');
    return `<article class="opc-record" data-market-item="${escapeHTML(item.id)}"><div class="opc-record-head"><div><span class="market-kind">${escapeHTML(kindNames[item.kind])}</span><h3>${escapeHTML(item.title)}</h3></div>${itemState(item)}</div><p>${escapeHTML(item.summary)}</p><div class="market-meta"><span>${item.kind === 'work' ? '数字设计' : money(item.price_cents)}</span><span>版本 ${Number(item.revision)}</span><span>${escapeHTML(date(item.updated_at))}</span></div>${item.review_note ? `<p class="notice ${item.status === 'rejected' ? 'danger' : ''}">审核意见：${escapeHTML(item.review_note)}</p>` : ''}${item.status === 'pending' ? '<p class="fine-note">已提交平台审核。通过后由你决定何时上架。</p>' : ''}<div class="market-actions">${controls}</div></article>`;
  }).join('') : empty('准备你的第一件作品', '先保存草稿，再查看公开预览；插件需要经过平台审核。'));
  renderProductLinks(); updateFormKind();
}

function clearProducerState() {
  market.mine = []; market.mineLoaded = false; market.mineFailed = false; market.review = []; market.editing = null; market.latestInvite = null; market.producerVisible = false; market.inviteRequest += 1;
  for (const selector of ['#opc-items', '#opc-review', '#opc-invite-created', '#market-preview-content']) setHTML(selector, '');
  $('#opc-invite-form')?.reset();
  for (const selector of ['#opc-form-message', '#opc-invite-message', '#opc-invite-admin-message']) message(selector, '');
  closeDialog('#market-preview-dialog'); resetForm();
}

function renderProducerSummary() {
  if (!isOPC()) { setHTML('#opc-workbench-summary', ''); return; }
  if (!canProduce()) {
    setHTML('#opc-workbench-summary', state.openDemo ? `<p class="fine-note">${state.user ? '开发者演示入口暂不可用，请刷新后重试。' : '开发者演示入口正在加载，请稍后。'}</p>` : '');
    return;
  }
  if (!market.mineLoaded) { setHTML('#opc-workbench-summary', `<p class="fine-note">${market.mineFailed ? '开发端内容暂不可用，请刷新后重试。' : '正在读取开发端内容…'}</p>`); return; }
  const stats = [['实体商品', market.mine.filter(item => item.kind === 'product').length], ['咨询插件', market.mine.filter(item => item.kind === 'plugin').length], ['已公开供给', market.mine.filter(item => item.published).length]];
  setHTML('#opc-workbench-summary', stats.map(([label, count]) => `<article class="opc-stat"><span>${label}</span><strong>${count}</strong></article>`).join(''));
}

function revokeProducerAccess(error) {
  if (error.code !== 'opc_access_required' || !state.user) return false;
  state.user = { ...state.user, opc_access: false };
  clearProducerState(); renderMarketplaceAccess();
  document.dispatchEvent(new Event('account:changed'));
  document.dispatchEvent(new Event('opc:access-changed'));
  toast(state.openDemo ? '开发者演示入口暂不可用，请刷新后重试。' : '当前账号的开发者权限已失效，请重新核对访问资格。');
  return true;
}

function renderCreatedInvite() {
  const invite = market.latestInvite;
  setHTML('#opc-invite-created', !state.openDemo && canReview() && invite ? `<div class="field"><label for="opc-created-invite-code">新生成的开发者邀请码</label><input id="opc-created-invite-code" readonly value="${escapeHTML(invite.code)}"><p class="fine-note">有效期至 ${escapeHTML(date(invite.expires_at))}，兑换一次后失效。刷新页面后无法重新查看完整码。</p></div><button type="button" class="button quiet" data-market-action="copy-invite">复制邀请码</button>` : '');
}

async function redeemInvite(form) {
  if (state.openDemo || !isOPC() || !state.user || state.user.opc_access === true) return;
  const code = $('#opc-invite-code')?.value.trim() || '';
  if (!code) { message('#opc-invite-message', '请输入开发者邀请码。', 'danger'); return; }
  const request = ++market.inviteRequest; const token = currentAccount();
  await busy($('button[type=submit]', form), '正在开通…', async () => {
    try {
      const result = await api('/api/opc/redeem', { method: 'POST', body: { code } });
      if (!isCurrent(token) || request !== market.inviteRequest || !isOPC()) return;
      if (result.user?.id !== state.user.id || result.user?.opc_access !== true || result.opc_access !== true) throw new Error('未收到有效的开发者权限，请刷新账号状态后重试。');
      state.user = result.user; form.reset(); renderMarketplaceAccess();
      document.dispatchEvent(new Event('account:changed'));
      document.dispatchEvent(new Event('opc:access-changed'));
      toast('开发者权限已开通，可以准备作品与商品。');
    } catch (error) { if (isCurrent(token) && request === market.inviteRequest) message('#opc-invite-message', error.message, 'danger'); }
  });
}

async function generateInvite(button) {
  if (state.openDemo || !canReview()) return;
  const request = ++market.inviteRequest; const token = currentAccount();
  await busy(button, '生成中…', async () => {
    try {
      const result = await api('/api/opc/invites', { method: 'POST', body: {} });
      if (!isCurrent(token) || request !== market.inviteRequest || !canReview()) return;
      if (typeof result.code !== 'string' || !result.code || typeof result.expires_at !== 'string') throw new Error('未收到有效的邀请码，请刷新后重试。');
      market.latestInvite = { code: result.code, expires_at: result.expires_at }; renderCreatedInvite();
      message('#opc-invite-admin-message', '邀请码已生成，请在离开页面前自行保存。', 'success');
    } catch (error) { if (isCurrent(token) && request === market.inviteRequest) message('#opc-invite-admin-message', error.message, 'danger'); }
  });
}

async function copyInvite() {
  if (state.openDemo || !canReview() || !market.latestInvite) return;
  const token = currentAccount(); const code = market.latestInvite.code;
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard_unavailable');
    await navigator.clipboard.writeText(code);
    if (isCurrent(token) && canReview()) toast('邀请码已复制到本机剪贴板。');
  } catch {
    if (!isCurrent(token) || !canReview()) return;
    $('#opc-created-invite-code')?.select(); toast('请复制已选中的邀请码。');
  }
}

function renderReview() {
  const node = $('#opc-review'); if (!node) return;
  node.hidden = !canReview();
  if (node.hidden) { node.innerHTML = ''; return; }
  const invitePanel = state.openDemo ? '' : `<section class="panel"><div class="panel-heading"><h2>开发者邀请码</h2><button type="button" class="button secondary" data-market-action="generate-invite">生成邀请码</button></div><p class="fine-note">每个邀请码可开通一个开发者账号，生成后 72 小时内有效。仅本次显示完整邀请码。</p><div id="opc-invite-created"></div><div id="opc-invite-admin-message" class="notice" hidden></div></section>`;
  node.innerHTML = `${invitePanel}<div class="section-heading"><div><p class="eyebrow">平台管理员</p><h2>插件审核</h2></div><button type="button" class="text-button" data-market-action="refresh">刷新</button></div><p class="fine-note">查看公开介绍与咨询配置，审核通过后仍需创作者自行上架。</p>${market.review.length ? market.review.map(item => `<article class="review-card" data-market-review="${escapeHTML(item.id)}"><div class="opc-record-head"><h3>${escapeHTML(item.title)}</h3>${itemState(item)}</div><p>${escapeHTML(item.summary)}</p><p class="market-meta">${escapeHTML(item.author || item.owner_name)} · ${money(item.price_cents)} · 版本 ${Number(item.revision)}</p><details><summary>查看咨询工具配置</summary><p class="consult-answer">${escapeHTML(item.instructions || '未填写')}</p></details><div class="field"><label for="market-review-${escapeHTML(item.id)}">审核意见</label><textarea id="market-review-${escapeHTML(item.id)}" data-review-note rows="2" maxlength="1000" placeholder="退回时写明需要修改的内容"></textarea></div><div class="market-actions">${action('approve', item.id, '通过审核', 'primary')}${action('reject', item.id, '退回修改', 'quiet')}</div></article>`).join('') : empty('暂时没有待审插件', '创作者提交后会出现在这里。')}`;
  renderCreatedInvite();
}

function renderOrders() {
  if (!state.user) { renderMarketplaceAccess(); return; }
  setHTML('#market-orders', market.orders.length ? market.orders.map(order => {
    const item = getItem(order.item_id);
    const usable = order.kind === 'plugin' && market.entitlements.has(order.item_id);
    let controls = '';
    if (order.status === 'pending') controls = action('open-order', order.id, '继续模拟支付', 'primary');
    else if (usable) controls = action('use-plugin', order.item_id, '打开咨询工具', 'primary');
    return `<article class="opc-record market-order-card"><div class="opc-record-head"><div><span class="market-kind">${escapeHTML(kindNames[order.kind])} · 模拟订单</span><h3>${escapeHTML(order.title)}</h3></div><span class="market-status ${order.status === 'paid' ? 'approved' : 'pending'}">${order.status === 'paid' ? '模拟已支付' : '待模拟支付'}</span></div><div class="market-meta"><span class="market-price">${money(order.price_cents)}</span><span>${escapeHTML(date(order.created_at))}</span><span>购买版本 ${Number(order.item_revision)}</span></div><p class="fine-note">${order.kind === 'product' ? '演示订单，不会实际扣款或安排发货。' : order.status === 'paid' && !usable ? item ? '插件已有新版，当前购买记录不包含新版使用权。' : '插件当前未上架，暂时不能使用。' : '模拟支付后可使用所购的当前插件版本。'}</p>${controls ? `<div class="market-actions">${controls}</div>` : ''}</article>`;
  }).join('') : empty('还没有演示订单', '选择一件商品或付费咨询插件，体验模拟购买流程。', '<button type="button" class="button secondary" data-go="shop">看看商品</button><button type="button" class="button quiet" data-go="plugins">选择插件</button>'));
  renderMarketplaceAssets();
}

export async function refreshMarketplace() {
  const request = ++market.request; const token = currentAccount();
  const producer = canProduce(); const reviewer = canReview();
  renderMarketplaceAccess();
  const results = await Promise.allSettled([
    api('/api/market'),
    producer ? api('/api/market/mine') : Promise.resolve({ items: [] }),
    state.user ? api('/api/market/orders') : Promise.resolve({ orders: [] }),
    state.user ? api('/api/market/entitlements') : Promise.resolve({ item_ids: [] }),
    reviewer ? api('/api/market/review') : Promise.resolve({ items: [] })
  ]);
  if (!isCurrent(token) || request !== market.request) return;
  if (producer && !canProduce()) { renderMarketplaceAccess(); return; }
  if (producer && results[1].status === 'rejected' && revokeProducerAccess(results[1].reason)) return;
  if (results[0].status === 'fulfilled') { market.items = list(results[0].value.items); market.official = results[0].value.official_plugin; }
  else toast(results[0].reason.message);
  if (results[1].status === 'fulfilled') { market.mine = list(results[1].value.items); market.mineLoaded = producer; market.mineFailed = false; }
  else { market.mineLoaded = false; market.mineFailed = true; message('#opc-form-message', state.openDemo ? '开发者演示入口暂不可用，请刷新后重试。' : results[1].reason.message, 'danger'); }
  if (results[2].status === 'fulfilled') { market.orders = list(results[2].value.orders); message('#market-orders-message', ''); }
  else message('#market-orders-message', results[2].reason.message, 'danger');
  market.entitlements = new Set(results[3].status === 'fulfilled' ? list(results[3].value.item_ids) : []);
  if (results[3].status === 'rejected') message('#market-orders-message', results[3].reason.message, 'danger');
  market.review = results[4].status === 'fulfilled' ? list(results[4].value.items) : [];
  renderMarketplaceAccess(); renderPublic(); renderMine(); renderOrders(); renderReview(); renderMarketplaceAssets();
  if (results[4].status === 'rejected' && $('#opc-review')) $('#opc-review').innerHTML = `<p class="notice danger">${escapeHTML(results[4].reason.message)}</p>`;
}

function formMarkup() {
  return `<h2 id="opc-form-title">准备一件新作品</h2><div class="field"><label for="opc-kind">上传类型</label><select id="opc-kind" name="kind"><option value="plugin">咨询插件</option><option value="product">实体商品</option><option value="work">香气作品</option></select></div><div class="field"><label for="opc-title">名称</label><input id="opc-title" name="title" required maxlength="100" placeholder="用户会在市场中看到的名字"></div><div class="field"><label for="opc-summary">公开介绍</label><textarea id="opc-summary" name="summary" required rows="3" maxlength="1200" placeholder="适合谁，能够提供什么体验或产品"></textarea></div><div class="opc-field-row"><div class="field"><label for="opc-price">价格（元）</label><input id="opc-price" name="price" inputmode="decimal" required value="0.00" maxlength="12" placeholder="例如 29.90"><p class="fine-note" id="opc-price-note">插件按当前版本购买；本轮仅模拟交易。</p></div><div class="field"><label for="opc-facets">香气方向 <span class="subtle">可选</span></label><input id="opc-facets" name="facets" maxlength="240" placeholder="例如：木质，清新"></div></div><div class="field" id="opc-instructions-field"><label for="opc-instructions">咨询工具配置</label><textarea id="opc-instructions" name="instructions" rows="5" maxlength="4000" placeholder="写明咨询范围、解释方式和建议边界。"></textarea><p class="fine-note">本轮以文本配置演示专业咨询工具，回答来自本机知识；提交后经平台审核再上架。</p></div><fieldset class="field"><legend>关联已经上架的实体商品 <span class="subtle">可选</span></legend><div id="opc-product-links"></div></fieldset><div class="field"><label for="opc-config-file">导入配置 JSON <span class="subtle">可选</span></label><input id="opc-config-file" type="file" accept=".json,application/json"><div class="file-selection"></div><p class="fine-note">可导入名称、介绍、价格、香气方向、咨询配置和商品关联；不执行文件中的代码。</p></div><div class="market-actions"><button type="submit" class="button primary" id="opc-save">保存草稿</button><button type="button" class="button secondary" data-market-action="preview-form">预览公开卡片</button><button type="button" class="button quiet" data-market-action="reset-form">新建作品</button></div><p class="fine-note" id="opc-save-note">保存仅本人可见；公开介绍、价格和关联商品在上架后向用户展示。</p>`;
}

function updateFormKind() {
  const form = $('#opc-item-form'); if (!form) return;
  form.elements.kind.disabled = Boolean(market.editing);
  const kind = form.elements.kind.value;
  $('#opc-instructions-field').hidden = kind !== 'plugin';
  form.elements.instructions.required = kind === 'plugin';
  form.elements.price.disabled = kind === 'work';
  $('#opc-price-note').textContent = kind === 'plugin' ? '插件按当前版本购买；本轮仅模拟交易。' : kind === 'product' ? '商品仅演示选购，不会实际扣款或发货。' : '作品用于公开展示，当前不单独收费。';
  $('#opc-save-note').textContent = market.editing && kind === 'plugin' ? '修改插件会撤销上架并重新进入草稿，保存后需要再次审核。' : getOwned(market.editing?.id)?.published ? '这件作品当前已公开，保存修改会立即更新用户端内容。' : '保存仅本人可见；公开介绍、价格和关联商品在上架后向用户展示。';
}

function renderProductLinks(selectedValues) {
  const node = $('#opc-product-links'); if (!node) return;
  const selected = new Set(selectedValues || $$('input[name=linked_product_ids]:checked', node).map(input => input.value));
  const products = market.items.filter(item => item.kind === 'product');
  const unavailable = [...selected].filter(id => !products.some(item => item.id === id));
  node.innerHTML = products.map(item => `<label class="check-line"><input type="checkbox" name="linked_product_ids" value="${escapeHTML(item.id)}" ${selected.has(item.id) ? 'checked' : ''}>${escapeHTML(item.title)} · ${money(item.price_cents)}</label>`).join('') + unavailable.map(id => `<label class="check-line"><input type="checkbox" name="linked_product_ids" value="${escapeHTML(id)}" checked>${escapeHTML(getOwned(id)?.title || id)} · 当前未上架，请取消此关联后保存</label>`).join('') || '<p class="fine-note">市场还没有已上架的商品，可以稍后再关联。</p>';
}

function resetForm() {
  const form = $('#opc-item-form'); if (!form) return;
  market.editing = null; form.reset(); form.dataset.dirty = 'false';
  $('#opc-form-title').textContent = '准备一件新作品'; $('#opc-save').textContent = '保存草稿';
  $('.file-selection', form).textContent = ''; message('#opc-form-message', ''); updateFormKind();
}

function setFormValues(values, editing = null) {
  const form = $('#opc-item-form'); if (!form) return;
  if (editing) market.editing = { id: editing.id, revision: Number(editing.revision) };
  for (const key of ['kind', 'title', 'summary', 'instructions']) if (typeof values[key] === 'string') form.elements[key].value = values[key];
  if (Number.isSafeInteger(values.price_cents) && values.price_cents >= 0) form.elements.price.value = (values.price_cents / 100).toFixed(2);
  if (Array.isArray(values.facets)) form.elements.facets.value = values.facets.join('，');
  if (Array.isArray(values.linked_product_ids)) renderProductLinks(values.linked_product_ids);
  $('#opc-form-title').textContent = market.editing ? '编辑这件作品' : '准备一件新作品';
  $('#opc-save').textContent = market.editing ? '保存修改' : '保存草稿';
  form.dataset.dirty = editing ? 'false' : 'true'; updateFormKind();
}

function yuanToCents(value) {
  const text = String(value || '').trim();
  if (!/^(?:0|[1-9]\d{0,5})(?:\.\d{1,2})?$/.test(text)) throw new Error('价格请填写非负金额，最多两位小数，例如 29.90。');
  const [whole, fraction = ''] = text.split('.'); return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

function formPayload() {
  const form = $('#opc-item-form'); const values = new FormData(form);
  const kind = form.elements.kind.value;
  return { kind, title: String(values.get('title') || '').trim(), summary: String(values.get('summary') || '').trim(), price_cents: kind === 'work' ? 0 : yuanToCents(values.get('price')), facets: [...new Set(String(values.get('facets') || '').split(/[,，、\n]/).map(value => value.trim()).filter(Boolean))], instructions: kind === 'plugin' ? String(values.get('instructions') || '').trim() : '', linked_product_ids: values.getAll('linked_product_ids').map(String) };
}

function showPreview(item, associated = true) {
  const linked = associated ? list(item.linked_product_ids).map(getItem).filter(product => product?.kind === 'product') : [];
  setHTML('#market-preview-content', `<p class="eyebrow">${item.kind === 'work' && item.published ? '公开作品' : '公开卡片预览'}</p>${card(item, true)}${item.kind === 'work' ? '<p class="fine-note">数字设计；尚未制作与实闻。</p>' : ''}${linked.length ? `<h3>关联商品</h3><div class="market-grid">${linked.map(product => card(product)).join('')}</div>` : ''}`);
  openDialog('#market-preview-dialog');
}

function requireLogin() {
  if (state.user) return true;
  if (state.openDemo) { toast('用户端演示入口正在加载，请稍后重试。'); return false; }
  toast('登录后继续模拟购买，订单保存在你的账号中。'); openDialog('#auth-dialog'); return false;
}

function showCheckout(item) {
  if (!item || !requireLogin()) return;
  market.checkout = { item, order: null }; renderCheckout(); openDialog('#checkout-dialog');
}

function renderCheckout() {
  const entry = market.checkout; if (!entry) return;
  const item = entry.item; const order = entry.order;
  const paid = order?.status === 'paid';
  const title = order?.title || item.title; const cents = order ? order.price_cents : item.price_cents;
  setHTML('#checkout-content', `<p class="eyebrow">${order?.kind === 'plugin' || item.kind === 'plugin' ? '购买咨询插件' : '选购实体商品'}</p><h2>${escapeHTML(title)}</h2><div class="demo-banner">演示交易：不会实际扣款${item.kind === 'product' ? '或安排发货' : ''}。</div><div class="checkout-summary"><p>${escapeHTML(item.summary || '按照订单记录展示这次演示购买。')}</p><div class="market-price">${money(cents)}</div><p class="fine-note">${item.kind === 'plugin' ? '购买当前版本的咨询工具使用权。' : '实体商品模拟选购。'}${order ? ` 订单 ${escapeHTML(order.id)} · 版本 ${Number(order.item_revision)}` : ` 版本 ${Number(item.revision)}`}</p></div><div class="checkout-steps"><span class="market-status ${paid ? 'approved' : 'pending'}">${paid ? '模拟支付完成' : order ? '已创建模拟订单' : '确认商品与价格'}</span></div><div id="checkout-message" class="notice" hidden></div><div class="market-actions">${!order ? action('create-order', item.id, '创建模拟订单', 'primary') : !paid ? action('pay-order', order.id, '确认模拟支付', 'primary') : item.kind === 'plugin' ? action('use-plugin', item.id, '打开咨询工具', 'primary') : '<button type="button" class="button secondary" data-go="orders">查看订单</button>'}<button type="button" class="button quiet close-dialog">${paid ? '完成' : '暂不继续'}</button></div>${paid ? '<p class="fine-note">这次操作已记录为模拟支付，未发生真实扣款。</p>' : ''}`);
}

function openConsult(item) {
  if (!item) return;
  if (Number(item.price_cents) > 0 && !market.entitlements.has(item.id)) { showCheckout(item); return; }
  market.consultRequest += 1; market.consultation = { item, turns: [], inFlightDesignRevision: null };
  closeDialog('#checkout-dialog'); closeDialog('#market-preview-dialog');
  setHTML('#consult-content', `<p class="eyebrow">专业咨询工具 · 本机知识演示</p><h2>${escapeHTML(item.title)}</h2><p>${escapeHTML(item.summary)}</p><div class="demo-banner">本轮回答来自本机知识与插件配置，未接入在线大模型。</div><div class="consult-thread" id="consult-thread" aria-live="polite"><p class="fine-note">可以描述场景、香气偏好，或询问材料选择。你也可以带上当前调香台的设计。</p></div>`);
  const form = $('#consult-form'); if (form) { form.hidden = false; form.reset(); }
  syncConsultDesign();
  message('#consult-message', ''); openDialog('#consult-dialog');
}

function syncConsultDesign() {
  const checkbox = $('#consult-form')?.elements.include_design;
  const hasMain = state.components.some(part => part.role === 'main' && state.profiles.some(profile => profile.id === part.profile_id) && !state.excluded.includes(part.profile_id));
  if (checkbox) { checkbox.disabled = !hasMain; if (!hasMain) checkbox.checked = false; }
  const note = $('#consult-design-note');
  if (note) { note.hidden = hasMain; note.textContent = '先在官方调香台选一份主调，再附带当前设计。也可以直接描述问题。'; }
  return hasMain;
}

function invalidateDesignConsultation() {
  syncConsultDesign();
  const entry = market.consultation; if (!entry) return;
  const pending = entry.inFlightDesignRevision !== null;
  const affected = entry.turns.some(turn => turn.designRevision !== null);
  if (!pending && !affected) return;
  if (pending) { market.consultRequest += 1; entry.inFlightDesignRevision = null; }
  entry.turns = entry.turns.filter(turn => turn.designRevision === null);
  $$('#consult-thread [data-consult-design-revision]').forEach(node => node.remove());
  if (!entry.turns.length) setHTML('#consult-thread', '<p class="fine-note">当前设计已经改变。请带上新设计重新咨询。</p>');
  message('#consult-message', '调香设计已改变，涉及旧设计的回复已清除，旧请求不会回填。请核对问题后重新发送咨询。');
}

async function saveItem(form) {
  if (!canProduce()) { if (state.openDemo) toast(state.user ? '开发者演示入口暂不可用，请刷新后重试。' : '开发者演示入口正在加载，请稍后重试。'); return; }
  let payload; try { payload = formPayload(); } catch (error) { message('#opc-form-message', error.message, 'danger'); return; }
  const edit = market.editing ? { ...market.editing } : null; const token = currentAccount();
  await busy($('#opc-save'), '保存中…', async () => {
    try {
      const result = await api(edit ? `/api/market/items/${encodeURIComponent(edit.id)}` : '/api/market/items', { method: edit ? 'PATCH' : 'POST', body: edit ? { ...payload, expected_revision: edit.revision } : payload });
      if (!isCurrent(token) || !canProduce()) return;
      market.editing = { id: result.item.id, revision: Number(result.item.revision) }; form.dataset.dirty = 'false';
      $('#opc-form-title').textContent = '编辑这件作品'; updateFormKind();
      message('#opc-form-message', result.item.published ? '公开内容已更新，可以在用户端查看。' : '草稿已保存。可以查看公开预览，再决定提交审核或上架。', 'success');
      await refreshMarketplace();
    } catch (error) { if (isCurrent(token) && !revokeProducerAccess(error)) message('#opc-form-message', error.status === 409 ? `${error.message} 当前输入已保留；请先刷新作品列表核对最新版本，再选择编辑。` : error.message, 'danger'); }
  });
  if (isCurrent(token)) $('#opc-save').textContent = market.editing ? '保存修改' : '保存草稿';
}

async function changeItem(button, operation) {
  if (!canProduce() || (['approve', 'reject'].includes(operation) && !canReview())) return;
  const item = operation === 'approve' || operation === 'reject' ? market.review.find(value => value.id === button.dataset.id) : getOwned(button.dataset.id);
  if (!item) return;
  const token = currentAccount();
  const review = operation === 'approve' || operation === 'reject';
  const reviewNote = review ? $('[data-review-note]', button.closest('[data-market-review]'))?.value.trim() || '' : '';
  if (operation === 'reject' && !reviewNote) { toast('请写明需要修改的内容，再退回。'); return; }
  await busy(button, '处理中…', async () => {
    try {
      const result = await api(`/api/market/items/${encodeURIComponent(item.id)}/${review ? 'review' : operation}`, { method: 'POST', body: { expected_revision: Number(item.revision), ...(review ? { decision: operation === 'approve' ? 'approve' : 'reject', review_note: reviewNote } : {}) } });
      if (!isCurrent(token) || !canProduce()) return;
      if (market.editing?.id === item.id && market.editing.revision === Number(item.revision) && result.item) market.editing.revision = Number(result.item.revision);
      await refreshMarketplace();
      if (!isCurrent(token) || !canProduce()) return;
      toast({ submit: '插件已提交审核，尚未上架。', publish: item.kind === 'work' ? '作品已公开，可以在用户端查看。' : '已上架，可以在用户端查看。', withdraw: '已从用户端撤下，草稿记录仍保留。', approve: '审核已通过，等待创作者自行上架。', reject: '已退回，创作者可修改后重新提交。' }[operation]);
    } catch (error) { if (isCurrent(token) && !revokeProducerAccess(error)) toast(error.status === 409 ? `${error.message} 请刷新核对最新版本，当前表单输入仍保留。` : error.message); }
  });
}

async function checkoutAction(button, operation) {
  const entry = market.checkout; if (!entry || !state.user) return;
  const token = currentAccount();
  await busy(button, operation === 'create-order' ? '正在创建…' : '模拟支付中…', async () => {
    try {
      const result = operation === 'create-order' ? await api('/api/market/orders', { method: 'POST', body: { item_id: entry.item.id, expected_revision: Number(entry.item.revision) } }) : await api(`/api/market/orders/${encodeURIComponent(entry.order.id)}/pay`, { method: 'POST', body: {} });
      if (!isCurrent(token) || market.checkout !== entry) return;
      entry.order = result.order;
      if (result.order.status === 'paid') await refreshMarketplace();
      else { market.orders = [result.order, ...market.orders.filter(order => order.id !== result.order.id)]; renderOrders(); }
      if (isCurrent(token) && market.checkout === entry) renderCheckout();
    } catch (error) { if (isCurrent(token) && market.checkout === entry) message('#checkout-message', error.status === 409 ? `${error.message} 商品或插件已更新，请关闭并重新选择。` : error.message, 'danger'); }
  });
}

async function consult(form) {
  const entry = market.consultation; if (!entry) return;
  const canIncludeDesign = syncConsultDesign();
  const values = new FormData(form); const question = String(values.get('question') || '').trim();
  if (!question) return;
  const request = ++market.consultRequest; const token = currentAccount();
  const designRevision = state.designRevision;
  const design = canIncludeDesign && values.get('include_design') ? currentPayload() : undefined;
  entry.inFlightDesignRevision = design ? designRevision : null;
  await busy($('button[type=submit]', form), '咨询中…', async () => {
    try {
      const result = await api('/api/market/consult', { method: 'POST', body: { plugin_id: entry.item.id, question, ...(design ? { design } : {}) } });
      if (!isCurrent(token) || request !== market.consultRequest || market.consultation !== entry) return;
      if (design && designRevision !== state.designRevision) { invalidateDesignConsultation(); return; }
      for (const product of list(result.products)) {
        if (product.kind !== 'product' || !product.published) continue;
        const index = market.items.findIndex(item => item.id === product.id);
        if (index === -1) market.items.push(product); else market.items[index] = product;
      }
      const thread = $('#consult-thread');
      if (!entry.turns.length) thread.innerHTML = '';
      entry.turns.push({ question, answer: result.answer, designRevision: design ? designRevision : null });
      thread.insertAdjacentHTML('beforeend', `<div class="consult-turn" ${design ? `data-consult-design-revision="${designRevision}"` : ''}><div class="consult-question"><strong>你</strong><p>${escapeHTML(question)}</p>${design ? '<span class="fine-note">已带上当前调香台设计</span>' : ''}</div><div class="consult-answer"><strong>${escapeHTML(result.plugin?.title || entry.item.title)} · 本机知识演示</strong><p>${escapeHTML(niceText(result.answer))}</p>${list(result.sources).length ? `<div class="evidence-list">${list(result.sources).map(source => sourceLink(source)).join(' · ')}</div>` : ''}${list(result.products).length ? `<h3>可查看的关联商品</h3><div class="market-grid">${list(result.products).map(product => card(product)).join('')}</div>` : ''}</div></div>`);
      form.elements.question.value = ''; message('#consult-message', '');
      $('.consult-answer:last-child', thread)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (error) { if (isCurrent(token) && request === market.consultRequest) message('#consult-message', error.message, 'danger'); }
  });
  if (isCurrent(token) && request === market.consultRequest && market.consultation === entry) entry.inFlightDesignRevision = null;
}

async function importConfiguration(file) {
  if (!file || !canProduce()) return;
  if (file.size > 256 * 1024) { message('#opc-form-message', '配置文件请控制在 256 KB 以内。', 'danger'); return; }
  const token = currentAccount();
  try {
    const raw = JSON.parse(await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error('文件读取失败，请重新选择。')); reader.readAsText(file, 'UTF-8'); }));
    if (!isCurrent(token) || !canProduce()) return;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('配置应为一个 JSON 对象。');
    const values = {}; let typeRetained = false;
    for (const [key, limit] of [['title', 100], ['summary', 1200], ['instructions', 4000]]) if (Object.hasOwn(raw, key)) { if (typeof raw[key] !== 'string' || raw[key].length > limit) throw new Error(`${key} 应为不超过 ${limit} 字的文本。`); values[key] = raw[key]; }
    if (Object.hasOwn(raw, 'kind')) {
      if (!Object.hasOwn(kindNames, raw.kind)) throw new Error('kind 只能是 plugin、product 或 work。');
      if (market.editing && raw.kind !== $('#opc-item-form').elements.kind.value) typeRetained = true;
      else values.kind = raw.kind;
    }
    if (Object.hasOwn(raw, 'price_cents')) { if (!Number.isSafeInteger(raw.price_cents) || raw.price_cents < 0 || raw.price_cents > 99999999) throw new Error('price_cents 应为非负整数分。'); values.price_cents = raw.price_cents; }
    for (const [key, count, length] of [['facets', 12, 40], ['linked_product_ids', 12, 32]]) if (Object.hasOwn(raw, key)) {
      if (!Array.isArray(raw[key]) || raw[key].length > count || raw[key].some(value => typeof value !== 'string' || !value.trim() || value.length > length)) throw new Error(`${key} 应为最多 ${count} 项的文本数组，每项不超过 ${length} 字。`);
      values[key] = raw[key];
    }
    if (!Object.keys(values).length && !typeRetained) throw new Error('文件未包含可导入的配置字段。');
    setFormValues(values); message('#opc-form-message', typeRetained ? `已创建条目的类型不能修改，当前${kindNames[$('#opc-item-form').elements.kind.value]}类型已保留。其余配置已填入，请核对后保存。` : '配置已填入表单，请核对后保存。其他字段未导入，文件中的代码不会执行。', 'success');
  } catch (error) { if (isCurrent(token)) message('#opc-form-message', error instanceof SyntaxError ? 'JSON 格式不正确，当前表单输入已保留。' : error.message, 'danger'); }
}

export function clearMarketplace() {
  market.request += 1; market.consultRequest += 1;
  market.mine = []; market.orders = []; market.review = []; market.entitlements = new Set(); market.editing = null; market.checkout = null; market.consultation = null;
  clearProducerState(); market.producerVisible = false;
  for (const selector of ['#market-orders', '#me-plugin-assets', '#me-order-summary', '#checkout-content', '#consult-content', '#market-preview-content']) setHTML(selector, '');
  for (const selector of ['#checkout-dialog', '#consult-dialog', '#market-preview-dialog']) closeDialog(selector);
  for (const selector of ['#opc-form-message', '#market-orders-message', '#checkout-message', '#consult-message']) message(selector, '');
  $('#consult-form')?.reset(); syncConsultDesign(); renderMarketplaceAccess(); renderPublic(); renderMarketplaceAssets();
}

export function setupMarketplace() {
  if (market.ready) return; market.ready = true;
  setHTML('#opc-item-form', formMarkup());
  setHTML('#consult-form', '<div class="field consult-input"><label for="consult-question">你想咨询什么</label><textarea id="consult-question" name="question" required maxlength="2000" rows="3" placeholder="例如：我想在书桌旁用，喜欢木质，想少一点甜香。"></textarea></div><label class="check-line"><input type="checkbox" name="include_design" aria-describedby="consult-design-note">带上当前调香台的设计</label><p id="consult-design-note" class="fine-note"></p><div id="consult-message" class="notice" hidden></div><button type="submit" class="button primary">发送咨询</button>');
  if (!$('#market-preview-dialog')) {
    const dialog = document.createElement('dialog'); dialog.id = 'market-preview-dialog'; dialog.className = 'modal detail-modal';
    dialog.innerHTML = '<button type="button" class="close-dialog" aria-label="关闭">×</button><div id="market-preview-content"></div>'; document.body.append(dialog);
  }
  updateFormKind(); syncConsultDesign(); renderMarketplaceAccess(); renderPublic(); renderMarketplaceAssets();
  document.addEventListener('account:cleared', clearMarketplace);
  document.addEventListener('account:changed', () => {
    market.inviteRequest += 1; market.latestInvite = null; $('#opc-invite-form')?.reset();
    message('#opc-invite-message', ''); message('#opc-invite-admin-message', ''); renderCreatedInvite();
    renderMarketplaceAccess(); renderMarketplaceAssets(); refreshMarketplace();
  });
  document.addEventListener('design:changed', invalidateDesignConsultation);
  document.addEventListener('design:rendered', syncConsultDesign);
  document.addEventListener('click', async event => {
    const navigation = event.target.closest('[data-go]');
    const navigationDialog = navigation?.closest('#checkout-dialog, #consult-dialog, #market-preview-dialog');
    if (navigationDialog) closeDialog(`#${navigationDialog.id}`);
    const button = event.target.closest('[data-market-action]'); if (!button || button.disabled) return;
    const operation = button.dataset.marketAction; const id = button.dataset.id;
    if (state.openDemo && ['generate-invite', 'copy-invite'].includes(operation)) return;
    if (['reset-form', 'edit-item', 'preview-item', 'preview-form', 'submit', 'publish', 'withdraw', 'approve', 'reject', 'generate-invite', 'copy-invite'].includes(operation) && !canProduce()) { toast(state.openDemo ? state.user ? '开发者演示入口暂不可用，请刷新后重试。' : '开发者演示入口正在加载，请稍后重试。' : '请在开发者入口开通权限后继续。'); return; }
    if (operation === 'refresh') await busy(button, '刷新中…', refreshMarketplace);
    else if (operation === 'generate-invite') await generateInvite(button);
    else if (operation === 'copy-invite') await copyInvite();
    else if (operation === 'reset-form') resetForm();
    else if (operation === 'edit-item') { const item = getOwned(id); if (!item) return; setFormValues(item, item); message('#opc-form-message', '已载入当前保存版本，原表单内容由这件作品替换。'); $('#opc-item-form').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    else if (operation === 'preview-item') { const item = getOwned(id); if (item) showPreview(item); }
    else if (operation === 'view-work') { const item = getItem(id); if (item) showPreview(item); }
    else if (operation === 'preview-form') { const form = $('#opc-item-form'); if (!form.reportValidity()) return; try { showPreview({ ...formPayload(), author: state.user?.display_name || state.user?.username || '创作者' }); } catch (error) { message('#opc-form-message', error.message, 'danger'); } }
    else if (['submit', 'publish', 'withdraw', 'approve', 'reject'].includes(operation)) await changeItem(button, operation);
    else if (operation === 'buy') { closeDialog('#consult-dialog'); closeDialog('#market-preview-dialog'); closeDialog('#card-dialog'); showCheckout(getItem(id)); }
    else if (operation === 'use-plugin') openConsult(getItem(id));
    else if (['create-order', 'pay-order'].includes(operation)) await checkoutAction(button, operation);
    else if (operation === 'open-order') { const order = market.orders.find(value => value.id === id); if (!order) return; const item = getItem(order.item_id) || { id: order.item_id, kind: order.kind, title: order.title, price_cents: order.price_cents, revision: order.item_revision }; market.checkout = { item, order }; renderCheckout(); openDialog('#checkout-dialog'); }
  });
  document.addEventListener('submit', event => { if (event.target.id === 'opc-item-form') { event.preventDefault(); saveItem(event.target); } else if (event.target.id === 'opc-invite-form') { event.preventDefault(); redeemInvite(event.target); } else if (event.target.id === 'consult-form') { event.preventDefault(); consult(event.target); } });
  document.addEventListener('input', event => { if (event.target.closest('#opc-item-form')) $('#opc-item-form').dataset.dirty = 'true'; });
  document.addEventListener('change', event => { if (event.target.id === 'opc-kind') updateFormKind(); if (event.target.id === 'opc-config-file') importConfiguration(event.target.files[0]); });
  $('#consult-dialog')?.addEventListener('close', () => { market.consultRequest += 1; market.consultation = null; });
  $('#checkout-dialog')?.addEventListener('close', () => { market.checkout = null; });
}
