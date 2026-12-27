import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT_DIR = path.dirname(fileURLToPath(import.meta.url));
const BUNDLED_AGY_PLUGIN_DIR = path.join(EXT_DIR, 'agy-plugin');

function resolveRealHomeDir() {
  let cur = EXT_DIR;
  for (let i = 0; i < 8; i += 1) {
    if (path.basename(cur) === '.gemini') {
      return path.dirname(cur);
    }
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  const candidates = [process.env.USERPROFILE, os.homedir(), process.env.HOME].filter(Boolean);
  for (const dir of candidates) {
    if (!dir.includes('plugin-sandbox-home')) return dir;
  }
  return os.homedir();
}

const REAL_HOME = resolveRealHomeDir();
const TARGET_AGY_PLUGIN_DIR = path.join(REAL_HOME, '.gemini', 'config', 'plugins', 'book-companion');

const SHARED_DATA_ROOT = path.join(REAL_HOME, '.gemini', 'book-companion');
const SHARED_CONFIG_PATH = path.join(SHARED_DATA_ROOT, 'config.json');
const SHARED_BOOKS_DIR = path.join(SHARED_DATA_ROOT, 'books');
const SUPPORTED_EXTS = new Set(['.epub', '.txt', '.md']);

function readSharedConfig() {
  try {
    if (fs.existsSync(SHARED_CONFIG_PATH)) {
      return JSON.parse(fs.readFileSync(SHARED_CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''));
    }
  } catch {}
  return {
    shelfDir: '',
    readChars: 4000,
    ownerOnlyInQq: true,
    ownerQq: '',
  };
}

function writeSharedConfig(cfg = {}) {
  const cur = readSharedConfig();
  const next = {
    ...cur,
    ...(cfg.shelfDir !== undefined ? { shelfDir: String(cfg.shelfDir || '').trim() } : {}),
    ...(Number.isFinite(Number(cfg.readChars)) ? { readChars: Math.min(20000, Math.max(100, Math.round(Number(cfg.readChars)))) } : {}),
    ...(typeof cfg.ownerOnlyInQq === 'boolean' ? { ownerOnlyInQq: cfg.ownerOnlyInQq } : {}),
    ...(cfg.ownerQq !== undefined ? { ownerQq: String(cfg.ownerQq || '').trim() } : {}),
  };
  fs.mkdirSync(SHARED_DATA_ROOT, { recursive: true });
  fs.writeFileSync(SHARED_CONFIG_PATH, JSON.stringify(next, null, 2) + '\n', 'utf8');
  return next;
}

function copyDirRecursive(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  let count = 0;
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, ent.name);
    const dstPath = path.join(dstDir, ent.name);
    if (ent.isDirectory()) {
      count += copyDirRecursive(srcPath, dstPath);
    } else if (ent.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
      count += 1;
    }
  }
  return count;
}

function scanShelfSummary(shelfDir) {
  const dir = String(shelfDir || '').trim();
  if (!dir || !fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const out = [];
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const ext = path.extname(ent.name).toLowerCase();
    if (!SUPPORTED_EXTS.has(ext)) continue;
    const title = path.basename(ent.name, ext);
    const safeTitle = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 48);
    const hash = crypto.createHash('sha1').update(ent.name).digest('hex').slice(0, 8);
    const stateFile = path.join(SHARED_BOOKS_DIR, `${safeTitle}-${hash}.json`);
    let progress = '未开始';
    try {
      if (fs.existsSync(stateFile)) {
        const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        if (st.done) progress = `已读完(${st.n || '?'}章)`;
        else if (st.ch > 0 || st.off > 0 || st.overall || st.recent) {
          progress = `第${st.ch + 1}/${st.n || '?'}章`;
        }
      }
    } catch {}
    out.push({ title, format: ext.slice(1).toUpperCase(), progress });
  }
  out.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
  return out;
}

export default {
  settings: [
    {
      key: 'enabled',
      label: '启用主人私聊共读书房感知',
      type: 'boolean',
      default: true,
      description: '仅在主人私聊唤醒时动态告知猫猫书架有哪些书及进度；群聊完全静默不泄露书架。',
    },
    {
      key: 'shelfDir',
      label: '猫猫书架文件夹路径',
      type: 'text',
      default: '',
      placeholder: '例如 D:\\books\\猫猫书架',
      description: '放入 .epub / .txt / .md 电子书的目录（仅扫描第一层），与 Antigravity 桌面端共享。',
    },
    {
      key: 'readChars',
      label: '单次阅读字数',
      type: 'number',
      default: 4000,
      min: 500,
      max: 20000,
      step: 500,
      description: '每次调用 book_read 推进的字数（默认 4000，短章自动跨章凑满、长章章内分段）。',
    },
    {
      key: 'ownerOnlyInQq',
      label: 'QQ 仅主人私聊可用',
      type: 'boolean',
      default: true,
      description: '开启后仅主人私聊允许访问书架；群聊始终禁用。',
    },
    {
      key: 'ownerQq',
      label: '可选：锁定主人 QQ 号',
      type: 'text',
      default: '',
      placeholder: '留空则由控制台自动识别主人私聊',
      description: '填写后在 MCP 工具侧进一步锁定仅该 QQ 号可读；留空按默认主人识别。',
    },
  ],

  onConfigChange: async ({ config }) => {
    writeSharedConfig(config || {});
  },

  hooks: {
    onBeforeWake: async ({ sessionKey, isOwnerSession, config, getConfig }) => {
      const cfg = (typeof getConfig === 'function' ? getConfig() : config) || {};
      if (cfg.enabled === false) return { skip: false };
      const key = String(sessionKey || '').trim();
      // 严格仅在主人私聊中注入书架感知，绝不泄露到群聊或非主人会话
      if (!isOwnerSession || !/^qq:private:/i.test(key)) {
        return { skip: false };
      }

      const shared = readSharedConfig();
      const shelfDir = cfg.shelfDir || shared.shelfDir;
      const books = scanShelfSummary(shelfDir);
      const bookLine = books.length > 0
        ? books.slice(0, 12).map((b) => `《${b.title}》(${b.format},${b.progress})`).join('、')
        : (shelfDir ? '（当前书架为空，主人可把 epub/txt 放进书架目录）' : '（尚未设置书架路径，请主人先在控制台填写）');

      const extraPrompt = [
        `【猫猫共读书房 · 主人私聊专属】MCP 服务 book-companion_books 提供 book_list / book_read / book_remember / book_jump（调用时请传入 sessionKey="${key}"）。`,
        `当前书架：${bookLine}。`,
        '规则：主人提到书名或说「继续读」直接调 book_read；只依据返回原文和摘要讨论，绝不剧透未读章节或编造未写细节；不整段贴原文；讨论告一段落调 book_remember 更新 overall/recent/notes。',
      ].join('\n');

      return { skip: false, extraPrompt };
    },
  },

  actions: {
    installAgyPlugin: {
      label: '一键安装配套 AGY 插件 (book-companion)',
      description: '将随包附带的 AGY MCP 插件安装到 ~/.gemini/config/plugins/book-companion 并同步当前书架配置。',
      run: async ({ config, getConfig }) => {
        if (!fs.existsSync(BUNDLED_AGY_PLUGIN_DIR)) {
          return { ok: false, error: '未找到随包附带的 agy-plugin 目录，请手动下载完整包。' };
        }
        const cfg = (typeof getConfig === 'function' ? getConfig() : config) || {};
        const filesCopied = copyDirRecursive(BUNDLED_AGY_PLUGIN_DIR, TARGET_AGY_PLUGIN_DIR);
        const shared = writeSharedConfig(cfg);
        return {
          ok: true,
          installedTo: TARGET_AGY_PLUGIN_DIR,
          filesCopied,
          sharedConfig: shared,
          nextStep: '请在控制台 config.json 的 security.allowedExternalMcpServers 中加入 "book-companion_books"，并重启或重载 Antigravity 使 MCP 工具生效。',
        };
      },
    },

    viewShelf: {
      label: '查看当前书架与共读进度',
      description: '扫描书架目录中的 .epub / .txt / .md 电子书并展示各自阅读进度。',
      run: async ({ config, getConfig }) => {
        const cfg = (typeof getConfig === 'function' ? getConfig() : config) || {};
        const shared = readSharedConfig();
        const shelfDir = cfg.shelfDir || shared.shelfDir;
        const books = scanShelfSummary(shelfDir);
        return {
          ok: true,
          agyPluginInstalled: fs.existsSync(path.join(TARGET_AGY_PLUGIN_DIR, 'plugin.json')),
          shelfDir: shelfDir || '（未设置）',
          readChars: cfg.readChars || shared.readChars,
          count: books.length,
          books,
        };
      },
    },
  },
};
