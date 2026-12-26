import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function resolveDoodleDir() {
  const base = process.env.HOME || process.env.USERPROFILE || os.tmpdir();
  const dir = path.join(path.resolve(base), '.hakimi-soul-doodle', 'doodles');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapLines(raw, maxCharsPerLine = 8, maxLines = 3) {
  const clean = String(raw || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 48);
  if (!clean) return ['喵？'];
  const lines = [];
  let buf = '';
  for (const ch of clean) {
    buf += ch;
    if (buf.length >= maxCharsPerLine) {
      lines.push(buf);
      buf = '';
      if (lines.length >= maxLines) break;
    }
  }
  if (buf && lines.length < maxLines) lines.push(buf);
  return lines;
}

export function renderSoulDoodleSvg({ style = 'sign', text = '喵呜', accent = '#ff6b9d' } = {}) {
  const mode = ['sign', 'stamp', 'bubble'].includes(String(style)) ? String(style) : 'sign';
  const safeAccent = /^#[0-9a-f]{3,6}$/i.test(String(accent || '').trim()) ? String(accent).trim() : '#ff6b9d';

  if (mode === 'stamp') {
    const lines = wrapLines(text, 4, 2);
    const fontSize = lines.length === 1 && lines[0].length <= 2 ? 64 : 44;
    const textEls = lines.map((line, i) => {
      const y = lines.length === 1 ? 196 : (i === 0 ? 174 : 228);
      return `<text x="180" y="${y}" text-anchor="middle" font-size="${fontSize}" font-weight="900" fill="${safeAccent}" font-family="Microsoft YaHei, PingFang SC, sans-serif">${escapeXml(line)}</text>`;
    }).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="360" viewBox="0 0 360 360">
  <g transform="rotate(-12 180 180)">
    <circle cx="180" cy="180" r="142" fill="#fff7f9" stroke="${safeAccent}" stroke-width="14" stroke-dasharray="14 6"/>
    <circle cx="180" cy="180" r="122" fill="none" stroke="${safeAccent}" stroke-width="4"/>
    ${textEls}
    <text x="180" y="276" text-anchor="middle" font-size="18" font-weight="700" fill="${safeAccent}" opacity="0.85">HAKIMI STAMP</text>
  </g>
</svg>`;
  }

  if (mode === 'bubble') {
    const lines = wrapLines(text, 9, 3);
    const textEls = lines.map((line, i) => {
      const y = 138 + i * 38 - ((lines.length - 1) * 18);
      return `<text x="180" y="${y}" text-anchor="middle" font-size="30" font-weight="800" fill="#1f2937" font-family="Microsoft YaHei, PingFang SC, sans-serif">${escapeXml(line)}</text>`;
    }).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="360" viewBox="0 0 360 360">
  <rect x="16" y="16" width="328" height="328" rx="44" fill="#fffdf9" stroke="#f3e8ff" stroke-width="4"/>
  <path d="M72 86 L94 40 L132 76 Z M288 86 L266 40 L228 76 Z" fill="${safeAccent}" stroke="#2d2a32" stroke-width="6" stroke-linejoin="round"/>
  <rect x="40" y="72" width="280" height="170" rx="34" fill="#ffffff" stroke="#2d2a32" stroke-width="7"/>
  <path d="M150 242 L176 286 L206 242 Z" fill="#ffffff" stroke="#2d2a32" stroke-width="7" stroke-linejoin="round"/>
  ${textEls}
  <circle cx="132" cy="306" r="6" fill="#2d2a32"/><circle cx="228" cy="306" r="6" fill="#2d2a32"/>
  <path d="M168 310 Q180 322 192 310" fill="none" stroke="#2d2a32" stroke-width="5" stroke-linecap="round"/>
</svg>`;
  }

  // 默认：猫猫举牌 (sign)
  const lines = wrapLines(text, 8, 3);
  const fontSize = lines.length === 1 && lines[0].length <= 4 ? 42 : 30;
  const textEls = lines.map((line, i) => {
    const y = 112 + i * 38 - ((lines.length - 1) * 18);
    return `<text x="180" y="${y}" text-anchor="middle" font-size="${fontSize}" font-weight="900" fill="#1f2937" font-family="Microsoft YaHei, PingFang SC, sans-serif">${escapeXml(line)}</text>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="360" viewBox="0 0 360 360">
  <rect x="34" y="30" width="292" height="154" rx="22" fill="#fffdf5" stroke="#2d2a32" stroke-width="7"/>
  <rect x="46" y="42" width="268" height="130" rx="14" fill="none" stroke="${safeAccent}" stroke-width="3" stroke-dasharray="8 6"/>
  ${textEls}
  <path d="M114 236 L130 190 L162 222 Z M246 236 L230 190 L198 222 Z" fill="#ffe4ec" stroke="#2d2a32" stroke-width="6" stroke-linejoin="round"/>
  <ellipse cx="180" cy="272" rx="74" ry="58" fill="#ffffff" stroke="#2d2a32" stroke-width="7"/>
  <circle cx="152" cy="266" r="7" fill="#2d2a32"/><circle cx="208" cy="266" r="7" fill="#2d2a32"/>
  <ellipse cx="136" cy="282" rx="11" ry="6" fill="${safeAccent}" opacity="0.45"/>
  <ellipse cx="224" cy="282" rx="11" ry="6" fill="${safeAccent}" opacity="0.45"/>
  <path d="M170 280 Q180 290 190 280" fill="none" stroke="#2d2a32" stroke-width="5" stroke-linecap="round"/>
  <ellipse cx="110" cy="186" rx="16" ry="14" fill="#ffffff" stroke="#2d2a32" stroke-width="6"/>
  <ellipse cx="250" cy="186" rx="16" ry="14" fill="#ffffff" stroke="#2d2a32" stroke-width="6"/>
</svg>`;
}

function saveDoodle(style, text, accent) {
  const dir = resolveDoodleDir();
  const svg = renderSoulDoodleSvg({ style, text, accent });
  const id = `doodle_${style}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}.svg`;
  const filePath = path.join(dir, id);
  fs.writeFileSync(filePath, svg, 'utf8');
  return { fileName: id, filePath, sizeBytes: Buffer.byteLength(svg, 'utf8'), svg };
}

export default {
  id: 'soul-doodle-sticker',
  name: '灵魂手绘 · SVG 涂鸦与举牌表情工坊',
  version: '1.0.0',
  description: '零浏览器重依赖、纯矢量生成猫猫举牌、情绪印章与吐槽气泡表情（SVG），支持 0-Token 快捷命令与自定义配色落盘导出。',
  module: 'behavior',
  capsuleId: 'soul-doodle-sticker',
  capsuleLabel: '灵魂手绘',
  author: 'HAKIMI☆PARA Community',
  license: 'MIT',
  api: 1,
  minPluginVersion: '4.1.6',
  capabilities: ['filesystem'],

  settings: [
    {
      key: 'defaultAccent',
      label: '默认主色（Hex）',
      type: 'string',
      default: '#ff6b9d',
      description: '手绘举牌与印章的默认主题色（如 #ff6b9d / #dc2626 / #2563eb）。',
    },
    {
      key: 'ownerOnly',
      label: '仅限主人触发手绘命令',
      type: 'boolean',
      default: false,
      description: '开启后仅主人可使用 /举牌 /印章 /手绘。',
    },
  ],

  commands: [
    {
      trigger: '/举牌',
      description: '现场生成一张猫猫举牌涂鸦表情（SVG）',
      async handler(ctx) {
        if (ctx.config?.ownerOnly && !ctx.isOwner) return { handled: true, reply: '当前手绘工坊仅限主人使用。' };
        const text = String(ctx.argsText || '').trim();
        if (!text) return { handled: true, reply: '用法：/举牌 <想写的字>' };
        const out = saveDoodle('sign', text, ctx.config?.defaultAccent);
        return { handled: true, reply: `🎨 已画好猫猫举牌「${text.slice(0, 24)}」\n文件：${out.fileName} (${out.sizeBytes} B)` };
      },
    },
    {
      trigger: '/印章',
      description: '现场生成一张朱红情绪印章（SVG）',
      async handler(ctx) {
        if (ctx.config?.ownerOnly && !ctx.isOwner) return { handled: true, reply: '当前手绘工坊仅限主人使用。' };
        const text = String(ctx.argsText || '').trim();
        if (!text) return { handled: true, reply: '用法：/印章 <印章文案，如 已阅>' };
        const out = saveDoodle('stamp', text, '#dc2626');
        return { handled: true, reply: `💮 已盖好印章「${text.slice(0, 12)}」\n文件：${out.fileName} (${out.sizeBytes} B)` };
      },
    },
    {
      trigger: '/手绘',
      description: '按风格生成涂鸦表情：/手绘 sign|stamp|bubble <文案>',
      async handler(ctx) {
        if (ctx.config?.ownerOnly && !ctx.isOwner) return { handled: true, reply: '当前手绘工坊仅限主人使用。' };
        const raw = String(ctx.argsText || '').trim();
        const sp = raw.search(/\s+/);
        if (sp <= 0) return { handled: true, reply: '用法：/手绘 <sign|stamp|bubble> <文案>' };
        const style = raw.slice(0, sp).trim().toLowerCase();
        const text = raw.slice(sp + 1).trim();
        const out = saveDoodle(style, text, ctx.config?.defaultAccent);
        return { handled: true, reply: `🎨 灵魂手绘完成 (${style})：「${text.slice(0, 24)}」\n文件：${out.fileName}` };
      },
    },
  ],

  actions: {
    render: {
      label: '生成涂鸦表情',
      description: '在沙箱目录生成 SVG 涂鸦表情并返回预览',
      async run({ config, payload }) {
        const res = saveDoodle(payload?.style || 'sign', payload?.text || '喵呜', payload?.accent || config?.defaultAccent);
        return { ok: true, fileName: res.fileName, filePath: res.filePath, sizeBytes: res.sizeBytes };
      },
    },
    list: {
      label: '列出已生成作品',
      description: '查看最近生成的 SVG 手绘表情',
      async run() {
        const dir = resolveDoodleDir();
        const items = fs.readdirSync(dir)
          .filter((f) => f.endsWith('.svg'))
          .map((f) => ({ fileName: f, sizeBytes: fs.statSync(path.join(dir, f)).size }))
          .slice(-30)
          .reverse();
        return { dir, count: items.length, items };
      },
    },
  },
};
