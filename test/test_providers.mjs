// 单测 providers.mjs：不联网，桩 fetch 验证请求转换与响应归一
import { callModel } from '../src/providers.mjs';

let lastReq = null;
globalThis.fetch = async (url, opts) => {
  lastReq = { url, body: JSON.parse(opts.body), headers: opts.headers };
  const respond = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj), json: async () => obj });
  if (url.includes('/chat/completions')) {
    return respond({ choices: [{ message: { content: 'hello', tool_calls: [{ id: 'c1', function: { name: 'execute', arguments: '{"input":"x=1"}' } }] } }], usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 5 } } });
  }
  if (url.includes('/messages')) {
    return respond({ content: [{ type: 'text', text: 'hi anth' }, { type: 'tool_use', id: 't1', name: 'execute', input: { input: 'y=2' } }], usage: { input_tokens: 80, output_tokens: 15, cache_read_input_tokens: 7 } });
  }
  throw new Error('unexpected url ' + url);
};

const msgs = [
  { role: 'system', content: 'SYS' },
  { role: 'user', content: 'do it' },
  { role: 'assistant', content: 'ok', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'execute', arguments: '{}' } }] },
  { role: 'tool', tool_call_id: 'c1', content: 'result' },
  { role: 'user', content: [{ type: 'text', text: 'img' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }] },
];
const tools = [{ type: 'function', function: { name: 'execute', description: 'd', parameters: { type: 'object', properties: {} } } }];

// --- openai ---
const o = await callModel('openai', { baseUrl: 'https://r/v1', apiKey: 'k', model: 'm', messages: msgs, tools });
console.log('OPENAI url=', lastReq.url);
console.log('OPENAI norm=', JSON.stringify(o));
console.assert(o.text === 'hello' && o.toolCalls[0].name === 'execute' && o.toolCalls[0].args.input === 'x=1', 'openai parse fail');
console.assert(o.usage.input === 100 && o.usage.output === 20 && o.usage.cacheRead === 5, 'openai usage fail');

// --- anthropic ---
const a = await callModel('anthropic', { baseUrl: 'https://r', apiKey: 'k', model: 'm', messages: msgs, tools });
console.log('\nANTHROPIC url=', lastReq.url);
console.log('ANTHROPIC system=', lastReq.body.system);
console.log('ANTHROPIC messages=', JSON.stringify(lastReq.body.messages));
console.log('ANTHROPIC tools[0] keys=', Object.keys(lastReq.body.tools[0]).join(','));
console.log('ANTHROPIC norm=', JSON.stringify(a));
console.assert(lastReq.body.system === 'SYS', 'anthropic system extract fail');
console.assert(lastReq.url === 'https://r/v1/messages', 'anthropic url fail');
const hasToolUse = lastReq.body.messages.some((m) => m.role === 'assistant' && m.content.some((b) => b.type === 'tool_use'));
const hasToolResult = lastReq.body.messages.some((m) => m.role === 'user' && m.content.some((b) => b.type === 'tool_result'));
const hasImage = lastReq.body.messages.some((m) => m.content.some((b) => b.type === 'image'));
console.assert(hasToolUse && hasToolResult && hasImage, 'anthropic request conversion fail');
// 交替检查：不能有连续同角色
let prev = null, alternating = true;
for (const m of lastReq.body.messages) { if (m.role === prev) alternating = false; prev = m.role; }
console.assert(alternating, 'anthropic messages not alternating');
console.assert(a.text === 'hi anth' && a.toolCalls[0].name === 'execute' && a.toolCalls[0].args.input === 'y=2', 'anthropic parse fail');
console.assert(a.usage.input === 80 && a.usage.cacheRead === 7, 'anthropic usage fail');
console.log('\nALL PROVIDER TESTS PASSED');
