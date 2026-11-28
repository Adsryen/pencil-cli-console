// 会话持久化：文件存储于 .data/sessions/<id>.json（已 gitignore，仅本机）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const DIR = path.join(process.env.PEN_DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.data'), 'sessions');
fs.mkdirSync(DIR, { recursive: true });

const file = (id) => path.join(DIR, id + '.json');

export function listSessions() {
  let files = [];
  try { files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const f of files) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
      out.push({ id: s.id, title: s.title, createdAt: s.createdAt, updatedAt: s.updatedAt, model: s.model, uri: s.uri, parallelAgents: s.parallelAgents || 1, messageCount: (s.messages || []).length });
    } catch { /* 跳过损坏文件 */ }
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt);
  return out;
}

export function getSession(id) {
  try { return JSON.parse(fs.readFileSync(file(id), 'utf8')); } catch { return null; }
}

export function createSession({ title = '新会话', model = '', uri = '', parallelAgents = 1, goal = '', planMode = false } = {}) {
  const now = Date.now();
  const s = { id: crypto.randomUUID(), title, createdAt: now, updatedAt: now, model, uri, parallelAgents: Math.max(1, Math.min(6, parseInt(parallelAgents, 10) || 1)), goal: String(goal || ''), planMode: !!planMode, messages: [] };
  saveSession(s);
  return s;
}

export function saveSession(s) {
  s.updatedAt = Date.now();
  fs.writeFileSync(file(s.id), JSON.stringify(s));
  return s;
}

export function deleteSession(id) {
  try { fs.rmSync(file(id)); return true; } catch { return false; }
}

// 从存储的消息里取出纯文本对话（喂回模型的历史，省去工具细节）
export function textHistory(s) {
  const out = [];
  for (const m of s.messages || []) {
    if (m.role === 'user') out.push({ role: 'user', content: String(m.content || '') });
    else if (m.role === 'assistant') {
      const text = (m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      if (text) out.push({ role: 'assistant', content: text });
    }
  }
  return out;
}
