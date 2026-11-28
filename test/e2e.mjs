// 真浏览器 e2e：自起【隔离】服务（临时 PEN_DATA_DIR + 独立端口），无头 Chrome + CDP 验证页面。
// 关键：绝不连真实 8790/真实 .data，测试写入只进临时目录，结束即删。用法：node test/e2e.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const CDP = 9333;
const PORT = Number(process.env.PEN_CONSOLE_PORT) || 8797;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 隔离数据目录
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'pen-e2e-'));
let srv = null, chrome = null;
const cleanup = () => {
  try { srv && srv.kill(); } catch {}
  try { chrome && chrome.kill(); } catch {}
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch {}
};
process.on('exit', cleanup);
process.on('uncaughtException', (e) => { console.log('UNCAUGHT', e.message); cleanup(); process.exit(1); });

// 起隔离服务
srv = spawn(process.execPath, [path.join(ROOT, 'src', 'server.mjs')], {
  cwd: ROOT, stdio: 'ignore',
  env: { ...process.env, PEN_CONSOLE_PORT: String(PORT), PEN_DATA_DIR: DATA },
});

// 等服务就绪
let up = false;
for (let i = 0; i < 40; i++) { try { const r = await fetch(`http://127.0.0.1:${PORT}/api/config`); if (r.ok) { up = true; break; } } catch {} await sleep(200); }
if (!up) { console.log('FAIL: 隔离服务未就绪'); cleanup(); process.exit(1); }
const BASE = `http://127.0.0.1:${PORT}/`;

// 起无头 Chrome
chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP}`, '--disable-gpu', '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
async function jget(p) { const r = await fetch(`http://127.0.0.1:${CDP}${p}`); return r.json(); }
let version = null;
for (let i = 0; i < 40; i++) { try { version = await jget('/json/version'); if (version?.Browser) break; } catch {} await sleep(250); }
if (!version?.Browser) { console.log('FAIL: chrome devtools 未就绪'); cleanup(); process.exit(1); }

let target = null;
try { target = await (await fetch(`http://127.0.0.1:${CDP}/json/new?${encodeURIComponent(BASE)}`, { method: 'PUT' })).json(); } catch {}
if (!target?.webSocketDebuggerUrl) { const list = await jget('/json'); target = list.find((t) => t.type === 'page') || list[0]; }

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
await sleep(5000);

const probe = await send('Runtime.evaluate', {
  returnByValue: true,
  expression: `(()=>{const q=s=>document.querySelector(s);return{
    title:document.title,
    docOptions:document.querySelectorAll('#uri option').length,
    providerOptions:document.querySelectorAll('#m_provider option').length,
    presetOptions:document.querySelectorAll('#p_preset option').length,
    parOptions:document.querySelectorAll('#parN option').length,
    gSysExists:!!q('#g_sys'), treeRows:document.querySelectorAll('#treeBox .trow2').length, compItems:document.querySelectorAll('#compList .citem').length, compSearch:!!q('#compSearch'),
    leftoverTemplate:document.body.innerText.includes('每路任务')||document.body.innerText.includes('发起并行'),
  };})()`,
});
console.log('=== DOM PROBE ===', JSON.stringify(probe.result?.result?.value ?? probe));

// Markdown/XSS/复制/工具详情 检查
const renderExpr = "(function(){var bt=String.fromCharCode(96);var out=md('**b** and '+bt+'c'+bt+'\\n- i1\\n- i2\\n## H');var xss=md('<img src=x onerror=alert(1)>');return JSON.stringify({mdHasB:out.indexOf('<b>')>=0,mdHasCode:out.indexOf('<code>')>=0,mdHasLi:out.indexOf('<li>')>=0,mdHasH2:out.indexOf('<h2>')>=0,xssSafe:(xss.indexOf('<img')<0&&xss.indexOf('&lt;')>=0),copyTextDefined:(typeof copyText==='function'),getParDefined:(typeof getPar==='function'),saveSysDefined:(typeof saveSystemPrompt==='function')});})()";
const render = await send('Runtime.evaluate', { returnByValue: true, expression: renderExpr });
console.log('=== RENDER/COPY CHECK ===', render.result?.result?.value ?? JSON.stringify(render));

// 模型自动落盘（写进隔离 DATA，不碰真实 config）
await send('Runtime.evaluate', { returnByValue: true, expression: `(()=>{const set=(id,v)=>{const e=document.querySelector(id);if(e){e.value=v;e.dispatchEvent(new Event('change',{bubbles:true}));}};set('#m_provider','anthropic');set('#m_base','https://iso.test/v1');set('#m_model','iso-model');set('#m_key','sk-iso');return 'typed';})()` });
await sleep(1200);
const cfgFile = path.join(DATA, 'config.json');
const wrote = fs.existsSync(cfgFile) ? JSON.parse(fs.readFileSync(cfgFile, 'utf8')) : {};
console.log('=== ISOLATED AUTOSAVE ===', 'model.model=' + (wrote.model?.model || '(none)') + '  base=' + (wrote.model?.base || '(none)'));

console.log('=== RUNTIME EXCEPTIONS ===', errors.length ? errors : 'none ✅');
console.log('=== CONSOLE ERRORS ===', consoleErrs.length ? consoleErrs.slice(0, 10) : 'none ✅');

// 断言：真实 .data/config.json 必须未被本次测试改动
const realCfg = path.join(ROOT, '.data', 'config.json');
const realBefore = fs.existsSync(realCfg) ? fs.readFileSync(realCfg, 'utf8') : '';
console.log('=== REAL config.json 未被测试触碰 ===', realBefore.includes('iso.test') || realBefore.includes('autosave') ? '❌ 被污染!' : '✅ 干净');

cleanup();
process.exit(0);
