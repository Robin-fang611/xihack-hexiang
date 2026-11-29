/** Adapted from GLM feature/dual-portal 367bfd7: reusable works and explicit publication. */
import { $, state, api, list, escapeHTML, tags, empty, message, busy, profile, toast } from './core.js';
import { loadRecords } from './products.js';
import { pushHistory, resetCandidateView, renderStudio } from './studio.js';
import { navigate, isOPCPortal } from './navigation.js';
let request = 0;

export function renderPublicWorks() {
  const container = $('#home-creator-works'); if (!container) return;
  container.innerHTML = state.works.length ? state.works.map(work => `<article class="market-card"><div class="market-card-body"><p class="eyebrow">${work.is_demo ? '演示作品' : '创作者作品'} · ${escapeHTML(work.creator_name || '创作者')}</p><h3>${escapeHTML(work.name)}</h3><p>${escapeHTML(work.public_note || work.scenario || '一份可以继续调整的数字构图。')}</p><div>${tags(work.display_facets || work.families)}</div><p class="fine-note">${escapeHTML(list(work.components).map(part => part.name).join(' / '))}</p><p class="fine-note">尚未制作或实闻；可用作设计起点。</p><div class="market-actions"><button type="button" class="button secondary" data-action="use-work" data-id="${escapeHTML(work.id)}">以此起稿 →</button></div></div></article>`).join('') : empty('等一份新的香气想法', '开发端公开的调香作品会出现在这里。');
}
export function renderWorkManagement() {
  const container = $('#creator-work-list'); if (!container) return;
  if (!isOPCPortal() || !state.user?.opc_access) { container.replaceChildren(); $('#creator-design-summary').textContent = ''; return; }
  const designs = state.savedDesigns;
  $('#creator-design-summary').textContent = `${designs.length} 份保存的调香作品 · ${designs.filter(item => item.published).length} 份已公开`;
  container.innerHTML = designs.length ? designs.map(design => `<article class="record-card" data-showcase="${escapeHTML(design.id)}"><div class="panel-heading"><h3>${escapeHTML(design.name || '未名')}</h3><span class="market-status ${design.published ? 'approved' : 'draft'}">${design.published ? '已公开' : '仅开发端保存'}</span></div><p class="fine-note">${escapeHTML(list(design.components).map(part => part.name).join(' / '))} · ${escapeHTML(design.scenario || '场景待补充')}</p><p class="fine-note">公开名称、构图、场景和署名；私人原话与附件不公开。</p><form class="showcase-form" data-id="${escapeHTML(design.id)}" data-revision="${Number(design.publication_revision || 0)}"><div class="field"><label for="work-note-${escapeHTML(design.id)}">公开创作说明</label><textarea id="work-note-${escapeHTML(design.id)}" name="public_note" rows="2" maxlength="500">${escapeHTML(design.public_note || '')}</textarea></div><div class="market-actions"><button type="submit" class="button primary">${design.published ? '更新公开说明' : '发布作品'}</button>${design.published ? `<button type="button" class="button quiet" data-work-unpublish="${escapeHTML(design.id)}" data-revision="${Number(design.publication_revision || 0)}">撤下作品</button>` : ''}</div><div class="notice" hidden></div></form></article>`).join('') : empty('保存自己的第一份调香作品', '在开发端的作品创作里选材、比较，再保存香笺。', '<button type="button" class="button quiet" data-go="studio">新建调香作品</button>');
}
export async function refreshWorks() {
  const current = ++request; const version = state.accountVersion;
  const result = await api('/api/works');
  if (current !== request || version !== state.accountVersion) return;
  state.works = list(result.works); renderPublicWorks(); renderStudio();
}
export function useWork(id) {
  const work = state.works.find(item => item.id === id); if (!work) return;
  pushHistory();
  const excluded = [...new Set([...state.excluded, ...list(work.excluded_ids)])];
  const components = list(work.components);
  state.components = components.map(part => ({ profile_id: part.profile_id, role: part.role })).filter(part => profile(part.profile_id) && !excluded.includes(part.profile_id));
  state.preferred = list(work.preferred_facets).filter(key => state.facets[key]);
  state.deemphasized = list(work.deemphasized_facets).filter(key => state.facets[key] && !state.preferred.includes(key));
  state.excluded = excluded; state.draftName = work.name || ''; state.selectedMaterial = null;
  $('#design-scene').value = work.scenario || ''; $('#design-words').value = ''; $('#card-name').value = state.draftName;
  resetCandidateView(); renderStudio(); $('.preset-drawer').open = false; navigate('studio', true);
  message('#studio-message', components.some(part => excluded.includes(part.profile_id)) ? '已采用作品作为起点；与你的排除项冲突的材料已移出，排除条件保留。' : `已采用「${work.name}」作为起点。原作者的私人原话不会带入，你可以继续调整。`);
}
async function publishWork(form, action, button) {
  const version = state.accountVersion; const values = new FormData(form);
  await busy(button, '处理中…', async () => {
    try {
      await api(`/api/designs/${encodeURIComponent(form.dataset.id)}/${action}`, { method: 'POST', body: { expected_revision: Number(form.dataset.revision), ...(action === 'publish' ? { public_note: String(values.get('public_note') || '').trim() } : {}) } });
      if (version !== state.accountVersion) return;
      await Promise.all([loadRecords(), refreshWorks()]); renderWorkManagement(); toast(action === 'publish' ? '作品已公开，可以在用户端作为调香起点。' : '作品已撤下，开发端记录保留。');
    } catch (error) { if (version !== state.accountVersion) return; const notice = $('.notice', form); notice.textContent = error.status === 409 ? `${error.message} 公开说明输入已保留。` : error.message; notice.hidden = false; notice.className = 'notice danger'; }
  });
}
export function setupWorks() {
  document.addEventListener('records:updated', renderWorkManagement);
  document.addEventListener('account:cleared', () => { request++; renderWorkManagement(); });
  document.addEventListener('submit', event => { const form = event.target; if (!form.classList.contains('showcase-form')) return; event.preventDefault(); publishWork(form, 'publish', form.querySelector('button[type=submit]')); });
  document.addEventListener('click', event => { const button = event.target.closest('[data-work-unpublish]'); if (!button) return; publishWork(button.closest('.showcase-form'), 'unpublish', button); });
}
