// pen.dev MCP 客户端：可配置传输，不再绑死本地桌面 exe。
//  - stdio: 拉起一个 MCP stdio 服务器进程（默认 = pen.dev 桌面自带的 mcp-server，走命名管道连 App）
//           可改成任意 MCP stdio 服务器 / 跨平台路径 / 经 ssh 或 mcp-remote 桥接的远程服务器
//  - http : 连接 Streamable HTTP MCP endpoint（远程/自建，实验性）
// apiKey 之类敏感项不放这里；MCP 配置存服务端 .data/config.json。
import { spawn } from 'node:child_process';
import path from 'node:path';

// pen.dev 自带 mcp-server 默认路径：按平台从环境变量推导，不硬编码任何用户名。可用 PEN_MCP_EXE 覆盖。
function defaultExe() {
  if (process.env.PEN_MCP_EXE) return process.env.PEN_MCP_EXE;
  if (process.platform === 'win32') {
    const la = process.env.LOCALAPPDATA;
    return la ? path.join(la, 'Programs', 'Pen', 'resources', 'app.asar.unpacked', 'out', 'mcp-server-windows-x64.exe') : '';
  }
  if (process.platform === 'darwin') return '/Applications/Pen.app/Contents/Resources/app.asar.unpacked/out/mcp-server';
  return '';
}
const DEFAULT_EXE = defaultExe();
const DEFAULT_ARGS = ['-app', 'desktop', '-enable_spawn_agents', '-enable_open_canvas', '-enable_start_task'];

export function defaultMcpConfig() {
  return { transport: 'stdio', command: DEFAULT_EXE, args: DEFAULT_ARGS.slice(), env: {}, cwd: '', shell: false, url: '', headers: {} };
}

export const MCP_PRESETS = [
  { id: 'desktop', label: 'pen.dev 桌面 App（本地命名管道）', make: () => defaultMcpConfig() },
  { id: 'custom-stdio', label: '自定义 stdio MCP 服务器（命令/参数可改）', make: () => ({ ...defaultMcpConfig(), command: '', args: [] }) },
  { id: 'remote-http', label: '远程 Streamable HTTP MCP endpoint（实验）', make: () => ({ ...defaultMcpConfig(), transport: 'http', url: '', headers: {} }) },
];

let cfg = defaultMcpConfig();
export function setMcpConfig(c) { if (c && typeof c === 'object') cfg = { ...defaultMcpConfig(), ...c }; return cfg; }
export function getMcpConfig() { return cfg; }

// ---------- stdio 传输 ----------
function callStdio(name, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(cfg.command, cfg.args || [], {
      cwd: cfg.cwd || undefined, shell: !!cfg.shell,
      env: { ...process.env, ...(cfg.env || {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let buf = ''; const pending = {}; let idc = 0; let settled = false;
    const done = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); try { child.kill(); } catch {} fn(v); };
    const timer = setTimeout(() => done(reject, new Error('MCP timeout')), timeoutMs);
    child.stdout.on('data', (d) => {
      buf += d.toString(); let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.id !== undefined && pending[m.id]) { pending[m.id](m); delete pending[m.id]; }
      }
    });
    child.stderr.on('data', () => {});
    child.on('error', (e) => done(reject, new Error('无法启动 MCP 进程（检查命令/路径/PEN_MCP_EXE）: ' + (e.message || e))));
    // stdin 写失败（子进程提前退出导致 EPIPE）会让 stream 'error' 无人监听 -> 整个进程崩溃，必须兜住
    child.stdin.on('error', (e) => done(reject, new Error('MCP stdin 写入失败（进程可能已退出）: ' + (e.message || e))));
    const send = (o) => { try { child.stdin.write(JSON.stringify(o) + '\n'); } catch (e) { done(reject, new Error('MCP stdin 写入失败: ' + (e.message || e))); } };
    const rpc = (method, params) => new Promise((res) => { const id = ++idc; pending[id] = res; send({ jsonrpc: '2.0', id, method, params }); });
    (async () => {
      try {
        await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'console', version: '1.0' } });
        send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        if (name === '__list__') { const out = await rpc('tools/list', {}); done(resolve, out); return; }
        const out = await rpc('tools/call', { name, arguments: args || {} });
        done(resolve, out);
      } catch (e) { done(reject, e); }
    })();
  });
}

// ---------- http (Streamable) 传输（实验性）----------
async function postRpc(url, headers, payload) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(payload) });
  const sid = r.headers.get('mcp-session-id') || r.headers.get('Mcp-Session-Id');
  const ct = r.headers.get('content-type') || '';
  if (payload.method === 'notifications/initialized') return { sessionId: sid }; // 202 no body
  if (!r.ok) throw new Error('MCP HTTP ' + r.status + ' ' + (await r.text()).slice(0, 300));
  const txt = await r.text();
  if (ct.includes('text/event-stream')) {
    let msg = null;
    for (const block of txt.split('\n\n')) { const dl = block.split('\n').find((l) => l.startsWith('data:')); if (dl) { try { const j = JSON.parse(dl.slice(5).trim()); if (j.id !== undefined) msg = j; } catch {} } }
    return { json: msg, sessionId: sid };
  }
  return { json: txt ? JSON.parse(txt) : null, sessionId: sid };
}
async function callHttp(name, args) {
  const base = { ...(cfg.headers || {}) };
  const init = await postRpc(cfg.url, base, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'console', version: '1.0' } } });
  const h = { ...base, ...(init.sessionId ? { 'Mcp-Session-Id': init.sessionId } : {}) };
  await postRpc(cfg.url, h, { jsonrpc: '2.0', method: 'notifications/initialized' });
  if (name === '__list__') { const r = await postRpc(cfg.url, h, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }); return r.json; }
  const r = await postRpc(cfg.url, h, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args || {} } });
  return r.json;
}

// 全局串行锁：pen.dev 单实例的命名管道在并发工具调用下会丢结果/串味（实测 6 路并发有 2 路返回空）。
// 因此所有 callTool 串行执行；模型推理仍可跨 lane 并行，只是落到画布的 MCP 调用排队。
let _lock = Promise.resolve();
export function callTool(name, args, timeoutMs = 280000) {
  const run = () => (cfg.transport === 'http' ? callHttp(name, args) : callStdio(name, args, timeoutMs));
  const result = _lock.then(run, run);
  _lock = result.then(() => {}, () => {}); // 无论成败都续链，避免死锁
  return result;
}

// 返回 MCP 服务器暴露的工具数组 [{name, description, inputSchema}]
export async function listTools() {
  const out = await callTool('__list__', {});
  return out?.result?.tools || [];
}

// ---------- 结果归一化 ----------
export function textOf(out) {
  if (out?.error) return 'ERROR: ' + (out.error.message || JSON.stringify(out.error));
  const c = out?.result?.content || [];
  return c.filter((x) => x.type === 'text').map((x) => x.text).join('\n');
}
export function imagesOf(out) {
  const c = out?.result?.content || [];
  return c.filter((x) => x.type === 'image').map((x) => 'data:' + (x.mimeType || 'image/png') + ';base64,' + x.data);
}
export function printOf(out) {
  const t = textOf(out);
  const idx = t.indexOf('## Print output');
  if (idx < 0) return '';
  return t.slice(idx + '## Print output'.length).trim();
}
