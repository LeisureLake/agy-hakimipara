import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hash } from './core.mjs';

const stateDir = path.join(os.homedir(), '.gemini', 'agy-hakimipara', 'state', 'game-watch');
try {
  fs.mkdirSync(stateDir, { recursive: true });
} catch {}

export const file = path.join(stateDir, 'watch.sqlite');
export const groups = [];
export const scope = [];

export function resolveGroups(db, targetGroupsRaw = '') {
  const out = [];
  const seen = new Set();
  const entries = String(targetGroupsRaw || '')
    .split(/[,，;；\n\r]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const entry of entries) {
    const m = /^(\d{5,14})(?:\s*[:：·|-]\s*(.+))?$/.exec(entry);
    if (!m) continue;
    const gid = m[1];
    const h = hash(gid);
    if (seen.has(h)) continue;
    seen.add(h);
    const idx = out.length + 1;
    const note = (m[2] || '尾号' + gid.slice(-4)).trim().slice(0, 24);
    out.push({ key: 'g' + idx, hash: h, label: `群${idx} · ${note}`, defaultOn: true });
    if (out.length >= 9) break;
  }
  const autoList = db ? db.get('autoGroups', []) : [];
  for (const g of autoList) {
    if (!g?.hash || seen.has(g.hash)) continue;
    seen.add(g.hash);
    const idx = out.length + 1;
    out.push({
      key: 'g' + idx,
      hash: g.hash,
      label: `群${idx} · ${g.note || '自动识别群'}`,
      defaultOn: Boolean(g.defaultOn ?? idx === 1),
    });
    if (out.length >= 9) break;
  }
  return out;
}

export function registerSeenGroup(db, groupId) {
  const gid = String(groupId || '').trim();
  if (!/^\d{5,14}$/.test(gid)) return;
  const h = hash(gid);
  const cur = db.get('autoGroups', []);
  if (cur.some((x) => x.hash === h)) return;
  const note = '尾号' + gid.slice(-4);
  const next = [...cur, { hash: h, note, defaultOn: cur.length === 0 }].slice(0, 9);
  db.put('autoGroups', next);
}
