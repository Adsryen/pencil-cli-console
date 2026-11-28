/* context.js — 指定组件上下文（chips）与容器列表（🎯 挂上下文数据源） */
function renderCtx(){$('#ctxbar').innerHTML=ATTACHED.map((c,i)=>`<span class="chip"><span class="ic">🎯</span>${esc(c.name||c.id)}<span class="x" data-i="${i}">✕</span></span>`).join('');
  $('#ctxbar').querySelectorAll('.x').forEach(x=>x.onclick=()=>{ATTACHED.splice(+x.dataset.i,1);renderCtx();});}
function attach(o){if(!o||!o.id)return;if(ATTACHED.some(a=>a.id===o.id))return;ATTACHED.push({id:o.id,name:o.name,type:o.type});renderCtx();}
async function attachSelected(){try{const j=await api('/api/selection');const sel=j.selected||[],comp=j.components||[];if(!sel.length&&!comp.length){log('pen.dev 无选中图层');return;}sel.forEach(attach);if(sel.length)log('已附加选中 '+sel.length+' 项');else log('无选中，可在右侧容器列表点 🎯 挑选');}catch(e){log('附加失败: '+e.message);}}
// 画布活动自动监控：轮询 /api/activity，节点数持续不变即判定子 agent 完成/空闲
let _monTimer=null,_monLast=null,_monStableAt=0,_monDeadline=0;
function stopMonitor(){if(_monTimer){clearInterval(_monTimer);_monTimer=null;}}
function startMonitor(opts={}){const el=$('#monitorStat');if(!el)return;stopMonitor();
  const stableMs=opts.stableMs||8000,maxMs=opts.maxMs||240000;
  _monLast=null;_monStableAt=Date.now();_monDeadline=Date.now()+maxMs;el.textContent='🟢 监控中…';
  _monTimer=setInterval(async()=>{
    try{const j=await api('/api/activity?uri='+encodeURIComponent(uri()));const c=j.count;
      if(c!==_monLast){_monLast=c;_monStableAt=Date.now();el.textContent='🟠 子 agent 运行中… 节点数 '+c;}
      else if(Date.now()-_monStableAt>=stableMs){el.textContent='✅ 画布已稳定（子 agent 大概率完成/空闲）· 节点数 '+c;log('画布已稳定，节点数 '+c);stopMonitor();refresh();}
      else el.textContent='🟠 运行中… 节点数 '+c;
      if(Date.now()>_monDeadline){el.textContent='⏹ 监控结束（超时 '+Math.round(maxMs/1000)+'s）· 节点数 '+c;stopMonitor();}
    }catch(e){el.textContent='❌ '+e.message;stopMonitor();}
  },3000);
}
function monitorCanvas(){startMonitor();}
/* ---------- 图层树（像 pen.dev 官方「图层」面板；点 🎯 挂为上下文） ---------- */
let TREES=[];
const NODE_IC={frame:'🗂',text:'🅣',shape:'⬠',image:'🖼',group:'📁',ref:'🧩',variants:'🎛',path:'✒',svg:'🧬',icon:'★'};
async function refresh(){try{const j=await api('/api/tree?uri='+encodeURIComponent(uri()));TREES=j.nodes||[];$('#fcount').textContent=TREES.length;renderTree();}catch(e){log('刷新失败: '+e.message);}}
function renderTree(){const g=$('#frames');if(!TREES.length){g.innerHTML='<small>（无图层，画布为空）</small>';return;}
  g.innerHTML=TREES.map(n=>`<div class="tnode" style="padding-left:${Math.max(0,(n.d-1))*14}px" title="${esc(n.t)} · ${esc(n.id)}"><span class="tic">${NODE_IC[n.t]||'▫'}</span><span class="tnm">${esc(n.n||'(未命名)')}</span><span class="att" data-att="${esc(n.id)}" data-nm="${esc(n.n||'')}" data-t="${esc(n.t)}" title="挂为上下文">🎯</span></div>`).join('');
  g.querySelectorAll('[data-att]').forEach(a=>a.onclick=()=>{attach({id:a.dataset.att,name:a.dataset.nm,type:a.dataset.t});log('已挂图层 '+(a.dataset.nm||a.dataset.att));});}
