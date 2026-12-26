import { ID_RE, safeZipPath } from './extension-zip.js';

const MAX_CHAT = 6;
const MAX_SCREENSHOTS = 4;
const MAX_IMAGE_URL = 400;

// 商店仅展示有限条目，不改写安装包内供运行时使用的完整菜单。
function cleanText(value, limit, multiline = false) {
  if (typeof value !== 'string') return '';
  const text = multiline
    ? value.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '')
    : value.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
  return text.trim().slice(0, limit).replace(/[\ud800-\udbff]$/, '').trimEnd();
}

function normalizeList(input, limit, normalize) {
  const result = [];
  if (!Array.isArray(input)) return result;
  for (const item of input) {
    const value = normalize(item);
    if (value) result.push(value);
    if (result.length === limit) break;
  }
  return result;
}

function normalizeCommand(item) {
  const cmd = cleanText(item?.cmd, 32);
  if (!cmd) return null;
  return {
    cmd,
    usage: cleanText(item.usage, 120),
    desc: cleanText(item.desc, 160),
    scope: ['group', 'private'].includes(item.scope) ? item.scope : 'all',
    ownerOnly: item.ownerOnly === true,
  };
}

function normalizeBubble(item, registry) {
  if (item?.role !== 'user' && item?.role !== 'bot') return null;
  const text = cleanText(item.text, 280, true);
  const image = normalizePreviewImage(item.image, registry);
  if (!text && !image) return null;
  const sender = cleanText(item.sender, 20);
  return { role: item.role, ...(sender && { sender }), ...(text && { text }), ...(image && { image }) };
}

function isHttpsImage(src) {
  if (src.length > MAX_IMAGE_URL || !/^https:\/\/[^/?#]/i.test(src) || /[\\<>"\s\x00-\x1f\x7f-\x9f]/.test(src)) return false;
  try {
    const url = new URL(src);
    return Boolean(url.hostname && !url.username && !url.password);
  } catch {
    return false;
  }
}

function normalizePreviewImage(value, registry) {
  if (typeof value !== 'string' || value.length > MAX_IMAGE_URL || /[\\<>"\x00-\x1f\x7f-\x9f\ud800-\udfff]/u.test(value)) return '';
  const src = value.trim();
  if (isHttpsImage(src)) return src;

  const rel = src.replace(/^\.\//, '');
  if (!safeZipPath(rel) || rel.includes('..') || /[:%?#`]/.test(rel) || !/\.(png|jpe?g|webp|gif)$/i.test(rel)) return '';
  if (!registry) return rel;

  // 只引用审计过的包内文件，禁止根据清单提供的路径直接读取磁盘。
  const { files, assetsBase, id, missing } = registry;
  if (typeof id !== 'string' || !ID_RE.test(id)) return '';
  if (!files.has(rel)) {
    // 缺图也须限量，避免大量无效引用撑大审计报告。
    if (missing.size < 1 + MAX_CHAT + MAX_SCREENSHOTS) missing.add(rel);
    return '';
  }
  const path = rel.split('/').map(encodeURIComponent).join('/');
  const raw = `${assetsBase.replace(/\/$/, '')}/extensions/${id}/${path}`;
  return isHttpsImage(raw) ? raw : '';
}

export function normalizeMarketMetadata(source, registry = null) {
  return {
    icon: normalizePreviewImage(source?.icon, registry),
    menuCommands: normalizeList(source?.menuCommands, 12, normalizeCommand),
    previewChat: normalizeList(source?.previewChat, MAX_CHAT, (msg) => normalizeBubble(msg, registry)),
    screenshots: normalizeList(source?.screenshots, MAX_SCREENSHOTS, (src) => normalizePreviewImage(src, registry)),
  };
}

// 索引省略空数组，旧版清单无需生成额外字段。
export function registryMarketMetadata(manifest, { files, assetsBase, warnings = [] }) {
  const missing = new Set();
  const metadata = normalizeMarketMetadata(manifest, { files, assetsBase, id: manifest?.id, missing });
  for (const rel of missing) warnings.push(`预览图片文件不存在，已忽略：\`${rel}\``);
  return Object.fromEntries(Object.entries(metadata).filter(([, value]) => value.length));
}
