/* context.js — 指定组件上下文（chips）与容器列表（🎯 挂上下文数据源） */
function renderCtx(){$('#ctxbar').innerHTML=ATTACHED.map((c,i)=>`<span class="chip"><span class="ic">🎯</span>${esc(c.name||c.id)}<span class="x" data-i="${i}">✕</span></span>`).join('');
  $('#ctxbar').querySelectorAll('.x').forEach(x=>x.onclick=()=>{ATTACHED.splice(+x.dataset.i,1);renderCtx();});}
function attach(o){if(!o||!o.id)return;if(ATTACHED.some(a=>a.id===o.id))return;ATTACHED.push({id:o.id,name:o.name,type:o.type});renderCtx();}
async function attachSelected(){try{const j=await api('/api/selection');const sel=j.selected||[],comp=j.components||[];if(!sel.length&&!comp.length){log('pen.dev 无选中图层');return;}sel.forEach(attach);if(sel.length)log('已附加选中 '+sel.length+' 项');else log('无选中，可在右侧容器列表点 🎯 挑选');}catch(e){log('附加失败: '+e.message);}}
// 画布活动自动监控：轮询 /api/activity，区分"变化后稳定=完成"与"毫无变化=没干活(idle)"
let _monTimer=null;
function stopMonitor(){if(_monTimer){clearInterval(_monTimer);_monTimer=null;}}
function startMonitor(opts={}){const el=$('#monitorStat');if(!el)return;stopMonitor();
  const stableMs=opts.stableMs||20000,startupMs=opts.startupMs||45000,maxMs=opts.maxMs||300000;
  let baseline=null,last=null,lastChange=Date.now(),start=Date.now(),saw=false,deadline=Date.now()+maxMs;
  el.textContent='🟢 监控中…';
  _monTimer=setInterval(async()=>{
    try{const j=await api('/api/activity?uri='+encodeURIComponent(uri()));const c=j.count;
      if(baseline===null){baseline=c;last=c;}
      if(c!==last){last=c;saw=true;lastChange=Date.now();el.textContent='🟠 子 agent 运行中… 节点数 '+c;}
      else if(saw&&Date.now()-lastChange>=stableMs){el.textContent='✅ 子 agent 已完成（画布变化后稳定）· 节点数 '+c;log('子 agent 完成：节点数 '+baseline+'→'+c);stopMonitor();refresh();}
      else if(!saw&&Date.now()-start>=startupMs){el.textContent='⚠️ 无活动：子 agent 疑似没干活（节点数仍 '+c+'）';log('监控：画布无变化，子 agent 疑似未产出');stopMonitor();}
      else if(Date.now()>deadline){el.textContent='⏹ 监控超时 · 节点数 '+c;stopMonitor();}
      else el.textContent=(saw?'🟠 运行中… ':'🟢 等待子 agent 活动… ')+'节点数 '+c;
    }catch(e){el.textContent='❌ '+e.message;stopMonitor();}
  },3000);
}
function monitorCanvas(){startMonitor();}
/* 图层树 + 组件库渲染见 panels.js */
