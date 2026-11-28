/* chat.js — 对话：按会话独立并发运行 + 每会话队列(不打断) + 插队 + SSE 流式 + 归属隔离渲染 */
function cfg(){return{provider:$('#m_provider').value||'openai',base:$('#m_base').value.trim(),key:$('#m_key').value.trim(),model:$('#m_model').value.trim()};}

const running = new Map();   // sessionId -> { ctrl, live }
const queues = new Map();    // sessionId -> [job]

function isRunning(sid){return running.has(sid);}
function updateStopBtn(){const b=$('#stop');if(b)b.style.display=(CURRENT&&isRunning(CURRENT))?'':'none';}

async function sendChat(){
  const text=$('#input').value.trim();if(!text)return;
  const cm=text.match(/^(\/\w+)(?:\s+([\s\S]*))?$/);
  if(cm&&SLASH_COMMANDS.find(x=>x.cmd===cm[1])){$('#input').value='';closeSlash();runSlashCommand(cm[1],cm[2]||'');return;}
  const c=cfg();const model=getSelModel()||c.model;
  if(!c.base||!c.key||!model){openCfg('model');log('请先在「设置 · 模型供应商」填写 Base URL / API Key / 模型');return;}
  $('#input').value='';saveModel();closeSlash();if(typeof closeMention==='function')closeMention();
  const ctx=[...ATTACHED];ATTACHED=[];renderCtx();
  let sid=CURRENT;
  if(!sid){ // 新建会话：立即在后端创建，侧栏马上出现
    try{const s=await api('/api/sessions',{title:text.slice(0,40),model,uri:uri(),parallelAgents:getPar(),goal:GOAL,planMode:PLANMODE});sid=s.id;CURRENT=sid;loadSessions();}
    catch(e){log('创建会话失败: '+e.message);return;}
  }
  const job={text,ctx,model,session:sid};
  if(isRunning(sid)){ pushQueue(sid,job); log('已排队（本会话有任务运行中）：'+text.slice(0,24)); return; }
  startTurn(job);
}

function pushQueue(sid,job){const a=queues.get(sid)||[];a.push(job);queues.set(sid,a);if(sid===CURRENT)renderQueue();}

async function startTurn(job){
  const sid=job.session;const vis=()=>CURRENT===sid;
  const live={role:'assistant',model:job.model,blocks:[],usage:{input:0,output:0,cacheRead:0,total:0,rounds:0,context:0},elapsedMs:0,thinking:false};
  const ctrl=new AbortController();
  running.set(sid,{ctrl,live});loadSessions();
  let node=null;
  if(vis()){
    if($('#thread').querySelector('.empty'))$('#thread').innerHTML='';
    $('#thread').appendChild(renderUser({content:job.text,context:job.ctx}));
    node=renderAssistant(live);$('#thread').appendChild(node);setUsage(live.usage,0);scrollThread(true);
  }
  updateStopBtn();
  const c=cfg();
  const body={uri:uri(),sessionId:sid,userText:job.text,model:job.model,apiKey:c.key,baseUrl:c.base,providerType:c.provider,context:job.ctx,parallelAgents:getPar(),goal:GOAL,planMode:PLANMODE};
  try{
    const r=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:ctrl.signal});
    if(!r.ok||!r.body){let e={error:'HTTP '+r.status};try{e=await r.json();}catch{}live.error=e.error||('HTTP '+r.status);}
    else{
      const rd=r.body.getReader();const dec=new TextDecoder();let buf='';
      const handle=(e)=>{
        if(e.type==='lanes'){if(vis())renderLanes(e.lanes||[]);return;}
        if(e.type==='lane_status'){if(vis())updateLane(e.lane,e.status,e.toolCalls);return;}
        if(e.lane!=null){if(vis())laneActivity(e);return;}
        else if(e.type==='meta'){live.model=e.model||live.model;}
        else if(e.type==='thinking'){live.thinking=true;}
        else if(e.type==='usage'){live.usage=e.usage||live.usage;if(e.elapsedMs!=null)live.elapsedMs=e.elapsedMs;if(vis())setUsage(live.usage,live.elapsedMs);}
        else if(e.type==='assistant'){live.thinking=false;live.blocks.push({type:'text',text:e.text||''});}
        else if(e.type==='tool'){live.thinking=false;if(e.name==='spawn_agents'||e.name==='run_parallel')live._spawned=true;let g=live.blocks[live.blocks.length-1];if(!g||g.type!=='tools'){g={type:'tools',calls:[]};live.blocks.push(g);}g.calls.push({name:e.name,args:e.args,pending:true,ok:true});}
        else if(e.type==='tool_result'){const g=[...live.blocks].reverse().find(b=>b.type==='tools');const c2=g&&[...g.calls].reverse().find(x=>x.pending);if(c2){c2.pending=false;c2.ok=e.ok!==false;c2.preview=e.preview;c2.result=e.detail||e.preview;}}
        else if(e.type==='error'){live.thinking=false;live.error=e.message||'未知错误';}
        else if(e.type==='done'){live.thinking=false;if(e.message){live.blocks=e.message.blocks||live.blocks;live.usage=e.message.usage||live.usage;live.elapsedMs=e.message.elapsedMs||live.elapsedMs;}if(vis()){setUsage(live.usage,live.elapsedMs);if(live._spawned)startMonitor();}loadSessions();}
        if(vis()&&node){renderInto(node,live);scrollThread();}
      };
      while(true){const{value,done}=await rd.read();if(done)break;buf+=dec.decode(value,{stream:true});let m;while((m=buf.match(/\r?\n\r?\n/))){const ch=buf.slice(0,m.index);buf=buf.slice(m.index+m[0].length);const dl=ch.split(/\r?\n/).find(l=>l.startsWith('data:'));if(dl){try{handle(JSON.parse(dl.slice(5).trim()));}catch{}}}}
    }
  }catch(e){if(e.name==='AbortError'){live.thinking=false;for(const b of live.blocks)if(b.type==='tools')for(const x of b.calls)if(x.pending){x.pending=false;x.ok=false;}}else live.error=String(e.message||e);}
  finally{
    running.delete(sid);
    if(vis()){if(node)renderInto(node,live);updateStopBtn();scrollThread();}
    const a=queues.get(sid);
    if(a&&a.length){const next=a.shift();if(!a.length)queues.delete(sid);if(sid===CURRENT)renderQueue();startTurn(next);}
  }
}

function renderInto(node,live){const olds=[...node.querySelectorAll('details')].map(d=>d.open);node.innerHTML='';const fresh=renderAssistant(live);while(fresh.firstChild)node.appendChild(fresh.firstChild);if(olds.length)[...node.querySelectorAll('details')].forEach((d,i)=>{if(i<olds.length)d.open=olds[i];});}
function scrollThread(force){const th=$('#thread');if(force||th.scrollHeight-th.scrollTop-th.clientHeight<90)th.scrollTop=th.scrollHeight;}

/* ---------- 每会话队列（不打断 + 插队） ---------- */
function renderQueue(){const box=$('#queue');if(!box)return;const q=queues.get(CURRENT)||[];
  if(!q.length){box.style.display='none';box.innerHTML='';return;}
  box.style.display='block';
  box.innerHTML='<div class="qh">⏳ 本会话队列 '+q.length+' 条（不打断当前任务）</div>'+q.map((job,i)=>`<div class="qi"><span class="qt" title="${esc(job.text)}">${esc(job.text.slice(0,40))}</span><button class="mini jump" data-j="${i}" title="插队：中断本会话当前任务并立即发送">⏫ 插队</button><button class="mini rm" data-r="${i}" title="移除">✕</button></div>`).join('');
  box.querySelectorAll('[data-j]').forEach(b=>b.onclick=()=>jumpQueue(CURRENT,+b.dataset.j));
  box.querySelectorAll('[data-r]').forEach(b=>b.onclick=()=>{const a=queues.get(CURRENT);a.splice(+b.dataset.r,1);if(!a.length)queues.delete(CURRENT);renderQueue();});}
function jumpQueue(sid,idx){const a=queues.get(sid);if(!a)return;const it=a.splice(idx,1)[0];if(!it)return;a.unshift(it);if(sid===CURRENT)renderQueue();
  if(running.has(sid)){running.get(sid).ctrl.abort();}else{const n=a.shift();if(!a.length)queues.delete(sid);if(sid===CURRENT)renderQueue();startTurn(n);}}

/* ---------- 并行 lane 面板（run_parallel 权威状态） ---------- */
function renderLanes(lanes){const box=$('#lanes');if(!box)return;box.style.display='grid';
  box.innerHTML=lanes.map(l=>`<div class="lcard" data-lane="${l.lane}"><div class="lh"><b>${esc(l.label)}</b><span class="lst s-${l.status}">${l.status}</span></div><div class="lm">🔧 <span class="tc">0</span></div></div>`).join('');}
function updateLane(i,status,toolCalls){const d=document.querySelector('#lanes [data-lane="'+i+'"]');if(!d)return;const s=d.querySelector('.lst');s.textContent=status;s.className='lst s-'+status;if(toolCalls!=null)d.querySelector('.tc').textContent=toolCalls;}
function laneActivity(e){const d=document.querySelector('#lanes [data-lane="'+e.lane+'"]');if(!d)return;if(e.type==='tool'){const tc=d.querySelector('.tc');tc.textContent=(parseInt(tc.textContent)||0)+1;const s=d.querySelector('.lst');if(s.textContent!=='done'&&s.textContent!=='error'){s.textContent='running';s.className='lst s-running';}}}
function clearLanes(){const box=$('#lanes');if(box){box.style.display='none';box.innerHTML='';}}
