import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PARSER_SCRIPT = path.join(__dirname, 'parse-office.py');
const ALLOWED_EXTS = new Set(['.docx', '.xlsx', '.md', '.txt', '.csv', '.json', '.html', '.doc']);
const ALLOWED_GEN_EXTS = new Set(['.md', '.txt', '.csv', '.html', '.doc']);

function resolveWorkspaceDir() {
  const base = process.env.HOME || process.env.USERPROFILE || os.tmpdir();
  const dir = path.join(path.resolve(base), '.hakimi-office-doc-studio', 'workspace');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sanitizeSafeFileName(rawName, defaultExt = '.md') {
  const base = path.basename(String(rawName || '').trim()).replace(/[^\w.\-\u4e00-\u9fa5]/g, '_');
  if (!base || base === '.' || base === '..') return '';
  const ext = path.extname(base).toLowerCase();
  if (!ext) return `${base}${defaultExt}`;
  return base;
}

function resolveContainedFile(workspaceDir, fileName) {
  const safe = sanitizeSafeFileName(fileName, '');
  if (!safe) throw new Error('文件名非法');
  const full = path.resolve(workspaceDir, safe);
  const rel = path.relative(workspaceDir, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('安全拦截：禁止越界访问工作目录外的文件');
  }
  return { safe, full };
}

function resolvePythonCandidates(config = {}) {
  const custom = String(config?.pythonBin || '').trim();
  const list = [];
  if (custom && /^[a-zA-Z0-9_.:/\\ -]+$/.test(custom)) list.push(custom);
  if (process.platform === 'win32') list.push('python', 'py');
  else list.push('python3', 'python');
  return [...new Set(list)];
}

async function detectPythonBin(config = {}) {
  for (const bin of resolvePythonCandidates(config)) {
    try {
      const { stdout } = await execFileAsync(bin, ['--version'], { timeout: 3000, windowsHide: true });
      const ver = String(stdout || '').trim();
      if (ver) return { ok: true, bin, version: ver };
    } catch {}
  }
  return { ok: false, bin: '', version: '' };
}

async function parseWorkspaceDocument(fileName, config = {}) {
  const ws = resolveWorkspaceDir();
  const { safe, full } = resolveContainedFile(ws, fileName);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
    throw new Error(`工作目录中未找到文件：${safe}`);
  }
  const ext = path.extname(safe).toLowerCase();
  if (!ALLOWED_EXTS.has(ext)) {
    throw new Error(`暂不支持的文件类型：${ext || '(无扩展名)'}`);
  }
  if (ext === '.docx' || ext === '.xlsx') {
    const py = await detectPythonBin(config);
    if (!py.ok) throw new Error('未检测到可用 Python 解释器，无法解析 .docx / .xlsx');
    const mode = ext === '.xlsx' ? 'xlsx' : 'docx';
    const { stdout } = await execFileAsync(py.bin, [PARSER_SCRIPT, mode, full], {
      timeout: 12_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    const text = String(stdout || '').trim();
    return { fileName: safe, ext, chars: text.length, preview: text.slice(0, 2400), truncated: text.length > 2400 };
  }
  const raw = fs.readFileSync(full, 'utf8');
  return { fileName: safe, ext, chars: raw.length, preview: raw.slice(0, 2400), truncated: raw.length > 2400 };
}

function generateWorkspaceDocument(fileName, content, title = '') {
  const ws = resolveWorkspaceDir();
  const safeName = sanitizeSafeFileName(fileName, '.md');
  const ext = path.extname(safeName).toLowerCase();
  if (!ALLOWED_GEN_EXTS.has(ext)) {
    throw new Error(`仅支持生成 ${[...ALLOWED_GEN_EXTS].join(' / ')} 文档`);
  }
  const { safe, full } = resolveContainedFile(ws, safeName);
  const body = String(content || '').trim();
  if (!body) throw new Error('文档正文不能为空');
  let output = body;
  if (ext === '.html' || ext === '.doc') {
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const safeTitle = esc(String(title || safe).slice(0, 80));
    const paras = body.split(/\r?\n\r?\n+/).map((p) => `<p>${esc(p).replace(/\r?\n/g, '<br/>')}</p>`).join('\n');
    output = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${safeTitle}</title><style>body{font-family:"Microsoft YaHei",sans-serif;line-height:1.7;padding:28px;max-width:860px;margin:auto;color:#1f2937}h1{border-bottom:1px solid #e5e7eb;padding-bottom:8px}</style></head><body><h1>${safeTitle}</h1>\n${paras}\n</body></html>`;
  }
  fs.writeFileSync(full, output, 'utf8');
  return { fileName: safe, fullPath: full, sizeBytes: Buffer.byteLength(output, 'utf8') };
}

function listWorkspaceFiles() {
  const ws = resolveWorkspaceDir();
  return fs.readdirSync(ws, { withFileTypes: true })
    .filter((d) => d.isFile() && ALLOWED_EXTS.has(path.extname(d.name).toLowerCase()))
    .map((d) => {
      const st = fs.statSync(path.join(ws, d.name));
      return { name: d.name, sizeBytes: st.size, updatedAt: Math.round(st.mtimeMs) };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 50);
}

export default {
  id: 'office-doc-studio',
  name: 'Office 文档工坊 · 群文件解析与生成',
  version: '1.0.0',
  description: '免重依赖解析 .docx / .xlsx（含 WPS 兼容兜底）/ .csv / .md / .txt 文档，并支持一键生成 Markdown、HTML、CSV 与 Word 兼容文档。',
  module: 'daily',
  capsuleId: 'office-doc-studio',
  capsuleLabel: '文档工坊',
  author: 'HAKIMI☆PARA Community',
  license: 'MIT',
  api: 1,
  minPluginVersion: '4.1.6',
  capabilities: ['filesystem', 'process'],

  settings: [
    {
      key: 'pythonBin',
      label: 'Python 可执行路径（留空自动探测）',
      type: 'string',
      default: '',
      description: '用于解析 .docx 与 .xlsx 的 Python 3 路径；纯文本/Markdown/CSV 无需 Python。',
    },
  ],

  commands: [
    {
      trigger: '/文档',
      description: '查看 Office 文档工坊状态与沙箱工作目录文件（仅主人）',
      async handler(ctx) {
        if (!ctx.isOwner) return { handled: true, reply: '该命令仅限主人使用。' };
        const py = await detectPythonBin(ctx.config);
        const files = listWorkspaceFiles();
        const ws = resolveWorkspaceDir();
        const fileLines = files.length
          ? files.slice(0, 10).map((f) => `- ${f.name} (${f.sizeBytes} B)`).join('\n')
          : '（工作目录暂无文档，可把 .docx/.xlsx 放入后执行 /解析文档 <文件名>）';
        return {
          handled: true,
          reply: `📄 Office 文档工坊就绪\n工作目录：${ws}\nPython：${py.ok ? `${py.bin} (${py.version})` : '未检测到（仅支持纯文本/MD/CSV）'}\n\n文件列表：\n${fileLines}`,
        };
      },
    },
    {
      trigger: '/解析文档',
      description: '解析工作目录中的 .docx/.xlsx/.md/.txt/.csv 文档（仅主人）',
      async handler(ctx) {
        if (!ctx.isOwner) return { handled: true, reply: '该命令仅限主人使用。' };
        const fileName = String(ctx.argsText || '').trim();
        if (!fileName) return { handled: true, reply: '用法：/解析文档 <文件名>' };
        try {
          const res = await parseWorkspaceDocument(fileName, ctx.config);
          return {
            handled: true,
            reply: `📄 ${res.fileName}（共 ${res.chars} 字${res.truncated ? '，已截取前 2400 字' : ''}）：\n${res.preview || '（空文档）'}`,
          };
        } catch (err) {
          return { handled: true, reply: `解析失败：${err?.message || err}` };
        }
      },
    },
    {
      trigger: '/生成文档',
      description: '生成 .md/.html/.csv/.doc 文档到工作目录（仅主人）',
      async handler(ctx) {
        if (!ctx.isOwner) return { handled: true, reply: '该命令仅限主人使用。' };
        const raw = String(ctx.argsText || '').trim();
        const sp = raw.search(/\s+/);
        if (sp <= 0) return { handled: true, reply: '用法：/生成文档 <文件名.md/.doc/.html/.csv> <正文内容>' };
        const fileName = raw.slice(0, sp).trim();
        const content = raw.slice(sp + 1).trim();
        try {
          const res = generateWorkspaceDocument(fileName, content, fileName);
          return { handled: true, reply: `✅ 已生成 ${res.fileName}（${res.sizeBytes} B）\n位置：${res.fullPath}` };
        } catch (err) {
          return { handled: true, reply: `生成失败：${err?.message || err}` };
        }
      },
    },
  ],

  actions: {
    status: {
      label: '刷新文档工坊状态',
      description: '检查 Python 环境与沙箱工作目录文件列表',
      async run({ config }) {
        const py = await detectPythonBin(config);
        return { workspaceDir: resolveWorkspaceDir(), python: py, files: listWorkspaceFiles() };
      },
    },
    parse: {
      label: '解析文档',
      description: '解析指定文件名内容',
      async run({ config, payload }) {
        return parseWorkspaceDocument(payload?.fileName || '', config);
      },
    },
    generate: {
      label: '生成文档',
      description: '生成指定格式文档到沙箱工作目录',
      async run({ payload }) {
        return generateWorkspaceDocument(payload?.fileName || '', payload?.content || '', payload?.title || '');
      },
    },
  },
};
