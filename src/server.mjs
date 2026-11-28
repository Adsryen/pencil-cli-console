// pen.dev 并行 Agent 控制台 —— 本地 HTTP 服务（仅绑定 127.0.0.1，不对外）
// 浏览器访问 http://127.0.0.1:8790
// apiKey 由前端随请求体带入、只转发给中转站，服务端绝不打印/落盘
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { callTool, textOf, imagesOf, printOf, getMcpConfig, setMcpConfig, MCP_PRESETS, defaultMcpConfig } from './mcp.mjs';
import { runAgent, loadSkill, waitCanvas } from './agent.mjs';
import { providerList, fetchModels } from './providers.mjs';
import { listSessions, getSession, createSession, saveSession, deleteSession, textHistory } from './store.mjs';

const HOST = '127.0.0.1';
const PORT = Number(process.env.PEN_CONSOLE_PORT) || 8790;
const MAX_BODY = 4 * 1024 * 1024;

// 统一配置持久化：MCP 服务器 + 模型供应商，存 .data/config.json（已 gitignore，仅本机）。
// 注意：该文件会包含模型 API Key（明文本地文件，127.0.0.1 单用户工具）；换机/换浏览器也不丢。
// 若想避免 key 落盘，可把 model.key 留空、仅靠浏览器 localStorage 提供。
const CFG_FILE = path.join(process.env.PEN_DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.data'), 'config.json');
let _modelConfig = {};
let _agentConfig = { parallelAgents: 1, systemPrompt: '' };
let _modelsConfig = { added: [] }; // 可选模型库：[{provider, base, model}]
function loadConfig() {
  try { const doc = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')); if (doc.mcp) setMcpConfig(doc.mcp); _modelConfig = doc.model || {}; if (doc.agent) _agentConfig = { ..._agentConfig, ...doc.agent }; if (doc.models) _modelsConfig = { ..._modelsConfig, ...doc.models }; } catch { /* 用默认 */ }
}
function saveConfig(patch) {
  let doc = {}; try { doc = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')); } catch {}
  if (patch.mcp !== undefined) doc.mcp = patch.mcp;
  if (patch.model !== undefined) doc.model = patch.model;
  if (patch.agent !== undefined) doc.agent = patch.agent;
  if (patch.models !== undefined) doc.models = patch.models;
  fs.mkdirSync(path.dirname(CFG_FILE), { recursive: true });
  fs.writeFileSync(CFG_FILE, JSON.stringify(doc, null, 2));
  return doc;
}
loadConfig();

// 仓库根目录（server 在 src/ 下）：静态资源 /css/*、/js/* 从这里读
const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------- /api/documents：pen.dev 桌面 App 打开的标签页列表 ----------
// App 把打开的标签记录在 desktop-tabs.json（Windows: %APPDATA%\Pen\，macOS: ~/Library/Application Support/Pen/，
// Linux: ~/.config/Pen/；可用环境变量 PEN_TABS_FILE 覆盖）。解析失败/文件缺失时回退 get_app_state 取活动 uri。
function penTabsFile() {
  if (process.env.PEN_TABS_FILE) return process.env.PEN_TABS_FILE;
  const home = os.homedir() || '';
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Pen', 'desktop-tabs.json');
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Pen', 'desktop-tabs.json');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Pen', 'desktop-tabs.json');
}
function fileNameOfUri(u) {
  const s = String(u);
  let name = s.split(/[\\/]/).filter(Boolean).pop() || s;
  try { name = decodeURIComponent(name); } catch { /* 非法转义序列时保留原文 */ }
  return name;
}
async function listDocuments() {
  try {
    const doc = JSON.parse(fs.readFileSync(penTabsFile(), 'utf8'));
    const uris = Array.isArray(doc.uris) ? doc.uris.filter((u) => typeof u === 'string' && u.trim()) : [];
    if (uris.length) {
      const active = typeof doc.active === 'string' ? doc.active.trim() : '';
      return { documents: uris.map((uri) => ({ name: fileNameOfUri(uri), uri, active: !!active && uri === active })) };
    }
  } catch { /* 文件缺失/JSON 损坏 -> 回退 */ }
  try {
    const st = await callTool('get_app_state', {}, 15000);
    const m = textOf(st).match(/active canvas editor URI:\s*`?([^`\r\n]+)`?/i);
    const uri = ((m && m[1]) || '').trim();
    if (/^(file|https?):/i.test(uri)) return { documents: [{ name: fileNameOfUri(uri), uri, active: true }] };
  } catch { /* MCP 也不可用 -> 空列表 */ }
  return { documents: [] };
}

// ---------- 静态资源：/css/* 与 /js/*，仅服务仓库根内对应子目录 ----------
const MIME = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
};
function serveStatic(res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname.slice(1)); } catch { return json(res, 400, { error: 'bad path' }); }
  rel = rel.replace(/\\/g, '/'); // Windows 反斜杠同样当分隔符，防止绕过
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || (parts[0] !== 'css' && parts[0] !== 'js')) return json(res, 403, { error: 'forbidden' });
  if (parts.some((p) => p === '..' || p === '.')) return json(res, 403, { error: 'forbidden' });
  const file = path.resolve(ROOT_DIR, ...parts);
  if (file !== ROOT_DIR && !file.startsWith(ROOT_DIR + path.sep)) return json(res, 403, { error: 'forbidden' }); // 最终兜底：规范化后必须仍在仓库根内
  let st; try { st = fs.statSync(file); } catch { return json(res, 404, { error: 'not found' }); }
  if (!st.isFile()) return json(res, 403, { error: 'forbidden' });
  let buf; try { buf = fs.readFileSync(file); } catch (e) { return json(res, 500, { error: String((e && e.message) || e) }); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': buf.length, 'Cache-Control': 'no-cache' });
  res.end(buf);
}

// index.html 在仓库根目录（server 在 src/ 下）
let _html = null;
function getIndexHtml() {
  if (_html === null) { try { _html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8'); } catch { _html = ''; } }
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

// 从 get_app_state 文本解析「当前选中节点」与「可复用组件」——官方"指定组件"的数据源
function parseAppState(t) {
  const grab = (label) => {
    const m = t.match(new RegExp(label + ':\\s*([^\\n]*)'));
    if (!m) return '';
    const s = m[1].trim();
    return /^(No |none|—|-)/i.test(s) ? '' : s;
  };
  const split = (s) => s.split(/,\s*(?=`)/); // 以反引号前瞻切分，避免切进名称
  const selected = [];
  for (const p of split(grab('Selected nodes'))) {
    const m = p.match(/`([^`]+)`\s*\(([^)]+)\)\s*:\s*(.+)/);
    if (m) selected.push({ id: m[1], type: m[2], name: m[3].trim() });
  }
  const components = [];
  for (const p of split(grab('Reusable components'))) {
    const m = p.match(/`([^`]+)`\s*:\s*(.+)/);
    if (m) components.push({ id: m[1], type: 'component', name: m[2].trim() });
  }
  return { selected, components };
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
  let str = Buffer.concat(chunks).toString('utf8');
  if (str.charCodeAt(0) === 0xFEFF) str = str.slice(1); // 剥离 UTF-8 BOM，兼容部分客户端
  try { return JSON.parse(str); }
  catch { const e = new Error('invalid JSON body'); e.code = 'EBODY'; throw e; }
}

// POST /api/chat 的会话写入：确保有 session，落用户消息，跑 agent，落助手消息
async function handleChat(req, res) {
  const b = await readBody(req);
  const mc = _modelConfig || {};
  const model = b.model || mc.model;
  const baseUrl = b.baseUrl || mc.base;
  const apiKey = b.apiKey || mc.key;
  const providerType = b.providerType || mc.provider || 'openai';
  if (!b.userText) return json(res, 400, { error: 'userText required' });
  if (!model || !baseUrl || !apiKey) return json(res, 400, { error: '模型未配置：请在设置里填 Base URL / Key / 模型' });

  let sess = b.sessionId ? getSession(b.sessionId) : null;
  if (!sess) sess = createSession({ title: (b.title || String(b.userText).slice(0, 40)), model, uri: String(b.uri || '') });
  if (!sess.uri && b.uri) sess.uri = String(b.uri);
  // 并行 agent 数：请求值 > 会话已存值 > 全局默认；存回会话，下一条消息热应用
  const par = Math.max(1, Math.min(6, parseInt(b.parallelAgents ?? sess.parallelAgents ?? _agentConfig.parallelAgents, 10) || 1));
  sess.parallelAgents = par;
  // 目标 / 计划模式：请求值 > 会话已存值
  const goal = (b.goal != null ? String(b.goal) : (sess.goal || ''));
  const planMode = (b.planMode != null ? !!b.planMode : !!sess.planMode);
  sess.goal = goal; sess.planMode = planMode;

  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  const send = (e) => { if (!res.writableEnded && !res.destroyed) { try { res.write('data: ' + JSON.stringify(e) + '\n\n'); } catch {} } };
  send({ type: 'session', sessionId: sess.id, title: sess.title });

  // 若上次有中断未定稿的 in-progress 助手消息，先定稿（保留部分记录）
  for (const m of sess.messages) if (m._inprogress) delete m._inprogress;

  // 记录用户消息（含「指定组件」上下文，便于历史回放时重现 chips）
  const context = Array.isArray(b.context) ? b.context.filter((c) => c && c.id) : [];
  sess.messages.push({ role: 'user', ts: Date.now(), content: String(b.userText), context });
  saveSession(sess);

  const sysPrompt = (b.systemPrompt != null ? String(b.systemPrompt) : (_agentConfig.systemPrompt || ''));
  // 支持客户端断开 -> 中断 agent
  const ac = new AbortController();
  res.on('close', () => ac.abort());

  // 增量 checkpoint：每步把当前部分助手消息落盘，中断/重启也不丢
  let liveIdx = -1;
  const onCheckpoint = (m) => {
    const withFlag = { ...m, _inprogress: true };
    if (liveIdx >= 0 && sess.messages[liveIdx] && sess.messages[liveIdx]._inprogress) sess.messages[liveIdx] = withFlag;
    else { sess.messages.push(withFlag); liveIdx = sess.messages.length - 1; }
    try { saveSession(sess); } catch {}
  };

  try {
    const { message } = await runAgent({
      uri: sess.uri, history: textHistory({ messages: sess.messages.slice(0, -1) }), userText: String(b.userText),
      model, apiKey, baseUrl, providerType, context, parallelAgents: par, systemPrompt: sysPrompt, goal, planMode,
      onEvent: send, onCheckpoint, signal: ac.signal,
    });
    if (liveIdx >= 0) sess.messages[liveIdx] = message; else sess.messages.push(message);
    saveSession(sess);
  } catch (e) {
    // 异常：把已 checkpoint 的部分定稿保存
    if (liveIdx >= 0 && sess.messages[liveIdx]?._inprogress) { delete sess.messages[liveIdx]._inprogress; saveSession(sess); }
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

    // 前端拆分产物静态资源
    if (req.method === 'GET' && (pathname === '/css' || pathname.startsWith('/css/') || pathname === '/js' || pathname.startsWith('/js/'))) {
      return serveStatic(res, pathname);
    }

    // pen.dev 打开的文档标签列表（前端文档切换器数据源）
    if (req.method === 'GET' && pathname === '/api/documents') {
      return json(res, 200, await listDocuments());
    }

    // 会话 API
    if (seg[0] === 'api' && seg[1] === 'sessions') {
      if (req.method === 'GET' && seg.length === 2) return json(res, 200, { sessions: listSessions() });
      if (req.method === 'POST' && seg.length === 2) { const b = await readBody(req); return json(res, 200, createSession(b)); }
      if (seg.length === 3) {
        const id = seg[2];
        if (req.method === 'GET') { const s = getSession(id); return s ? json(res, 200, s) : json(res, 404, { error: 'not found' }); }
        if (req.method === 'DELETE') { return json(res, 200, { ok: deleteSession(id) }); }
        if (req.method === 'PATCH') { const b = await readBody(req); const s = getSession(id); if (!s) return json(res, 404, { error: 'not found' }); if (b.title) s.title = b.title; if (b.uri) s.uri = b.uri; if (b.model) s.model = String(b.model); if (b.goal !== undefined) s.goal = String(b.goal); if (b.planMode !== undefined) s.planMode = !!b.planMode; if (b.parallelAgents !== undefined) s.parallelAgents = Math.max(1, Math.min(6, parseInt(b.parallelAgents, 10) || 1)); return json(res, 200, saveSession(s)); }
      }
    }

    // 配置：MCP 服务器 + 模型供应商 + agent 默认 + 可选模型库（服务端持久化到 .data/config.json）
    if (req.method === 'GET' && pathname === '/api/config') {
      const presetValues = {};
      for (const p of MCP_PRESETS) { try { presetValues[p.id] = p.make(); } catch {} }
      return json(res, 200, { mcp: getMcpConfig(), model: _modelConfig, agent: _agentConfig, models: _modelsConfig, presets: MCP_PRESETS.map((p) => ({ id: p.id, label: p.label })), presetValues, providers: providerList() });
    }
    if (req.method === 'POST' && pathname === '/api/config') {
      const b = await readBody(req);
      if (!b || typeof b !== 'object') return json(res, 400, { error: 'config required' });
      if (b.mcp) setMcpConfig(b.mcp);
      if (b.model) _modelConfig = b.model;
      if (b.agent) _agentConfig = { ..._agentConfig, ...b.agent };
      if (b.models) _modelsConfig = { ..._modelsConfig, ...b.models };
      saveConfig({ mcp: b.mcp ? getMcpConfig() : undefined, model: b.model ? _modelConfig : undefined, agent: b.agent ? _agentConfig : undefined, models: b.models ? _modelsConfig : undefined });
      return json(res, 200, { mcp: getMcpConfig(), model: _modelConfig, agent: _agentConfig, models: _modelsConfig });
    }

    // 拉取供应商模型列表（代理到中转站 /models，用请求带的或已存的 base/key/provider）
    if (req.method === 'GET' && pathname === '/api/models') {
      const provider = url.searchParams.get('provider') || _modelConfig.provider || 'openai';
      const base = url.searchParams.get('base') || _modelConfig.base || '';
      const key = url.searchParams.get('key') || _modelConfig.key || '';
      if (!base || !key) return json(res, 400, { error: '需要 base 与 key 才能获取模型列表' });
      try { return json(res, 200, { models: await fetchModels(provider, base, key) }); }
      catch (e) { return json(res, 502, { error: String(e && e.message || e) }); }
    }

    // 画布活动指纹（轻量，供前端自动轮询判断子 agent 是否还在改画布）
    if (req.method === 'GET' && pathname === '/api/activity') {
      const uri = url.searchParams.get('uri') || '';
      try {
        const o = await callTool('execute', { uri, input: 'Print(Get(document,(n)=>n.id).length)' });
        const count = printOf(o).trim().split(/\r?\n/).pop().trim();
        return json(res, 200, { count });
      } catch (e) { return json(res, 500, { error: String(e && e.message || e) }); }
    }

    // 监控画布活动：轮询节点数直到稳定，用于判断子 agent 是否结束（无状态 API 的推断）
    if (req.method === 'POST' && pathname === '/api/wait') {
      const b = await readBody(req);
      const r = await waitCanvas(String(b.uri || ''), { stableMs: b.stableMs, timeoutMs: b.timeoutMs });
      return json(res, 200, r);
    }

    // 「指定组件」数据源：当前选中节点 + 可复用组件
    if (req.method === 'GET' && pathname === '/api/selection') {
      const st = await callTool('get_app_state', {});
      return json(res, 200, parseAppState(textOf(st)));
    }

    // @ 提及数据源：可复用组件 + 顶层图层（frame）
    if (req.method === 'GET' && pathname === '/api/components') {
      const uri = url.searchParams.get('uri') || '';
      const st = await callTool('get_app_state', {});
      const { components } = parseAppState(textOf(st));
      const fr = await callTool('execute', { uri, input: 'Get(document,(n,c)=>c.depth===1&&Print(n.id,"|",n.name))' });
      return json(res, 200, { components, frames: parseFrames(printOf(fr)) });
    }

    // 图层树（像 pen.dev 官方「图层」面板）：遍历全文档节点，输出 depth/id/type/name
    if (req.method === 'GET' && pathname === '/api/tree') {
      const uri = url.searchParams.get('uri') || '';
      const fr = await callTool('execute', { uri, input: 'Get(document,(n,c)=>Print(JSON.stringify({d:c.depth,id:n.id,t:n.type,n:n.name})))' });
      const nodes = [];
      for (const l of printOf(fr).split(/\r?\n/)) { const s = l.trim(); if (!s) continue; try { nodes.push(JSON.parse(s)); } catch {} }
      return json(res, 200, { nodes: nodes.slice(0, 1000) });
    }
    if (req.method === 'GET' && pathname === '/api/state') {
      const uri = url.searchParams.get('uri') || ''; // searchParams 已解码，不能再 decodeURIComponent（路径含 % 时会误解码/抛错）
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
