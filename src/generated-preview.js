import path from 'node:path';
import fs from 'node:fs';
import { sniffImage } from './media-normalize.js';

const receipts = new Map();
const lifetime = 10 * 60000;
function regular(file, now) {
  const s = fs.lstatSync(file);
  return s.isFile() && s.nlink === 1 && s.size <= 4 * 1024 * 1024 &&
    now + 1000 >= s.mtimeMs && now - s.mtimeMs <= lifetime && fs.realpathSync(file) === file ? s : null;
}

// Only the native generator's successful tool result may grant a workspace receipt.
export function recordGenerated(root, key, output, now = Date.now()) {
  if (!root || !key || typeof output !== 'string') return;
  const dir = path.resolve(root, 'cat-workspace');
  const normalized = output.slice(0, 8192).replace(/\\+/g, '/');
  for (const match of normalized.matchAll(/cat-workspace\/([\w.-]+\.(?:png|jpe?g|gif|webp))(?=$|[\s"'<>),\]])/gi)) {
    const file = path.join(dir, match[1]);
    if (!normalized.includes(file.replaceAll('\\', '/'))) continue;
    try {
      const stat = regular(file, now);
      if (!stat) continue;
      receipts.set(file, { key, at: now, ino: stat.ino, mtime: stat.mtimeMs });
      if (receipts.size > 128) receipts.delete(receipts.keys().next().value);
    } catch {}
  }
}

export function generatedPreview(file, key, roots, conversation, now = Date.now()) {
  const s = regular(file, now);
  const item = receipts.get(file);
  const own = conversation && /^[\w-]+$/.test(conversation) &&
    roots.some(root => path.dirname(file) === path.resolve(root, conversation));
  if (!s || !(own || (item && item.key === key && now - item.at <= lifetime &&
    item.ino === s.ino && item.mtime === s.mtimeMs))) throw new Error('未找到当前会话近期的生图记录');
  const buf = fs.readFileSync(file);
  const info = sniffImage(buf);
  if (!info || !(info.width > 0 && info.height > 0 && info.width * info.height <= 16000000) ||
      path.extname(file).slice(1).toLowerCase().replace(/^jpg$/, 'jpeg') !== info.format) throw new Error('无效图片');
  return { previewOnly: true, mimeType: 'image/' + info.format, data: buf.toString('base64') };
}
