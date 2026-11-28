/* mention.js — 输入框 @ 提及：选择 pen.dev 可复用组件 / 顶层图层，挂为上下文 */
let MENTIONS=[], _menIdx = 0, _menOpen = false, _menItems = [], _menLoading = false;

async function loadMentions() {
  if (_menLoading) return; _menLoading = true;
  try {
    const j = await api('/api/components?uri=' + encodeURIComponent(uri()));
    MENTIONS = [
      ...(j.components || []).map(c => ({ ...c, kind: '组件' })),
      ...(j.frames || []).map(f => ({ ...f, kind: '图层' })),
    ];
  } catch (e) { MENTIONS = []; }
  _menLoading = false;
}
function resetMentions() { MENTIONS = []; }

function mentionToken() {
  const v = $('#input').value;
  const m = v.match(/(^|\s)@([^\s@]*)$/); // 末尾正在输入的 @query
  return m ? m[2] : null;
}
function closeMention() { _menOpen = false; const box = $('#atMenu'); if (box) box.style.display = 'none'; }
async function renderMention() {
  const box = $('#atMenu'); if (!box) return;
  const q = mentionToken();
  if (q === null) { closeMention(); return; }
  if (!MENTIONS.length) { await loadMentions(); const q2 = mentionToken(); if (q2 === null) return; }
  const ql = (mentionToken() || '').toLowerCase();
  _menItems = MENTIONS.filter(x => (x.name || x.id || '').toLowerCase().includes(ql)).slice(0, 40);
  if (!_menItems.length) { closeMention(); return; }
  if (_menIdx >= _menItems.length) _menIdx = 0;
  box.style.display = 'block';
  box.innerHTML = _menItems.map((x, i) => `<div class="sitem${i === _menIdx ? ' on' : ''}" data-i="${i}"><b>${x.kind === '组件' ? '🧩' : '🗂'}</b><span>${esc(x.name || x.id)}</span><code>${esc(x.kind)}</code></div>`).join('');
  box.querySelectorAll('.sitem').forEach(el => el.onclick = () => acceptMention(+el.dataset.i));
  _menOpen = true;
}
function acceptMention(i) {
  const x = _menItems[i]; if (!x) return;
  $('#input').value = $('#input').value.replace(/(^|\s)@([^\s@]*)$/, '$1');
  attach({ id: x.id, name: x.name || x.id, type: x.type || 'component' });
  closeMention(); $('#input').focus();
}
