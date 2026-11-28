// 真测 agent 本地文件工具（读本项目自身，不依赖 pen.dev/中转站）
import { runTool } from '../src/agent.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

console.log(fail ? `\n${fail} 项失败` : '\nALL FILE-TOOL TESTS PASSED');
process.exit(fail ? 1 : 0);
