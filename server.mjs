// pen.dev 并行 Agent 控制台 —— 本地 HTTP 服务（仅绑定 127.0.0.1，不对外）
// 浏览器访问 http://127.0.0.1:8790
// apiKey 由前端随请求体带入、只转发给中转站，服务端绝不打印/落盘
import http from 'node:http';
import fs from 'node:fs';
import { callTool, textOf, imagesOf, printOf } from './mcp.mjs';
import { runAgent, loadSkill } from './agent.mjs';
import { listSessions, getSession, createSession, saveSession, deleteSession, textHistory } from './store.mjs';

const HOST = '127.0.0.1';
const PORT = Number(process.env.PEN_CONSOLE_PORT) || 8790;
const MAX_BODY = 4 * 1024 * 1024;

let _html = null;
function getIndexHtml() {
  if (_html === null) { try { _html = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8'); } catch { _html = ''; } }
  return _html;
}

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

async function readBody(req) {
  const chunks = []; let size = 0;
  for await (const c of req) { chunks.push(c); size += c.length; if (size > MAX_BODY) { const e = new Error('body too large'); e.code = 'EBODY'; throw e; } }
  if (!size) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { const e = new Error('invalid JSON body'); e.code = 'EBODY'; throw e; }
}

// POST /api/chat 的会话写入：确保有 session，落用户消息，跑 agent，落助手消息
async function handleChat(req, res) {
  const b = await readBody(req);
  if (!b.userText || !b.model || !b.apiKey || !b.baseUrl) return json(res, 400, { error: 'userText, model, apiKey, baseUrl are all required' });

  let sess = b.sessionId ? getSession(b.sessionId) : null;
  if (!sess) sess = createSession({ title: (b.title || String(b.userText).slice(0, 40)), model: b.model, uri: String(b.uri || '') });
  if (!sess.uri && b.uri) sess.uri = String(b.uri);

  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  const send = (e) => { if (!res.writableEnded && !res.destroyed) { try { res.write('data: ' + JSON.stringify(e) + '\n\n'); } catch {} } };
  send({ type: 'session', sessionId: sess.id, title: sess.title });

  // 记录用户消息
  sess.messages.push({ role: 'user', ts: Date.now(), content: String(b.userText) });
  saveSession(sess);

  // 支持客户端断开 -> 中断 agent
  const ac = new AbortController();
  res.on('close', () => ac.abort());

  try {
    const { message } = await runAgent({
      uri: sess.uri, history: textHistory({ messages: sess.messages.slice(0, -1) }), userText: String(b.userText),
      model: b.model, apiKey: b.apiKey, baseUrl: b.baseUrl, onEvent: send, signal: ac.signal,
    });
    sess.messages.push(message);
    saveSession(sess);
  } catch (e) {
    send({ type: 'error', message: String(e && e.message || e) });
  }
  if (!res.writableEnded) res.end();
}

const server = http.createServer(async (req, res) => {
  let url; try { url = new URL(req.url, 'http://localhost'); } catch { return json(res, 400, { error: 'bad url' }); }
  const { pathname } = url;
  const seg = pathname.split('/').filter(Boolean); // e.g. ['api','sessions',':id']

  try {
    if (req.method === 'GET' && pathname === '/') {
      const html = getIndexHtml();
      if (!html) return json(res, 500, { error: 'index.html not found' });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    // 会话 API
    if (seg[0] === 'api' && seg[1] === 'sessions') {
      if (req.method === 'GET' && seg.length === 2) return json(res, 200, { sessions: listSessions() });
      if (req.method === 'POST' && seg.length === 2) { const b = await readBody(req); return json(res, 200, createSession(b)); }
      if (seg.length === 3) {
        const id = seg[2];
        if (req.method === 'GET') { const s = getSession(id); return s ? json(res, 200, s) : json(res, 404, { error: 'not found' }); }
        if (req.method === 'DELETE') { return json(res, 200, { ok: deleteSession(id) }); }
        if (req.method === 'PATCH') { const b = await readBody(req); const s = getSession(id); if (!s) return json(res, 404, { error: 'not found' }); if (b.title) s.title = b.title; if (b.uri) s.uri = b.uri; return json(res, 200, saveSession(s)); }
      }
    }

    if (req.method === 'GET' && pathname === '/api/state') {
      const uri = decodeURIComponent(url.searchParams.get('uri') || '');
      const st = await callTool('get_app_state', {});
      const fr = await callTool('execute', { uri, input: 'Get(document,(n,c)=>c.depth===1&&Print(n.id,"|",n.name))' });
      return json(res, 200, { appState: textOf(st), frames: parseFrames(printOf(fr)) });
    }
    if (req.method === 'GET' && pathname === '/api/skill') {
      const s = await loadSkill(url.searchParams.get('force') === '1');
      return json(res, 200, { chars: s.length, preview: s.slice(0, 600) });
    }
    if (req.method === 'POST' && pathname === '/api/execute') {
      const b = await readBody(req);
      if (typeof b.input !== 'string' || !b.input.trim()) return json(res, 400, { error: 'input required' });
      const out = await callTool('execute', { uri: String(b.uri || ''), input: b.input });
      return json(res, 200, { text: textOf(out), prints: printOf(out), images: imagesOf(out) });
    }
    if (req.method === 'POST' && pathname === '/api/spawn') {
      const b = await readBody(req);
      if (!Array.isArray(b.config) || !b.config.length) return json(res, 400, { error: 'config array required' });
      const out = await callTool('spawn_agents', { uri: String(b.uri || ''), config: b.config });
      return json(res, 200, { text: textOf(out) });
    }
    if (req.method === 'POST' && pathname === '/api/chat') return void await handleChat(req, res);

    return json(res, 404, { error: 'not found' });
  } catch (e) {
    const code = e && e.code === 'EBODY' ? 400 : 500;
    console.error('[pen-console]', req.method, pathname, '->', String(e && e.message || e));
    return json(res, code, { error: String(e && e.message || e) });
  }
});

server.on('clientError', (e, socket) => { if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); });
server.listen(PORT, HOST, () => console.log('pen-console ready: http://' + HOST + ':' + PORT));
