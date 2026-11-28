/* sessions.js — 历史会话侧栏（loadSessions/renderSessions/openSession/newSession） */
async function loadSessions(){try{const j=await api('/api/sessions');renderSessions(j.sessions);}catch(e){log('会话列表失败: '+e.message);}}
function renderSessions(list){const g=$('#slist');if(!list.length){g.innerHTML='<div class="empty">还没有会话<br>点上方「+ 新建」开始</div>';return;}
  g.innerHTML=list.map(s=>`<div class="sitem${s.id===CURRENT?' active':''}" data-id="${esc(s.id)}"><div class="t"><div class="name">${esc(s.title||'新会话')}</div><div class="meta">${s.updatedAt?new Date(s.updatedAt).toLocaleString():'—'} · ${s.messageCount||0} 条</div></div><span class="cp" data-copy="${esc(s.id)}" title="复制会话 ID">⧉</span><span class="del" data-del="${esc(s.id)}" title="删除">✕</span></div>`).join('');
  g.querySelectorAll('.sitem').forEach(el=>el.onclick=e=>{if(e.target.dataset.del!==undefined||e.target.dataset.copy!==undefined)return;openSession(el.dataset.id);});
  g.querySelectorAll('[data-copy]').forEach(el=>el.onclick=async e=>{e.stopPropagation();const ok=await copyText(el.dataset.copy);el.textContent=ok?'✓':'✕';el.classList.toggle('done',ok);log(ok?('已复制会话 ID: '+el.dataset.copy):'复制失败');setTimeout(()=>{el.textContent='⧉';el.classList.remove('done');},1200);});
  g.querySelectorAll('[data-del]').forEach(el=>el.onclick=async e=>{e.stopPropagation();try{await api('/api/sessions/'+el.dataset.del,undefined,'DELETE');if(CURRENT===el.dataset.del){CURRENT=null;newSession();}else loadSessions();}catch(err){log('删除失败: '+err.message);}});}
async function openSession(id){CURRENT=id;$$('#slist .sitem').forEach(el=>el.classList.toggle('active',el.dataset.id===CURRENT));try{const s=await api('/api/sessions/'+id);setUri(s.uri);
  const th=$('#thread');th.innerHTML='';let lastU=null;for(const m of (s.messages||[])){th.appendChild(renderMsg(m));if(m.role==='assistant')lastU=m;}
  setUsage(lastU?.usage,lastU?.elapsedMs);th.scrollTop=th.scrollHeight;}catch(e){log('打开会话失败: '+e.message);}}
function newSession(){CURRENT=null;ATTACHED=[];renderCtx();$('#thread').innerHTML='<div class="empty">新会话 · 输入即开始<br>画布实时效果请在 pen.dev 官方 App 查看</div>';setUsage(null);loadSessions();}
