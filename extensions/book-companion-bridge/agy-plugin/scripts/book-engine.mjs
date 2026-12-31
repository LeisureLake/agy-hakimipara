/**
 * 猫猫共读书房核心引擎（支持 .epub / .txt / .md）
 * - 不预读、不建索引、不调后台 LLM、零第三方依赖
 * - 每本书独立维护紧凑单行 JSON 状态文件（进度 + overall/recent/notes 摘要）
 * - 支持双端共享配置与阅读进度，QQ 群聊与非主人私聊硬拒绝
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEpubFile } from './epub-parser.mjs';

export const DATA_ROOT = path.join(os.homedir(), '.gemini', 'book-companion');
export const CONFIG_PATH = path.join(DATA_ROOT, 'config.json');
export const BOOKS_STATE_DIR = path.join(DATA_ROOT, 'books');
export const SESSION_PATH = path.join(DATA_ROOT, 'session.json');

const SUPPORTED_EXTS = new Set(['.epub', '.txt', '.md']);
const DEFAULT_CONFIG = Object.freeze({
  shelfDir: '',
  readChars: 4000,
  ownerOnlyInQq: true,
  ownerQq: '',
});

const OVERALL_LIMIT = 1200;
const RECENT_LIMIT = 600;
const NOTES_LIMIT = 800;
const MAX_CROSS_CHAPTERS = 5;
const FALLBACK_CHUNK_SIZE = 8000;

const CHAPTER_LINE_RE = /^(?:[第]\s*[零〇一二三四五六七八九十百千万两0-9]{1,8}\s*[章节回卷部集篇]|序章|序言|楔子|引子|前言|尾声|终章|后记|番外|Chapter\s+\d+|CHAPTER\s+\d+|Part\s+\d+|Prologue|Epilogue)(?:[\s：:·—\-.、].{0,60})?$/;

export function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''));
      return {
        ...DEFAULT_CONFIG,
        ...(raw && typeof raw === 'object' ? raw : {}),
      };
    }
  } catch {}
  return { ...DEFAULT_CONFIG };
}

export function saveConfig(patch = {}) {
  const next = { ...loadConfig(), ...(patch && typeof patch === 'object' ? patch : {}) };
  next.readChars = clampChars(next.readChars, DEFAULT_CONFIG.readChars);
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2) + '\n', 'utf8');
  return next;
}

export function clampChars(val, fallback = 4000) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(20000, Math.max(100, Math.round(n)));
}

/**
 * 权限校验：在 QQ 场景下仅允许主人私聊（拒绝所有群聊与非主人私聊）；桌面端不传 sessionKey 直接放行。
 */
export function checkAccess(sessionKey = '', cfg = loadConfig()) {
  const key = String(sessionKey || '').trim();
  if (!key) return { ok: true };
  if (/^(?:(?:qq|wechat):)?group:/i.test(key)) {
    return { ok: false, error: '书架仅支持在主人私聊或桌面端使用，群聊已关闭共读功能。' };
  }
  const privMatch = /^(?:qq:)?private:(\d+)$/i.exec(key);
  if (privMatch && cfg.ownerOnlyInQq !== false) {
    const ownerQq = String(cfg.ownerQq || '').trim();
    if (ownerQq && privMatch[1] !== ownerQq) {
      return { ok: false, error: '该书架仅对主人开放，当前账号不在白名单内。' };
    }
  }
  return { ok: true };
}

function normalizeName(s) {
  return String(s ?? '').toLowerCase().replace(/[\s《》「」【】()（）·\-_.]/g, '');
}

function displayName(fileName) {
  return path.basename(fileName, path.extname(fileName));
}

/**
 * 扫描书架目录第一层支持的电子书文件（.epub / .txt / .md）。
 */
export function scanShelf(cfg = loadConfig()) {
  const dir = String(cfg.shelfDir || '').trim();
  if (!dir) {
    return { ok: false, error: '尚未配置书架文件夹路径（shelfDir）。', files: [] };
  }
  if (!fs.existsSync(dir)) {
    return { ok: false, error: `书架目录不存在：${dir}`, files: [] };
  }
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const ext = path.extname(ent.name).toLowerCase();
    if (!SUPPORTED_EXTS.has(ext)) continue;
    const fullPath = path.join(dir, ent.name);
    let stat;
    try { stat = fs.statSync(fullPath); } catch { continue; }
    files.push({
      fileName: ent.name,
      title: displayName(ent.name),
      ext,
      fullPath,
      mtimeMs: Math.round(stat.mtimeMs),
      size: stat.size,
    });
  }
  files.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
  return { ok: true, dir, files };
}

function findBookFile(query, files) {
  const q = String(query || '').trim();
  if (!q) return { match: null, ambiguous: [] };
  const normQ = normalizeName(q);

  const exact = files.filter((f) => normalizeName(f.title) === normQ || normalizeName(f.fileName) === normQ);
  if (exact.length === 1) return { match: exact[0], ambiguous: [] };

  const partial = files.filter((f) => normalizeName(f.title).includes(normQ) || f.title.toLowerCase().includes(q.toLowerCase()));
  if (partial.length === 1) return { match: partial[0], ambiguous: [] };
  if (partial.length > 1) return { match: null, ambiguous: partial };

  return { match: null, ambiguous: [] };
}

function decodeTextBuffer(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buf.subarray(2));
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buf.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buf);
    } catch {
      return buf.toString('utf8');
    }
  }
}

function splitTextIntoChapters(rawText) {
  const text = String(rawText || '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const markers = [];
  let charOffset = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (trimmed && trimmed.length <= 64 && (CHAPTER_LINE_RE.test(trimmed) || /^#{1,3}\s+\S/.test(trimmed))) {
      markers.push({
        title: trimmed.replace(/^#{1,3}\s+/, '').trim(),
        lineIndex: i,
        charOffset,
      });
    }
    charOffset += lines[i].length + 1;
  }

  if (markers.length >= 2) {
    const chapters = [];
    if (markers[0].lineIndex > 0) {
      const pre = lines.slice(0, markers[0].lineIndex).join('\n').trim();
      if (pre.length >= 30) {
        chapters.push({ title: '前言 / 开头', text: pre });
      }
    }
    for (let i = 0; i < markers.length; i += 1) {
      const startLine = markers[i].lineIndex + 1;
      const endLine = i + 1 < markers.length ? markers[i + 1].lineIndex : lines.length;
      const body = lines.slice(startLine, endLine).join('\n').trim();
      if (!body && i + 1 < markers.length) continue;
      chapters.push({ title: markers[i].title, text: body });
    }
    if (chapters.length > 0) return chapters;
  }

  // 兜底：按 8000 字自然段边界切分
  const clean = text.trim();
  if (!clean) return [{ title: '第 1 节', text: '' }];
  const chapters = [];
  let pos = 0;
  let idx = 1;
  while (pos < clean.length) {
    let end = Math.min(clean.length, pos + FALLBACK_CHUNK_SIZE);
    if (end < clean.length) {
      const nl = clean.lastIndexOf('\n', end);
      if (nl > pos + FALLBACK_CHUNK_SIZE * 0.6) end = nl;
    }
    chapters.push({ title: `第 ${idx} 节`, text: clean.slice(pos, end).trim() });
    pos = end;
    idx += 1;
  }
  return chapters;
}

// 简单内存缓存避免同一本书短时间重复解包
const parsedCache = new Map();

export function loadParsedBook(fileMeta) {
  const cacheKey = `${fileMeta.fullPath}:${fileMeta.mtimeMs}:${fileMeta.size}`;
  if (parsedCache.has(cacheKey)) return parsedCache.get(cacheKey);

  let bookTitle = fileMeta.title;
  let chapters;
  if (fileMeta.ext === '.epub') {
    const epub = parseEpubFile(fileMeta.fullPath);
    bookTitle = fileMeta.title || epub.bookTitle;
    chapters = epub.chapters;
  } else {
    const buf = fs.readFileSync(fileMeta.fullPath);
    const rawText = decodeTextBuffer(buf);
    chapters = splitTextIntoChapters(rawText);
  }

  const totalChars = chapters.reduce((acc, c) => acc + c.text.length, 0);
  const parsed = { bookTitle, chapters, totalChars };
  if (parsedCache.size >= 8) {
    const firstKey = parsedCache.keys().next().value;
    if (firstKey !== undefined) parsedCache.delete(firstKey);
  }
  parsedCache.set(cacheKey, parsed);
  return parsed;
}

function bookStateId(fileMeta) {
  const safeTitle = fileMeta.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 48);
  const hash = crypto.createHash('sha1').update(fileMeta.fileName).digest('hex').slice(0, 8);
  return `${safeTitle}-${hash}`;
}

function bookStatePath(fileMeta) {
  return path.join(BOOKS_STATE_DIR, `${bookStateId(fileMeta)}.json`);
}

function nowText() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function loadBookState(fileMeta, parsed = null) {
  const p = bookStatePath(fileMeta);
  let state = null;
  try {
    if (fs.existsSync(p)) {
      state = JSON.parse(fs.readFileSync(p, 'utf8'));
    }
  } catch {}
  if (!state || typeof state !== 'object') {
    state = {
      v: 1,
      t: fileMeta.title,
      f: fileMeta.fileName,
      p: fileMeta.fullPath,
      n: parsed ? parsed.chapters.length : 0,
      tot: parsed ? parsed.totalChars : 0,
      ch: 0,
      off: 0,
      done: false,
      overall: '',
      recent: '',
      notes: '',
      mt: fileMeta.mtimeMs,
      sz: fileMeta.size,
      u: nowText(),
    };
  }
  return state;
}

function capTail(str, limit) {
  const s = String(str ?? '').trim();
  if (s.length <= limit) return s;
  return `…${s.slice(-(limit - 1))}`;
}

export function saveBookState(fileMeta, state) {
  fs.mkdirSync(BOOKS_STATE_DIR, { recursive: true });
  const compact = {
    ...state,
    v: 1,
    t: fileMeta.title,
    f: fileMeta.fileName,
    p: fileMeta.fullPath,
    overall: capTail(state.overall || '', OVERALL_LIMIT),
    recent: capTail(state.recent || '', RECENT_LIMIT),
    notes: capTail(state.notes || '', NOTES_LIMIT),
    mt: fileMeta.mtimeMs,
    sz: fileMeta.size,
    u: nowText(),
  };
  const target = bookStatePath(fileMeta);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(compact), 'utf8');
  fs.renameSync(tmp, target);
  return compact;
}

function loadActiveBookTitle(scopeKey = 'default') {
  try {
    if (fs.existsSync(SESSION_PATH)) {
      const obj = JSON.parse(fs.readFileSync(SESSION_PATH, 'utf8'));
      return String(obj?.[scopeKey] || obj?.default || '').trim();
    }
  } catch {}
  return '';
}

function saveActiveBookTitle(title, scopeKey = 'default') {
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  let obj = {};
  try {
    if (fs.existsSync(SESSION_PATH)) obj = JSON.parse(fs.readFileSync(SESSION_PATH, 'utf8')) || {};
  } catch {}
  obj[scopeKey] = title;
  obj.default = title;
  fs.writeFileSync(SESSION_PATH, JSON.stringify(obj, null, 2), 'utf8');
}

function resolveBookTarget(titleQuery, sessionKey, files) {
  if (titleQuery && String(titleQuery).trim()) {
    const found = findBookFile(titleQuery, files);
    if (found.match) return { ok: true, file: found.match };
    if (found.ambiguous.length > 1) {
      return { ok: false, error: `书名「${titleQuery}」匹配到多本书，请说全一点：${found.ambiguous.map((f) => `《${f.title}》`).join('、')}` };
    }
    return { ok: false, error: `书架里没找到《${titleQuery}》。当前书架有：${files.map((f) => `《${f.title}》`).join('、') || '（空）'}` };
  }
  const remembered = loadActiveBookTitle(sessionKey || 'default');
  if (remembered) {
    const found = findBookFile(remembered, files);
    if (found.match) return { ok: true, file: found.match };
  }
  if (files.length === 1) return { ok: true, file: files[0] };
  return { ok: false, error: `请指定书名。当前书架有：${files.map((f) => `《${f.title}》`).join('、') || '（空，请先往书架文件夹放入 epub/txt）'}` };
}

function formatProgressLabel(state) {
  if (!state || (state.ch === 0 && state.off === 0 && !state.done && !state.overall && !state.recent)) {
    return '未开始';
  }
  if (state.done) return `已读完（共 ${state.n || '?'} 章）`;
  const total = state.n ? `/${state.n}` : '';
  return `读到第 ${state.ch + 1}${total} 章${state.off > 0 ? `（第 ${state.off} 字处）` : ''}`;
}

function takeChunk(chapters, startCh, startOff, maxChars) {
  let ch = Math.max(0, Math.min(chapters.length - 1, startCh));
  let off = Math.max(0, startOff);
  let remaining = maxChars;
  let chaptersUsed = 0;
  const parts = [];
  let done = false;

  while (ch < chapters.length && remaining > 0 && chaptersUsed < MAX_CROSS_CHAPTERS) {
    const cur = chapters[ch];
    const body = cur.text || '';
    if (off >= body.length) {
      ch += 1;
      off = 0;
      continue;
    }
    const available = body.length - off;
    const take = Math.min(available, remaining);
    let end = off + take;
    // 尽量截在段落或句号边界，避免生硬截断半句话
    if (end < body.length) {
      const nl = body.lastIndexOf('\n', end);
      if (nl > off + take * 0.72) {
        end = nl + 1;
      } else {
        const punct = Math.max(body.lastIndexOf('。', end), body.lastIndexOf('！', end), body.lastIndexOf('？', end));
        if (punct > off + take * 0.72) end = punct + 1;
      }
    }
    const seg = body.slice(off, end).trim();
    if (seg) {
      const header = off === 0
        ? `【第 ${ch + 1} 章：${cur.title}】`
        : `【第 ${ch + 1} 章（续）：${cur.title}】`;
      parts.push(`${header}\n${seg}`);
    }
    remaining -= (end - off);
    off = end;
    chaptersUsed += 1;
    if (off >= body.length) {
      ch += 1;
      off = 0;
    }
  }

  if (ch >= chapters.length) {
    done = true;
    ch = Math.max(0, chapters.length - 1);
    off = chapters[ch]?.text?.length || 0;
  }

  return {
    text: parts.join('\n\n'),
    nextCh: ch,
    nextOff: off,
    done,
  };
}

function renderSummaryHeader(fileMeta, state) {
  const lines = [`📚 《${fileMeta.title}》（${fileMeta.ext.slice(1).toUpperCase()}）`];
  if (state.overall) lines.push(`【全书走向】${state.overall}`);
  if (state.recent) lines.push(`【最近前情】${state.recent}`);
  if (state.notes) lines.push(`【共读笔记】${state.notes}`);
  return lines.join('\n');
}

// ── 对外 4 个核心操作 ──────────────────────────────────────────────────────

export function listBooks({ sessionKey = '' } = {}) {
  const cfg = loadConfig();
  const access = checkAccess(sessionKey, cfg);
  if (!access.ok) return { ok: false, error: access.error };

  const scan = scanShelf(cfg);
  if (!scan.ok) return { ok: false, error: scan.error };

  const activeTitle = loadActiveBookTitle(sessionKey || 'default');
  const books = scan.files.map((f) => {
    const st = loadBookState(f);
    return {
      title: f.title,
      format: f.ext.slice(1),
      sizeKb: Math.round(f.size / 1024),
      progress: formatProgressLabel(st),
      done: Boolean(st.done),
      active: Boolean(activeTitle && normalizeName(activeTitle) === normalizeName(f.title)),
      updatedAt: st.u || '',
    };
  });

  return {
    ok: true,
    shelfDir: scan.dir,
    count: books.length,
    readChars: clampChars(cfg.readChars),
    books,
  };
}

export function readBook({ title = '', chars, sessionKey = '' } = {}) {
  const cfg = loadConfig();
  const access = checkAccess(sessionKey, cfg);
  if (!access.ok) return { ok: false, error: access.error };

  const scan = scanShelf(cfg);
  if (!scan.ok) return { ok: false, error: scan.error };

  const resolved = resolveBookTarget(title, sessionKey, scan.files);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  const fileMeta = resolved.file;

  const parsed = loadParsedBook(fileMeta);
  const state = loadBookState(fileMeta, parsed);
  const fileChanged = (state.mt && state.mt !== fileMeta.mtimeMs) || (state.sz && state.sz !== fileMeta.size);
  state.n = parsed.chapters.length;
  state.tot = parsed.totalChars;
  saveActiveBookTitle(fileMeta.title, sessionKey || 'default');

  if (state.done) {
    return {
      ok: true,
      title: fileMeta.title,
      done: true,
      progress: formatProgressLabel(state),
      text: [
        renderSummaryHeader(fileMeta, state),
        `【状态】本书已读完（共 ${parsed.chapters.length} 章）。直接基于全书走向与笔记聊总结即可；如需重读某章请调用 book_jump。`,
      ].join('\n\n'),
    };
  }

  const readLimit = clampChars(chars ?? cfg.readChars, clampChars(cfg.readChars));
  const chunk = takeChunk(parsed.chapters, state.ch, state.off, readLimit);
  state.ch = chunk.nextCh;
  state.off = chunk.nextOff;
  state.done = chunk.done;
  const saved = saveBookState(fileMeta, state);

  const footer = [
    `【当前进度】${formatProgressLabel(saved)}`,
    fileChanged ? '【提示】检测到本地电子书文件有变动，已保留原进度继续阅读。' : '',
    '【阅读规范】只依据上述原文与前情讨论，没读到的部分绝不剧透或脑补；不要整段粘贴原文；聊完告一段落后调用 book_remember 更新 overall/recent/notes。',
  ].filter(Boolean).join('\n');

  return {
    ok: true,
    title: fileMeta.title,
    done: saved.done,
    chapterIndex: saved.ch + 1,
    totalChapters: parsed.chapters.length,
    progress: formatProgressLabel(saved),
    text: `${renderSummaryHeader(fileMeta, saved)}\n\n--- 本次原文 ---\n${chunk.text}\n\n${footer}`,
  };
}

export function rememberBook({ title = '', overall, recent, notes, append, sessionKey = '' } = {}) {
  const cfg = loadConfig();
  const access = checkAccess(sessionKey, cfg);
  if (!access.ok) return { ok: false, error: access.error };

  const scan = scanShelf(cfg);
  if (!scan.ok) return { ok: false, error: scan.error };

  const resolved = resolveBookTarget(title, sessionKey, scan.files);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  const fileMeta = resolved.file;

  const state = loadBookState(fileMeta);
  saveActiveBookTitle(fileMeta.title, sessionKey || 'default');

  const hasWrite = overall !== undefined || recent !== undefined || notes !== undefined || (append !== undefined && String(append).trim() !== '');
  if (!hasWrite) {
    return {
      ok: true,
      title: fileMeta.title,
      progress: formatProgressLabel(state),
      overall: state.overall || '',
      recent: state.recent || '',
      notes: state.notes || '',
      text: renderSummaryHeader(fileMeta, state),
    };
  }

  if (overall !== undefined) state.overall = String(overall);
  if (recent !== undefined) state.recent = String(recent);
  if (notes !== undefined) state.notes = String(notes);
  if (append !== undefined && String(append).trim()) {
    const line = String(append).trim();
    state.notes = state.notes ? `${state.notes}\n- ${line}` : `- ${line}`;
  }

  const saved = saveBookState(fileMeta, state);
  return {
    ok: true,
    title: fileMeta.title,
    progress: formatProgressLabel(saved),
    overall: saved.overall,
    recent: saved.recent,
    notes: saved.notes,
    text: `已更新《${fileMeta.title}》共读摘要。\n${renderSummaryHeader(fileMeta, saved)}`,
  };
}

export function jumpBook({ title = '', chapter, offset = 0, chars, sessionKey = '' } = {}) {
  const cfg = loadConfig();
  const access = checkAccess(sessionKey, cfg);
  if (!access.ok) return { ok: false, error: access.error };

  const scan = scanShelf(cfg);
  if (!scan.ok) return { ok: false, error: scan.error };

  const resolved = resolveBookTarget(title, sessionKey, scan.files);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  const fileMeta = resolved.file;

  const parsed = loadParsedBook(fileMeta);
  const state = loadBookState(fileMeta, parsed);
  state.n = parsed.chapters.length;
  state.tot = parsed.totalChars;
  saveActiveBookTitle(fileMeta.title, sessionKey || 'default');

  let targetIdx = -1;
  if (typeof chapter === 'number' || /^\d+$/.test(String(chapter ?? '').trim())) {
    const n = parseInt(String(chapter).trim(), 10);
    if (n >= 1 && n <= parsed.chapters.length) targetIdx = n - 1;
  } else {
    const kw = String(chapter ?? '').trim().toLowerCase();
    if (kw) {
      targetIdx = parsed.chapters.findIndex((c) => c.title.toLowerCase().includes(kw));
    }
  }

  if (targetIdx < 0) {
    const sample = parsed.chapters.slice(0, 10).map((c, i) => `${i + 1}. ${c.title}`).join(' / ');
    return {
      ok: false,
      error: `未找到章节「${chapter}」（全书共 ${parsed.chapters.length} 章）。前几章目录：${sample}`,
    };
  }

  const safeOffset = Math.max(0, parseInt(String(offset || 0), 10) || 0);
  const readLimit = clampChars(chars ?? cfg.readChars, clampChars(cfg.readChars));
  const chunk = takeChunk(parsed.chapters, targetIdx, safeOffset, readLimit);

  state.ch = chunk.nextCh;
  state.off = chunk.nextOff;
  state.done = chunk.done;
  const saved = saveBookState(fileMeta, state);

  return {
    ok: true,
    title: fileMeta.title,
    jumpedTo: targetIdx + 1,
    chapterTitle: parsed.chapters[targetIdx].title,
    progress: formatProgressLabel(saved),
    text: `${renderSummaryHeader(fileMeta, saved)}\n\n--- 已跳转至第 ${targetIdx + 1} 章《${parsed.chapters[targetIdx].title}》 ---\n${chunk.text}\n\n【当前进度】${formatProgressLabel(saved)}`,
  };
}
