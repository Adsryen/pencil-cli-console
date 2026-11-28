// 模型供应商适配层：agent 循环内部统一用 OpenAI 风格的消息/工具，
// 各 provider 适配器负责 请求转换 -> 原生 API -> 归一化回 {text, toolCalls, usage}。
// 新增供应商只需在 PROVIDERS 注册一个 build 函数即可。

function normUsage(u) {
  const input = u.input ?? 0, output = u.output ?? 0, cacheRead = u.cacheRead ?? 0;
  return { input, output, cacheRead, total: input + output };
}

// ---------- OpenAI / 兼容中转（chat/completions）----------
function openaiUrl(base) {
  let b = (base || '').replace(/\/+$/, '');
  if (/\/chat\/completions$/.test(b)) return b;
  if (!/\/v\d/.test(b)) b += '/v1';
  return b + '/chat/completions';
}
async function callOpenAI({ baseUrl, apiKey, model, messages, tools, signal, maxTokens }) {
  const r = await fetch(openaiUrl(baseUrl), {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
    body: JSON.stringify({ model, messages, tools, tool_choice: 'auto', temperature: 0.3, max_tokens: maxTokens || 8000, stream: false }),
  });
  if (!r.ok) throw new Error('模型 HTTP ' + r.status + ' ' + (await r.text()).slice(0, 400));
  const j = await r.json();
  const m = j.choices?.[0]?.message || {};
  const toolCalls = (m.tool_calls || []).map((tc) => {
    let args = {}; try { args = JSON.parse(tc.function.arguments || '{}'); } catch {}
    return { id: tc.id, name: tc.function.name, args };
  });
  const u = j.usage || {};
  return {
    text: m.content || '', toolCalls,
    usage: normUsage({ input: u.prompt_tokens ?? u.input_tokens ?? 0, output: u.completion_tokens ?? u.output_tokens ?? 0, cacheRead: u.prompt_tokens_details?.cached_tokens ?? 0 }),
  };
}

// ---------- Anthropic Messages ----------
function anthropicUrl(base) {
  let b = (base || '').replace(/\/+$/, '');
  if (/\/messages$/.test(b)) return b;
  if (!/\/v\d/.test(b)) b += '/v1';
  return b + '/messages';
}
function dataUrlToAnthropicImage(url) {
  const m = /^data:([^;]+);base64,(.+)$/.exec(url || '');
  if (!m) return null;
  return { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } };
}
// OpenAI 风格 messages -> Anthropic {system, messages}
function toAnthropic(messages) {
  let system = '';
  const out = [];
  const push = (role, blocks) => {
    blocks = blocks.filter(Boolean);
    if (!blocks.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks); // 合并连续同角色（Anthropic 要求交替）
    else out.push({ role, content: blocks });
  };
  for (const msg of messages) {
    if (msg.role === 'system') { system += (system ? '\n' : '') + String(msg.content || ''); continue; }
    if (msg.role === 'user') {
      if (Array.isArray(msg.content)) push('user', msg.content.map((p) => p.type === 'image_url' ? dataUrlToAnthropicImage(p.image_url?.url) : (p.text ? { type: 'text', text: p.text } : null)));
      else push('user', [{ type: 'text', text: String(msg.content || '') }]);
    } else if (msg.role === 'assistant') {
      const blocks = [];
      if (msg.content) blocks.push({ type: 'text', text: String(msg.content) });
      for (const tc of (msg.tool_calls || [])) blocks.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input: safeParse(tc.function.arguments) });
      push('assistant', blocks);
    } else if (msg.role === 'tool') {
      push('user', [{ type: 'tool_result', tool_use_id: msg.tool_call_id, content: String(msg.content || '') }]);
    }
  }
  return { system, messages: out };
}
function safeParse(s) { try { return JSON.parse(s || '{}'); } catch { return {}; } }
async function callAnthropic({ baseUrl, apiKey, model, messages, tools, signal, maxTokens }) {
  const { system, messages: amsg } = toAnthropic(messages);
  const atools = (tools || []).map((t) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters }));
  const r = await fetch(anthropicUrl(baseUrl), {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, system: system || undefined, messages: amsg, tools: atools.length ? atools : undefined, tool_choice: { type: 'auto' }, max_tokens: maxTokens || 8000 }),
  });
  if (!r.ok) throw new Error('模型 HTTP ' + r.status + ' ' + (await r.text()).slice(0, 400));
  const j = await r.json();
  const blocks = j.content || [];
  const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const toolCalls = blocks.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, args: b.input || {} }));
  const u = j.usage || {};
  return { text, toolCalls, usage: normUsage({ input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0 }) };
}

export const PROVIDERS = {
  openai: { label: 'OpenAI 兼容 / 中转站', call: callOpenAI },
  anthropic: { label: 'Anthropic Messages', call: callAnthropic },
};
export function providerList() {
  return Object.entries(PROVIDERS).map(([type, p]) => ({ type, label: p.label }));
}
export async function callModel(type, opts) {
  const p = PROVIDERS[type] || PROVIDERS.openai;
  return p.call(opts);
}

// 拉取供应商的模型列表（GET {base}/models）。OpenAI 用 Bearer，Anthropic 用 x-api-key。
function modelsUrl(provider, base) {
  let b = (base || '').replace(/\/+$/, '');
  if (/\/models$/.test(b)) return b;
  if (!/\/v\d/.test(b)) b += '/v1';
  return b + '/models';
}
export async function fetchModels(provider, base, key) {
  const url = modelsUrl(provider, base);
  const headers = provider === 'anthropic'
    ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
    : { 'Authorization': 'Bearer ' + key };
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error('获取模型列表失败 HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200));
  const j = await r.json();
  const arr = j.data || j.models || [];
  return arr.map((m) => (typeof m === 'string' ? m : (m.id || m.name))).filter(Boolean).sort((a, b) => a.localeCompare(b));
}
