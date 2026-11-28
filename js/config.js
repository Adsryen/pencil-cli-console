/* config.js — 设置弹层：模型供应商 + pen.dev MCP 服务器 */
const CFG='pencil_console_cfg';
function loadModel(){try{const c=JSON.parse(localStorage.getItem(CFG)||'{}');$('#m_base').value=c.base||'';$('#m_key').value=c.key||'';$('#m_model').value=c.model||'';$('#m_provider').value=c.provider||'openai';updateBadge();}catch{}}
function applyModel(m){if(!m)return;if(m.provider)$('#m_provider').value=m.provider;if(m.base!=null)$('#m_base').value=m.base;if(m.key!=null)$('#m_key').value=m.key;if(m.model!=null)$('#m_model').value=m.model;updateBadge();}
function saveModel(){localStorage.setItem(CFG,JSON.stringify(cfg()));updateBadge();persistModel();}
let _modelTimer=null;
// 填完模型配置后防抖自动持久化到服务端 .data/config.json（无需手点保存）
function persistModel(){clearTimeout(_modelTimer);_modelTimer=setTimeout(async()=>{try{await api('/api/config',{model:cfg()});}catch(e){log('模型自动保存失败: '+e.message);}},500);}
function updateBadge(){const c=cfg();const ok=!!(c.base&&c.key&&c.model);const b=$('#mb_model');if(b)b.textContent=ok?'已配置':'未配置';const w=document.querySelector('.modelbadge');if(w)w.classList.toggle('off',!ok);}
function fillMcpForm(m){$('#t_transport').value=m.transport||'stdio';$('#c_command').value=m.command||'';$('#c_args').value=(m.args||[]).join('\n');$('#c_cwd').value=m.cwd||'';$('#c_shell').value=m.shell?'1':'0';
  $('#c_env').value=Object.entries(m.env||{}).map(([k,v])=>k+'='+v).join('\n');$('#h_url').value=m.url||'';$('#h_headers').value=m.headers&&Object.keys(m.headers).length?JSON.stringify(m.headers):'';syncTransportUI();}
function readMcpForm(){const transport=$('#t_transport').value;const o={transport,shell:$('#c_shell').value==='1'};
  if(transport==='stdio'){o.command=$('#c_command').value.trim();o.args=$('#c_args').value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);o.cwd=$('#c_cwd').value.trim();o.env={};for(const l of $('#c_env').value.split(/\r?\n/)){const m=l.match(/^([^=]+)=(.*)$/);if(m)o.env[m[1].trim()]=m[2];}o.url='';o.headers={};}
  else{o.command='';o.args=[];o.env={};o.cwd='';o.url=$('#h_url').value.trim();try{o.headers=$('#h_headers').value.trim()?JSON.parse($('#h_headers').value):{};}catch{o.headers={};}}
  return o;}
function syncTransportUI(){const http=$('#t_transport').value==='http';$('#stdioFields').style.display=http?'none':'';$('#httpFields').style.display=http?'':'none';}
async function loadConfig(){try{const j=await api('/api/config');
  const provs=(j.providers&&j.providers.length)?j.providers:DEF_PROVIDERS;$('#m_provider').innerHTML=provs.map(p=>`<option value="${esc(p.type)}">${esc(p.label||p.type)}</option>`).join('');
  PRESETVALS=j.presetValues||{};$('#p_preset').innerHTML='<option value="">（当前/自定义）</option>'+(j.presets||[]).map(p=>`<option value="${esc(p.id)}">${esc(p.label||p.id)}</option>`).join('');
  // 模型配置：服务端文件为主源，缺省回退 localStorage
  if(j.model&&(j.model.base||j.model.model||j.model.key||j.model.provider))applyModel(j.model);else loadModel();
  fillMcpForm(j.mcp||{});
  // 全局默认并行数
  G_PAR=Math.max(1,Math.min(6,parseInt((j.agent&&j.agent.parallelAgents)||1,10)||1));$('#g_par').value=G_PAR;
  $('#g_sys').value=(j.agent&&j.agent.systemPrompt)||'';
  ADDED_MODELS=(j.models&&j.models.added)||[];renderModelList();renderModelSel();
  if(!CURRENT)$('#parN').value=G_PAR;
}catch(e){log('配置加载失败: '+e.message);$('#m_provider').innerHTML=DEF_PROVIDERS.map(p=>`<option value="${esc(p.type)}">${esc(p.label)}</option>`).join('');loadModel();}}
function getPar(){return Math.max(1,Math.min(6,parseInt($('#parN').value,10)||1));}
function getSelModel(){return $('#modelSel')?$('#modelSel').value:'';}

// 拉取中转站模型列表（用当前表单的 provider/base/key）
async function fetchModelList(){try{
  const provider=$('#m_provider').value||'openai',base=$('#m_base').value.trim(),key=$('#m_key').value.trim();
  if(!base||!key){$('#fmStat').textContent='请先填 Base URL 与 Key';return;}
  $('#fmStat').textContent='获取中…';
  const q='?provider='+encodeURIComponent(provider)+'&base='+encodeURIComponent(base)+'&key='+encodeURIComponent(key);
  const j=await api('/api/models'+q);
  ALL_MODELS=j.models||[];$('#fmStat').textContent='✅ '+ALL_MODELS.length+' 个模型';renderModelList();
}catch(e){$('#fmStat').textContent='❌ '+e.message;log('获取模型列表失败: '+e.message);}}

// 可选模型库勾选列表（来自 ALL_MODELS；未拉取则显示已添加项）
function renderModelList(){const g=$('#modelList');if(!g)return;const list=ALL_MODELS.length?ALL_MODELS:ADDED_MODELS.map(m=>m.model);
  if(!list.length){g.innerHTML='<small>（点「获取模型列表」加载，或已添加：'+ADDED_MODELS.length+'）</small>';return;}
  const addedSet=new Set(ADDED_MODELS.map(m=>m.model));
  g.innerHTML=list.map(id=>`<label class="mrow"><input type="checkbox" class="mck" value="${esc(id)}" ${addedSet.has(id)?'checked':''}> ${esc(id)}</label>`).join('');}

// 会话底部模型切换器
function renderModelSel(){const sel=$('#modelSel');if(!sel)return;const cur=sel.value;
  let opts=ADDED_MODELS.map(m=>m.model);
  const global=$('#m_model').value.trim();
  if(global&&!opts.includes(global))opts.unshift(global);
  sel.innerHTML=opts.length?opts.map(m=>`<option value="${esc(m)}">${esc(m)}</option>`).join(''):'<option value="">（未配置）</option>';
  if(cur&&opts.includes(cur))sel.value=cur;}

// 保存勾选为可选模型库
async function saveModels(){const ck=[...document.querySelectorAll('.mck:checked')].map(c=>c.value);
  const provider=$('#m_provider').value||'openai',base=$('#m_base').value.trim();
  ADDED_MODELS=ck.map(model=>({provider,base,model}));
  try{await api('/api/config',{models:{added:ADDED_MODELS}});renderModelSel();log('可选模型库已保存 '+ck.length+' 个');}catch(e){log('保存模型库失败: '+e.message);}}
async function clearModels(){ADDED_MODELS=[];try{await api('/api/config',{models:{added:[]}});}catch(e){log('清空失败: '+e.message);}document.querySelectorAll('.mck').forEach(c=>c.checked=false);renderModelSel();log('可选模型库已清空');}

function saveAgentDefault(){const n=Math.max(1,Math.min(6,parseInt($('#g_par').value,10)||1));G_PAR=n;api('/api/config',{agent:{parallelAgents:n,systemPrompt:$('#g_sys').value}}).then(()=>log('默认并行 Agent 数已设为 '+n)).catch(e=>log('保存默认并行数失败: '+e.message));}
let _sysTimer=null;
function saveSystemPrompt(){clearTimeout(_sysTimer);_sysTimer=setTimeout(()=>{api('/api/config',{agent:{parallelAgents:G_PAR,systemPrompt:$('#g_sys').value}}).then(()=>log('内置提示词已保存')).catch(e=>log('保存内置提示词失败: '+e.message));},600);}
function openCfg(tab){$('#cfgModal').style.display='flex';switchTab(tab||'model');}
function closeCfg(){$('#cfgModal').style.display='none';}
function switchTab(t){$$('#cfgModal .tab').forEach(el=>el.classList.toggle('on',el.dataset.tab===t));$$('#cfgModal [id^="tab-"]').forEach(el=>{el.style.display=(el.id==='tab-'+t)?'':'none';});}
async function saveAll(){saveModel();try{const j=await api('/api/config',{mcp:readMcpForm(),model:cfg(),agent:{parallelAgents:Math.max(1,Math.min(6,parseInt($('#g_par').value,10)||1)),systemPrompt:$('#g_sys').value}});G_PAR=+$('#g_par').value||1;log('配置已持久化到 .data/config.json（'+(j.mcp.transport||'stdio')+' · '+(j.model&&j.model.model||'模型未填')+' · 并行'+G_PAR+'）');}catch(e){log('保存失败: '+e.message);}}
async function testMcp(){try{$('#mcpStat').textContent='测试中…';const j=await api('/api/selection');$('#mcpStat').textContent=`✅ 选中 ${(j.selected||[]).length} / 组件 ${(j.components||[]).length}`;log('MCP 连接正常');}catch(e){$('#mcpStat').textContent='❌ '+e.message;log('MCP 连接失败: '+e.message);}}
