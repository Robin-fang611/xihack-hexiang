import { $, $$, state, toast } from './core.js';
import { renderAuthRequirements } from './account.js';
import { loadRecords } from './products.js';
import { renderIntegrationOptions } from './integration.js';
import { updatePaletteControls } from './studio.js';
import { refreshMarketplace, renderMarketplaceAccess } from './marketplace.js';
import { refreshPersonalHub } from './personal.js';
import { refreshWorks } from './works.js';

export const isOPCPortal = () => /^\/opc\/?$/.test(location.pathname);
const creatorPages = new Set(['opc', 'integration', 'manage']);
const category = page => ['plugins', 'shop'].includes(page) ? 'shop' : ['me', 'collection', 'library', 'orders'].includes(page) ? 'me' : 'home';

export function renderPortal() {
  const opc = isOPCPortal(); state.portal = opc ? 'creator' : 'consumer';
  document.body.dataset.app = opc ? 'opc' : 'consumer';
  document.body.dataset.portal = state.portal;
  $('#consumer-bottom-nav').hidden = opc;
  $('#opc-nav').hidden = !opc;
  $('#back-to-consumer').hidden = !opc;
  const cardIntegration = $('#card-to-integration'); if (cardIntegration) cardIntegration.hidden = !opc || !state.user?.opc_access;
  $('#app-context-label').textContent = opc ? '开发端 · 创作与上架' : '一案清事';
  $$('[data-opc-required]').forEach(node => { node.hidden = !opc || !state.user?.opc_access || (node.classList.contains('manager-only') && state.user?.role !== 'manager'); });
  const active = category(state.page);
  $$('.nav-button').forEach(node => {
    const selected = opc ? node.dataset.page === state.page : node.dataset.page === active;
    node.classList.toggle('active', selected);
    if (selected) node.setAttribute('aria-current', 'page'); else node.removeAttribute('aria-current');
  });
  const entry = $('#me-opc-entry'); if (entry) entry.textContent = state.openDemo ? '进入开发端 →' : state.user?.opc_access ? '进入 OPC 工作台 →' : '通过邀请码开启 →';
}

export function navigate(page, moveFocus = false) {
  const opc = isOPCPortal();
  if (!$('#page-' + page)) page = opc ? 'opc' : 'home';
  if (!opc && creatorPages.has(page)) { location.assign('/opc#' + encodeURIComponent(page)); return; }
  if (opc && !creatorPages.has(page) && page !== 'studio') { location.assign('/#' + encodeURIComponent(page)); return; }
  if (opc && !state.user?.opc_access) page = 'opc';
  if (page === 'manage' && state.user?.role !== 'manager') { page = 'opc'; toast('已有商品管理仅对平台管理者开放。'); }
  state.page = page;
  $$('.page').forEach(node => { const active = node.id === 'page-' + page; node.hidden = !active; node.classList.toggle('active', active); });
  history.replaceState(null, '', '#' + page);
  if (moveFocus) { window.scrollTo({ top: 0, behavior: 'instant' }); $('#main').focus({ preventScroll: true }); }
  renderAuthRequirements(); renderPortal(); renderMarketplaceAccess();
  if (['plugins', 'shop', 'opc', 'orders', 'home', 'me'].includes(page)) refreshMarketplace().catch(error => toast(error.message));
  if (['home', 'studio', 'opc'].includes(page)) refreshWorks().catch(error => toast(error.message));
  if (page === 'me') refreshPersonalHub();
  if (['collection', 'manage', 'opc'].includes(page) && state.user) loadRecords().catch(error => toast(error.message));
  if (page === 'integration') renderIntegrationOptions();
  if (page === 'studio') updatePaletteControls();
}
