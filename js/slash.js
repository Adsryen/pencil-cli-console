/* slash.js — 输入框斜杠命令：/plan /goal /model /parallel /clear /help + 菜单 + 徽章 */
const SLASH_COMMANDS = [
  { cmd: '/plan', args: false, desc: '切换计划模式（只读，先出计划待你确认）' },
  { cmd: '/goal', args: true, desc: '设置本会话目标：/goal <文字>' },
  { cmd: '/model', args: true, desc: '切换本会话模型：/model <模型名>' },
  { cmd: '/parallel', args: true, desc: '设置并行数：/parallel <1-6>' },
  { cmd: '/clear', args: false, desc: '清空当前对话（新建会话）' },
  { cmd: '/help', args: false, desc: '显示可用命令' },
];
let _slashIdx = 0, _slashOpen = false, _slashItems = [];

function slashActiveToken() {
  const v = $('#input').value;
  if (!v.startsWith('/')) return null;
  const sp = v.indexOf(' ');
  return sp < 0 ? v : v.slice(0, sp);
}
function closeSlash() { _slashOpen = false; const m = $('#slashMenu'); if (m) m.style.display = 'none'; }
function renderSlash() {
  const m = $('#slashMenu'); if (!m) return;
  const tok = slashActiveToken();
  if (!tok) { closeSlash(); return; }
  _slashItems = SLASH_COMMANDS.filter(c => c.cmd.startsWith(tok));
  if (!_slashItems.length) { closeSlash(); return; }
  if (_slashIdx >= _slashItems.length) _slashIdx = 0;
  m.style.display = 'block';
  m.innerHTML = _slashItems.map((c, i) => `<div class="sitem${i === _slashIdx ? ' on' : ''}" data-i="${i}"><b>${c.cmd}</b><span>${esc(c.desc)}</span></div>`).join('');
  m.querySelectorAll('.sitem').forEach(el => el.onclick = () => acceptSlash(+el.dataset.i));
  _slashOpen = true;
}
function acceptSlash(i) {
  const c = _slashItems[i]; if (!c) return;
  $('#input').value = c.args ? c.cmd + ' ' : c.cmd;
  closeSlash(); $('#input').focus();
}

// 系统提示气泡（命令反馈）
function note(text) {
  const th = $('#thread'); if (!th) return;
  if (th.querySelector('.empty')) th.innerHTML = '';
  const d = document.createElement('div'); d.className = 'noteMsg'; d.textContent = text; th.appendChild(d); th.scrollTop = th.scrollHeight;
}
async function persistSession(fields) {
  if (!CURRENT) return;
  try { await api('/api/sessions/' + CURRENT, fields, 'PATCH'); } catch (e) { log('保存会话设置失败: ' + e.message); }
}
function updateModeBadges() {
  const p = $('#planBadge'), g = $('#goalBadge');
  if (p) p.style.display = PLANMODE ? '' : 'none';
  if (g) { g.style.display = GOAL ? '' : 'none'; if (GOAL) { g.textContent = '🎯 ' + (GOAL.length > 18 ? GOAL.slice(0, 18) + '…' : GOAL); g.title = GOAL; } }
}

// 解析并执行以 / 开头的命令；返回 true 表示已处理（不作为普通消息发送）
async function runSlashCommand(cmd, rest) {
  if (cmd === '/plan') { PLANMODE = !PLANMODE; await persistSession({ planMode: PLANMODE }); note(PLANMODE ? '🧭 计划模式：开 —— agent 只读、先给计划，等你确认后再执行' : '🧭 计划模式：关'); updateModeBadges(); return true; }
  if (cmd === '/goal') { GOAL = (rest || '').trim(); await persistSession({ goal: GOAL }); note(GOAL ? '🎯 目标已设置：' + GOAL : '🎯 目标已清除'); updateModeBadges(); return true; }
  if (cmd === '/model') { const m = (rest || '').trim(); if (!m) { note('用法：/model <模型名>'); return true; } await persistSession({ model: m }); const ms = $('#modelSel'); if (ms) { if (![...ms.options].some(o => o.value === m)) ms.insertAdjacentHTML('beforeend', `<option value="${esc(m)}">${esc(m)}</option>`); ms.value = m; } note('🔧 本会话模型 → ' + m); return true; }
  if (cmd === '/parallel') { const n = parseInt(rest, 10); if (!(n >= 1 && n <= 6)) { note('用法：/parallel <1-6>'); return true; } $('#parN').value = n; await persistSession({ parallelAgents: n }); note('⚙ 并行数 → ' + n); return true; }
  if (cmd === '/clear') { newSession(); return true; }
  if (cmd === '/help') { note('可用命令：\n' + SLASH_COMMANDS.map(c => c.cmd + ' — ' + c.desc).join('\n')); return true; }
  return false;
}
