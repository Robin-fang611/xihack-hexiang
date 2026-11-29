/* Run only against the isolated demo server supplied by verify_marketplace.py. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const base = process.env.XIHA_QA_BASE;
const output = process.env.XIHA_QA_OUTPUT;
if (!base || !output) throw new Error('XIHA_QA_BASE and XIHA_QA_OUTPUT must point to the isolated verification server and output directory.');
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/?$/, 'Verification only accepts a loopback server.');
fs.mkdirSync(output, { recursive: true });

const results = [], layouts = [], auxiliary = [];
const errors = { pageerror: [], static404: [], http404: [], server: [], requestfailed: [] };
const password = 'ScentDemo-2026';
let browser, activePage, stage = '启动浏览器';

function observe(page, label) {
  page.on('pageerror', error => errors.pageerror.push({ page: label, message: error.message }));
  page.on('requestfailed', request => errors.requestfailed.push({ page: label, url: request.url(), message: request.failure()?.errorText }));
  page.on('response', response => {
    if (response.status() === 404) {
      const value = { page: label, url: response.url(), status: 404 };
      (new URL(response.url()).pathname.startsWith('/static/') ? errors.static404 : errors.http404).push(value);
    } else if (response.status() >= 500) errors.server.push({ page: label, url: response.url(), status: response.status() });
  });
  return page;
}

async function settled(page) { await page.waitForLoadState('networkidle'); }
async function textIs(locator, expression) {
  await locator.filter({ hasText: expression }).waitFor({ state: 'visible' });
  assert.match(await locator.innerText(), expression);
}
async function step(name, work) { stage = name; await work(); results.push(name); }
async function go(page, id) {
  activePage = page;
  const opc = ['opc', 'integration', 'manage'].includes(id);
  const currentOPC = ['/opc', '/opc/'].includes(new URL(page.url()).pathname);
  if (opc !== currentOPC) {
    await settled(page);
    await page.goto(opc ? `${base}/opc#opc` : `${base}/#home`, { waitUntil: 'networkidle' });
    await page.locator('#opc-kind').waitFor({ state: 'attached' });
  }
  if (opc) await page.locator(`#opc-nav [data-page="${id}"]`).click();
  else if (['home', 'shop', 'me'].includes(id)) await page.locator(`#consumer-bottom-nav [data-page="${id}"]`).click();
  else if (id === 'studio') {
    await page.locator('#consumer-bottom-nav [data-page="home"]').click();
    await page.locator('#page-home [data-go="studio"]').first().click();
  } else if (id === 'plugins') {
    await page.locator('#consumer-bottom-nav [data-page="shop"]').click();
    await page.locator('#page-shop .shop-tab-button[data-go="plugins"]').click();
  } else if (['collection', 'library', 'orders'].includes(id)) {
    await page.locator('#consumer-bottom-nav [data-page="me"]').click();
    await page.locator(`#page-me .personal-link[data-go="${id}"]`).click();
  } else throw new Error(`No visible navigation path for ${id}.`);
  await page.locator(`#page-${id}`).waitFor({ state: 'visible' });
  await settled(page);
}
async function mutate(page, button, endpoint, method = 'POST') {
  activePage = page;
  const responsePromise = page.waitForResponse(response => response.request().method() === method && new URL(response.url()).pathname === endpoint);
  await button.click();
  const response = await responsePromise;
  const body = await response.json();
  assert(response.ok(), `${method} ${endpoint}: ${response.status()} ${JSON.stringify(body)}`);
  await settled(page);
  if (endpoint === '/api/logout') await page.locator('#account-area [data-action="login"]').waitFor({ state: 'visible' });
  return body;
}
async function login(page, username) {
  activePage = page;
  await page.locator('#account-area [data-action="login"]').click();
  await page.locator('#auth-username').fill(username);
  await page.locator('#auth-password').fill(password);
  await mutate(page, page.locator('#auth-submit'), '/api/login');
  await page.locator('#auth-dialog').waitFor({ state: 'hidden' });
  assert(await page.locator('#account-area [data-action="logout"]').isVisible(), 'Login must expose logout.');
}
async function close(page, selector) {
  await page.locator(`${selector} > button.close-dialog`).click();
  await page.locator(selector).waitFor({ state: 'hidden' });
}
function card(page, title, container) {
  return page.locator(`${container} .market-card`).filter({ has: page.getByRole('heading', { name: title, exact: true }) }).first();
}
function owned(page, title) {
  return page.locator('#opc-items [data-market-item]').filter({ has: page.getByRole('heading', { name: title, exact: true }) }).first();
}
async function marketSnapshot(page) {
  const response = await page.request.get(`${base}/api/market`);
  assert(response.ok()); return response.json();
}
async function refreshMine(page) {
  await mutate(page, page.locator('#page-opc .opc-records [data-market-action="refresh"]'), '/api/market/mine', 'GET');
}
async function purchase(page, title, container, action = 'use-plugin') {
  await card(page, title, container).locator(`[data-market-action="${action}"]`).click();
  await page.locator('#checkout-dialog').waitFor({ state: 'visible' });
  await textIs(page.locator('#checkout-content .demo-banner'), /不会实际扣款/);
  const created = await mutate(page, page.locator('#checkout-dialog [data-market-action="create-order"]'), '/api/market/orders');
  assert.equal(created.order.status, 'pending'); assert.equal(created.order.mode, 'simulation');
  await textIs(page.locator('#checkout-content .checkout-steps'), /已创建模拟订单/);
  const paid = await mutate(page, page.locator('#checkout-dialog [data-market-action="pay-order"]'), `/api/market/orders/${created.order.id}/pay`);
  assert.equal(paid.order.status, 'paid'); assert.equal(paid.order.mode, 'simulation');
  await textIs(page.locator('#checkout-content .checkout-steps'), /模拟支付完成/);
  return paid.order;
}
async function approveAndPublish(creator, reviewer, id, title) {
  await go(reviewer, 'opc');
  const review = reviewer.locator(`[data-market-review="${id}"]`);
  await review.waitFor({ state: 'visible' });
  await review.locator('[data-review-note]').fill('浏览器验收：用途与字段配置符合本轮演示范围。');
  await mutate(reviewer, review.locator('[data-market-action="approve"]'), `/api/market/items/${id}/review`);
  await refreshMine(creator);
  await textIs(owned(creator, title).locator('.market-status'), /已通过/);
  await mutate(creator, owned(creator, title).locator('[data-market-action="publish"]'), `/api/market/items/${id}/publish`);
  await textIs(owned(creator, title).locator('.market-status'), /已上架/);
}
async function deniedConsult(page, pluginId, expected, explanation) {
  const session = await (await page.request.get(`${base}/api/session`)).json();
  const response = await page.request.post(`${base}/api/market/consult`, {
    headers: { 'X-CSRF-Token': session.csrf_token, Origin: base },
    data: { plugin_id: pluginId, question: '核验旧版本的使用权。' }
  });
  assert.equal(response.status(), expected, explanation);
  auxiliary.push({ check: explanation, status: response.status(), body: await response.json() });
}

async function checkLayout(page, width, label) {
  const check = await page.evaluate(({ width, label }) => {
    const visible = element => !!(element.offsetWidth || element.offsetHeight || element.getClientRects().length);
    const fields = Array.from(document.querySelectorAll('main .page:not([hidden]) input:not([type=checkbox]),main .page:not([hidden]) textarea,main .page:not([hidden]) select,dialog[open] input:not([type=checkbox]),dialog[open] textarea,dialog[open] select')).filter(visible);
    const wideFields = fields.filter(element => element.getBoundingClientRect().width > element.parentElement.getBoundingClientRect().width + 1).map(element => element.id || element.name);
    const dialogOverflow = Array.from(document.querySelectorAll('dialog[open]')).filter(element => element.scrollWidth > element.clientWidth + 1).map(element => element.id);
    const newControls = Array.from(document.querySelectorAll('#consumer-bottom-nav button,#opc-nav button,#page-plugins button,#page-shop button,#page-opc button,#page-orders button,.studio-coach button,.market-card .button,#checkout-dialog button,#consult-dialog button,#market-preview-dialog button')).filter(visible);
    const smallTargets = newControls.filter(element => element.getBoundingClientRect().height < 43.9).map(element => ({ text: element.textContent.trim(), height: element.getBoundingClientRect().height }));
    return { width, label, overflow: document.documentElement.scrollWidth > innerWidth + 1, wideFields, dialogOverflow, smallTargets };
  }, { width, label });
  layouts.push(check);
  assert(!check.overflow, `${width}px ${label} overflows viewport.`);
  assert.deepEqual(check.wideFields, [], `${width}px ${label} input exceeds container.`);
  assert.deepEqual(check.dialogOverflow, [], `${width}px ${label} dialog has horizontal overflow.`);
  assert.deepEqual(check.smallTargets, [], `${width}px ${label} has new controls below 44px.`);
}

(async () => {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXECUTABLE || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  const pages = {};
  for (const label of ['visitor', 'consumer', 'creator', 'reviewer']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
    const page = observe(await context.newPage(), label);
    page.setDefaultTimeout(12000); page.setDefaultNavigationTimeout(20000);
    activePage = page;
    await page.goto(base, { waitUntil: 'networkidle' });
    await page.locator('#opc-kind').waitFor({ state: 'attached' });
    const duplicateIds = await page.evaluate(() => { const seen = new Set(), duplicates = []; for (const node of document.querySelectorAll('[id]')) { if (seen.has(node.id)) duplicates.push(node.id); seen.add(node.id); } return duplicates; });
    assert.deepEqual(duplicateIds, [], 'Static and dynamically inserted markup must not duplicate IDs.');
    pages[label] = page;
  }
  const { visitor, consumer, creator, reviewer } = pages;
  const snapshot = await marketSnapshot(visitor);
  const paidPlugin = snapshot.items.find(item => item.kind === 'plugin' && item.price_cents > 0);
  const freePlugin = snapshot.items.find(item => item.kind === 'plugin' && item.price_cents === 0);
  const linkedProduct = snapshot.items.find(item => item.id === paidPlugin?.linked_product_ids[0]);
  assert(paidPlugin && freePlugin && linkedProduct, 'Isolated demo must supply paid/free plugins and a linked product.');
  const stamp = Date.now();
  const productTitle = `浏览器验收香品 ${stamp}`;
  const importedTitle = `导入咨询配置 ${stamp}`;
  let productId, importedId;

  await step('访客底部三类导航与独立 OPC 入口、无主调官方咨询、选材与偏好调整', async () => {
    await go(visitor, 'home');
    assert.equal(await visitor.locator('.portal-button').count(), 0);
    assert.equal(await visitor.locator('#consumer-bottom-nav button').count(), 3);
    await visitor.screenshot({ path: path.join(output, 'home-desktop.png'), fullPage: true });
    await go(visitor, 'opc');
    await textIs(visitor.locator('#opc-auth-message'), /先登录/);
    assert(!(await visitor.locator('#opc-content').isVisible()), 'Visitor must not see private creator form.');
    await go(visitor, 'studio');
    await visitor.locator('#clear-design').click();
    await visitor.locator('#coach-question').fill('还没有主调，我喜欢木质，第一步可以怎么选？');
    const advice = await mutate(visitor, visitor.locator('#coach-form button[type="submit"]'), '/api/market/consult');
    assert.equal(advice.plugin.id, 'official');
    await textIs(visitor.locator('#coach-answer'), /关于|木质/);
    await visitor.locator('#profile-palette [data-action="assign-material"][data-role="main"]').first().click();
    await visitor.locator('#slot-main .slot-material').waitFor({ state: 'visible' });
    await visitor.locator('[data-coach-facet="woody"][data-coach-group="preferred"]').click();
    assert.equal(await visitor.locator('[data-coach-facet="woody"][data-coach-group="preferred"]').getAttribute('aria-pressed'), 'true');
    await visitor.locator('[data-coach-facet="sweet"][data-coach-group="deemphasized"]').click();
    assert.equal(await visitor.locator('[data-coach-facet="sweet"][data-coach-group="deemphasized"]').getAttribute('aria-pressed'), 'true');
    await textIs(visitor.locator('#coach-feedback'), /更喜欢.*希望少一点/);
  });

  await step('消费者购买付费插件、明确模拟支付、咨询与关联实体商品选购', async () => {
    await login(consumer, 'demo_consumer');
    await go(consumer, 'plugins');
    await purchase(consumer, paidPlugin.title, '#plugin-grid');
    await consumer.locator('#checkout-dialog [data-market-action="use-plugin"]').click();
    await consumer.locator('#consult-dialog').waitFor({ state: 'visible' });
    assert(!(await consumer.locator('#checkout-dialog').isVisible()));
    await consumer.locator('#consult-question').fill('在书桌旁阅读，喜欢木质，怎样比较现成商品？');
    const reply = await mutate(consumer, consumer.locator('#consult-form button[type="submit"]'), '/api/market/consult');
    assert.equal(reply.plugin.id, paidPlugin.id);
    assert(reply.products.some(item => item.id === linkedProduct.id), 'Consultation must return the declared linked product.');
    await textIs(consumer.locator('#consult-thread .consult-turn > .consult-answer').last(), /书桌旁|木质/);
    await purchase(consumer, linkedProduct.title, '#consult-thread', 'buy');
    assert(!(await consumer.locator('#consult-dialog').isVisible()), 'Product checkout must close consultation dialog.');
    await consumer.locator('#checkout-dialog [data-go="orders"]').click();
    await consumer.locator('#page-orders').waitFor({ state: 'visible' });
    await settled(consumer);
    assert.equal(await consumer.locator('#market-orders .market-status').filter({ hasText: '模拟已支付' }).count(), 2);
    await textIs(consumer.locator('#market-orders'), /不会实际扣款|不会.*发货/);
    await go(consumer, 'studio');
    await consumer.locator('#profile-palette [data-action="assign-material"][data-role="main"]').first().click();
    await mutate(consumer, consumer.locator('#save-current-card'), '/api/evaluate');
    await consumer.locator('#card-dialog').waitFor({ state: 'visible' });
    await mutate(consumer, consumer.locator('#find-matches'), '/api/market/consult');
    await consumer.locator('#card-matches .market-card [data-market-action="buy"]').first().click();
    await consumer.locator('#checkout-dialog').waitFor({ state: 'visible' });
    assert(!(await consumer.locator('#card-dialog').isVisible()), 'Design recommendations must close the card before opening checkout.');
    await close(consumer, '#checkout-dialog');
  });

  await step('创作者实体商品草稿、预览、上架、首页展示与撤下', async () => {
    await login(creator, 'demo_creator');
    await login(reviewer, 'demo_reviewer');
    await go(creator, 'opc');
    await creator.locator('#opc-kind').selectOption('product');
    await creator.locator('#opc-title').fill(productTitle);
    await creator.locator('#opc-summary').fill('浏览器验收用的木质香氛展示，只用于模拟购买，没有实际库存。');
    await creator.locator('#opc-price').fill('68.00');
    await creator.locator('#opc-facets').fill('木质，清新');
    await creator.locator('[data-market-action="preview-form"]').click();
    await textIs(creator.locator('#market-preview-content'), new RegExp(productTitle));
    await close(creator, '#market-preview-dialog');
    const created = await mutate(creator, creator.locator('#opc-save'), '/api/market/items');
    productId = created.item.id; assert.equal(created.item.status, 'draft');
    await textIs(owned(creator, productTitle).locator('.market-status'), /草稿/);
    await mutate(creator, owned(creator, productTitle).locator('[data-market-action="publish"]'), `/api/market/items/${productId}/publish`);
    await go(consumer, 'home');
    await card(consumer, productTitle, '#home-market-picks').waitFor({ state: 'visible' });
    await mutate(creator, owned(creator, productTitle).locator('[data-market-action="withdraw"]'), `/api/market/items/${productId}/withdraw`);
    await go(consumer, 'home');
    await card(consumer, productTitle, '#home-market-picks').waitFor({ state: 'detached' });
    assert.equal(await card(consumer, productTitle, '#home-market-picks').count(), 0);
    await textIs(owned(creator, productTitle).locator('.market-status'), /已撤下/);
  });

  await step('JSON 配置导入、插件提交审核、独立审核者通过与作者上架', async () => {
    await creator.locator('[data-market-action="reset-form"]').click();
    const config = { kind: 'plugin', title: importedTitle, summary: '通过 JSON 导入的专业咨询工具，帮助比较木质方向和已有香品。', price_cents: 2900, facets: ['woody'], instructions: '只根据资料与用户偏好给出比较建议，不提供已经实闻的承诺。', linked_product_ids: [linkedProduct.id], executable: 'IGNORED_UNTRUSTED_FIELD' };
    await creator.locator('#opc-config-file').setInputFiles({ name: 'consultation.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)) });
    await textIs(creator.locator('#opc-form-message'), /配置已填入/);
    assert.equal(await creator.locator('#opc-title').inputValue(), importedTitle);
    assert.equal(await creator.locator('#opc-price').inputValue(), '29.00');
    assert.equal(await creator.locator('#opc-instructions').inputValue(), config.instructions);
    assert(await creator.locator(`input[name="linked_product_ids"][value="${linkedProduct.id}"]`).isChecked());
    const saved = await mutate(creator, creator.locator('#opc-save'), '/api/market/items');
    importedId = saved.item.id;
    await mutate(creator, owned(creator, importedTitle).locator('[data-market-action="submit"]'), `/api/market/items/${importedId}/submit`);
    await textIs(owned(creator, importedTitle).locator('.market-status'), /待审核/);
    assert.equal(await owned(creator, importedTitle).locator('[data-market-action="publish"]').count(), 0);
    await approveAndPublish(creator, reviewer, importedId, importedTitle);
    await creator.screenshot({ path: path.join(output, 'opc-desktop.png'), fullPage: true });
    await go(consumer, 'plugins');
    await card(consumer, importedTitle, '#plugin-grid').waitFor({ state: 'visible' });
  });

  await step('插件修改撤下并重新审核；原版本购买权益不能用于新版本', async () => {
    await go(creator, 'opc');
    await owned(creator, paidPlugin.title).locator('[data-market-action="edit-item"]').click();
    await creator.locator('#opc-summary').fill(`${paidPlugin.summary} 本次修改后须重新提交平台审核。`);
    const saved = await mutate(creator, creator.locator('#opc-save'), `/api/market/items/${paidPlugin.id}`, 'PATCH');
    assert.equal(saved.item.status, 'draft'); assert.equal(saved.item.published, false);
    await textIs(owned(creator, paidPlugin.title).locator('.market-status'), /草稿/);
    assert(!(await marketSnapshot(consumer)).items.some(item => item.id === paidPlugin.id));
    await deniedConsult(consumer, paidPlugin.id, 404, '未上架的修改版本拒绝旧订单咨询（独立 HTTP 断言）');
    await go(consumer, 'orders');
    const oldOrder = consumer.locator('#market-orders .market-order-card').filter({ has: consumer.getByRole('heading', { name: paidPlugin.title, exact: true }) });
    await textIs(oldOrder, /未上架.*不能使用/);
    assert.equal(await oldOrder.locator('[data-market-action="use-plugin"]').count(), 0);
    await mutate(creator, owned(creator, paidPlugin.title).locator('[data-market-action="submit"]'), `/api/market/items/${paidPlugin.id}/submit`);
    await approveAndPublish(creator, reviewer, paidPlugin.id, paidPlugin.title);
    await deniedConsult(consumer, paidPlugin.id, 403, '重新审核上架的新版本拒绝旧版本权益（独立 HTTP 断言）');
    await go(consumer, 'plugins');
    await textIs(card(consumer, paidPlugin.title, '#plugin-grid').locator('[data-market-action="use-plugin"]'), /选择并购买插件/);
    await consumer.screenshot({ path: path.join(output, 'plugin-desktop.png'), fullPage: true });
  });

  await step('退出清理创作者私有表单、预览内容、咨询草稿与切换账号状态', async () => {
    await creator.locator('[data-market-action="reset-form"]').click();
    await creator.locator('#opc-kind').selectOption('work');
    await creator.locator('#opc-title').fill(`QA_PRIVATE_INPUT_${stamp}`);
    await creator.locator('#opc-summary').fill(`QA_PRIVATE_SUMMARY_${stamp}`);
    await creator.locator('[data-market-action="preview-form"]').click();
    await textIs(creator.locator('#market-preview-content'), /QA_PRIVATE_INPUT/);
    await close(creator, '#market-preview-dialog');
    await mutate(creator, creator.locator('#account-area [data-action="logout"]'), '/api/logout');
    assert.equal(await creator.locator('#opc-title').inputValue(), '');
    assert.equal(await creator.locator('#opc-summary').inputValue(), '');
    assert.equal(await creator.locator('#market-preview-content').innerHTML(), '');
    assert.equal(await creator.locator('dialog[open]').count(), 0);
    assert.equal(await creator.locator('#opc-items [data-market-item]').count(), 0);
    await login(creator, 'demo_consumer');
    await go(creator, 'opc');
    await creator.locator('#opc-activation').waitFor({ state: 'visible' });
    assert(!(await creator.locator('#opc-content').isVisible()), 'Ordinary consumers see activation rather than creator content.');
    assert.equal(await creator.locator('#opc-items [data-market-item]').count(), 0, 'Consumer must not inherit creator private items.');
    await mutate(creator, creator.locator('#account-area [data-action="logout"]'), '/api/logout');
    await login(creator, 'demo_creator');
    await go(creator, 'opc');
    await go(consumer, 'plugins');
    await card(consumer, freePlugin.title, '#plugin-grid').locator('[data-market-action="use-plugin"]').click();
    await consumer.locator('#consult-dialog').waitFor({ state: 'visible' });
    await consumer.locator('#consult-question').fill(`QA_PRIVATE_QUESTION_${stamp}`);
    await close(consumer, '#consult-dialog');
    await mutate(consumer, consumer.locator('#account-area [data-action="logout"]'), '/api/logout');
    assert.equal(await consumer.locator('#consult-question').inputValue(), '');
    for (const selector of ['#checkout-content', '#consult-content', '#market-preview-content']) assert.equal(await consumer.locator(selector).innerHTML(), '');
    assert.equal(await consumer.locator('dialog[open]').count(), 0);
    assert.equal(await consumer.locator('#market-orders .market-order-card').count(), 0);
    await login(consumer, 'demo_consumer');
  });

  await step('360 / 390 / 768 / 1440 页面和交易、咨询、预览弹窗可操作且无横向溢出', async () => {
    for (const width of [360, 390, 768, 1440]) {
      for (const page of [consumer, creator]) await page.setViewportSize({ width, height: 900 });
      for (const id of ['home', 'plugins', 'shop', 'opc', 'studio', 'orders']) {
        const page = id === 'opc' ? creator : consumer;
        await go(page, id);
        await checkLayout(page, width, id);
      }
      await go(consumer, 'studio');
      await consumer.locator('#profile-palette [data-action="assign-material"][data-role="main"]').first().click();
      await mutate(consumer, consumer.locator('#save-current-card'), '/api/evaluate');
      await consumer.locator('#card-dialog').waitFor({ state: 'visible' });
      await mutate(consumer, consumer.locator('#find-matches'), '/api/market/consult');
      await consumer.locator('#card-matches .market-card').first().waitFor({ state: 'visible' });
      await checkLayout(consumer, width, 'card-dialog-with-market-recommendations');
      await close(consumer, '#card-dialog');
      await go(consumer, 'plugins');
      await card(consumer, paidPlugin.title, '#plugin-grid').locator('[data-market-action="use-plugin"]').click();
      await consumer.locator('#checkout-dialog').waitFor({ state: 'visible' });
      await checkLayout(consumer, width, 'checkout-dialog');
      await consumer.locator('#checkout-dialog [data-market-action="create-order"]').click({ trial: true });
      await close(consumer, '#checkout-dialog');
      await card(consumer, freePlugin.title, '#plugin-grid').locator('[data-market-action="use-plugin"]').click();
      await consumer.locator('#consult-dialog').waitFor({ state: 'visible' });
      if (width === 360) {
        await consumer.locator('#consult-question').fill('手机上可以怎样比较柑橘和花香？');
        await mutate(consumer, consumer.locator('#consult-form button[type="submit"]'), '/api/market/consult');
        await consumer.locator('#consult-thread .consult-answer').first().waitFor({ state: 'visible' });
      }
      await checkLayout(consumer, width, 'consult-dialog');
      await close(consumer, '#consult-dialog');
      await owned(creator, importedTitle).locator('[data-market-action="preview-item"]').click();
      await creator.locator('#market-preview-dialog').waitFor({ state: 'visible' });
      await checkLayout(creator, width, 'market-preview-dialog');
      await close(creator, '#market-preview-dialog');
    }
    await consumer.setViewportSize({ width: 390, height: 844 });
    await go(consumer, 'plugins');
    await consumer.screenshot({ path: path.join(output, 'consumer-mobile.png'), fullPage: true });
  });

  for (const [type, entries] of Object.entries(errors)) assert.deepEqual(entries, [], `Browser ${type} must be empty.`);
  const report = { passed: true, results, layouts, auxiliary, errors, screenshots: ['home-desktop.png', 'plugin-desktop.png', 'opc-desktop.png', 'consumer-mobile.png'], visualReview: '待主执行者逐张审阅；浏览器几何检查不代表美术验收。', scope: '隔离临时库、真实 Chrome 和实际 UI 点击；本地配置咨询、模拟订单与支付，无真实扣款、发货、外部模型或气味验证。' };
  fs.writeFileSync(path.join(output, '浏览器验收.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ passed: true, checks: results.length, layoutChecks: layouts.length, screenshots: report.screenshots, errors }));
  await browser.close();
})().catch(async error => {
  if (activePage && !activePage.isClosed()) {
    try { await activePage.screenshot({ path: path.join(output, 'failure.png'), fullPage: true }); }
    catch (screenshotError) { errors.requestfailed.push({ page: 'failure screenshot', message: screenshotError.message }); }
  }
  fs.writeFileSync(path.join(output, '浏览器验收.json'), JSON.stringify({ passed: false, stage, error: error.stack, results, layouts, auxiliary, errors, scope: '仅隔离临时演示库；失败结果未当作通过。' }, null, 2));
  console.error(error.stack);
  if (browser) await browser.close();
  process.exitCode = 1;
});
