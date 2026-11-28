/* context.js — 指定组件上下文（chips）与容器列表（🎯 挂上下文数据源） */
function renderCtx(){$('#ctxbar').innerHTML=ATTACHED.map((c,i)=>`<span class="chip"><span class="ic">🎯</span>${esc(c.name||c.id)}<span class="x" data-i="${i}">✕</span></span>`).join('');
  $('#ctxbar').querySelectorAll('.x').forEach(x=>x.onclick=()=>{ATTACHED.splice(+x.dataset.i,1);renderCtx();});}
function attach(o){if(!o||!o.id)return;if(ATTACHED.some(a=>a.id===o.id))return;ATTACHED.push({id:o.id,name:o.name,type:o.type});renderCtx();}
async function attachSelected(){try{const j=await api('/api/selection');const sel=j.selected||[],comp=j.components||[];if(!sel.length&&!comp.length){log('pen.dev 无选中图层');return;}sel.forEach(attach);if(sel.length)log('已附加选中 '+sel.length+' 项');else log('无选中，可在右侧容器列表点 🎯 挑选');}catch(e){log('附加失败: '+e.message);}}
// 直接监控画布活动（判断子 agent 是否结束）
async function monitorCanvas(){const el=$('#monitorStat');if(!el)return;el.textContent='监控画布中…';try{const j=await api('/api/wait',{uri:uri(),stableMs:5000,timeoutMs:60000});el.textContent=(j.status==='stable'?'✅ 已稳定：':j.status==='timeout'?'⏳ 仍在变化：':'❌ ')+j.message;log('监控: '+j.message);}catch(e){el.textContent='❌ '+e.message;}}
/* ---------- 图层树（像 pen.dev 官方「图层」面板；点 🎯 挂为上下文） ---------- */
let TREES=[];
const NODE_IC={frame:'🗂',text:'🅣',shape:'⬠',image:'🖼',group:'📁',ref:'🧩',variants:'🎛',path:'✒',svg:'🧬',icon:'★'};
async function refresh(){try{const j=await api('/api/tree?uri='+encodeURIComponent(uri()));TREES=j.nodes||[];$('#fcount').textContent=TREES.length;renderTree();}catch(e){log('刷新失败: '+e.message);}}
function renderTree(){const g=$('#frames');if(!TREES.length){g.innerHTML='<small>（无图层，画布为空）</small>';return;}
  g.innerHTML=TREES.map(n=>`<div class="tnode" style="padding-left:${Math.max(0,(n.d-1))*14}px" title="${esc(n.t)} · ${esc(n.id)}"><span class="tic">${NODE_IC[n.t]||'▫'}</span><span class="tnm">${esc(n.n||'(未命名)')}</span><span class="att" data-att="${esc(n.id)}" data-nm="${esc(n.n||'')}" data-t="${esc(n.t)}" title="挂为上下文">🎯</span></div>`).join('');
  g.querySelectorAll('[data-att]').forEach(a=>a.onclick=()=>{attach({id:a.dataset.att,name:a.dataset.nm,type:a.dataset.t});log('已挂图层 '+(a.dataset.nm||a.dataset.att));});}
