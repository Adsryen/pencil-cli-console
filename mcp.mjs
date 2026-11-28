// 可复用的 pen.dev MCP 调用器：每次调用 spawn 一个 mcp-server 进程，走命名管道连桌面 App
// exe 路径优先取环境变量 PEN_MCP_EXE，否则回落到 Windows 默认安装路径
import { spawn } from 'node:child_process';

const DEFAULT_EXE = 'C:\\Users\\15949\\AppData\\Local\\Programs\\Pen\\resources\\app.asar.unpacked\\out\\mcp-server-windows-x64.exe';
const EXE = process.env.PEN_MCP_EXE || DEFAULT_EXE;

// 调用一个 MCP tool（一次进程生命周期内完成 initialize -> tools/call）
export function callTool(name, args, timeoutMs = 280000) {
  return new Promise((resolve, reject) => {
    const child = spawn(EXE, ['-app', 'desktop', '-enable_spawn_agents'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = ''; const pending = {}; let idc = 0; let settled = false;
    const done = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); try { child.kill(); } catch {} fn(v); };
    const timer = setTimeout(() => done(reject, new Error('MCP timeout')), timeoutMs);

    // 按行解析 stdout 上的 JSON-RPC 响应
    child.stdout.on('data', (d) => {
      buf += d.toString(); let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.id !== undefined && pending[m.id]) { pending[m.id](m); delete pending[m.id]; }
      }
    });
    child.stderr.on('data', () => {}); // stderr 噪声忽略
    child.on('error', (e) => done(reject, new Error('无法启动 MCP 进程，请检查 PEN_MCP_EXE: ' + (e.message || e))));

    const send = (o) => child.stdin.write(JSON.stringify(o) + '\n');
    const rpc = (method, params) => new Promise((res) => { const id = ++idc; pending[id] = res; send({ jsonrpc: '2.0', id, method, params }); });

    (async () => {
      try {
        await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'console', version: '1.0' } });
        send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        const out = await rpc('tools/call', { name, arguments: args || {} });
        done(resolve, out);
      } catch (e) { done(reject, e); }
    })();
  });
}

// 从 tools/call 结果里取第一段文本
export function textOf(out) {
  if (out?.error) return 'ERROR: ' + (out.error.message || JSON.stringify(out.error));
  const c = out?.result?.content || [];
  return c.filter((x) => x.type === 'text').map((x) => x.text).join('\n');
}

// 取所有图片 -> dataURL
export function imagesOf(out) {
  const c = out?.result?.content || [];
  return c.filter((x) => x.type === 'image').map((x) => 'data:' + (x.mimeType || 'image/png') + ';base64,' + x.data);
}

// 解析 execute 返回里的 "## Print output" 段落
export function printOf(out) {
  const t = textOf(out);
  const idx = t.indexOf('## Print output');
  if (idx < 0) return '';
  return t.slice(idx + '## Print output'.length).trim();
}
