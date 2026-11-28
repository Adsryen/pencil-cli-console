// pen.dev 并行 Agent 控制台 —— 本地 HTTP 服务（仅绑定 127.0.0.1，不对外）
// 浏览器访问 http://127.0.0.1:8790
// 注意：apiKey 由前端随请求体带入、只转发给中转站，服务端绝不打印/落盘
import http from 'node:http';
import fs from 'node:fs';
import { callTool, textOf, imagesOf, printOf } from './mcp.mjs';
import { runAgent, loadSkill } from './agent.mjs';

const HOST = '127.0.0.1';
const PORT = Number(process.env.PEN_CONSOLE_PORT) || 8790; // 默认 8790，环境变量仅便于多实例调试
const MAX_BODY = 2 * 1024 * 1024; // 2MB 足够放长 prompt / history

// index.html 由前端并行开发，可能尚未就绪 -> 懒加载并缓存，缺失时给友好提示
let _html = null;
function getIndexHtml() {
  if (_html === null) {
    try { _html = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8'); }
    catch { _html = ''; }
  }
  return _html;
}

// 从 Print 输出行 "id | name" 解析顶层 frame 列表
function parseFrames(printText) {
  const out = [];
  for (const line of printText.split(/\r?\n/)) {
    const m = line.trim().match(/^(\S+)\s*\|\s*(.+)$/);
    if (m) out.push({ id: m[1], name: m[2] });
  }
  return out;
}

function json(res, code, obj) {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

// 读取并解析 JSON body；超限/非法 JSON 时抛错由调用方转 400
async function readBody(req) {
  let b = '';
  for await (const c of req) {
    b += c;
    if (b.length > MAX_BODY) { const e = new Error('body too large'); e.code = 'EBODY'; throw e; }
  }
  if (!b) return {};
  try { return JSON.parse(b); }
  catch { const e = new Error('invalid JSON body'); e.code = 'EBODY'; throw e; }
}

// GET /api/state?uri= -> { appState, frames }（容器选择用，不返回图片）
async function handleState(url, res) {
  const uri = decodeURIComponent(url.searchParams.get('uri') || '');
  const st = await callTool('get_app_state', {});
  const fr = await callTool('execute', { uri, input: 'Get(document,(n,c)=>c.depth===1&&Print(n.id,"|",n.name))' });
  json(res, 200, { appState: textOf(st), frames: parseFrames(printOf(fr)) });
}

// POST /api/execute {uri,input} -> { text, prints, images }
async function handleExecute(req, res) {
  const b = await readBody(req);
  if (typeof b.input !== 'string' || !b.input.trim()) return json(res, 400, { error: 'input required' });
  const out = await callTool('execute', { uri: String(b.uri || ''), input: b.input });
  json(res, 200, { text: textOf(out), prints: printOf(out), images: imagesOf(out) });
}

// POST /api/spawn {uri, config:[{prompt, containerNodes}]} -> { text }（扇出内置 agent，不受套餐并发限制）
async function handleSpawn(req, res) {
  const b = await readBody(req);
  if (!Array.isArray(b.config) || !b.config.length) return json(res, 400, { error: 'config array required' });
  const out = await callTool('spawn_agents', { uri: String(b.uri || ''), config: b.config });
  json(res, 200, { text: textOf(out) });
}

// GET /api/skill?force=1 -> { chars, preview }
async function handleSkill(url, res) {
  const s = await loadSkill(url.searchParams.get('force') === '1');
  json(res, 200, { chars: s.length, preview: s.slice(0, 600) });
}

// POST /api/chat -> SSE 事件流：step | assistant | tool | tool_result | done | error
async function handleChat(req, res) {
  const b = await readBody(req);
  if (!b.userText || !b.model || !b.apiKey || !b.baseUrl) {
    return json(res, 400, { error: 'userText, model, apiKey, baseUrl are all required' });
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  // 客户端断开后停止写入（agent 循环本身跑完即退出）
  const send = (e) => { if (!res.writableEnded && !res.destroyed) { try { res.write('data: ' + JSON.stringify(e) + '\n\n'); } catch {} } };
  try {
    await runAgent({
      uri: String(b.uri || ''), history: Array.isArray(b.history) ? b.history : [], userText: String(b.userText),
      model: String(b.model), apiKey: String(b.apiKey), baseUrl: String(b.baseUrl),
      onEvent: send,
    });
  } catch (e) {
    send({ type: 'error', message: String(e && e.message || e) });
  }
  if (!res.writableEnded) res.end();
}

const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); }
  catch { return json(res, 400, { error: 'bad url' }); }
  const { pathname } = url;

  try {
    if (req.method === 'GET' && pathname === '/') {
      const html = getIndexHtml();
      if (!html) return json(res, 500, { error: 'index.html not found next to server.mjs' });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }
    if (req.method === 'GET' && pathname === '/api/state') return void await handleState(url, res);
    if (req.method === 'GET' && pathname === '/api/skill') return void await handleSkill(url, res);
    if (req.method === 'POST' && pathname === '/api/execute') return void await handleExecute(req, res);
    if (req.method === 'POST' && pathname === '/api/spawn') return void await handleSpawn(req, res);
    if (req.method === 'POST' && pathname === '/api/chat') return void await handleChat(req, res);
    return json(res, 404, { error: 'not found' });
  } catch (e) {
    const code = e && e.code === 'EBODY' ? 400 : 500;
    // 只输出错误消息本身（不含请求体，避免泄露 apiKey）
    console.error('[pen-console]', req.method, pathname, '->', String(e && e.message || e));
    return json(res, code, { error: String(e && e.message || e) });
  }
});

server.on('clientError', (e, socket) => { if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); });
server.listen(PORT, HOST, () => console.log('pen-console ready: http://' + HOST + ':' + PORT));
