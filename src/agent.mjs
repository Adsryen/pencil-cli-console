// 自有 agent 循环：直连 OpenAI 兼容 endpoint（用户的中转站）。
// 工具 = ① pen.dev MCP 全量工具（运行时从 tools/list 自动暴露，pen.dev 加了新工具会自动继承）
//        ② 本地自研工具（screenshot 便捷封装 + read_file/list_dir/find_files/write_file/delete_file/run_shell）
// api key 仅在内存中随请求发给中转站，绝不落盘/打印。
import { callTool, textOf, imagesOf, listTools, printOf } from './mcp.mjs';
import { callModel } from './providers.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

// 本地文件读写根目录白名单（env PEN_AGENT_FS_ROOTS，用 path.delimiter 分隔）。
// 未设置时不限制（本机 127.0.0.1 单用户工具）；生产建议设置以约束 write_file/delete_file/run_shell cwd。
const FS_ROOTS = (process.env.PEN_AGENT_FS_ROOTS || '').split(path.delimiter).map((s) => s.trim()).filter(Boolean);
function fsAllowed(p) {
  if (!FS_ROOTS.length) return true;
  const abs = path.resolve(p);
  return FS_ROOTS.some((r) => { const ra = path.resolve(r); return abs === ra || abs.startsWith(ra + path.sep); });
}

// ---------- run_shell 安全策略（严格版）----------
// 核心：用 spawn(shell:false) 直接执行 [程序, ...参数]，不启动 cmd/powershell/bash 任何 shell，
// 因此不存在管道/重定向/$()/反引号/PowerShell 语句 —— 从根上规避模型不擅长写 PowerShell 的问题，
// 也杜绝注入。再叠加：解释器/构建器/网络/破坏性命令一律禁（它们能跑任意代码，是白名单的后门）。
const SHELL_DISABLED = !!process.env.PEN_SHELL_DISABLE;
const DEFAULT_ALLOW = ['git','ls','dir','cat','type','echo','pwd','find','grep','rg','head','tail','wc','sort','uniq','tree','stat','which','where','file','du','df','env','printenv','date','whoami','uname','ver','ping','touch','mkdir','cp','copy','mv','move','tar','zip','unzip','7z','jq','code','ctest'];
const DEFAULT_DENY = ['powershell','pwsh','ps','cmd','command','sh','bash','zsh','fish','node','python','python3','py','perl','ruby','php','deno','bun','make','cmake','ninja','xargs','eval','exec','alias','rm','rmdir','del','erase','format','mkfs','dd','shutdown','reboot','halt','poweroff','init','reg','sc','diskpart','chkdsk','sudo','runas','icacls','takeown','chmod','chown','kill','taskkill','killall','ln','mount','umount','fdisk','systemctl','service','curl','wget','npm','npx','pnpm','yarn','corepack','pip','pip3','poetry','conda','go','cargo','dotnet','java','javac','openssl','sed','awk','ssh','scp','docker','kubectl','wsl'];
const SHELL_ALLOW = new Set(((process.env.PEN_SHELL_ALLOW || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).length) ? process.env.PEN_SHELL_ALLOW.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) : DEFAULT_ALLOW);
const SHELL_DENY = new Set((process.env.PEN_SHELL_DENY || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).concat(DEFAULT_DENY));
// argv 模式本不需要 shell 元字符；一旦出现即拒（防模型把整条 shell/PS 语句塞进来）
const SHELL_METACHAR = /[;&|<>`$(){}\n\r]/;
export function shellCheck(command, args = []) {
  if (SHELL_DISABLED) return 'SHELL_DISABLED（PEN_SHELL_DISABLE=1，run_shell 已关闭）';
  const argArr = Array.isArray(args) ? args.map(String) : [];
  const full = [String(command || ''), ...argArr].join(' ');
  if (!String(command || '').trim()) return 'EMPTY';
  if (full.length > 2000) return 'TOO_LONG';
  if (SHELL_METACHAR.test(full)) return 'NO_SHELL_SYNTAX：不允许 ; | & < > $ ( ) { } 反引号/换行 等 shell 语法（本工具不经 shell 执行，请用 args 数组传参）';
  const prog = String(command).trim().split(/\s+/)[0].toLowerCase().replace(/^.*[\\/]/, '');
  if (SHELL_DENY.has(prog)) return 'DENIED: ' + prog + '（解释器/构建器/网络/破坏性/系统命令被禁止，避免绕过白名单）';
  if (!SHELL_ALLOW.has(prog)) return 'NOT_ALLOWED: ' + prog + '（不在白名单；如确需可设 PEN_SHELL_ALLOW）';
  const low = full.toLowerCase();
  if (/\bgit\s+push\b.*(\s-f\b|\s--force\b|--delete\b)/.test(low)) return 'DENIED: git push 强推/删除';
  if (/\bgit\s+(reset\s+--hard|clean\s+-[fd])/.test(low)) return 'DENIED: git 破坏性重置/清理';
  if (/\s--no-verify\b/.test(low)) return 'DENIED: --no-verify 绕过校验';
  return null; // 通过
}

let _skillCache = null;
export async function loadSkill(force = false) {
  if (_skillCache && !force) return _skillCache;
  const a = await callTool('read_skill', {});
  const b = await callTool('read_skill', { path: 'execute.md' });
  _skillCache = textOf(a) + '\n\n===== execute.md =====\n' + textOf(b);
  return _skillCache;
}

const SYSTEM = `你是 pen.dev 画布上的设计 agent，通过工具直接创建/修改 .pen 设计并实时呈现，同时可读写本机文件。
规则：
- 画布：用 execute 写 JavaScript 片段（Insert/Update/Get/Replace/FindEmptySpace/Print/TakeScreenshot）；每加节点设 name、不要设 id；新根框用 placeholder:true，做完 Update 去掉；每完成一个区块就 screenshot 自查布局/溢出/对比度并直接修。
- 遵循 pen.dev schema：不支持百分比/vh/calc；text 必须有 fill 才可见；layout 只在 frame 上。
- 并行（一律用 run_parallel）：需要多路并行且要掌握进度时，必须用 run_parallel（tasks 数组，每项 label/prompt/containerNodes）。它由控制台自己并发跑 N 个 agent 循环，回合会阻塞到全部 lane 真正结束，done/error 与工具数是权威的、不会因"思考停顿"误判。给每路不同 containerNodes 避免互相覆盖。
- 不要用 spawn_agents 回报进度：它是 pen.dev 内置黑盒，MCP 不暴露其运行状态，pcc 无法知道它何时真正结束（画布停顿会被误判为完成）。仅在你确实不需要回报进度时才用；一旦用了，回合结束前必须 wait_canvas，且 status=idle/timeout 一律视为"未完成"，如实告知，绝不宣称完成。
- 绝不在可能还有后台工作时把话说成"已完成"；不确定就说不确定，并说明"pcc 无法观测 pen.dev 内置 agent 状态"这一限制。
- 本地文件：用户给出本地路径或要求"照现有代码复现 UI"时，先用 list_dir / find_files / read_file 去看项目源码，不要说读不了；需要产出/修改文件时用 write_file，删除用 delete_file（仅限允许的根目录内，禁删目录）。
- 命令：run_shell 只按 argv 执行单个白名单命令（不经 shell，没有管道/重定向/PowerShell；解释器与破坏性命令被禁止）。要跑测试/构建优先用 read_file/write_file 与 pen.dev 工具，不要试图用 shell 拼复杂语句。
- 其它 pen.dev 能力（get_style 取风格、save 保存、open_canvas 打开文档、start_task 起任务、browser 浏览器）都可直接调用。`;

// ---------- ② 本地自研工具定义 ----------
const LOCAL_TOOLS = [
  { type: 'function', function: { name: 'screenshot', description: '渲染指定节点为图片，供你视觉自查（等价 execute 的 TakeScreenshot）。', parameters: { type: 'object', properties: { nodeIds: { type: 'array', items: { type: 'string' } } }, required: ['nodeIds'] } } },
  { type: 'function', function: { name: 'read_file', description: '读取本机文本文件内容（查看项目源码/样式/配置）。可能截断。', parameters: { type: 'object', properties: { path: { type: 'string', description: '文件绝对路径' }, maxBytes: { type: 'number', description: '最多读取字节数，默认 200000' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'list_dir', description: '列出本机某目录下的条目（文件/子目录）。', parameters: { type: 'object', properties: { path: { type: 'string', description: '目录绝对路径' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'find_files', description: '递归查找匹配扩展名的文件（如 tsx,css,js），自动跳过 node_modules/.git 等。', parameters: { type: 'object', properties: { dir: { type: 'string', description: '起始目录绝对路径' }, ext: { type: 'string', description: '逗号分隔扩展名；留空列全部' }, max: { type: 'number', description: '最多返回条数，默认 200' } }, required: ['dir'] } } },
  { type: 'function', function: { name: 'write_file', description: '写入/覆盖本机文本文件（UTF-8）。仅限允许的根目录内；append=true 追加。用于生成代码或修改文件。', parameters: { type: 'object', properties: { path: { type: 'string', description: '文件绝对路径' }, content: { type: 'string', description: '要写入的内容' }, append: { type: 'boolean', description: '是否追加，默认覆盖' } }, required: ['path', 'content'] } } },
  { type: 'function', function: { name: 'delete_file', description: '删除本机单个文件（仅限允许根目录内，禁止删除目录）。', parameters: { type: 'object', properties: { path: { type: 'string', description: '文件绝对路径' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'wait_canvas', description: '轮询当前画布指纹（节点数）直到一段时间不再变化，用于判断 spawn_agents 扇出的子 agent 是否已完成/空闲。pen.dev 无 agent 状态 API，这是基于画布活动的推断。', parameters: { type: 'object', properties: { stableMs: { type: 'number', description: '连续多少毫秒无变化判定完成，默认 6000' }, timeoutMs: { type: 'number', description: '最长等待毫秒，默认 180000' } } } } },
  { type: 'function', function: { name: 'run_parallel', description: '【权威并行·推荐】由控制台自身并发运行 N 个独立设计 agent 循环，每路亲自调用 execute 真正在画布干活；控制台实时掌握每路的工具调用数与 done/error 状态。比 spawn_agents（pen.dev 黑盒内置 agent，会"虚晃一枪报完成"）可靠。给每路不同 containerNodes 避免互相覆盖。', parameters: { type: 'object', properties: { tasks: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, prompt: { type: 'string', description: '该路要完成的具体子任务' }, containerNodes: { type: 'array', items: { type: 'string' }, description: '该路独占的容器节点 id' } }, required: ['prompt'] } } }, required: ['tasks'] } } },
];
if (!SHELL_DISABLED) {
  LOCAL_TOOLS.push({ type: 'function', function: { name: 'run_shell', description: '以 argv 方式直接运行【单个白名单命令】（不经任何 shell：无管道/重定向/PowerShell/cmd，杜绝注入）。command=程序名，args=参数数组。仅白名单命令；解释器(node/python/powershell等)、破坏性(rm/del)、网络(curl)、构建(npm/make)命令被拒。', parameters: { type: 'object', properties: { command: { type: 'string', description: '可执行程序名，如 git / ls / node 的白名单项' }, args: { type: 'array', items: { type: 'string' }, description: '参数数组（不要用 shell 语法）' }, cwd: { type: 'string', description: '工作目录（可选，须在允许根内）' } }, required: ['command'] } } });
}

// ---------- ① MCP 全量工具（动态，缓存）----------
let _mcpToolsCache = null;
async function mcpToolDefs(force = false) {
  if (_mcpToolsCache && !force) return _mcpToolsCache;
  try {
    const list = await listTools();
    _mcpToolsCache = (list || []).filter((t) => t && t.name).map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description || t.name, parameters: t.inputSchema || { type: 'object', properties: {} } },
    }));
  } catch { _mcpToolsCache = []; }
  return _mcpToolsCache;
}

// 合并工具定义：MCP 全量 + 本地（本地名不覆盖 MCP 同名）
export async function getToolDefinitions(force = false) {
  const mcp = await mcpToolDefs(force);
  const names = new Set(mcp.map((t) => t.function.name));
  return [...mcp, ...LOCAL_TOOLS.filter((t) => !names.has(t.function.name))];
}

// ---------- 工具执行路由 ----------
async function forwardMcp(name, a, uri) {
  if (name === 'execute') { const o = await callTool('execute', { uri, input: a.input }); return { content: textOf(o), imgs: imagesOf(o) }; }
  if (name === 'spawn_agents') { const o = await callTool('spawn_agents', { uri, config: a.config }); return { content: textOf(o) }; }
  const o = await callTool(name, a);
  return { content: textOf(o), imgs: imagesOf(o) };
}

async function execArgv(prog, args, cwd) {
  return new Promise((resolve) => {
    let cp;
    try { cp = spawn(prog, args, { cwd, shell: false, windowsHide: true }); }
    catch (e) { return resolve({ code: -1, stdout: '', stderr: 'SPAWN ERROR: ' + (e.message || e) }); }
    let so = '', se = '', done = false;
    const timer = setTimeout(() => { if (!done) { try { cp.kill(); } catch {} se += '\n[超时终止 60s]'; } }, 60000);
    cp.stdout?.on('data', (d) => { so += d; if (so.length > 200000) cp.kill(); });
    cp.stderr?.on('data', (d) => { se += d; if (se.length > 200000) cp.kill(); });
    cp.on('error', (e) => { done = true; clearTimeout(timer); resolve({ code: -1, stdout: so, stderr: se + 'ERROR: ' + (e.message || e) }); });
    cp.on('close', (c) => { done = true; clearTimeout(timer); resolve({ code: c, stdout: so, stderr: se }); });
  });
}

// 轮询画布节点数指纹：区分"先变化后稳定(done)" / "启动窗口内毫无变化(idle=没干活)" / "超时(timeout)"。
// pen.dev 无 agent 状态 API，这是基于画布活动的推断；关键改进是绝不把"没变化"当成"完成"。
export async function waitCanvas(uri, { stableMs = 25000, timeoutMs = 300000, startupMs = 45000 } = {}) {
  stableMs = Math.min(Math.max(stableMs, 8000), 90000);
  timeoutMs = Math.min(timeoutMs || 300000, 600000);
  startupMs = Math.min(Math.max(startupMs, 15000), timeoutMs);
  const pollMs = 3000;
  const start = Date.now();
  const deadline = start + timeoutMs;
  const fp = async () => { const o = await callTool('execute', { uri, input: 'Print(Get(document,(n)=>n.id).length)' }); return printOf(o).trim().split(/\r?\n/).pop().trim(); };
  let baseline, last, lastChange = start, count = '?', sawChange = false;
  try { baseline = await fp(); last = baseline; count = baseline; } catch (e) { return { status: 'error', count, message: 'WATCH ERROR: ' + (e.message || e) }; }
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollMs));
    let cur; try { cur = await fp(); } catch (e) { return { status: 'error', count, message: 'WATCH ERROR: ' + (e.message || e) }; }
    if (cur !== last) { last = cur; count = cur; lastChange = Date.now(); sawChange = true; }
    else if (sawChange && Date.now() - lastChange >= stableMs) return { status: 'done', count, sawChange, message: `节点数由 ${baseline} 变为 ${count} 后连续 ${Math.round(stableMs / 1000)}s 无变化 → 子 agent 已完成` };
    else if (!sawChange && Date.now() - start >= startupMs) return { status: 'idle', count, sawChange, message: `启动后 ${Math.round(startupMs / 1000)}s 内画布毫无变化（节点数仍 ${count}）→ 子 agent 可能没开始/没干活/已退出，不能判定完成，请自己用 execute 完成或如实告知用户` };
  }
  return { status: 'timeout', count, sawChange, message: `超时 ${Math.round(timeoutMs / 1000)}s：${sawChange ? '画布仍在变化' : '画布始终无变化'}，节点数 ${count}` };
}

// 单个工具调用 -> 本地处理 或 MCP 转发（导出供测试）。ctx 可为字符串(=uri)或 {uri,model,apiKey,baseUrl,providerType,systemPrompt,onEvent,signal,depth}
export async function runTool(tc, ctxOrUri) {
  const ctx = (typeof ctxOrUri === 'string') ? { uri: ctxOrUri } : (ctxOrUri || {});
  const uri = ctx.uri || '';
  const a = tc.args || {};
  switch (tc.name) {
    case 'screenshot': { const ids = (a.nodeIds || []).map((x) => JSON.stringify(x)).join(','); const o = await callTool('execute', { uri, input: `TakeScreenshot([${ids}])` }); return { content: textOf(o), imgs: imagesOf(o) }; }
    case 'read_file': {
      const p = String(a.path || ''); if (!fsAllowed(p)) return { content: 'FORBIDDEN: 路径不在允许根目录内（PEN_AGENT_FS_ROOTS）' };
      try {
        const st = fs.statSync(p); if (st.isDirectory()) return { content: 'ERROR: 是目录，请用 list_dir' };
        const max = Math.min(a.maxBytes || 200000, 1000000);
        const fd = fs.openSync(p, 'r'); const buf = Buffer.alloc(max); const n = fs.readSync(fd, buf, 0, max, 0); fs.closeSync(fd);
        return { content: buf.slice(0, n).toString('utf8') + (st.size > n ? `\n\n[已截断：共 ${st.size} 字节，仅显示前 ${n}]` : '') };
      } catch (e) { return { content: 'ERROR: ' + (e.message || e) }; }
    }
    case 'list_dir': {
      const p = String(a.path || ''); if (!fsAllowed(p)) return { content: 'FORBIDDEN: 路径不在允许根目录内' };
      try {
        const ents = fs.readdirSync(p, { withFileTypes: true });
        const lines = ents.slice(0, 500).map((d) => { try { return d.isDirectory() ? `DIR  ${d.name}/` : `FILE ${d.name} (${fs.statSync(path.join(p, d.name)).size}B)`; } catch { return d.isDirectory() ? `DIR  ${d.name}/` : `FILE ${d.name}`; } });
        return { content: lines.join('\n') + (ents.length > 500 ? `\n[共 ${ents.length} 项，仅显示前 500]` : '') };
      } catch (e) { return { content: 'ERROR: ' + (e.message || e) }; }
    }
    case 'find_files': {
      const dir = String(a.dir || ''); if (!fsAllowed(dir)) return { content: 'FORBIDDEN: 路径不在允许根目录内' };
      const exts = String(a.ext || '').split(',').map((s) => s.trim().replace(/^\./, '').toLowerCase()).filter(Boolean);
      const max = Math.min(a.max || 200, 1000);
      const skip = new Set(['node_modules', '.git', '.data', 'dist', 'build', '.next', '.cache', '.trae']);
      const out = [];
      (function walk(d, depth) {
        if (out.length >= max || depth > 12) return;
        let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
          if (out.length >= max) break;
          const full = path.join(d, e.name);
          if (e.isDirectory()) { if (!skip.has(e.name)) walk(full, depth + 1); }
          else if (!exts.length || exts.includes(e.name.toLowerCase().split('.').pop())) out.push(full);
        }
      })(dir, 0);
      return { content: out.length ? out.join('\n') : '（未找到匹配文件）' };
    }
    case 'write_file': {
      const p = String(a.path || ''); if (!fsAllowed(p)) return { content: 'FORBIDDEN: 路径不在允许根目录内（PEN_AGENT_FS_ROOTS）' };
      const content = typeof a.content === 'string' ? a.content : '';
      if (Buffer.byteLength(content) > 1024 * 1024) return { content: 'ERROR: 内容过大（>1MB）' };
      try {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        if (a.append && fs.existsSync(p)) fs.appendFileSync(p, content, 'utf8'); else fs.writeFileSync(p, content, 'utf8');
        return { content: `OK 已${a.append ? '追加' : '写入'} ${p}（${Buffer.byteLength(content)} 字节）` };
      } catch (e) { return { content: 'ERROR: ' + (e.message || e) }; }
    }
    case 'delete_file': {
      const p = String(a.path || ''); if (!fsAllowed(p)) return { content: 'FORBIDDEN: 路径不在允许根目录内' };
      try { const st = fs.statSync(p); if (st.isDirectory()) return { content: 'ERROR: 拒绝删除目录，只允许删除文件' }; fs.rmSync(p); return { content: `OK 已删除 ${p}` }; }
      catch (e) { return { content: 'ERROR: ' + (e.message || e) }; }
    }
    case 'run_shell': {
      const argArr = Array.isArray(a.args) ? a.args.map(String) : [];
      const verdict = shellCheck(a.command, argArr);
      if (verdict) return { content: 'SHELL DENIED: ' + verdict, error: true };
      const cwd = a.cwd && fsAllowed(a.cwd) ? a.cwd : process.cwd();
      const parts = String(a.command).trim().split(/\s+/);
      const prog = parts[0];
      const args = argArr.length ? argArr : parts.slice(1);
      const r = await execArgv(prog, args, cwd);
      const out = (r.stdout || '') + (r.stderr ? (r.stdout ? '\n' : '') + '[stderr]\n' + r.stderr : '');
      return { content: (out || '(无输出)') + `\n[exit ${r.code}]`, error: r.code !== 0 && r.code !== -1 ? false : r.code === -1 };
    }
    case 'wait_canvas': { const r = await waitCanvas(uri, a); return { content: `[status=${r.status}] ${r.message}`, error: r.status === 'error' }; }
    case 'run_parallel': {
      const tasks = Array.isArray(a.tasks) ? a.tasks.filter((t) => t && t.prompt) : [];
      if (!tasks.length) return { content: 'ERROR: tasks 为空', error: true };
      if (tasks.length > 6) return { content: 'ERROR: 最多 6 路', error: true };
      const r = await runParallel(tasks, ctx);
      return { content: r.content, lanes: r.lanes };
    }
    default: return forwardMcp(tc.name, a, uri);
  }
}

// 权威并行：并发运行 N 个 pcc 自有 agent 循环，每路真实调用 execute 干活，实时回流 lane 事件与状态
async function runParallel(tasks, ctx) {
  const depth = (ctx.depth || 0) + 1;
  const lanes = tasks.map((t, i) => ({ lane: i, label: t.label || ('Lane ' + (i + 1)), status: 'running', toolCalls: 0, text: '' }));
  ctx.onEvent({ type: 'lanes', lanes: lanes.map((l) => ({ lane: l.lane, label: l.label, status: l.status })) });
  const results = await Promise.all(tasks.map(async (t, i) => {
    const forward = (ev) => { if (ev.type === 'tool') lanes[i].toolCalls++; else if (ev.type === 'assistant') lanes[i].text = (lanes[i].text ? lanes[i].text + '\n' : '') + (ev.text || ''); ctx.onEvent({ lane: i, ...ev }); };
    try {
      await runAgent({
        uri: ctx.uri, userText: String(t.prompt), history: [],
        model: ctx.model, apiKey: ctx.apiKey, baseUrl: ctx.baseUrl, providerType: ctx.providerType, systemPrompt: ctx.systemPrompt,
        context: (t.containerNodes || []).map((id) => ({ id, type: 'frame' })),
        onEvent: forward, onCheckpoint: () => {}, signal: ctx.signal, depth,
        excludeTools: ['run_parallel'], // 子路不再嵌套扇出
      });
      lanes[i].status = 'done';
    } catch (e) {
      lanes[i].status = 'error'; lanes[i].error = String(e && e.message || e);
      ctx.onEvent({ lane: i, type: 'error', message: lanes[i].error });
    }
    ctx.onEvent({ type: 'lane_status', lane: i, status: lanes[i].status, toolCalls: lanes[i].toolCalls });
    return lanes[i];
  }));
  const summary = results.map((l) => `Lane${l.lane}「${l.label}」: ${l.status}（${l.toolCalls} 次工具调用${l.error ? '，' + l.error : ''}）`).join('\n');
  const allDone = results.every((l) => l.status === 'done');
  return { content: `并行 ${results.length} 路完成，全部成功=${allDone}：\n${summary}`, lanes: results };
}

// opts: { uri, history, userText, model, apiKey, baseUrl, providerType, context, parallelAgents, systemPrompt, goal, planMode, onEvent, onCheckpoint, signal, maxSteps }
export async function runAgent(opts) {
  const { uri, history = [], userText, model, apiKey, baseUrl, providerType = 'openai', context = [], parallelAgents = 1, systemPrompt = '', goal = '', planMode = false, onEvent = () => {}, onCheckpoint = () => {}, signal, maxSteps = 28, depth = 0, excludeTools = [] } = opts;
  const [skill, allTools] = await Promise.all([loadSkill(), getToolDefinitions()]);
  // 子循环（depth>=1）或显式排除时，移除 run_parallel 防无限递归
  let tools = (depth >= 1 || excludeTools.length) ? allTools.filter((t) => !excludeTools.includes(t.function.name) && !(depth >= 1 && t.function.name === 'run_parallel')) : allTools;
  // 计划模式：只读，禁用一切修改画布/文件/命令的工具，强制"先出计划、待确认"
  if (planMode) { const deny = new Set(['execute', 'spawn_agents', 'run_parallel', 'write_file', 'delete_file', 'run_shell', 'save', 'open_canvas', 'start_task']); tools = tools.filter((t) => !deny.has(t.function.name)); }
  const ctxList = (context || []).filter((c) => c && c.id);
  const ctxPre = ctxList.length
    ? `【用户指定组件/图层作为本次上下文，请先用 Get(id,{depth:2}) 读取其结构，再仅针对这些节点操作，不要改动无关内容】\n` +
      ctxList.map((c) => `- ${c.name || '(未命名)'}  id: ${c.id}` + (c.type && c.type !== 'frame' ? `  (${c.type})` : '')).join('\n') + `\n\n`
    : '';
  const par = Math.max(1, Math.min(6, parseInt(parallelAgents, 10) || 1));
  const parPre = (!planMode && par > 1)
    ? `【并行模式：本次请扇出 ${par} 个并行 agent。优先调用 run_parallel（tasks 数组，每项 label/prompt/containerNodes，各路独立 execute 干活、状态权威回流）；也可用 spawn_agents。给每路不同 containerNodes。】\n\n`
    : '';
  const goalPre = goal ? `【本会话目标】${goal}\n` : '';
  const planPre = planMode ? `【计划模式·只读】本轮只输出详细执行计划（目标拆解、步骤、涉及的容器/节点、每步做什么、并行如何拆分、验收标准），禁止调用任何修改画布/文件的工具（这些工具已被禁用）；输出计划后停下等用户确认，不要执行。\n\n` : '';
  const extraSys = systemPrompt ? '\n\n===== 用户自定义内置提示词（优先遵循）=====\n' + systemPrompt : '';
  const msgs = [
    { role: 'system', content: SYSTEM + extraSys + '\n\n===== pen.dev 技能文档 =====\n' + skill },
    ...history.filter((m) => m.role === 'user' || m.role === 'assistant').map((m) => ({ role: m.role, content: String(m.content || '') })),
    { role: 'user', content: planPre + goalPre + parPre + ctxPre + userText },
  ];

  const started = Date.now();
  const blocks = [];
  const usage = { input: 0, output: 0, cacheRead: 0, total: 0, rounds: 0, context: 0 };
  let finalText = '';

  onEvent({ type: 'meta', startedAt: started, model });

  for (let step = 0; step < maxSteps; step++) {
    if (signal?.aborted) { onEvent({ type: 'error', message: '已停止' }); break; }
    const t0 = Date.now();
    let resp;
    try { resp = await callModel(providerType, { baseUrl, apiKey, model, messages: msgs, tools, signal }); }
    catch (e) {
      if (e?.name === 'AbortError') { onEvent({ type: 'error', message: '已停止' }); break; }
      throw e;
    }
    const thinkMs = Date.now() - t0;
    usage.rounds++;
    usage.input += resp.usage.input; usage.output += resp.usage.output;
    usage.cacheRead += resp.usage.cacheRead; usage.total = usage.input + usage.output;
    usage.context = Math.max(usage.context, resp.usage.input);
    onEvent({ type: 'thinking', ms: thinkMs });
    onEvent({ type: 'usage', usage, elapsedMs: Date.now() - started });

    if (resp.text) {
      finalText += (finalText ? '\n' : '') + resp.text;
      blocks.push({ type: 'text', text: resp.text });
      onEvent({ type: 'assistant', text: resp.text });
    }
    if (!resp.toolCalls.length) break;

    const group = { type: 'tools', calls: [] };
    blocks.push(group);
    msgs.push({ role: 'assistant', content: resp.text || '', tool_calls: resp.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: JSON.stringify(tc.args) } })) });
    const imgs = [];
    for (const tc of resp.toolCalls) {
      if (signal?.aborted) break;
      const call = { name: tc.name, args: tc.args, preview: '', result: '', ok: true };
      group.calls.push(call);
      onEvent({ type: 'tool', name: tc.name, args: tc.args });
      let res;
      try { res = await runTool(tc, { uri, model, apiKey, baseUrl, providerType, systemPrompt, onEvent, signal, depth }); } catch (e) { res = { content: 'TOOL ERROR: ' + (e.message || e), error: true }; }
      call.result = String(res.content).slice(0, 8000);
      call.preview = call.result.slice(0, 300);
      call.ok = !res.error;
      if (res.imgs?.length) imgs.push(...res.imgs);
      onEvent({ type: 'tool_result', name: tc.name, preview: call.preview, detail: call.result, ok: call.ok, images: res.imgs || [] });
      msgs.push({ role: 'tool', tool_call_id: tc.id, content: String(res.content).slice(0, 4000) });
    }
    // 增量 checkpoint：每步落盘，中断/重启也不丢
    onCheckpoint({ role: 'assistant', model, ts: Date.now(), blocks, usage, elapsedMs: Date.now() - started, inprogress: true });
    if (imgs.length) msgs.push({ role: 'user', content: [{ type: 'text', text: '[画布实时截图，请据此自查并继续]' }, ...imgs.map((u) => ({ type: 'image_url', image_url: { url: u } }))] });
  }

  const message = { role: 'assistant', model, ts: Date.now(), blocks, usage, elapsedMs: Date.now() - started };
  onEvent({ type: 'done', message });
  return { text: finalText, message };
}
