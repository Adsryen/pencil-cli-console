// 自有 agent 循环：直连 OpenAI 兼容 endpoint（用户的中转站），工具 = pen.dev MCP
// 与原版逻辑保持一致；api key 仅在内存中随请求发给中转站，绝不落盘/打印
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

async function callModel({ baseUrl, apiKey, model, messages, tools }) {
  const url = joinUrl(baseUrl, '/chat/completions');
  const r = await fetch(url, {
    method: 'POST',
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
  return { text: m.content || '', toolCalls };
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

// opts: { uri, history:[{role,content}], userText, model, apiKey, baseUrl, onEvent, maxSteps }
// onEvent 事件流：{type:'step'|'assistant'|'tool'|'tool_result'|'done'}
export async function runAgent(opts) {
  const { uri, history = [], userText, model, apiKey, baseUrl, onEvent = () => {}, maxSteps = 28 } = opts;
  const skill = await loadSkill();
  const msgs = [
    { role: 'system', content: SYSTEM + '\n\n===== pen.dev 技能文档 =====\n' + skill },
    ...history.filter((m) => m.role === 'user' || m.role === 'assistant').map((m) => ({ role: m.role, content: String(m.content || '') })),
    { role: 'user', content: userText },
  ];

  let finalText = '';
  for (let step = 0; step < maxSteps; step++) {
    onEvent({ type: 'step', step });
    const resp = await callModel({ baseUrl, apiKey, model, messages: msgs, tools: TOOLS });
    if (resp.text) { onEvent({ type: 'assistant', text: resp.text }); finalText += (finalText ? '\n' : '') + resp.text; }
    if (!resp.toolCalls.length) { onEvent({ type: 'done' }); return { text: finalText }; }

    msgs.push({ role: 'assistant', content: resp.text || '', tool_calls: resp.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: JSON.stringify(tc.args) } })) });
    const imgs = [];
    for (const tc of resp.toolCalls) {
      onEvent({ type: 'tool', name: tc.name, args: tc.args });
      let res;
      try { res = await runTool(tc, uri); } catch (e) { res = { content: 'TOOL ERROR: ' + (e.message || e) }; }
      if (res.imgs?.length) imgs.push(...res.imgs);
      onEvent({ type: 'tool_result', name: tc.name, preview: String(res.content).slice(0, 300), images: res.imgs || [] });
      msgs.push({ role: 'tool', tool_call_id: tc.id, content: String(res.content).slice(0, 4000) });
    }
    // 把画布截图作为视觉反馈喂回模型（若模型支持 vision）
    if (imgs.length) msgs.push({ role: 'user', content: [{ type: 'text', text: '[画布实时截图，请据此自查并继续]' }, ...imgs.map((u) => ({ type: 'image_url', image_url: { url: u } }))] });
  }
  onEvent({ type: 'done', reason: 'maxSteps' });
  return { text: finalText };
}
