/* app.js — 事件绑定 + 启动初始化（初始化调用全站唯一入口，勿在其他文件顶层调用） */
$('#send').onclick=sendChat;$('#stop').onclick=()=>{if(CTRL)CTRL.abort();};
$('#input').addEventListener('input',()=>{renderSlash();renderMention();});
$('#input').addEventListener('keydown',e=>{
  if(_menOpen){
    if(e.key==='ArrowDown'){e.preventDefault();_menIdx=Math.min(_menIdx+1,_menItems.length-1);renderMention();return;}
    if(e.key==='ArrowUp'){e.preventDefault();_menIdx=Math.max(_menIdx-1,0);renderMention();return;}
    if(e.key==='Tab'||(e.key==='Enter'&&!e.shiftKey)){e.preventDefault();acceptMention(_menIdx);return;}
    if(e.key==='Escape'){closeMention();return;}
  }
  if(_slashOpen){
    if(e.key==='ArrowDown'){e.preventDefault();_slashIdx=Math.min(_slashIdx+1,_slashItems.length-1);renderSlash();return;}
    if(e.key==='ArrowUp'){e.preventDefault();_slashIdx=Math.max(_slashIdx-1,0);renderSlash();return;}
    if(e.key==='Tab'||(e.key==='Enter'&&!e.shiftKey)){e.preventDefault();acceptSlash(_slashIdx);return;}
    if(e.key==='Escape'){closeSlash();return;}
  }
  if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();sendChat();}
});
$('#newSess').onclick=newSession;$('#refresh').onclick=refresh;
$('#docsRefresh').onclick=loadDocuments;$('#uriToggle').onclick=toggleDocMode;
$('#uri').onchange=refresh;
$('#uriManual').addEventListener('keydown',e=>{if(e.key==='Enter')refresh();});
$('#attachSel').onclick=attachSelected;
$('#monitor').onclick=monitorCanvas;
$('#compSearch').addEventListener('input',renderComponents);
// 运行日志抽屉
$('#logToggle').onclick=()=>$('#logDrawer').classList.add('open');
$('#logClose').onclick=()=>$('#logDrawer').classList.remove('open');
$('#logClear').onclick=()=>{$('#log').textContent='';};
$('#cfgBtn').onclick=()=>openCfg('model');$('#cfgClose').onclick=closeCfg;$('#cfgSave').onclick=saveAll;$('#mcpTest').onclick=testMcp;
$$('#cfgModal .tab').forEach(el=>el.onclick=()=>switchTab(el.dataset.tab));
$('#cfgModal').onclick=e=>{if(e.target.id==='cfgModal')closeCfg();};
document.addEventListener('keydown',e=>{if(e.key==='Escape'){if($('#cfgModal').style.display==='flex')closeCfg();$('#logDrawer').classList.remove('open');}});
$('#t_transport').onchange=syncTransportUI;
$('#p_preset').onchange=e=>{const v=PRESETVALS[e.target.value];if(v)fillMcpForm(v);};
['m_base','m_key','m_model','m_provider'].forEach(id=>$('#'+id).addEventListener('change',saveModel));
// 会话级并行数：改后下一条消息热应用（有会话则 PATCH 持久化到该会话）
$('#parN').onchange=async()=>{const n=getPar();if(CURRENT){try{await api('/api/sessions/'+CURRENT,{parallelAgents:n},'PATCH');log('本会话并行数 → '+n+'（下一条消息热应用）');}catch(e){log('保存并行数失败: '+e.message);}}else{log('并行数 → '+n+'（新会话首条消息生效）');}};
// 全局默认并行数
$('#g_par').onchange=saveAgentDefault;
// 内置提示词（防抖自动保存）
$('#g_sys').addEventListener('input',saveSystemPrompt);
// 会话级模型切换：改后下一条消息热应用（有会话则 PATCH）
$('#modelSel').onchange=async()=>{const m=$('#modelSel').value;if(CURRENT){try{await api('/api/sessions/'+CURRENT,{model:m},'PATCH');log('本会话模型 → '+m+'（下一条消息热应用）');}catch(e){log('保存会话模型失败: '+e.message);}}else{log('模型 → '+m+'（新会话首条消息生效）');}};
// 模型库：获取 / 保存 / 清空
$('#fetchModels').onclick=fetchModelList;$('#saveModels').onclick=saveModels;$('#clearModels').onclick=clearModels;
// 改了默认模型名，刷新切换器
$('#m_model').addEventListener('change',renderModelSel);

/* 初始化（唯一一处） */
loadConfig();loadSessions();loadDocuments();refresh();newSession();
