// run_shell 安全策略测试：证明 PowerShell/解释器/破坏性/网络/构建命令一律被拒，安全命令放行，shell 语法被拒
import { shellCheck, runTool } from '../src/agent.mjs';

let fail = 0;
const ok = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name} ${extra}`); if (!cond) fail++; };
const denied = (name, cmd, args) => { const r = shellCheck(cmd, args); ok(name + ' 被拒', !!r, r || '(误放行!)'); };
const allowed = (name, cmd, args) => { const r = shellCheck(cmd, args); ok(name + ' 放行', r === null, r || ''); };

// 放行
allowed('echo', 'echo', ['hello']);
allowed('ls', 'ls');
allowed('git status', 'git', ['status']);
allowed('git log', 'git', ['log', '--oneline']);
denied('node 是解释器后门', 'node', ['--version']); // node 被拉黑（可跑任意代码）

// 解释器/后门（必须拒）
denied('powershell', 'powershell', ['-Command', 'Remove-Item x']);
denied('pwsh', 'pwsh', ['-c', '1']);
denied('cmd', 'cmd', ['/c', 'dir']);
denied('node -e', 'node', ['-e', 'require("child_process")']);
denied('python -c', 'python', ['-c', 'import os']);
denied('npm run', 'npm', ['run', 'build']);
denied('npx', 'npx', ['some-pkg']);
denied('make', 'make');
denied('curl', 'curl', ['http://evil']);
denied('wget', 'wget', ['http://evil']);

// 破坏性/系统（必须拒）
denied('rm -rf', 'rm', ['-rf', '/']);
denied('del', 'del', ['C:\\x']);
denied('format', 'format', ['C:']);
denied('reg', 'reg', ['add', 'HKLM\\...']);
denied('taskkill', 'taskkill', ['/f']);

// shell 语法（argv 模式必须拒，杜绝注入/PowerShell 拼接）
denied('分号注入', 'echo', ['a; rm -rf /']);
denied('管道', 'ls', ['|', 'grep', 'x']);
denied('重定向', 'echo', ['x', '>', 'file']);
denied('命令替换', 'echo', ['$(whoami)']);
denied('反引号', 'echo', ['`id`']);

// git 危险子命令
denied('git push --force', 'git', ['push', '--force']);
denied('git reset --hard', 'git', ['reset', '--hard']);
denied('--no-verify', 'git', ['commit', '--no-verify']);

// 未知命令
denied('未知程序', 'notacommand', ['x']);

// 真实执行：白名单里"确实是独立 exe"的命令跑通（Windows 下 echo/dir 是 cmd 内建、shell:false 跑不了，用 git.exe）
const r = await runTool({ name: 'run_shell', args: { command: 'git', args: ['--version'] } });
ok('真实执行 git --version 成功', /\[exit 0\]/.test(r.content) && /git version/i.test(r.content), r.content.replace(/\n/g, ' ').slice(0, 80));

// 真实执行：被拒命令不实际运行
const r2 = await runTool({ name: 'run_shell', args: { command: 'powershell', args: ['-c', 'Write-Host hi'] } });
ok('run_shell 对 powershell 直接拒绝且不执行', r2.error === true && r2.content.startsWith('SHELL DENIED'), r2.content.replace(/\n/g, ' '));

console.log(fail ? `\n${fail} 项失败` : '\nALL SHELL-SECURITY TESTS PASSED');
process.exit(fail ? 1 : 0);
