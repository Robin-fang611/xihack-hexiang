import { $, state, api, busy, facetLabel, profileName, escapeHTML, list } from './core.js';
import { toggleFacet, currentPayload } from './studio.js';

let requestVersion = 0;
function renderCoach() {
  const keys = ['woody', 'balsamic', 'sweet', 'spicy', 'green'].filter(key => state.facets[key]);
  $('#coach-controls').innerHTML = keys.map(key => `<div><span>${escapeHTML(facetLabel(key))}</span><button type="button" class="chip-button ${state.preferred.includes(key) ? 'active' : ''}" data-coach-facet="${key}" data-coach-group="preferred" aria-pressed="${state.preferred.includes(key)}" aria-label="更喜欢${escapeHTML(facetLabel(key))}">多一点</button><button type="button" class="chip-button negative ${state.deemphasized.includes(key) ? 'active' : ''}" data-coach-facet="${key}" data-coach-group="deemphasized" aria-pressed="${state.deemphasized.includes(key)}" aria-label="少一点${escapeHTML(facetLabel(key))}">少一点</button></div>`).join('');
  const main = state.components.find(item => item.role === 'main');
  const selected = [state.preferred.length ? `更喜欢${state.preferred.map(facetLabel).join('、')}` : '', state.deemphasized.length ? `希望少一点${state.deemphasized.map(facetLabel).join('、')}` : ''].filter(Boolean);
  $('#coach-feedback').textContent = `${main ? `当前以${profileName(main.profile_id)}作主调。` : '先选一味材料作主调。'}${selected.length ? selected.join('；') + '。比较候选后，随时可以改回来。' : '多一点或少一点，会保留为你的偏好，生成候选时一并参考。'}`;
}

export function setupStudioCoach() {
  document.addEventListener('design:rendered', renderCoach);
  document.addEventListener('design:changed', () => { requestVersion++; $('#coach-answer').hidden = true; $('#coach-answer').replaceChildren(); });
  document.addEventListener('account:cleared', () => { requestVersion++; $('#coach-form').reset(); $('#coach-answer').hidden = true; $('#coach-answer').replaceChildren(); });
  document.addEventListener('click', event => { const button = event.target.closest('[data-coach-facet]'); if (button) toggleFacet(button.dataset.coachGroup, button.dataset.coachFacet); });
  $('#coach-form').addEventListener('submit', async event => {
    event.preventDefault(); const version = ++requestVersion; const designVersion = state.designRevision; const accountVersion = state.accountVersion;
    const button = event.currentTarget.querySelector('button[type=submit]');
    await busy(button, '正在整理…', async () => {
      try {
        const result = await api('/api/market/consult', { method: 'POST', body: { plugin_id: 'official', question: $('#coach-question').value, ...(state.components.some(item => item.role === 'main') ? { design: currentPayload() } : {}) } });
        if (version !== requestVersion || designVersion !== state.designRevision || accountVersion !== state.accountVersion) return;
        $('#coach-answer').textContent = typeof result.answer === 'string' ? result.answer : list(result.answer).join('\n'); $('#coach-answer').hidden = false;
      } catch (error) { if (version !== requestVersion || accountVersion !== state.accountVersion) return; $('#coach-answer').textContent = error.message; $('#coach-answer').hidden = false; }
    });
  });
}
