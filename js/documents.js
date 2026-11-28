/* documents.js — 当前打开的 .pen 文档下拉（GET /api/documents），uri() 的唯一数据源 */
/* 契约：{ "documents":[{ "name":"desktop.pen", "uri":"file:///…", "active":true }, …] } */
/* 后端未提供该接口（404/异常）或列表为空时，优雅降级为手填 URI 输入框。 */
async function loadDocuments(){
  try{
    const j=await api('/api/documents');
    DOCS=Array.isArray(j.documents)?j.documents.filter(d=>d&&d.uri):[];
    if(!DOCS.length){DOCS=[];setDocMode(true);log('文档列表为空，可手动输入 URI');return;}
    setDocMode(false);renderDocOptions();log('已加载 '+DOCS.length+' 个文档');
  }catch(e){
    // 例如 HTTP 404（后端尚未上线该接口）：不崩界面，回退手填
    DOCS=[];setDocMode(true);log('文档列表不可用，已切换手动输入 URI（'+e.message+'）');
  }
}
function renderDocOptions(){
  const sel=$('#uri');
  sel.innerHTML=DOCS.map(d=>`<option value="${esc(d.uri)}"${d.active?' selected':''}>${esc(d.name)}${d.active?' ·当前':''}</option>`).join('');
  if(!DOCS.some(d=>d.active))sel.selectedIndex=0;
}
function setDocMode(manual){
  DOCS_MANUAL=manual;
  $('#uri').style.display=manual?'none':'';
  $('#uriManual').style.display=manual?'':'none';
  $('#uriToggle').textContent=manual?'列表':'手动…';
}
/* 全局取当前 uri：下拉模式取选中项 value，手动模式取输入框 */
function uri(){return DOCS_MANUAL?$('#uriManual').value.trim():($('#uri').value||'');}
/* 打开历史会话等场景回填 uri：优先命中下拉项，否则切手填 */
function setUri(u){
  if(!u)return;
  if(!DOCS_MANUAL&&[...$('#uri').options].some(o=>o.value===u)){$('#uri').value=u;return;}
  setDocMode(true);$('#uriManual').value=u;
}
/* 「手动…/列表」切换：切回列表时重新拉取 /api/documents，并尽量保留当前值 */
function toggleDocMode(){
  if(DOCS_MANUAL){const keep=$('#uriManual').value.trim();loadDocuments().then(()=>{if(!DOCS_MANUAL&&keep)setUri(keep);});}
  else{const cur=uri();setDocMode(true);if(cur)$('#uriManual').value=cur;}
}
