import { $, state, escapeHTML, empty } from './core.js';
import { loadRecords } from './products.js';
import { renderMarketplaceAssets } from './marketplace.js';

let request = 0;
export function renderPersonalHub() {
  const profile = $('#profile-summary'); if (!profile) return;
  if (!state.user) {
    profile.innerHTML = state.openDemo ? '<p>正在读取用户端的作品与资产。</p>' : '<h2>把自己的香气记录留在这里</h2><p>登录后查看私人资料、作品与已购咨询插件。</p><button type="button" class="button primary" data-action="login">登录 / 注册</button>';
    $('#me-designs').innerHTML = empty('自己的第一张香笺', '在官方调香台探索、保存，再回来接续。', '<button type="button" class="button quiet" data-go="studio">去调香台</button>');
  } else {
    profile.innerHTML = state.openDemo ? '<h2>我的香气记录</h2><p>用户端的作品、咨询插件与选购记录集中在这里。</p>' : `<h2>${escapeHTML(state.user.display_name || state.user.username)}</h2><p>账号 ${escapeHTML(state.user.username)} · ${state.user.role === 'manager' ? '平台管理者' : '个人账号'}</p><p class="fine-note">私人资料与市场公开内容分别保存。</p>`;
    $('#me-designs').innerHTML = state.savedDesigns.length ? state.savedDesigns.slice(0, 3).map((item, index) => `<article class="record-card"><h3>${escapeHTML(item.name || item.design?.name || '未名')}</h3><p class="subtle">${escapeHTML(item.scenario || item.design?.scenario || '个人数字设计')}</p><button type="button" class="text-button" data-action="reopen-design" data-index="${index}">打开香笺 →</button></article>`).join('') : empty('还没有保存的香笺', '保存自己的调香作品后，会出现在这里。', '<button type="button" class="button quiet" data-go="studio">开始一份设计</button>');
  }
  renderMarketplaceAssets();
}
export async function refreshPersonalHub() {
  const revision = ++request; const account = state.accountVersion;
  renderPersonalHub();
  if (!state.user) return;
  try { await loadRecords(); if (revision === request && account === state.accountVersion) renderPersonalHub(); }
  catch (error) { if (revision === request && account === state.accountVersion) $('#me-designs').innerHTML = `<p class="notice danger">${escapeHTML(error.message)}</p>`; }
}
export function setupPersonalHub() {
  document.addEventListener('account:changed', () => { if (state.page === 'me') refreshPersonalHub(); else renderPersonalHub(); });
  document.addEventListener('account:cleared', () => { request++; $('#profile-summary').replaceChildren(); $('#me-designs').replaceChildren(); renderPersonalHub(); });
}
