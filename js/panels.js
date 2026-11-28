/* panels.js — 右栏：图层浏览（可展开树 + 挂载）。Pencil 组件库因 pen.dev 无真实数据（无变体概念、execute 只作用活动文档）已从设计稿与前端移除 */
const NODE_IC = { frame: '🗂', text: '🅣', shape: '⬠', image: '🖼', group: '📁', ref: '🧩', variants: '🎛', path: '✒', svg: '🧬', icon: '★', component: '◇' };
let TREES = [], collapsed = new Set();

function docName() { const m = uri().match(/\/([^/]+\.pen)/); return m ? decodeURIComponent(m[1]) : ''; }

async function refresh() { await loadTree(); }

async function loadTree() {
  try {
    const j = await api('/api/tree?uri=' + encodeURIComponent(uri()));
    TREES = j.nodes || [];
    // 默认收拢：把所有"有子节点"的层放进 collapsed，初始只显示顶层画板，点 ▸ 再展开
    collapsed = new Set();
    for (let i = 0; i < TREES.length; i++) { if (i + 1 < TREES.length && TREES[i + 1].d > TREES[i].d) collapsed.add(TREES[i].id); }
    const boards = TREES.filter(n => n.d === 0).length;
    const sub = $('#treeSub'); if (sub) sub.textContent = (docName() || '当前文档') + ' · ' + boards + ' 个画板';
    renderTree();
  } catch (e) { log('图层加载失败: ' + e.message); }
}

function renderTree() {
  const g = $('#treeBox'); if (!g) return;
  if (!TREES.length) { g.innerHTML = '<small>（画布为空）</small>'; return; }
  const att = new Set(ATTACHED.map(a => a.id));
  let html = '', hideDepth = null;
  for (let i = 0; i < TREES.length; i++) {
    const n = TREES[i];
    if (hideDepth != null) { if (n.d > hideDepth) continue; hideDepth = null; }
    const hasKids = i + 1 < TREES.length && TREES[i + 1].d > n.d;
    const isCol = hasKids && collapsed.has(n.id);
    if (isCol) hideDepth = n.d;
    const caret = hasKids ? (isCol ? '▸' : '▾') : '·';
    const a = att.has(n.id);
    html += `<div class="trow2" style="padding-left:${6 + n.d * 12}px" data-id="${esc(n.id)}" data-nm="${esc(n.n || '')}" data-t="${esc(n.t)}">`
      + `<span class="tcaret" data-tg="${esc(n.id)}" data-hk="${hasKids ? 1 : 0}">${caret}</span>`
      + `<span class="tic">${NODE_IC[n.t] || '▫'}</span>`
      + `<span class="tnm" title="${esc(n.t)}">${esc(n.n || '(未命名)')}</span>`
      + `<span class="tact${a ? ' on' : ''}" data-att="${esc(n.id)}" data-nm="${esc(n.n || '')}" data-t="${esc(n.t)}">${a ? '✓' : '＋'}</span></div>`;
  }
  g.innerHTML = html;
  g.querySelectorAll('.tcaret').forEach(el => el.onclick = () => { if (el.dataset.hk !== '1') return; const id = el.dataset.tg; collapsed.has(id) ? collapsed.delete(id) : collapsed.add(id); renderTree(); });
  g.querySelectorAll('.tact').forEach(el => el.onclick = () => { attach({ id: el.dataset.att, name: el.dataset.nm, type: el.dataset.t }); renderTree(); });
}
