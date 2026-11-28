/* render.js — 消息与会话用量渲染（renderUser/renderToolGroup/renderAssistant/renderMsg/setUsage） */
function renderUser(m){const d=document.createElement('div');d.className='msg user';
  if(m.context&&m.context.length){const c=document.createElement('div');c.className='chips';c.innerHTML=m.context.map(x=>`<span class="chip"><span class="ic">🎯</span>${esc(x.name||x.id)}</span>`).join('');d.appendChild(c);}
  const b=document.createElement('div');b.className='bub';b.textContent=m.content;d.appendChild(b);return d;}
function renderToolGroup(calls){const det=document.createElement('details');det.className='tgroup';det.open=true;
  det.innerHTML=`<summary><span class="chev">▸</span>🔧 ${calls.length} 次工具调用</summary>`;
  for(const c of calls){const r=document.createElement('div');r.className='trow';
    const st=c.pending?'<span class="st run">◐</span>':(c.ok?'<span class="st ok">✓</span>':'<span class="st err">✗</span>');
    r.innerHTML=`<span class="ic">${TOOL_IC[c.name]||'🔧'}</span><span class="nm">${esc(c.name)}</span><span class="arg" title="${esc(JSON.stringify(c.args??null))}">${esc(String(JSON.stringify(c.args??null)).slice(0,80))}</span>${st}`;det.appendChild(r);}
  return det;}
function renderAssistant(m){const d=document.createElement('div');d.className='msg assistant';
  const head=document.createElement('div');head.className='arow';
  head.innerHTML=`<span class="av">A</span><span class="mn">${esc(m.model||'agent')}</span><span class="mt">· ${fmtDur(m.elapsedMs)} · ${m.usage?.rounds||0} 轮</span>`;d.appendChild(head);
  if(m.thinking){const th=document.createElement('div');th.className='think';th.innerHTML='<span class="dot"></span>思考中…';d.appendChild(th);}
  for(const b of (m.blocks||[])){
    if(b.type==='text'){const t=document.createElement('div');t.className='txt';t.innerHTML=md(b.text);d.appendChild(t);}
    else if(b.type==='tools'){d.appendChild(renderToolGroup(b.calls));}}
  if(m.error){const e=document.createElement('div');e.className='errbox';e.textContent=m.error;d.appendChild(e);}
  return d;}
function renderMsg(m){return m.role==='user'?renderUser(m):renderAssistant(m);}
/* ---------- 用量条 ---------- */
function setUsage(u,elapsed){if(!u){$('#usage').style.display='none';return;}$('#usage').style.display='grid';
  $('#u_time').textContent=fmtDur(elapsed);$('#u_in').textContent=fmtK(u.input);$('#u_out').textContent=fmtK(u.output);
  $('#u_cache').textContent=fmtK(u.cacheRead);$('#u_ctx').textContent=fmtK(u.context);$('#u_rounds').textContent=u.rounds;}
