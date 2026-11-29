'use strict';
// Only the disposable loopback server supplied by the verification runner is used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = (process.env.XIHA_QA_BASE || '').replace(/\/$/, '');
const output = process.env.XIHA_QA_OUTPUT;
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/, 'QA accepts only an explicitly supplied loopback server.');
assert(output && path.isAbsolute(output), 'XIHA_QA_OUTPUT must be an absolute output directory.');
fs.mkdirSync(output, { recursive: true });

const checks = [], layouts = [], apiEvidence = [], screenshots = [];
const errors = { pageerror: [], requestfailed: [], static404: [], unexpectedHTTP: [], server5xx: [] };
let browser, activePage, stage = '启动', consumer, developer, publicWorkId, consumerDesignId, developerDesignId;
const suffix = Date.now();
const privateSentinel = `PRIVATE-OPC-WORDS-${suffix}`;
const publicName = `浏览器公开构图 ${suffix}`;
let paidPlugin, physicalProduct, seedWork;
const pending = new Map();

function observe(page, label) {
  const requests = new Set(); pending.set(page, requests);
  page.on('request', request => requests.add(request));
  page.on('requestfinished', request => requests.delete(request));
  page.on('requestfailed', request => {
    requests.delete(request);
    errors.requestfailed.push({ page: label, path: new URL(request.url()).pathname, message: request.failure()?.errorText });
  });
  page.on('pageerror', error => errors.pageerror.push({ page: label, message: error.message }));
  page.on('response', response => {
    const pathname = new URL(response.url()).pathname, status = response.status();
    if (status >= 500) errors.server5xx.push({ page: label, path: pathname, status });
    else if (status === 404 && pathname.startsWith('/static/')) errors.static404.push({ page: label, path: pathname, status });
    else if (status >= 400) errors.unexpectedHTTP.push({ page: label, path: pathname, status });
  });
  return page;
}
async function frames(page) { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
async function drain(page) {
  const end = Date.now() + 12000;
  while (pending.get(page)?.size) {
    if (Date.now() > end) throw new Error('页面请求未完成：' + [...pending.get(page)].map(request => request.url()).join(', '));
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  await frames(page);
}
async function stateView(page) {
  return page.evaluate(async () => {
    const { state } = await import('/static/modules/core.js');
    return { page: state.page, user: state.user, openDemo: state.openDemo, components: state.components,
      preferred: state.preferred, deemphasized: state.deemphasized, excluded: state.excluded,
      savedDesigns: state.savedDesigns, works: state.works, profiles: state.profiles };
  });
}
async function boot(page, url) {
  activePage = page;
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(async () => { const { state } = await import('/static/modules/core.js'); return state.openDemo && state.user && state.profiles.length > 0; });
  await drain(page);
  assert(!(await page.locator('#connection-error').isVisible()), '页面初始化有连接错误。');
  const duplicates = await page.evaluate(() => { const seen = new Set(), result=[]; document.querySelectorAll('[id]').forEach(node => { if(seen.has(node.id))result.push(node.id); seen.add(node.id); });return result; });
  assert.deepEqual(duplicates, [], '静态页面和动态表单的ID须唯一。');
}
async function reload(page) { await drain(page); await boot(page, page.url()); }
async function textIs(locator, expression) { await locator.filter({ hasText: expression }).waitFor({ state: 'visible' }); assert.match(await locator.innerText(), expression); }
async function step(name, work) { stage = name; await work(); checks.push({ name, passed: true }); console.log(JSON.stringify({ check: name, passed: true })); }
async function go(page, target) {
  activePage = page;
  const opc = /^\/opc\/?$/.test(new URL(page.url()).pathname);
  if (opc) await page.locator(`#opc-nav [data-page="${target}"]`).click();
  else if (['home', 'shop', 'me'].includes(target)) await page.locator(`#consumer-bottom-nav [data-page="${target}"]`).click();
  else if (target === 'studio') {
    await page.locator('#consumer-bottom-nav [data-page="home"]').click();
    await page.locator('#page-home [data-go="studio"]').first().click();
  } else if (target === 'plugins') {
    await page.locator('#consumer-bottom-nav [data-page="shop"]').click();
    await page.locator('#page-shop [data-go="plugins"]').first().click();
  } else if (['collection', 'orders', 'library'].includes(target)) {
    await page.locator('#consumer-bottom-nav [data-page="me"]').click();
    await page.locator(`#page-me .personal-link[data-go="${target}"]`).click();
  } else throw new Error('缺少用户可见导航：' + target);
  await page.locator(`#page-${target}`).waitFor({ state: 'visible' });
  await drain(page);
}
async function mutate(page, locator, endpoint, method = 'POST', status = 200) {
  activePage = page;
  const responsePromise = page.waitForResponse(response => response.request().method() === method && new URL(response.url()).pathname === endpoint);
  await locator.click();
  const response = await responsePromise, data = await response.json();
  assert.equal(response.status(), status, `${endpoint}: ${JSON.stringify(data)}`);
  await drain(page);
  return data;
}
async function auxiliary(page, endpoint, { method = 'GET', body, portal, expectedStatus = 200, csrf = true, extraHeaders = {} } = {}) {
  activePage = page;
  const selected = portal || (/^\/opc\/?$/.test(new URL(page.url()).pathname) ? 'opc' : 'consumer');
  const sessionResponse = await page.request.get(base + '/api/session', { headers: { 'X-App-Portal': selected, Origin: base } });
  assert.equal(sessionResponse.status(), 200);
  const session = await sessionResponse.json();
  const headers = { 'X-App-Portal': selected, 'X-Expected-User': session.user.id, Origin: base, ...extraHeaders };
  if (csrf && method !== 'GET') headers['X-CSRF-Token'] = session.csrf_token;
  const response = await page.request.fetch(base + endpoint, { method, headers, ...(body === undefined ? {} : { data: body }) });
  const data = await response.json();
  assert.equal(response.status(), expectedStatus, `${method} ${endpoint}: ${JSON.stringify(data)}`);
  apiEvidence.push({ method, path: endpoint, portal: selected, status: response.status(), code: data.code || null });
  return data;
}
async function noAuth(page) {
  const visible = await page.locator('button:visible,a:visible,input[type=submit]:visible').allTextContents();
  assert.deepEqual(visible.filter(text => /登录|注册|邀请码|退出/.test(text)), [], '免登录演示不得展示认证操作。');
  assert.equal(await page.locator('#auth-dialog:visible,#opc-activation:visible,[data-action="login"]:visible,[data-action="logout"]:visible').count(), 0);
}
async function close(page, selector) {
  await page.locator(`${selector} > .close-dialog`).first().click();
  await page.locator(selector).waitFor({ state: 'hidden' }); await frames(page);
}
function marketCard(page, title, container) { return page.locator(`${container} .market-card`).filter({ has: page.getByRole('heading', { name: title, exact: true }) }).first(); }
function owned(page, title) { return page.locator('#opc-items [data-market-item]').filter({ has: page.getByRole('heading', { name: title, exact: true }) }).first(); }
async function screenshot(page, filename) { await page.screenshot({ path: path.join(output, filename), fullPage: true }); screenshots.push(filename); }
async function detailsFor(locator) {
  const summaries = await locator.evaluate(element => {
    const ids = []; for (let node = element.parentElement; node; node = node.parentElement) if (node.tagName === 'DETAILS' && !node.open) ids.push(node.id || null); return ids;
  });
  for (const id of summaries.reverse()) {
    assert(id, '需要展开的详情缺少稳定标识。'); await locator.page().locator(`#${id} > summary`).click();
  }
  await locator.waitFor({ state: 'visible' });
}
async function layout(page, width, label) {
  await frames(page);
  const report = await page.evaluate(({ width, label }) => {
    const visible = node => !!node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
    const fields = [...document.querySelectorAll('main .page:not([hidden]) input:not([type=checkbox]),main .page:not([hidden]) textarea,main .page:not([hidden]) select,dialog[open] input:not([type=checkbox]),dialog[open] textarea,dialog[open] select')].filter(visible);
    const badFields = fields.filter(node => node.getBoundingClientRect().width > node.parentElement.getBoundingClientRect().width + 1).map(node => node.id || node.name);
    const badDialogs = [...document.querySelectorAll('dialog[open]')].filter(node => node.scrollWidth > node.clientWidth + 1 || node.getBoundingClientRect().width > innerWidth + 1).map(node => node.id);
    const bottom = document.querySelector('#consumer-bottom-nav');
    const navButtons = bottom && visible(bottom) ? [...bottom.querySelectorAll('button')] : [];
    return { width, label, documentWidth: document.documentElement.scrollWidth, viewportWidth: innerWidth,
      badFields, badDialogs, navTargets: navButtons.map(node => ({ text: node.textContent.trim(), height: node.getBoundingClientRect().height })),
      navTop: navButtons.length ? bottom.getBoundingClientRect().top : null };
  }, { width, label });
  assert(report.documentWidth <= report.viewportWidth + 1, `${width}px ${label} 页面横向溢出。`);
  assert.deepEqual(report.badFields, [], `${width}px ${label} 输入框超出容器。`);
  assert.deepEqual(report.badDialogs, [], `${width}px ${label} 对话框横向溢出。`);
  for (const button of report.navTargets) assert(button.height >= 43.9, `${width}px 底部导航点击区域过小。`);
  if (report.navTop !== null && !await page.locator('dialog[open]').count()) {
    const last = page.locator('main .page:not([hidden]) button:visible').last();
    if (await last.count()) {
      await last.scrollIntoViewIfNeeded();
      const box = await last.boundingBox(), nav = await page.locator('#consumer-bottom-nav').boundingBox();
      assert(!box || !nav || box.y + box.height <= nav.y + 1, `${width}px ${label} 页面末尾操作被底部导航遮挡。`);
    }
  }
  layouts.push(report);
}
async function useWork(page, work) {
  await go(page, 'home');
  await page.locator(`#home-creator-works [data-action="use-work"][data-id="${work.id}"]`).click();
  await page.locator('#page-studio').waitFor({ state: 'visible' }); await frames(page);
}
async function saveCard(page, name) {
  await mutate(page, page.locator('#save-current-card'), '/api/evaluate');
  await page.locator('#card-dialog').waitFor({ state: 'visible' });
  await page.locator('#card-name').fill(name);
  const result = await mutate(page, page.locator('#save-card'), '/api/designs', 'POST', 201);
  await textIs(page.locator('#card-save-status'), /已保存/);
  return result.design;
}
async function purchase(page, item, container, operation = 'use-plugin') {
  await marketCard(page, item.title, container).locator(`[data-market-action="${operation}"]`).click();
  await page.locator('#checkout-dialog').waitFor({ state: 'visible' });
  await textIs(page.locator('#checkout-content .demo-banner'), /不会实际扣款/);
  const created = await mutate(page, page.locator('#checkout-dialog [data-market-action="create-order"]'), '/api/market/orders', 'POST', 201);
  assert.equal(created.order.status, 'pending');
  await textIs(page.locator('#checkout-content .checkout-steps'), /已创建模拟订单/);
  const paid = await mutate(page, page.locator('#checkout-dialog [data-market-action="pay-order"]'), `/api/market/orders/${created.order.id}/pay`);
  assert.equal(paid.order.status, 'paid'); assert.equal(paid.order.mode, 'simulation');
  await textIs(page.locator('#checkout-content .checkout-steps'), /模拟支付完成/);
  return paid.order;
}
function publicProjection(work) {
  for (const field of ['user_notes', 'raw_preferences', 'raw_exclusions', 'personal_notes', 'owner_id', 'file_path', 'description', 'intent', 'locked_main_id']) assert(!Object.hasOwn(work, field), `公开作品包含私人字段${field}。`);
  assert(!JSON.stringify(work).includes(privateSentinel), '公开作品泄露私人原话。');
  assert(work.sources.length > 0); assert(work.components.every(part => part.source_url && part.source_locator));
  assert.equal(work.sensory_verified, false); assert.equal(work.manufacturing_approved, false);
  apiEvidence.push({ check: '公开构图有来源且未实闻', id: work.id, name: work.name,
    sources: work.sources.map(source => ({ title: source.title, url: source.url, locator: source.locator })),
    roles: work.components.map(part => ({ name: part.name, role: part.role, form: part.form })) });
}

(async () => {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXECUTABLE || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce', acceptDownloads: true });
  consumer = observe(await context.newPage(), 'consumer'); developer = observe(await context.newPage(), 'developer');
  for (const page of [consumer, developer]) { page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(20000); }
  await boot(consumer, base + '/'); await boot(developer, base + '/opc');
  const market = await auxiliary(consumer, '/api/market');
  paidPlugin = market.items.find(item => item.kind === 'plugin' && item.price_cents > 0);
  physicalProduct = market.items.find(item => item.kind === 'product');
  const works = (await auxiliary(consumer, '/api/works')).works;
  assert(paidPlugin && physicalProduct && works.length >= 3, '验收夹具需要商品、付费插件和三份公开构图。');
  seedWork = works.find(work => work.components.some(part => part.role === 'main' && part.profile_id === 'F05')) || works[0];

  await step('免登录双端直达与三类消费者导航', async () => {
    for (const page of [consumer, developer]) {
      await noAuth(page);
      assert.equal((await stateView(page)).openDemo, true);
      for (const endpoint of ['/api/login', '/api/register', '/api/logout', '/api/opc/redeem', '/api/opc/invites']) await auxiliary(page, endpoint, { method: 'POST', body: {}, expectedStatus: 410 });
    }
    assert.deepEqual(await consumer.locator('#consumer-bottom-nav .label').allTextContents(), ['首页', '选购', '我的']);
    assert(!(await developer.locator('#consumer-bottom-nav').isVisible()));
    assert((await developer.locator('#opc-nav').isVisible()));
    await go(consumer, 'me'); await noAuth(consumer);
    await textIs(consumer.locator('#me-designs'), /香笺|作品|还没有/);
    assert(!(await consumer.locator('#auth-dialog').isVisible()));
    assert((await developer.locator('#opc-workbench-summary').innerText()).length > 0, '开发端必须展示概况统计。');
    assert.equal((await stateView(consumer)).user.username, 'demo_consumer');
    assert.equal((await stateView(developer)).user.username, 'demo_creator');
  });

  await step('精选公开构图准确入案、保留排除与偏好、候选和 PNG 香笺', async () => {
    for (const work of works.slice(0, 3)) {
      publicProjection(work);
      await go(consumer, 'studio'); await consumer.locator('#design-words').fill('不得从参考作品继承这句私人原话');
      await useWork(consumer, work);
      const state = await stateView(consumer);
      assert.deepEqual(state.components.map(({ profile_id, role }) => ({ profile_id, role })), work.components.map(({ profile_id, role }) => ({ profile_id, role })));
      assert.deepEqual(state.preferred, work.preferred_facets); assert.deepEqual(state.deemphasized, work.deemphasized_facets);
      assert.equal(await consumer.locator('#design-scene').inputValue(), work.scenario);
      assert.equal(await consumer.locator('#design-words').inputValue(), '');
    }
    const conflict = seedWork.components.find(part => part.role !== 'main'); assert(conflict);
    const spare = (await stateView(consumer)).profiles.find(profile => !seedWork.components.some(part => part.profile_id === profile.id)); assert(spare);
    for (const id of [conflict.profile_id, spare.id]) {
      const field = consumer.locator(`[data-exclude="${id}"]`); await detailsFor(field); await field.check();
    }
    await useWork(consumer, seedWork);
    const state = await stateView(consumer);
    assert(state.excluded.includes(conflict.profile_id) && state.excluded.includes(spare.id));
    assert.deepEqual(state.components.map(({ profile_id, role }) => ({ profile_id, role })), seedWork.components.filter(part => !state.excluded.includes(part.profile_id)).map(({ profile_id, role }) => ({ profile_id, role })));
    const less = consumer.locator('[data-coach-facet="sweet"][data-coach-group="deemphasized"]');
    if (await less.getAttribute('aria-pressed') !== 'true') await less.click();
    await consumer.locator('#coach-question').fill('我想少一点甜香，可以怎样调整？');
    const advice = await mutate(consumer, consumer.locator('#coach-form button[type=submit]'), '/api/market/consult');
    assert(advice.sources.length > 0); await textIs(consumer.locator('#coach-answer'), /少一点[\s\S]*比较|比较[\s\S]*少一点/);
    const generated = await mutate(consumer, consumer.locator('#generate-design'), '/api/compose');
    assert(generated.candidates?.length > 0, JSON.stringify(generated));
    await consumer.locator('#candidate-results [data-action="choose-candidate"]').first().waitFor({ state: 'visible' });
    assert(generated.candidates.every(candidate => candidate.components.every(part => !state.excluded.includes(part.profile_id))));
    await consumer.locator('#candidate-results [data-action="choose-candidate"]').first().click();
    const saved = await saveCard(consumer, `消费者香笺 ${suffix}`); consumerDesignId = saved.id;
    const downloading = consumer.waitForEvent('download'); await consumer.locator('#download-card').click();
    const download = await downloading; assert.equal(await download.failure(), null);
    const filename = path.join(output, 'open-demo-香笺.png'); await download.saveAs(filename);
    const png = fs.readFileSync(filename); assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    const pngWidth = png.readUInt32BE(16), pngHeight = png.readUInt32BE(20);
    assert(pngWidth >= 1000 && pngHeight >= pngWidth, '香笺应为清晰的完整竖版PNG；高度随内容变化。');
    apiEvidence.push({ check: 'actual downloaded PNG', width: pngWidth, height: pngHeight });
    await close(consumer, '#card-dialog');
    assert(!(await auxiliary(developer, '/api/designs')).designs.some(design => design.id === saved.id));
  });

  await step('开发端新建结构化作品、白名单公开、消费者选用与撤下冲突保护', async () => {
    await go(developer, 'studio');
    const drawer = developer.locator('details.preset-drawer');
    if (!await drawer.evaluate(node => node.open)) await drawer.locator('summary').click();
    await developer.locator('#preset-list [data-action="use-work"],#preset-list [data-action="use-preset"]').first().click();
    await developer.locator('#design-words').fill(privateSentinel);
    const saved = await saveCard(developer, publicName); developerDesignId = publicWorkId = saved.id;
    assert.equal(saved.user_notes, privateSentinel);
    assert.equal(saved.publication_revision ?? 0, 0);
    await close(developer, '#card-dialog'); await go(developer, 'opc');
    const record = developer.locator(`#creator-work-list [data-showcase="${saved.id}"]`);
    await record.waitFor({ state: 'visible' });
    const publicNote = ('公开创作说明：先固定主调，再比较支撑与点缀。').repeat(30).slice(0, 500);
    await record.locator('textarea[name=public_note]').fill(publicNote);
    const published = await mutate(developer, record.locator('.showcase-form button[type=submit]'), `/api/designs/${saved.id}/publish`);
    assert.equal(published.design.publication_revision, 1); assert.equal(published.design.public_note, publicNote);
    await record.locator('[data-work-unpublish]').waitFor({ state: 'visible' });
    const publicWork = (await auxiliary(consumer, '/api/works')).works.find(work => work.id === saved.id); assert(publicWork); publicProjection(publicWork);
    assert.equal(publicWork.public_note.length, 500);
    await auxiliary(developer, `/api/designs/${saved.id}/publish`, { method: 'POST', body: { expected_revision: 0, public_note: '旧版覆盖' }, expectedStatus: 409 });
    assert.equal((await auxiliary(consumer, '/api/works')).works.find(work => work.id === saved.id).public_note, publicNote);
    await reload(consumer); await go(consumer, 'home');
    await consumer.locator(`#home-creator-works [data-action="use-work"][data-id="${saved.id}"]`).waitFor({ state: 'visible' });
    await screenshot(consumer, 'public-work-desktop.png');
    await useWork(consumer, publicWork); assert.equal(await consumer.locator('#design-words').inputValue(), '');
    const unpublish = await mutate(developer, record.locator('[data-work-unpublish]'), `/api/designs/${saved.id}/unpublish`);
    assert.equal(unpublish.design.published, false); assert.equal(unpublish.design.publication_revision, 2);
    assert(!(await auxiliary(consumer, '/api/works')).works.some(work => work.id === saved.id));
    await reload(consumer); await go(consumer, 'home');
    assert.equal(await consumer.locator(`#home-creator-works [data-action="use-work"][data-id="${saved.id}"]`).count(), 0);
    await go(consumer, 'studio');
    const consumerDrawer = consumer.locator('details.preset-drawer');
    if (!await consumerDrawer.evaluate(node => node.open)) await consumerDrawer.locator('summary').click();
    assert.equal(await consumer.locator(`#preset-list [data-action="use-work"][data-id="${saved.id}"]`).count(), 0);
    assert(!(await auxiliary(consumer, '/api/designs')).designs.some(design => design.id === saved.id));
  });

  await step('开发端插件上传、未审核上架拒绝、审核及上架', async () => {
    await go(developer, 'opc');
    await developer.locator('#opc-item-form [data-market-action="reset-form"]').click();
    await developer.locator('#opc-kind').selectOption('plugin');
    const title = `浏览器咨询插件 ${suffix}`;
    await developer.locator('#opc-title').fill(title); await developer.locator('#opc-summary').fill('木质方向的专业咨询工具演示，回答使用已有来源资料。');
    await developer.locator('#opc-price').fill('4.99'); await developer.locator('#opc-facets').fill('木质');
    await developer.locator('#opc-instructions').fill('参考本地材料来源，帮助比较木质方向与现成商品。');
    const made = await mutate(developer, developer.locator('#opc-save'), '/api/market/items', 'POST', 201);
    const id = made.item.id; await owned(developer, title).waitFor({ state: 'visible' });
    await auxiliary(developer, `/api/market/items/${id}/publish`, { method: 'POST', body: { expected_revision: made.item.revision }, expectedStatus: 409 });
    await mutate(developer, owned(developer, title).locator('[data-market-action="submit"]'), `/api/market/items/${id}/submit`);
    const review = developer.locator(`[data-market-review="${id}"]`); await review.waitFor({ state: 'visible' });
    await review.locator('[data-review-note]').fill('用途与字段符合本轮演示要求。');
    await mutate(developer, review.locator('[data-market-action="approve"]'), `/api/market/items/${id}/review`);
    await textIs(owned(developer, title).locator('.market-status'), /通过/);
    await mutate(developer, owned(developer, title).locator('[data-market-action="publish"]'), `/api/market/items/${id}/publish`);
    await textIs(owned(developer, title).locator('.market-status'), /已上架/);
    const current = await auxiliary(consumer, '/api/market'); assert(current.items.some(item => item.id === id));
    assert(current.items.some(item => item.kind === 'product') && current.items.some(item => item.kind === 'plugin'));
  });

  await step('消费者付费咨询插件与实体商品模拟购买，不触发认证', async () => {
    await reload(consumer); await go(consumer, 'plugins');
    const pluginOrder = await purchase(consumer, paidPlugin, '#plugin-grid');
    await consumer.locator('#checkout-dialog [data-market-action="use-plugin"]').click();
    await consumer.locator('#consult-dialog').waitFor({ state: 'visible' });
    await consumer.locator('#consult-question').fill('喜欢木质，想少一点甜香，应该怎样比较商品？');
    const reply = await mutate(consumer, consumer.locator('#consult-form button[type=submit]'), '/api/market/consult');
    assert.equal(reply.plugin.id, paidPlugin.id); assert(reply.sources.length > 0 && reply.products.length > 0);
    await textIs(consumer.locator('#consult-thread .consult-answer').last(), /木质|少一点/);
    assert(await consumer.locator('#consult-thread .evidence-list a').count() > 0, '咨询界面必须呈现可追溯来源。');
    await close(consumer, '#consult-dialog'); await go(consumer, 'shop');
    const productOrder = await purchase(consumer, physicalProduct, '#market-products', 'buy');
    await close(consumer, '#checkout-dialog');
    const orders = (await auxiliary(consumer, '/api/market/orders')).orders;
    assert(orders.some(order => order.id === pluginOrder.id && order.status === 'paid'));
    assert(orders.some(order => order.id === productOrder.id && order.status === 'paid'));
    const developerOrders = (await auxiliary(developer, '/api/market/orders')).orders;
    assert(!developerOrders.some(order => [pluginOrder.id, productOrder.id].includes(order.id)));
    await noAuth(consumer);
  });

  await step('双端私有资产隔离、权限伪造和同源校验', async () => {
    const privateProduct = await auxiliary(consumer, '/api/products', { method: 'POST', expectedStatus: 201,
      body: { name: `消费者私人香品 ${suffix}`, personal_notes: 'private consumer note', file: { name: 'notes.txt', data: Buffer.from('PRIVATE-CONSUMER-ATTACHMENT').toString('base64') } } });
    const product = privateProduct.product;
    assert(!(await auxiliary(developer, '/api/products')).products.some(item => item.id === product.id));
    const privateAsset = await developer.request.get(base + product.asset_url, { headers: { 'X-App-Portal': 'opc', Origin: base } });
    assert.equal(privateAsset.status(), 404); apiEvidence.push({ path: product.asset_url, portal: 'opc', status: 404, check: 'other portal cannot read private attachment' });
    await auxiliary(consumer, '/api/market/items', { method: 'POST', expectedStatus: 403,
      body: { kind: 'work', title: '伪造开发者', summary: '不会写入', role: 'manager', opc_access: true, owner_id: (await stateView(developer)).user.id } });
    await auxiliary(developer, '/api/market/items', { method: 'POST', expectedStatus: 403, csrf: false,
      body: { kind: 'work', title: '无校验', summary: '不会写入' } });
    await auxiliary(developer, '/api/market/mine', { expectedStatus: 409, extraHeaders: { 'X-Expected-User': (await stateView(consumer)).user.id } });
    await auxiliary(consumer, '/api/market', { expectedStatus: 403, extraHeaders: { Origin: 'http://evil.test' } });
    assert(!(await auxiliary(developer, '/api/designs')).designs.some(item => item.id === consumerDesignId));
    assert(!(await auxiliary(consumer, '/api/designs')).designs.some(item => item.id === developerDesignId));
  });

  await step('四尺寸真实布局：双端页面、香笺、支付和咨询对话框', async () => {
    await go(consumer, 'studio');
    const excludedIds = await consumer.locator('#excluded-materials input[type=checkbox]:checked').evaluateAll(nodes => nodes.map(node => node.dataset.exclude)); for (const id of excludedIds) { const field = consumer.locator(`[data-exclude="${id}"]`); await detailsFor(field); await field.uncheck(); }
    await useWork(consumer, seedWork);
    for (const width of [360, 390, 768, 1440]) {
      for (const page of [consumer, developer]) await page.setViewportSize({ width, height: width < 768 ? 844 : 1000 });
      for (const target of ['home', 'me', 'shop', 'studio']) {
        await go(consumer, target); await layout(consumer, width, '用户-' + target); await noAuth(consumer);
        if (width === 390 && target === 'home') await screenshot(consumer, 'open-home-mobile.png');
      }
      await mutate(consumer, consumer.locator('#save-current-card'), '/api/evaluate');
      await consumer.locator('#card-dialog').waitFor({ state: 'visible' }); await layout(consumer, width, '用户-香笺对话框'); await close(consumer, '#card-dialog');
      await go(consumer, 'shop'); await marketCard(consumer, physicalProduct.title, '#market-products').locator('[data-market-action="buy"]').click();
      await consumer.locator('#checkout-dialog').waitFor({ state: 'visible' }); await layout(consumer, width, '用户-选购对话框'); await close(consumer, '#checkout-dialog');
      await go(consumer, 'plugins'); await marketCard(consumer, paidPlugin.title, '#plugin-grid').locator('[data-market-action="use-plugin"]').click();
      await consumer.locator('#consult-dialog').waitFor({ state: 'visible' }); await layout(consumer, width, '用户-咨询对话框'); await close(consumer, '#consult-dialog');
      for (const target of ['opc', 'studio']) {
        await go(developer, target); await layout(developer, width, '开发-' + target); await noAuth(developer);
        if (width === 1440 && target === 'opc') await screenshot(developer, 'developer-desktop.png');
      }
    }
  });
  await drain(consumer); await drain(developer);
  for (const [name, values] of Object.entries(errors)) assert.deepEqual(values, [], `浏览器出现 ${name}：${JSON.stringify(values)}`);
  fs.writeFileSync(path.join(output, 'open-demo-浏览器验收.json'), JSON.stringify({ passed: true, checks, layouts, apiEvidence, screenshots, errors }, null, 2));
  console.log(JSON.stringify({ passed: true, checks: checks.length, layoutChecks: layouts.length }));
})().catch(async error => {
  if (activePage && !activePage.isClosed()) await activePage.screenshot({ path: path.join(output, 'open-demo-失败.png'), fullPage: true }).catch(() => {});
  fs.writeFileSync(path.join(output, 'open-demo-浏览器验收.json'), JSON.stringify({ passed: false, stage, error: error.stack || String(error), checks, layouts, apiEvidence, screenshots, errors }, null, 2));
  console.error(error.stack || error); process.exitCode = 1;
}).finally(async () => { if (browser) await browser.close(); });
