// 自有 agent 循环：直连 OpenAI 兼容 endpoint（用户的中转站），工具 = pen.dev MCP
// api key 仅在内存中随请求发给中转站，绝不落盘/打印
// 产出结构化 transcript（blocks + usage + 计时），供前端渲染会话记录 / 工具调用 / 用量统计
import { callTool, textOf, imagesOf } from './mcp.mjs';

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
- 遵循 pen.dev schema：不支持百分比/vh/calc；text 必须有 fill 才可见；layout 只在 frame 上。`;

// 兼容各种中转站 base：已含 /chat/completions 直接用；否则补版本段和路径
function joinUrl(base, tail) {
  let b = (base || '').replace(/\/+$/, '');
  if (/\/chat\/completions$/.test(b)) return b;
  if (!/\/v\d+$/.test(b) && !/\/v\d+\//.test(b) && !b.endsWith('/openai')) {
    if (!/\/v\d/.test(b)) b += '/v1';
  }
  return b + tail;
}

async function callModel({ baseUrl, apiKey, model, messages, tools, signal }) {
  const url = joinUrl(baseUrl, '/chat/completions');
  const r = await fetch(url, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
    body: JSON.stringify({ model, messages, tools, tool_choice: 'auto', temperature: 0.3, stream: false }),
  });
  if (!r.ok) throw new Error('模型 HTTP ' + r.status + ' ' + (await r.text()).slice(0, 400));
  const j = await r.json();
  const m = j.choices?.[0]?.message || {};
  const toolCalls = (m.tool_calls || []).map((tc) => {
    let args = {}; try { args = JSON.parse(tc.function.arguments || '{}'); } catch {}
    return { id: tc.id, name: tc.function.name, args };
  });
  // 中转站返回的 token 用量（字段名各家略有差异，做兼容）
  const u = j.usage || {};
  const usage = {
    input: u.prompt_tokens ?? u.input_tokens ?? 0,
    output: u.completion_tokens ?? u.output_tokens ?? 0,
    cacheRead: u.prompt_tokens_details?.cached_tokens ?? u.cache_read_input_tokens ?? 0,
  };
  usage.total = usage.input + usage.output;
  return { text: m.content || '', toolCalls, usage };
}

// 暴露给模型的画布工具集（映射到 pen.dev MCP）
const TOOLS = [
  { type: 'function', function: { name: 'execute', description: '执行 pen.dev 画布 DSL(JS) 片段以创建/修改设计。返回新建节点 id 与 Print 输出。', parameters: { type: 'object', properties: { input: { type: 'string', description: 'JS 片段' } }, required: ['input'] } } },
  { type: 'function', function: { name: 'get_app_state', description: '读取当前画布与账号状态。', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'screenshot', description: '渲染指定节点为图片，供你视觉自查。', parameters: { type: 'object', properties: { nodeIds: { type: 'array', items: { type: 'string' } } }, required: ['nodeIds'] } } },
  { type: 'function', function: { name: 'spawn_agents', description: '扇出 N 个内置 designer agent 并行工作（不受套餐并发限制），各自在给定 containerNodes 内完成 prompt。', parameters: { type: 'object', properties: { config: { type: 'array', items: { type: 'object', properties: { prompt: { type: 'string' }, containerNodes: { type: 'array', items: { type: 'string' } } }, required: ['prompt', 'containerNodes'] } } }, required: ['config'] } } },
];

// 单个工具调用 -> MCP 转发
async function runTool(tc, uri) {
  switch (tc.name) {
    case 'execute': { const o = await callTool('execute', { uri, input: tc.args.input }); return { content: textOf(o), imgs: imagesOf(o) }; }
    case 'get_app_state': { const o = await callTool('get_app_state', {}); return { content: textOf(o) }; }
    case 'screenshot': { const ids = (tc.args.nodeIds || []).map((x) => JSON.stringify(x)).join(','); const o = await callTool('execute', { uri, input: `TakeScreenshot([${ids}])` }); return { content: textOf(o), imgs: imagesOf(o) }; }
    case 'spawn_agents': { const o = await callTool('spawn_agents', { uri, config: tc.args.config }); return { content: textOf(o) }; }
    default: return { content: 'unknown tool: ' + tc.name };
  }
}

// opts: { uri, history, userText, model, apiKey, baseUrl, onEvent, signal, maxSteps }
// 事件流：{type:'meta'|'thinking'|'assistant'|'tool'|'tool_result'|'usage'|'done'|'error'}
export async function runAgent(opts) {
  const { uri, history = [], userText, model, apiKey, baseUrl, onEvent = () => {}, signal, maxSteps = 28 } = opts;
  const skill = await loadSkill();
  const msgs = [
    { role: 'system', content: SYSTEM + '\n\n===== pen.dev 技能文档 =====\n' + skill },
    ...history.filter((m) => m.role === 'user' || m.role === 'assistant').map((m) => ({ role: m.role, content: String(m.content || '') })),
    { role: 'user', content: userText },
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
    try { resp = await callModel({ baseUrl, apiKey, model, messages: msgs, tools: TOOLS, signal }); }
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
