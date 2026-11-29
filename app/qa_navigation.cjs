/* The runner supplies a temporary demo server; this script never opens .local. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.XIHA_QA_BASE?.replace(/\/$/, '');
const output = process.env.XIHA_QA_OUTPUT;
if (!base || !output) throw new Error('XIHA_QA_BASE and XIHA_QA_OUTPUT are required.');
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/, 'Only an isolated loopback verification server is accepted.');
fs.mkdirSync(output, { recursive: true });

const results = [], layouts = [], auxiliary = [];
const errors = { pageerror: [], http404: [], static404: [], server: [], requestfailed: [] };
const password = 'ScentDemo-2026';
const stamp = Date.now();
const newcomerName = `nav_user_${stamp}`;
const draftTitle = `NAV_PRIVATE_DRAFT_${stamp}`;
const savedName = `导航验收香笺 ${stamp}`;
let browser, activePage, stage = '初始化';

function observe(page, label) {
  page.on('pageerror', error => errors.pageerror.push({ page: label, message: error.message }));
  page.on('requestfailed', request => errors.requestfailed.push({ page: label, url: request.url(), message: request.failure()?.errorText }));
  page.on('response', response => {
    if (response.status() === 404) (new URL(response.url()).pathname.startsWith('/static/') ? errors.static404 : errors.http404).push({ page: label, url: response.url() });
    else if (response.status() >= 500) errors.server.push({ page: label, url: response.url(), status: response.status() });
  });
  return page;
}
async function settled(page) { await page.waitForLoadState('networkidle'); }
async function waitText(locator, pattern) {
  await locator.waitFor({ state: 'visible' });
  const end = Date.now() + 12000;
  let value;
  while (Date.now() < end) {
    value = await locator.innerText();
    if (pattern.test(value)) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.match(value || '', pattern);
}
async function step(name, work) { stage = name; await work(); results.push(name); }
async function mutation(page, button, endpoint, expected = 200, method = 'POST') {
  activePage = page;
  const responsePromise = page.waitForResponse(response => response.request().method() === method && new URL(response.url()).pathname === endpoint);
  await button.click();
  const response = await responsePromise;
  const body = await response.json();
  assert.equal(response.status(), expected, `${method} ${endpoint}: ${JSON.stringify(body)}`);
  await settled(page);
  if (endpoint === '/api/logout') await page.locator('#account-area [data-action="login"]').waitFor({ state: 'visible' });
  return body;
}
async function session(page) {
  const response = await page.request.get(`${base}/api/session`);
  assert(response.ok()); return response.json();
}
async function auth(page, username, register = false) {
  activePage = page;
  await page.locator('#account-area [data-action="login"]').click();
  if (register) await page.locator('[data-auth-mode="register"]').click();
  await page.locator('#auth-username').fill(username);
  await page.locator('#auth-password').fill(password);
  await mutation(page, page.locator('#auth-submit'), register ? '/api/register' : '/api/login');
  await page.locator('#auth-dialog').waitFor({ state: 'hidden' });
  await page.locator('#account-area [data-action="logout"]').waitFor({ state: 'visible' });
  return session(page);
}
async function consumerPage(page, id) {
  activePage = page;
  if (new URL(page.url()).pathname !== '/') {
    await settled(page);
    await page.goto(`${base}/#home`, { waitUntil: 'networkidle' });
  }
  if (['home', 'shop', 'me'].includes(id)) await page.locator(`#consumer-bottom-nav [data-page="${id}"]`).click();
  else if (id === 'studio') {
    await page.locator('#consumer-bottom-nav [data-page="home"]').click();
    await page.locator('#page-home [data-go="studio"]').first().click();
  } else if (id === 'plugins') {
    await page.locator('#consumer-bottom-nav [data-page="shop"]').click();
    await page.locator('#page-shop .shop-tab-button[data-go="plugins"]').click();
  } else if (['collection', 'library', 'orders'].includes(id)) {
    await page.locator('#consumer-bottom-nav [data-page="me"]').click();
    await page.locator(`#page-me .personal-link[data-go="${id}"]`).click();
  } else throw new Error(`No UI route to ${id}.`);
  await page.locator(`#page-${id}`).waitFor({ state: 'visible' });
  await settled(page);
}
async function opcPage(page, suffix = '/opc#opc') {
  activePage = page; await settled(page);
  await page.goto(`${base}${suffix}`, { waitUntil: 'networkidle' });
  await page.locator('#page-opc').waitFor({ state: 'visible' });
}
async function close(page, id) {
  await page.locator(`${id} > button.close-dialog`).click();
  await page.locator(id).waitFor({ state: 'hidden' });
}
function publicCard(page, title, root) {
  return page.locator(`${root} .market-card`).filter({ has: page.getByRole('heading', { name: title, exact: true }) }).first();
}
async function denial(page, endpoint, data, expected, check, method = 'POST') {
  const identity = await session(page);
  const response = await page.request.fetch(`${base}${endpoint}`, {
    method, headers: { 'X-CSRF-Token': identity.csrf_token, Origin: base }, ...(data ? { data } : {})
  });
  assert.equal(response.status(), expected, check);
  const body = await response.json();
  auxiliary.push({ check, status: response.status(), code: body.code, error: body.error });
  return body;
}
async function layout(page, width, label, category) {
  const value = await page.evaluate(({ width, label }) => {
    const shown = element => !!(element.offsetWidth || element.offsetHeight || element.getClientRects().length);
    const nav = document.querySelector('#consumer-bottom-nav');
    const navShown = shown(nav);
    const bounds = navShown ? nav.getBoundingClientRect() : null;
    const fields = Array.from(document.querySelectorAll('main input:not([type=checkbox]),main textarea,main select,dialog[open] input:not([type=checkbox]),dialog[open] textarea')).filter(shown);
    const dialogs = Array.from(document.querySelectorAll('dialog[open]'));
    const navButtons = Array.from(nav.querySelectorAll('button'));
    return {
      width, label, app: document.body.dataset.app,
      overflow: document.documentElement.scrollWidth > innerWidth + 1,
      wideFields: fields.filter(element => element.getBoundingClientRect().width > element.parentElement.getBoundingClientRect().width + 1).map(element => element.id),
      nav: navShown ? { position: getComputedStyle(nav).position, left: bounds.left, right: bounds.right, bottom: bounds.bottom, height: bounds.height, count: navButtons.length, heights: navButtons.map(element => element.getBoundingClientRect().height), active: navButtons.filter(element => element.getAttribute('aria-current') === 'page').map(element => element.dataset.page) } : null,
      headerPortal: document.querySelector('.site-header .portal-switch') !== null,
      opcVisible: shown(document.querySelector('#opc-nav')),
      dialogOverlap: dialogs.filter(element => navShown && element.getBoundingClientRect().bottom > bounds.top + 1).map(element => element.id),
      dialogOverflow: dialogs.filter(element => element.scrollWidth > element.clientWidth + 1).map(element => element.id)
    };
  }, { width, label });
  layouts.push(value);
  assert(!value.overflow, `${width}px ${label} viewport overflow.`);
  assert.deepEqual(value.wideFields, [], `${width}px ${label} input overflow.`);
  assert.deepEqual(value.dialogOverlap, [], `${width}px ${label} bottom bar covers dialog.`);
  assert.deepEqual(value.dialogOverflow, [], `${width}px ${label} horizontal dialog overflow.`);
  assert.equal(value.headerPortal, false, 'Consumer/developer switch must be absent.');
  if (value.app === 'consumer') {
    assert(value.nav); assert.equal(value.nav.count, 3); assert.equal(value.nav.position, 'fixed');
    assert.equal(value.nav.left, 0); assert.equal(value.nav.right, width); assert.equal(value.nav.bottom, 900);
    assert(value.nav.heights.every(height => height >= 44));
    assert.deepEqual(value.nav.active, [category]); assert.equal(value.opcVisible, false);
  } else { assert.equal(value.nav, null); assert.equal(value.opcVisible, true); }
}

(async () => {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXECUTABLE || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  const pages = {};
  for (const label of ['visitor', 'consumer', 'creator', 'reviewer', 'newcomer']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
    const page = observe(await context.newPage(), label);
    page.setDefaultTimeout(12000); page.setDefaultNavigationTimeout(20000);
    activePage = page; await page.goto(base, { waitUntil: 'networkidle' });
    await page.locator('#opc-kind').waitFor({ state: 'attached' }); pages[label] = page;
  }
  const { visitor, consumer, creator, reviewer, newcomer } = pages;
  await auth(consumer, 'demo_consumer');
  await auth(creator, 'demo_creator');
  await auth(reviewer, 'demo_reviewer');

  await step('底部只有首页、选购、我的；子页面归属正确且四尺寸实际点击可用', async () => {
    for (const width of [360, 390, 768, 1440]) {
      await consumer.setViewportSize({ width, height: 900 });
      for (const [id, category] of [['home', 'home'], ['studio', 'home'], ['shop', 'shop'], ['plugins', 'shop'], ['me', 'me'], ['collection', 'me'], ['library', 'me'], ['orders', 'me']]) {
        await consumerPage(consumer, id); await layout(consumer, width, id, category);
      }
    }
  });

  await step('我的页展示账号、真实保存的香笺、已购买插件与订单入口', async () => {
    await consumer.setViewportSize({ width: 1440, height: 1000 });
    await consumerPage(consumer, 'studio');
    await consumer.locator('#profile-palette [data-action="assign-material"][data-role="main"]').first().click();
    await mutation(consumer, consumer.locator('#save-current-card'), '/api/evaluate');
    await consumer.locator('#card-dialog').waitFor({ state: 'visible' });
    await consumer.locator('#card-name').fill(savedName);
    await mutation(consumer, consumer.locator('#save-card'), '/api/designs', 201);
    await waitText(consumer.locator('#card-save-status'), /保存/);
    await close(consumer, '#card-dialog');
    const market = await (await consumer.request.get(`${base}/api/market`)).json();
    const paid = market.items.find(item => item.kind === 'plugin' && item.price_cents > 0);
    assert(paid, 'Demo must offer a paid plugin.');
    await consumerPage(consumer, 'plugins');
    await publicCard(consumer, paid.title, '#plugin-grid').locator('[data-market-action="use-plugin"]').click();
    await consumer.locator('#checkout-dialog').waitFor({ state: 'visible' });
    const created = await mutation(consumer, consumer.locator('[data-market-action="create-order"]'), '/api/market/orders', 201);
    await waitText(consumer.locator('#checkout-content .checkout-steps'), /已创建模拟订单/);
    await mutation(consumer, consumer.locator('[data-market-action="pay-order"]'), `/api/market/orders/${created.order.id}/pay`);
    await waitText(consumer.locator('#checkout-content .checkout-steps'), /模拟支付完成/);
    await close(consumer, '#checkout-dialog');
    await consumerPage(consumer, 'me');
    await waitText(consumer.locator('#profile-summary'), /体验用户|demo_consumer/);
    await waitText(consumer.locator('#me-designs'), new RegExp(savedName));
    await publicCard(consumer, paid.title, '#me-plugin-assets').waitFor({ state: 'visible' });
    await waitText(consumer.locator('#me-order-summary'), /模拟已支付/);
    assert(await consumer.locator('#page-me .personal-link[data-go="orders"]').isVisible());
    await consumer.screenshot({ path: path.join(output, 'my-desktop.png'), fullPage: true });
  });

  await step('访客 OPC 只登录；普通账号只激活；前端字段和注册权限伪造不能越权', async () => {
    await opcPage(visitor);
    await visitor.locator('#opc-auth-message').waitFor({ state: 'visible' });
    assert(!(await visitor.locator('#opc-activation').isVisible()));
    assert(!(await visitor.locator('#opc-content').isVisible()));
    await opcPage(consumer, '/opc#integration');
    await consumer.locator('#opc-activation').waitFor({ state: 'visible' });
    assert(!(await consumer.locator('#page-integration').isVisible()));
    assert(!(await consumer.locator('#opc-content').isVisible()));
    assert.equal((await session(consumer)).user.opc_access, false);
    const identity = (await session(consumer)).user;
    await consumer.evaluate(async user => { const { state } = await import('/static/modules/core.js'); state.user = { ...user, role: 'manager', opc_access: true }; }, identity);
    await denial(consumer, '/api/market/mine', null, 403, '私有作品 API 核验服务端开发权限', 'GET');
    await denial(consumer, '/api/market/items', { kind: 'work', title: '伪造开发权限', summary: '拒绝写入', role: 'manager', opc_access: true }, 403, '客户端 role/opc_access 字段不能授权发布者 API');
    await denial(consumer, '/api/opc/invites', {}, 403, '普通账号不能生成邀请码');
    await consumer.evaluate(async user => { const { state } = await import('/static/modules/core.js'); state.user = user; }, identity);
    await denial(consumer, '/api/register', { username: `nav_spoof_${stamp}`, password, role: 'manager' }, 403, '普通注册不能伪造管理员');
    await denial(consumer, '/api/register', { username: `nav_spoof_${stamp}`, password, opc_access: true }, 400, '普通注册不能注入开发权限');
    const current = await session(consumer); assert.equal(current.user.id, identity.id); assert.equal(current.user.opc_access, false);
    await consumer.screenshot({ path: path.join(output, 'opc-activation.png'), fullPage: true });
  });

  let invite;
  await step('审核者真实生成并复制72小时单次邀请码；普通注册账号验证后进入工作台', async () => {
    await opcPage(reviewer);
    await reviewer.locator('#opc-content').waitFor({ state: 'visible' });
    const issued = await mutation(reviewer, reviewer.locator('[data-market-action="generate-invite"]'), '/api/opc/invites', 201);
    invite = issued.code; assert.equal(typeof invite, 'string'); assert(invite.length >= 32);
    const hours = (Date.parse(issued.expires_at) - Date.now()) / 3600000;
    assert(hours > 71.9 && hours <= 72.01, 'Default invite validity must be 72 hours.');
    await reviewer.locator('#opc-created-invite-code').waitFor({ state: 'visible' });
    assert.equal(await reviewer.locator('#opc-created-invite-code').inputValue(), invite);
    await reviewer.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    await reviewer.locator('[data-market-action="copy-invite"]').click();
    await waitText(reviewer.locator('#toast'), /已复制|已选中的邀请码/);
    const copied = await reviewer.evaluate(async () => navigator.clipboard?.readText ? navigator.clipboard.readText() : null);
    assert.equal(copied, invite, 'Copy button must place the generated code on the isolated browser clipboard.');
    const registered = await auth(newcomer, newcomerName, true);
    assert.equal(registered.user.role, 'user'); assert.equal(registered.user.opc_access, false);
    await opcPage(newcomer);
    const invalid = `NOT_A_VALID_INVITE_${stamp}`;
    await newcomer.locator('#opc-invite-code').fill(invalid);
    await mutation(newcomer, newcomer.locator('#opc-invite-form button[type="submit"]'), '/api/opc/redeem', 400);
    await waitText(newcomer.locator('#opc-invite-message'), /不正确/);
    assert.equal(await newcomer.locator('#opc-invite-code').inputValue(), invalid);
    assert.equal((await session(newcomer)).user.opc_access, false);
    await newcomer.locator('#opc-invite-code').fill(invite);
    const activated = await mutation(newcomer, newcomer.locator('#opc-invite-form button[type="submit"]'), '/api/opc/redeem');
    assert.equal(activated.opc_access, true); assert.equal(activated.user.role, 'user');
    await newcomer.locator('#opc-activation').waitFor({ state: 'hidden' });
    await newcomer.locator('#opc-content').waitFor({ state: 'visible' });
    await newcomer.locator('#opc-kind').selectOption('work');
    await newcomer.locator('#opc-title').fill(draftTitle);
    await newcomer.locator('#opc-summary').fill('邀请码激活后的真实私有草稿；只验证演示上传流程。');
    const saved = await mutation(newcomer, newcomer.locator('#opc-save'), '/api/market/items', 201);
    assert.equal(saved.item.status, 'draft'); assert.equal(saved.item.published, false);
    await newcomer.locator(`[data-market-item="${saved.item.id}"]`).waitFor({ state: 'visible' });
    assert.equal((await session(newcomer)).user.role, 'user', 'Activation must not grant the manager role.');
  });

  await step('第二普通账号复用已兑邀请码被拒绝，保留输入且没有开发权限', async () => {
    await consumer.locator('#opc-invite-code').fill(invite);
    await mutation(consumer, consumer.locator('#opc-invite-form button[type="submit"]'), '/api/opc/redeem', 409);
    await waitText(consumer.locator('#opc-invite-message'), /已经被使用/);
    assert.equal(await consumer.locator('#opc-invite-code').inputValue(), invite);
    assert.equal((await session(consumer)).user.opc_access, false);
    assert(!(await consumer.locator('#opc-content').isVisible()));
  });

  await step('开发者退出清除私有草稿和邀请信息，返回用户端只出现三底栏', async () => {
    await mutation(newcomer, newcomer.locator('#account-area [data-action="logout"]'), '/api/logout');
    await newcomer.locator('#opc-auth-message').waitFor({ state: 'visible' });
    assert.equal(await newcomer.locator('#opc-title').inputValue(), '');
    assert.equal(await newcomer.locator('#opc-summary').inputValue(), '');
    assert.equal(await newcomer.locator('#opc-invite-code').inputValue(), '');
    assert.equal(await newcomer.locator('#opc-items').innerHTML(), '');
    assert.equal(await newcomer.locator('dialog[open]').count(), 0);
    await newcomer.locator('#back-to-consumer').click();
    await newcomer.waitForURL(`${base}/#home`);
    await newcomer.locator('#consumer-bottom-nav').waitFor({ state: 'visible' });
    assert.equal(await newcomer.locator('#consumer-bottom-nav button').count(), 3);
    assert(!(await newcomer.locator('#opc-nav').isVisible()));
    await mutation(reviewer, reviewer.locator('#account-area [data-action="logout"]'), '/api/logout');
    assert.equal(await reviewer.evaluate(() => document.querySelector('#opc-invite-created')?.innerHTML || ''), '');
    assert.equal(await reviewer.locator('#opc-review').innerHTML(), '');
  });

  await step('服务器 /opc 和 /opc/ 初始 HTML 已是独立 OPC 页面', async () => {
    for (const route of ['/opc', '/opc/']) {
      const response = await visitor.request.get(`${base}${route}`); assert(response.ok());
      const initial = await visitor.evaluate(source => {
        const document = new DOMParser().parseFromString(source, 'text/html');
        return { app: document.body.dataset.app, homeHidden: document.querySelector('#page-home').hidden, opcHidden: document.querySelector('#page-opc').hidden, opcActive: document.querySelector('#page-opc').classList.contains('active'), consumerHidden: document.querySelector('#consumer-bottom-nav').hidden, opcNavHidden: document.querySelector('#opc-nav').hidden };
      }, await response.text());
      assert.deepEqual(initial, { app: 'opc', homeHidden: true, opcHidden: false, opcActive: true, consumerHidden: true, opcNavHidden: false });
      auxiliary.push({ check: `${route} 初始页面分离`, ...initial });
    }
  });

  await step('四尺寸我的、选购、激活页和授权工作台，以及订单弹窗均无底栏遮挡', async () => {
    await opcPage(creator);
    for (const width of [360, 390, 768, 1440]) {
      for (const page of [consumer, creator]) await page.setViewportSize({ width, height: 900 });
      await opcPage(consumer);
      await consumer.locator('#opc-activation').waitFor({ state: 'visible' });
      await layout(consumer, width, '普通账号 OPC 激活');
      await creator.locator('#opc-content').waitFor({ state: 'visible' });
      await layout(creator, width, '授权 OPC 工作台');
      await consumerPage(consumer, 'me'); await layout(consumer, width, '我的资产', 'me');
      await consumerPage(consumer, 'shop'); await layout(consumer, width, '选购', 'shop');
      await consumer.locator('#market-products [data-market-action="buy"]').first().click();
      await consumer.locator('#checkout-dialog').waitFor({ state: 'visible' });
      await layout(consumer, width, '模拟选购弹窗', 'shop');
      await close(consumer, '#checkout-dialog');
    }
    await consumer.setViewportSize({ width: 390, height: 844 });
    await consumerPage(consumer, 'home');
    await consumer.screenshot({ path: path.join(output, 'navigation-mobile.png') });
  });

  for (const [type, entries] of Object.entries(errors)) assert.deepEqual(entries, [], `Unexpected browser ${type}.`);
  fs.writeFileSync(path.join(output, 'navigation-验收.json'), JSON.stringify({ passed: true, results, layouts, auxiliary, errors, screenshots: ['navigation-mobile.png', 'my-desktop.png', 'opc-activation.png'], visualReview: '待主执行者审阅截图；几何检查不能替代美术验收。', scope: '同一隔离演示库、五个独立浏览器上下文、真实 UI 登录/注册/邀请码/保存与模拟购买；预期403/400由独立HTTP断言记录。无正式账号、真实支付或部署。' }, null, 2));
  console.log(JSON.stringify({ passed: true, checks: results.length, layoutChecks: layouts.length, errors }));
  await browser.close();
})().catch(async error => {
  if (activePage && !activePage.isClosed()) {
    try { await activePage.screenshot({ path: path.join(output, 'navigation-failure.png'), fullPage: true }); }
    catch (failure) { errors.requestfailed.push({ page: 'failure screenshot', message: failure.message }); }
  }
  fs.writeFileSync(path.join(output, 'navigation-验收.json'), JSON.stringify({ passed: false, stage, error: error.stack, results, layouts, auxiliary, errors }, null, 2));
  console.error(error.stack);
  if (browser) await browser.close();
  process.exitCode = 1;
});
