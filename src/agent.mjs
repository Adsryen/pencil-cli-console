// 自有 agent 循环：直连 OpenAI 兼容 endpoint（用户的中转站）。
// 工具 = ① pen.dev MCP 全量工具（运行时从 tools/list 自动暴露，pen.dev 加了新工具会自动继承）
//        ② 本地自研工具（screenshot 便捷封装 + read_file/list_dir/find_files/write_file/delete_file）
// api key 仅在内存中随请求发给中转站，绝不落盘/打印。
import { callTool, textOf, imagesOf, listTools } from './mcp.mjs';
import { callModel } from './providers.mjs';
import fs from 'node:fs';
import path from 'node:path';

// 本地文件读写根目录白名单（env PEN_AGENT_FS_ROOTS，用 path.delimiter 分隔）。
// 未设置时不限制（本机 127.0.0.1 单用户工具）；生产建议设置以约束 write_file/delete_file。
const FS_ROOTS = (process.env.PEN_AGENT_FS_ROOTS || '').split(path.delimiter).map((s) => s.trim()).filter(Boolean);
function fsAllowed(p) {
  if (!FS_ROOTS.length) return true;
  const abs = path.resolve(p);
  return FS_ROOTS.some((r) => { const ra = path.resolve(r); return abs === ra || abs.startsWith(ra + path.sep); });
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
- 并行：需要多方案对比时用 spawn_agents 扇出多个内置 agent（不受套餐并发限制），各自给 containerNodes。
- 本地文件：用户给出本地路径或要求"照现有代码复现 UI"时，先用 list_dir / find_files / read_file 去看项目源码，不要说读不了；需要产出/修改文件时用 write_file，删除用 delete_file（仅限允许的根目录内，禁删目录）。
- 其它 pen.dev 能力（get_style 取风格、save 保存、open_canvas 打开文档、start_task 起任务、browser 浏览器）都可直接调用。`;

// ---------- ② 本地自研工具定义 ----------
const LOCAL_TOOLS = [
  { type: 'function', function: { name: 'screenshot', description: '渲染指定节点为图片，供你视觉自查（等价 execute 的 TakeScreenshot）。', parameters: { type: 'object', properties: { nodeIds: { type: 'array', items: { type: 'string' } } }, required: ['nodeIds'] } } },
  { type: 'function', function: { name: 'read_file', description: '读取本机文本文件内容（查看项目源码/样式/配置）。可能截断。', parameters: { type: 'object', properties: { path: { type: 'string', description: '文件绝对路径' }, maxBytes: { type: 'number', description: '最多读取字节数，默认 200000' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'list_dir', description: '列出本机某目录下的条目（文件/子目录）。', parameters: { type: 'object', properties: { path: { type: 'string', description: '目录绝对路径' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'find_files', description: '递归查找匹配扩展名的文件（如 tsx,css,js），自动跳过 node_modules/.git 等。', parameters: { type: 'object', properties: { dir: { type: 'string', description: '起始目录绝对路径' }, ext: { type: 'string', description: '逗号分隔扩展名；留空列全部' }, max: { type: 'number', description: '最多返回条数，默认 200' } }, required: ['dir'] } } },
  { type: 'function', function: { name: 'write_file', description: '写入/覆盖本机文本文件（UTF-8）。仅限允许的根目录内；append=true 追加。用于生成代码或修改文件。', parameters: { type: 'object', properties: { path: { type: 'string', description: '文件绝对路径' }, content: { type: 'string', description: '要写入的内容' }, append: { type: 'boolean', description: '是否追加，默认覆盖' } }, required: ['path', 'content'] } } },
  { type: 'function', function: { name: 'delete_file', description: '删除本机单个文件（仅限允许根目录内，禁止删除目录）。', parameters: { type: 'object', properties: { path: { type: 'string', description: '文件绝对路径' } }, required: ['path'] } } },
];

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
  // execute / spawn_agents 需要绑定当前会话文档 uri
  if (name === 'execute') { const o = await callTool('execute', { uri, input: a.input }); return { content: textOf(o), imgs: imagesOf(o) }; }
  if (name === 'spawn_agents') { const o = await callTool('spawn_agents', { uri, config: a.config }); return { content: textOf(o) }; }
  const o = await callTool(name, a);
  return { content: textOf(o), imgs: imagesOf(o) };
}

// 单个工具调用 -> 本地处理 或 MCP 转发（导出供测试）
export async function runTool(tc, uri) {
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
    default: return forwardMcp(tc.name, a, uri);
  }
}

// opts: { uri, history, userText, model, apiKey, baseUrl, providerType, context, onEvent, signal, maxSteps }
export async function runAgent(opts) {
  const { uri, history = [], userText, model, apiKey, baseUrl, providerType = 'openai', context = [], onEvent = () => {}, signal, maxSteps = 28 } = opts;
  const [skill, tools] = await Promise.all([loadSkill(), getToolDefinitions()]);
  const ctxList = (context || []).filter((c) => c && c.id);
  const ctxPre = ctxList.length
    ? `【用户指定组件/图层作为本次上下文，请先用 Get(id,{depth:2}) 读取其结构，再仅针对这些节点操作，不要改动无关内容】\n` +
      ctxList.map((c) => `- ${c.name || '(未命名)'}  id: ${c.id}` + (c.type && c.type !== 'frame' ? `  (${c.type})` : '')).join('\n') + `\n\n`
    : '';
  const msgs = [
    { role: 'system', content: SYSTEM + '\n\n===== pen.dev 技能文档 =====\n' + skill },
    ...history.filter((m) => m.role === 'user' || m.role === 'assistant').map((m) => ({ role: m.role, content: String(m.content || '') })),
    { role: 'user', content: ctxPre + userText },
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
      const call = { name: tc.name, args: tc.args, preview: '', ok: true };
      group.calls.push(call);
      onEvent({ type: 'tool', name: tc.name, args: tc.args });
      let res;
      try { res = await runTool(tc, uri); } catch (e) { res = { content: 'TOOL ERROR: ' + (e.message || e), error: true }; }
      call.preview = String(res.content).slice(0, 300);
      call.ok = !res.error;
      if (res.imgs?.length) imgs.push(...res.imgs);
      onEvent({ type: 'tool_result', name: tc.name, preview: call.preview, ok: call.ok, images: res.imgs || [] });
      msgs.push({ role: 'tool', tool_call_id: tc.id, content: String(res.content).slice(0, 4000) });
    }
    if (imgs.length) msgs.push({ role: 'user', content: [{ type: 'text', text: '[画布实时截图，请据此自查并继续]' }, ...imgs.map((u) => ({ type: 'image_url', image_url: { url: u } }))] });
  }

  const message = { role: 'assistant', model, ts: Date.now(), blocks, usage, elapsedMs: Date.now() - started };
  onEvent({ type: 'done', message });
  return { text: finalText, message };
}
