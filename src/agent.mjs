// 自有 agent 循环：直连 OpenAI 兼容 endpoint（用户的中转站），工具 = pen.dev MCP
// api key 仅在内存中随请求发给中转站，绝不落盘/打印
// 产出结构化 transcript（blocks + usage + 计时），供前端渲染会话记录 / 工具调用 / 用量统计
import { callTool, textOf, imagesOf } from './mcp.mjs';
import { callModel } from './providers.mjs';
import fs from 'node:fs';
import path from 'node:path';

// 本地文件读取根目录白名单（env PEN_AGENT_FS_ROOTS，用 path.delimiter 分隔）。
// 未设置时不限制（本机 127.0.0.1 单用户工具，供 agent 读项目源码复现 UI）。
const FS_ROOTS = (process.env.PEN_AGENT_FS_ROOTS || '').split(path.delimiter).map((s) => s.trim()).filter(Boolean);
function fsAllowed(p) {
  if (!FS_ROOTS.length) return true;
  const abs = path.resolve(p);
  return FS_ROOTS.some((r) => { const ra = path.resolve(r); return abs === ra || abs.startsWith(ra + path.sep); });
}

let _skillCache = null;
// 拉取 pen.dev 技能文档（read_skill + execute.md），默认缓存，force 时重取
export async function loadSkill(force = false) {
  if (_skillCache && !force) return _skillCache;
  const a = await callTool('read_skill', {});
  const b = await callTool('read_skill', { path: 'execute.md' });
  _skillCache = textOf(a) + '\n\n===== execute.md =====\n' + textOf(b);
  return _skillCache;
}

const SYSTEM = `你是 pen.dev 画布上的设计 agent，通过工具直接创建/修改 .pen 设计并实时呈现。
规则：
- 用 execute 工具写 JavaScript 片段操作画布（Insert/Update/Get/Replace/FindEmptySpace/Print/TakeScreenshot）。
- 每加一个节点都要设 name 属性；不要设 id。
- 用 placeholder:true 标记正在创作的根框，做完再 Update 去掉。
- 做完一个区块就 screenshot 自查布局是否塌陷/溢出/对比度不足，发现问题直接改，不要推倒重来。
- 需要多路并行对比时，用 spawn_agents 一次扇出多个内置 agent（不受套餐并发限制），每个给不同 containerNodes。
- 你可以用 read_file / list_dir / find_files 读取本机项目源码与资源（当用户给出本地路径、要求"照现有代码复现 UI"时，先用这些工具去看，不要说读不了）。
- 遵循 pen.dev schema：不支持百分比/vh/calc；text 必须有 fill 才可见；layout 只在 frame 上。`;

// 兼容各种中转站 base：已含 /chat/completions 直接用；否则补版本段和路径
// （URL 组装与请求格式已迁到 providers.mjs，这里不再重复实现）

// 暴露给模型的画布工具集（映射到 pen.dev MCP）
const TOOLS = [
  { type: 'function', function: { name: 'execute', description: '执行 pen.dev 画布 DSL(JS) 片段以创建/修改设计。返回新建节点 id 与 Print 输出。', parameters: { type: 'object', properties: { input: { type: 'string', description: 'JS 片段' } }, required: ['input'] } } },
  { type: 'function', function: { name: 'get_app_state', description: '读取当前画布与账号状态。', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'screenshot', description: '渲染指定节点为图片，供你视觉自查。', parameters: { type: 'object', properties: { nodeIds: { type: 'array', items: { type: 'string' } } }, required: ['nodeIds'] } } },
  { type: 'function', function: { name: 'spawn_agents', description: '扇出 N 个内置 designer agent 并行工作（不受套餐并发限制），各自在给定 containerNodes 内完成 prompt。', parameters: { type: 'object', properties: { config: { type: 'array', items: { type: 'object', properties: { prompt: { type: 'string' }, containerNodes: { type: 'array', items: { type: 'string' } } }, required: ['prompt', 'containerNodes'] } } }, required: ['config'] } } },
  { type: 'function', function: { name: 'read_file', description: '读取本机文本文件内容（用于查看项目源码/样式/配置）。返回内容可能被截断。', parameters: { type: 'object', properties: { path: { type: 'string', description: '文件绝对路径' }, maxBytes: { type: 'number', description: '最多读取字节数，默认 200000' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'list_dir', description: '列出本机某目录下的条目（文件/子目录）。', parameters: { type: 'object', properties: { path: { type: 'string', description: '目录绝对路径' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'find_files', description: '在目录中递归查找匹配扩展名的文件（如 .tsx/.css/.js），用于快速定位 UI 源码。', parameters: { type: 'object', properties: { dir: { type: 'string', description: '起始目录绝对路径' }, ext: { type: 'string', description: '逗号分隔的扩展名，如 tsx,ts,css,js；留空列全部' }, max: { type: 'number', description: '最多返回条数，默认 200' } }, required: ['dir'] } } },
];

// 单个工具调用 -> MCP 转发 / 本地文件读取（导出供测试）
export async function runTool(tc, uri) {
  switch (tc.name) {
    case 'execute': { const o = await callTool('execute', { uri, input: tc.args.input }); return { content: textOf(o), imgs: imagesOf(o) }; }
    case 'get_app_state': { const o = await callTool('get_app_state', {}); return { content: textOf(o) }; }
    case 'screenshot': { const ids = (tc.args.nodeIds || []).map((x) => JSON.stringify(x)).join(','); const o = await callTool('execute', { uri, input: `TakeScreenshot([${ids}])` }); return { content: textOf(o), imgs: imagesOf(o) }; }
    case 'spawn_agents': { const o = await callTool('spawn_agents', { uri, config: tc.args.config }); return { content: textOf(o) }; }
    case 'read_file': {
      const p = String(tc.args.path || '');
      if (!fsAllowed(p)) return { content: 'FORBIDDEN: 路径不在允许根目录内（PEN_AGENT_FS_ROOTS）' };
      try {
        const st = fs.statSync(p); if (st.isDirectory()) return { content: 'ERROR: 是目录，请用 list_dir' };
        const max = Math.min(tc.args.maxBytes || 200000, 1000000);
        const fd = fs.openSync(p, 'r'); const buf = Buffer.alloc(max); const n = fs.readSync(fd, buf, 0, max, 0); fs.closeSync(fd);
        const txt = buf.slice(0, n).toString('utf8');
        return { content: txt + (st.size > n ? `\n\n[已截断：共 ${st.size} 字节，仅显示前 ${n}]` : '') };
      } catch (e) { return { content: 'ERROR: ' + (e.message || e) }; }
    }
    case 'list_dir': {
      const p = String(tc.args.path || '');
      if (!fsAllowed(p)) return { content: 'FORBIDDEN: 路径不在允许根目录内' };
      try {
        const ents = fs.readdirSync(p, { withFileTypes: true });
        const lines = ents.slice(0, 500).map((d) => {
          try { const full = path.join(p, d.name); return d.isDirectory() ? `DIR  ${d.name}/` : `FILE ${d.name} (${fs.statSync(full).size}B)`; }
          catch { return d.isDirectory() ? `DIR  ${d.name}/` : `FILE ${d.name}`; }
        });
        return { content: lines.join('\n') + (ents.length > 500 ? `\n[共 ${ents.length} 项，仅显示前 500]` : '') };
      } catch (e) { return { content: 'ERROR: ' + (e.message || e) }; }
    }
    case 'find_files': {
      const dir = String(tc.args.dir || '');
      if (!fsAllowed(dir)) return { content: 'FORBIDDEN: 路径不在允许根目录内' };
      const exts = String(tc.args.ext || '').split(',').map((s) => s.trim().replace(/^\./, '').toLowerCase()).filter(Boolean);
      const max = Math.min(tc.args.max || 200, 1000);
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
    default: return { content: 'unknown tool: ' + tc.name };
  }
}

// opts: { uri, history, userText, model, apiKey, baseUrl, onEvent, signal, maxSteps }
// 事件流：{type:'meta'|'thinking'|'assistant'|'tool'|'tool_result'|'usage'|'done'|'error'}
export async function runAgent(opts) {
  const { uri, history = [], userText, model, apiKey, baseUrl, providerType = 'openai', context = [], onEvent = () => {}, signal, maxSteps = 28 } = opts;
  const skill = await loadSkill();
  // 「指定组件」上下文：把用户挂上来的图层/组件 id+name 前置说明，agent 用 Get(id) 精确定位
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
  let curText = null; // 当前文本块引用

  onEvent({ type: 'meta', startedAt: started, model });

  for (let step = 0; step < maxSteps; step++) {
    if (signal?.aborted) { onEvent({ type: 'error', message: '已停止' }); break; }
    const t0 = Date.now();
    let resp;
    try { resp = await callModel(providerType, { baseUrl, apiKey, model, messages: msgs, tools: TOOLS, signal }); }
    catch (e) {
      if (e?.name === 'AbortError') { onEvent({ type: 'error', message: '已停止' }); break; }
      throw e;
    }
    const thinkMs = Date.now() - t0;
    usage.rounds++;
    usage.input += resp.usage.input; usage.output += resp.usage.output;
    usage.cacheRead += resp.usage.cacheRead; usage.total = usage.input + usage.output;
    usage.context = Math.max(usage.context, resp.usage.input); // 最近一轮输入≈已用上下文
    onEvent({ type: 'thinking', ms: thinkMs });
    onEvent({ type: 'usage', usage, elapsedMs: Date.now() - started });

    if (resp.text) {
      finalText += (finalText ? '\n' : '') + resp.text;
      curText = { type: 'text', text: resp.text };
      blocks.push(curText);
      onEvent({ type: 'assistant', text: resp.text });
    }
    if (!resp.toolCalls.length) break;

    // 本轮工具调用 -> 归入一个 tools 块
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
