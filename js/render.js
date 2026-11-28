/* render.js — 消息与会话用量渲染（renderUser/renderToolGroup/renderAssistant/renderMsg/setUsage） */
function renderUser(m){const d=document.createElement('div');d.className='msg user';
  if(m.context&&m.context.length){const c=document.createElement('div');c.className='chips';c.innerHTML=m.context.map(x=>`<span class="chip"><span class="ic">🎯</span>${esc(x.name||x.id)}</span>`).join('');d.appendChild(c);}
  const b=document.createElement('div');b.className='bub';b.textContent=m.content;d.appendChild(b);return d;}
function renderToolGroup(calls){const det=document.createElement('details');det.className='tgroup';det.open=false;
  det.innerHTML=`<summary><span class="chev">▸</span>🔧 ${calls.length} 次工具调用</summary>`;
  for(const c of calls){
    const st=c.pending?'<span class="st run">◐</span>':(c.ok?'<span class="st ok">✓</span>':'<span class="st err">✗</span>');
    const cd=document.createElement('details');cd.className='tcall';
    const sum=document.createElement('summary');
    sum.innerHTML=`<span class="ic">${TOOL_IC[c.name]||'🔧'}</span><span class="nm">${esc(c.name)}</span><span class="arg">${esc(String(JSON.stringify(c.args??null)).slice(0,72))}</span>${st}`;
    cd.appendChild(sum);
    const body=document.createElement('div');body.className='tbody';
    const argsTxt=JSON.stringify(c.args??{},null,2);
    const resTxt=(c.result!=null&&c.result!=='')?c.result:(c.preview||'');
    body.innerHTML=`<div class="sec"><b>参数</b><pre>${esc(argsTxt)}</pre></div><div class="sec"><b>结果</b><pre>${esc(resTxt||'(无)')}</pre></div>`;
    cd.appendChild(body);det.appendChild(cd);}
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
