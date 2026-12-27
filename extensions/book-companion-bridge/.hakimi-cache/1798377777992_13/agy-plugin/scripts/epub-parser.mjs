/**
 * 纯 Node.js 零依赖 EPUB 解析器（使用内置 node:zlib 解包 ZIP）
 * 解析流程：ZIP 中央目录 -> META-INF/container.xml -> content.opf (spine/manifest)
 * -> nav.xhtml / toc.ncx 章节标题 -> XHTML 去标签提取干净纯文本。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const NAMED_ENTITIES = {
  nbsp: ' ',
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
  mdash: '—',
  ndash: '–',
  hellip: '…',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  middot: '·',
  copy: '©',
  bull: '•',
  ensp: ' ',
  emsp: '　',
};

function decodeHtmlEntities(str) {
  return String(str ?? '').replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, code) => {
    if (code.startsWith('#x') || code.startsWith('#X')) {
      const n = parseInt(code.slice(2), 16);
      return Number.isFinite(n) && n > 0 ? String.fromCodePoint(n) : m;
    }
    if (code.startsWith('#')) {
      const n = parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 ? String.fromCodePoint(n) : m;
    }
    return NAMED_ENTITIES[code] ?? m;
  });
}

function normalizePosix(p) {
  return path.posix.normalize(String(p || '').replace(/\\/g, '/')).replace(/^\/+/, '');
}

/**
 * 读取 ZIP 中央目录并构建 { entryName -> entryMeta } 索引。
 */
function parseZipEntries(buf) {
  // 从末尾向前查找 End of Central Directory (0x06054b50)
  const minPos = Math.max(0, buf.length - 65557);
  let eocdPos = -1;
  for (let i = buf.length - 22; i >= minPos; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    throw new Error('不是有效的 EPUB/ZIP 文件（缺少中央目录结束标记）');
  }

  const totalEntries = buf.readUInt16LE(eocdPos + 10);
  const cdSize = buf.readUInt32LE(eocdPos + 12);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  if (cdOffset + cdSize > buf.length) {
    throw new Error('EPUB/ZIP 中央目录越界');
  }

  const entries = new Map();
  let offset = cdOffset;
  for (let i = 0; i < totalEntries && offset + 46 <= buf.length; i += 1) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buf.readUInt16LE(offset + 10);
    const compSize = buf.readUInt32LE(offset + 20);
    const uncompSize = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);
    const name = normalizePosix(buf.toString('utf8', offset + 46, offset + 46 + nameLen));
    entries.set(name, { name, method, compSize, uncompSize, localHeaderOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readZipEntryBuffer(buf, entry) {
  if (!entry) return null;
  const lh = entry.localHeaderOffset;
  if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) {
    throw new Error(`ZIP 条目损坏：${entry.name}`);
  }
  const nameLen = buf.readUInt16LE(lh + 26);
  const extraLen = buf.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compSize;
  if (dataEnd > buf.length) {
    throw new Error(`ZIP 条目数据越界：${entry.name}`);
  }
  const slice = buf.subarray(dataStart, dataEnd);
  if (entry.method === 0) return slice;
  if (entry.method === 8) return zlib.inflateRawSync(slice);
  throw new Error(`不支持的 ZIP 压缩方式 (${entry.method})：${entry.name}`);
}

function findEntry(entries, targetPath) {
  const norm = normalizePosix(targetPath);
  if (entries.has(norm)) return entries.get(norm);
  let decoded = norm;
  try { decoded = normalizePosix(decodeURIComponent(norm)); } catch {}
  if (entries.has(decoded)) return entries.get(decoded);
  const lower = decoded.toLowerCase();
  for (const [k, v] of entries.entries()) {
    if (k.toLowerCase() === lower) return v;
  }
  return null;
}

function parseXmlAttrs(attrText) {
  const attrs = {};
  const re = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrText))) {
    attrs[m[1].toLowerCase()] = decodeHtmlEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

function extractTagText(xml, tagName) {
  const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const m = xml.match(re);
  return m ? decodeHtmlEntities(m[1].replace(/<[^>]+>/g, '')).trim() : '';
}

function stripXhtmlToText(html) {
  let s = String(html || '');
  const bodyMatch = s.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  if (bodyMatch) s = bodyMatch[1];

  // 提取第一处标题供回退使用
  const headingMatch = s.match(/<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]>/i);
  const firstHeading = headingMatch
    ? decodeHtmlEntities(headingMatch[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
    : '';

  s = s
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|head)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|li|blockquote|section|article|tr|dt|dd|header|footer)>/gi, '\n')
    .replace(/<[^>]+>/g, '');

  s = decodeHtmlEntities(s)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { text: s, firstHeading };
}

function parseNcxTitles(ncxXml, ncxDir) {
  const map = new Map();
  const navPointRe = /<navPoint\b[^>]*>([\s\S]*?)<content\b([^>]*)\/?>/gi;
  let m;
  while ((m = navPointRe.exec(ncxXml))) {
    const label = extractTagText(m[1], 'text');
    const attrs = parseXmlAttrs(m[2]);
    if (!label || !attrs.src) continue;
    const bareSrc = attrs.src.split('#')[0];
    const resolved = normalizePosix(path.posix.join(ncxDir, bareSrc));
    if (!map.has(resolved)) map.set(resolved, label);
  }
  return map;
}

function parseNavTitles(navHtml, navDir) {
  const map = new Map();
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = aRe.exec(navHtml))) {
    const attrs = parseXmlAttrs(m[1]);
    const label = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    if (!label || !attrs.href) continue;
    const bareHref = attrs.href.split('#')[0];
    if (!bareHref) continue;
    const resolved = normalizePosix(path.posix.join(navDir, bareHref));
    if (!map.has(resolved)) map.set(resolved, label);
  }
  return map;
}

/**
 * 解析本地 .epub 文件，返回 { bookTitle, chapters: [{ title, text }] }。
 */
export function parseEpubFile(filePath) {
  const buf = fs.readFileSync(filePath);
  const entries = parseZipEntries(buf);

  const containerEntry = findEntry(entries, 'META-INF/container.xml');
  if (!containerEntry) {
    throw new Error('EPUB 缺少 META-INF/container.xml');
  }
  const containerXml = readZipEntryBuffer(buf, containerEntry).toString('utf8');
  const rootfileMatch = containerXml.match(/<rootfile\b([^>]*)/i);
  const opfPath = rootfileMatch ? parseXmlAttrs(rootfileMatch[1])['full-path'] : '';
  if (!opfPath) {
    throw new Error('EPUB container.xml 中未找到 rootfile full-path');
  }

  const opfEntry = findEntry(entries, opfPath);
  if (!opfEntry) {
    throw new Error(`EPUB 缺少 OPF 文件：${opfPath}`);
  }
  const opfXml = readZipEntryBuffer(buf, opfEntry).toString('utf8');
  const opfDir = path.posix.dirname(normalizePosix(opfPath));
  const safeOpfDir = opfDir === '.' ? '' : opfDir;

  const bookTitle = extractTagText(opfXml, 'dc:title') || extractTagText(opfXml, 'title') || path.basename(filePath, path.extname(filePath));

  // 解析 manifest
  const manifest = new Map();
  let navHref = '';
  let ncxHref = '';
  const itemRe = /<item\b([^>]*)\/?>/gi;
  let im;
  while ((im = itemRe.exec(opfXml))) {
    const attrs = parseXmlAttrs(im[1]);
    if (!attrs.id || !attrs.href) continue;
    const fullHref = normalizePosix(path.posix.join(safeOpfDir, attrs.href));
    manifest.set(attrs.id, {
      id: attrs.id,
      href: fullHref,
      mediaType: attrs['media-type'] || '',
      properties: attrs.properties || '',
    });
    if ((attrs.properties || '').split(/\s+/).includes('nav')) {
      navHref = fullHref;
    }
    if (attrs['media-type'] === 'application/x-dtbncx+xml' || fullHref.toLowerCase().endsWith('.ncx')) {
      ncxHref = fullHref;
    }
  }

  // 解析目录标题映射
  let titleMap = new Map();
  if (navHref) {
    const navEntry = findEntry(entries, navHref);
    if (navEntry) {
      const navHtml = readZipEntryBuffer(buf, navEntry).toString('utf8');
      const navDir = path.posix.dirname(navHref);
      titleMap = parseNavTitles(navHtml, navDir === '.' ? '' : navDir);
    }
  }
  if (titleMap.size === 0 && ncxHref) {
    const ncxEntry = findEntry(entries, ncxHref);
    if (ncxEntry) {
      const ncxXml = readZipEntryBuffer(buf, ncxEntry).toString('utf8');
      const ncxDir = path.posix.dirname(ncxHref);
      titleMap = parseNcxTitles(ncxXml, ncxDir === '.' ? '' : ncxDir);
    }
  }

  // 解析 spine 阅读顺序
  const spineIds = [];
  const itemrefRe = /<itemref\b([^>]*)\/?>/gi;
  let sm;
  while ((sm = itemrefRe.exec(opfXml))) {
    const attrs = parseXmlAttrs(sm[1]);
    if (attrs.idref && attrs.linear !== 'no') {
      spineIds.push(attrs.idref);
    }
  }

  const chapters = [];
  for (const idref of spineIds) {
    const item = manifest.get(idref);
    if (!item) continue;
    if (navHref && item.href === navHref) continue;
    if (!/html|xml/i.test(item.mediaType) && !/\.(?:x?html?|xml)$/i.test(item.href)) continue;

    const entry = findEntry(entries, item.href);
    if (!entry) continue;
    const html = readZipEntryBuffer(buf, entry).toString('utf8');
    const { text, firstHeading } = stripXhtmlToText(html);
    // 跳过空页面（例如纯图片封面页）
    if (text.replace(/\s+/g, '').length < 15) continue;

    const tocTitle = titleMap.get(item.href) || '';
    const title = (tocTitle || firstHeading || `第 ${chapters.length + 1} 节`).slice(0, 80);
    chapters.push({ title, text });
  }

  if (chapters.length === 0) {
    throw new Error('EPUB 中未提取到有效正文内容（可能是纯扫描图片版电子书）');
  }

  return { bookTitle, chapters };
}
