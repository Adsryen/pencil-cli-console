/* util.js — DOM 助手、API 封装、格式化、常量（经典脚本，全局共享） */
const $=s=>document.querySelector(s);
const $$=s=>document.querySelectorAll(s);
const DEF_PROVIDERS=[{type:'openai',label:'OpenAI 兼容'},{type:'anthropic',label:'Anthropic'}];
function log(m){$('#log').textContent=`[${new Date().toLocaleTimeString()}] ${m}\n`+$('#log').textContent;}
async function api(p,body,method){const r=await fetch(p,{method:body?'POST':(method||'GET'),headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});const t=await r.text();let j={};if(t){try{j=JSON.parse(t);}catch{throw new Error(p+' 返回非 JSON（HTTP '+r.status+'）');}}if(j.error)throw new Error(j.error);if(!r.ok)throw new Error(p+' HTTP '+r.status);return j;}
function esc(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function fmtK(n){n=n||0;return n>=1000?(n/1000).toFixed(1)+'k':String(n);}
function fmtDur(ms){if(!ms)return '0秒';const s=Math.round(ms/1000);if(s<60)return s+' 秒';return Math.floor(s/60)+' 分 '+(s%60)+' 秒';}
const TOOL_IC={execute:'⚡',get_app_state:'👁',screenshot:'📷',spawn_agents:'🧩'};
