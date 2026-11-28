/* context.js — 指定组件上下文（chips）与容器列表（🎯 挂上下文数据源） */
function renderCtx(){$('#ctxbar').innerHTML=ATTACHED.map((c,i)=>`<span class="chip"><span class="ic">🎯</span>${esc(c.name||c.id)}<span class="x" data-i="${i}">✕</span></span>`).join('');
  $('#ctxbar').querySelectorAll('.x').forEach(x=>x.onclick=()=>{ATTACHED.splice(+x.dataset.i,1);renderCtx();});}
function attach(o){if(!o||!o.id)return;if(ATTACHED.some(a=>a.id===o.id))return;ATTACHED.push({id:o.id,name:o.name,type:o.type});renderCtx();}
async function attachSelected(){try{const j=await api('/api/selection');const sel=j.selected||[],comp=j.components||[];if(!sel.length&&!comp.length){log('pen.dev 无选中图层');return;}sel.forEach(attach);if(sel.length)log('已附加选中 '+sel.length+' 项');else log('无选中，可在右侧容器列表点 🎯 挑选');}catch(e){log('附加失败: '+e.message);}}
/* ---------- 容器列表（保留，仅作为挂上下文的来源；并行编排面板已移除） ---------- */
async function refresh(){try{const j=await api('/api/state?uri='+encodeURIComponent(uri()));FRAMES=j.frames||[];$('#fcount').textContent=FRAMES.length;renderFrames();}catch(e){log('刷新失败: '+e.message);}}
function renderFrames(){const g=$('#frames');g.innerHTML=FRAMES.length?FRAMES.map(f=>`<div class="frow"><input type="checkbox" class="ck" data-id="${esc(f.id)}"><span class="nm">${esc(f.name)}</span><code>${esc(f.id)}</code><span class="att" data-att="${esc(f.id)}" data-nm="${esc(f.name)}" title="挂为上下文">🎯</span></div>`).join(''):'<small>（无顶层框）</small>';
  g.querySelectorAll('[data-att]').forEach(a=>a.onclick=()=>{attach({id:a.dataset.att,name:a.dataset.nm,type:'frame'});log('已挂容器 '+a.dataset.nm);});}
