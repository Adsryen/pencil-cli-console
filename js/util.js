/* util.js — DOM 助手、API 封装、格式化、常量（经典脚本，全局共享） */
const $=s=>document.querySelector(s);
const $$=s=>document.querySelectorAll(s);
const DEF_PROVIDERS=[{type:'openai',label:'OpenAI 兼容'},{type:'anthropic',label:'Anthropic'}];
function log(m){$('#log').textContent=`[${new Date().toLocaleTimeString()}] ${m}\n`+$('#log').textContent;}
async function api(p,body,method){const r=await fetch(p,{method:body?'POST':(method||'GET'),headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});const t=await r.text();let j={};if(t){try{j=JSON.parse(t);}catch{throw new Error(p+' 返回非 JSON（HTTP '+r.status+'）');}}if(j.error)throw new Error(j.error);if(!r.ok)throw new Error(p+' HTTP '+r.status);return j;}
function esc(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function fmtK(n){n=n||0;return n>=1000?(n/1000).toFixed(1)+'k':String(n);}
function fmtDur(ms){if(!ms)return '0秒';const s=Math.round(ms/1000);if(s<60)return s+' 秒';return Math.floor(s/60)+' 分 '+(s%60)+' 秒';}
async function copyText(t){try{await navigator.clipboard.writeText(t);return true;}catch{try{const ta=document.createElement('textarea');ta.value=t;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();document.execCommand('copy');ta.remove();return true;}catch{return false;}}}
const TOOL_IC={execute:'⚡',get_app_state:'👁',screenshot:'📷',spawn_agents:'🧩',read_file:'📄',list_dir:'📁',find_files:'🔎',write_file:'✍️',delete_file:'🗑️',run_shell:'▶️',get_style:'🎨',save:'💾',open_canvas:'🖼️',start_task:'🚀',browser:'🌐',read_skill:'📖'};

// 轻量安全 Markdown -> HTML：先抽围栏代码块，再转义其余，最后加粗/斜体/行内码/链接/标题/列表/段落
function md(src){
  src=String(src||'');
  const blocks=[];
  src=src.replace(/```(\w*)\n([\s\S]*?)```/g,(m,lang,code)=>{blocks.push('<pre class="code"><code>'+esc(code)+'</code></pre>');return '\u0000B'+(blocks.length-1)+'\u0000';});
  src=esc(src);
  src=src.replace(/`([^`\n]+)`/g,(m,c)=>'<code>'+c+'</code>');
  src=src.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g,'<a href="$2" target="_blank" rel="noopener">$1</a>');
  src=src.replace(/\*\*([^*]+)\*\*/g,'<b>$1</b>');
  src=src.replace(/(^|[^*\w])\*([^*\n]+)\*/g,'$1<i>$2</i>');
  const lines=src.split('\n'),out=[];let list=null;
  const close=()=>{if(list){out.push(list==='ul'?'</ul>':'</ol>');list=null;}};
  for(const ln of lines){
    const t=ln.trim();let m;
    if(/^\u0000B\d+\u0000$/.test(t)){close();out.push(t);continue;}
    if(m=t.match(/^(#{1,4})\s+(.*)/)){close();const h=m[1].length;out.push('<h'+h+'>'+m[2]+'</h'+h+'>');continue;}
    if(m=t.match(/^[-*]\s+(.*)/)){if(list!=='ul'){close();out.push('<ul>');list='ul';}out.push('<li>'+m[1]+'</li>');continue;}
    if(m=t.match(/^\d+\.\s+(.*)/)){if(list!=='ol'){close();out.push('<ol>');list='ol';}out.push('<li>'+m[1]+'</li>');continue;}
    if(t===''){close();continue;}
    close();out.push('<p>'+t+'</p>');
  }
  close();
  return out.join('').replace(/\u0000B(\d+)\u0000/g,(m,i)=>blocks[+i]||'');
}
