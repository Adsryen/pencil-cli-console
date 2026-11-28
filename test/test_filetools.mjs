// 真测 agent 本地文件工具（读本项目自身，不依赖 pen.dev/中转站）
import { runTool, getToolDefinitions } from '../src/agent.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let fail = 0;
const ok = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name} ${extra}`); if (!cond) fail++; };

const r1 = await runTool({ name: 'list_dir', args: { path: ROOT } });
ok('list_dir 含 src/', /DIR\s+src\//.test(r1.content));
ok('list_dir 含 package.json', /FILE package\.json/.test(r1.content));

const r2 = await runTool({ name: 'read_file', args: { path: path.join(ROOT, 'package.json') } });
ok('read_file 读到项目名', r2.content.includes('pencil-cli-console'), '(len=' + r2.content.length + ')');

const r3 = await runTool({ name: 'read_file', args: { path: path.join(ROOT, 'src', 'agent.mjs'), maxBytes: 100 } });
ok('read_file 截断标记', r3.content.includes('已截断'), '');

const r4 = await runTool({ name: 'find_files', args: { dir: ROOT, ext: 'mjs' } });
const mjs = r4.content.split('\n').filter((x) => x.trim().endsWith('.mjs'));
ok('find_files 找到多个 .mjs', mjs.length >= 5, '(count=' + mjs.length + ')');
ok('find_files 跳过 node_modules/.git', !r4.content.includes('node_modules') && !r4.content.includes('\\.git\\'));

const r5 = await runTool({ name: 'read_file', args: { path: path.join(ROOT, 'does-not-exist-xyz.txt') } });
ok('read_file 缺失返回 ERROR 不抛', r5.content.startsWith('ERROR:'));

const r6 = await runTool({ name: 'list_dir', args: { path: path.join(ROOT, 'package.json') } });
ok('list_dir 传文件返回目录错误提示', r6.content.includes('目录') || r6.content.includes('ERROR'));

// write_file / delete_file 往返（写到 .data 临时文件，gitignored，安全）
const tmp = path.join(ROOT, '.data', '_wtest.txt');
const w = await runTool({ name: 'write_file', args: { path: tmp, content: 'hello-write' } });
ok('write_file 成功', w.content.startsWith('OK'), w.content);
ok('write_file 落盘可读回', fs.existsSync(tmp) && fs.readFileSync(tmp, 'utf8') === 'hello-write');
const ap = await runTool({ name: 'write_file', args: { path: tmp, content: '-more', append: true } });
ok('write_file append', fs.readFileSync(tmp, 'utf8') === 'hello-write-more', ap.content);
const d = await runTool({ name: 'delete_file', args: { path: tmp } });
ok('delete_file 成功', d.content.startsWith('OK') && !fs.existsSync(tmp));
const dd = await runTool({ name: 'delete_file', args: { path: path.join(ROOT, '.data') } });
ok('delete_file 拒绝删目录', dd.content.includes('目录') || dd.content.includes('ERROR'));

// MCP 全量自动暴露 + 本地工具合并
try {
  const defs = await getToolDefinitions();
  const names = defs.map((t) => t.function.name);
  ok('自动暴露 MCP execute', names.includes('execute'));
  ok('自动暴露 MCP get_style/save/open_canvas/start_task/browser', ['get_style', 'save', 'open_canvas', 'start_task', 'browser'].every((n) => names.includes(n)), '(' + names.length + ' 个工具)');
  ok('本地 write_file/delete_file 在列', names.includes('write_file') && names.includes('delete_file'));
  ok('无重名工具', new Set(names).size === names.length);
} catch (e) { ok('getToolDefinitions 需要 pen.dev 运行', false, e.message); }

console.log(fail ? `\n${fail} 项失败` : '\nALL FILE-TOOL TESTS PASSED');
process.exit(fail ? 1 : 0);
