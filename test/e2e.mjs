// 真浏览器 e2e：无头 Chrome + CDP，加载控制台页面，捕获运行时异常并检查 DOM 状态
// 用法：node test/e2e.mjs [baseUrl]   默认 http://127.0.0.1:8790/
import { spawn } from 'node:child_process';

const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9333;
const BASE = process.argv[2] || 'http://127.0.0.1:8790/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, '--disable-gpu', '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
process.on('exit', () => { try { chrome.kill(); } catch {} });

async function jget(path) { const r = await fetch(`http://127.0.0.1:${PORT}${path}`); return r.json(); }
let version = null;
for (let i = 0; i < 40; i++) { try { version = await jget('/json/version'); if (version?.Browser) break; } catch {} await sleep(250); }
if (!version?.Browser) { console.log('FAIL: chrome devtools 未就绪'); process.exit(1); }

// 新建标签页导航到 BASE（新版 Chrome /json/new 需 PUT）
let target = null;
try { target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(BASE)}`, { method: 'PUT' })).json(); } catch {}
if (!target?.webSocketDebuggerUrl) {
  const list = await jget('/json');
  target = list.find((t) => t.type === 'page') || list[0];
}

const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0; const pend = {}; const errors = []; const consoleErrs = [];
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend[i] = res; ws.send(JSON.stringify({ id: i, method, params })); });
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pend[m.id]) { pend[m.id](m); delete pend[m.id]; return; }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrs.push((m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
  if (m.method === 'Log.entryAdded' && m.params.entry?.level === 'error') consoleErrs.push('[log] ' + m.params.entry.text);
};
await new Promise((r) => { ws.onopen = r; });

await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
if (!target.url || target.url === 'about:blank') await send('Page.navigate', { url: BASE });
await sleep(5000); // 等异步初始化 + 网络（/api/config /api/documents /api/state 等）

const probe = await send('Runtime.evaluate', {
  returnByValue: true,
  expression: `(()=>{const q=s=>document.querySelector(s);return{
    title:document.title,
    docOptions:document.querySelectorAll('#uri option').length,
    docSelected:q('#uri')?q('#uri').value:null,
    providerOptions:document.querySelectorAll('#m_provider option').length,
    presetOptions:document.querySelectorAll('#p_preset option').length,
    hasUriManual:!!q('#uriManual'),
    threadChildren:q('#thread')?q('#thread').children.length:-1,
    framesRows:document.querySelectorAll('#frames .frow').length,
    leftoverTemplate:document.body.innerText.includes('每路任务')||document.body.innerText.includes('发起并行'),
    styleLoaded:getComputedStyle(q('body')).backgroundColor
  };})()`,
});

console.log('=== DOM PROBE ===');
console.log(JSON.stringify(probe.result?.result?.value ?? probe, null, 2));
console.log('=== RUNTIME EXCEPTIONS ===', errors.length ? errors : 'none ✅');
console.log('=== CONSOLE ERRORS ===', consoleErrs.length ? consoleErrs.slice(0, 10) : 'none ✅');

// 模型自动落盘测试：填字段→触发 change→等防抖→回读服务端 model
await send('Runtime.evaluate', { returnByValue: true, expression: `(()=>{const set=(id,v)=>{const e=document.querySelector(id);if(!e)return;e.value=v;e.dispatchEvent(new Event('change',{bubbles:true}));};set('#m_provider','anthropic');set('#m_base','https://autosave.test/v1');set('#m_model','claude-autosave');set('#m_key','sk-autosave');return 'typed';})()` });
await sleep(1200);
const back = await send('Runtime.evaluate', { returnByValue: true, awaitPromise: true, expression: `fetch('/api/config').then(r=>r.json()).then(j=>j.model)` });
console.log('=== MODEL AUTOSAVE PROBE ===', JSON.stringify(back.result?.result?.value ?? back.result?.value));

// Markdown 渲染 + XSS 防护 + 复制按钮 检查
const renderExpr = "(function(){var bt=String.fromCharCode(96);var out=md('**bold** and '+bt+'code'+bt+'\\n- item1\\n- item2\\n## Head');var xss=md('<img src=x onerror=alert(1)>');return JSON.stringify({mdHasB:out.indexOf('<b>')>=0,mdHasCode:out.indexOf('<code>')>=0,mdHasLi:out.indexOf('<li>')>=0,mdHasH2:out.indexOf('<h2>')>=0,xssSafe:(xss.indexOf('<img')<0&&xss.indexOf('&lt;')>=0),copyBtns:document.querySelectorAll('#slist .cp').length,copyTextDefined:(typeof copyText==='function'),readToolInSystem:(typeof SYSTEM!=='undefined')});})()";
const render = await send('Runtime.evaluate', { returnByValue: true, expression: renderExpr });
console.log('=== RENDER/COPY CHECK ===', render.result?.result?.value ?? JSON.stringify(render));

try { ws.close(); } catch {}
try { chrome.kill(); } catch {}
process.exit(0);
