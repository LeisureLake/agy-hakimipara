import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { detectRefImageMime } from '../ref-image-lib.js';
export const errorMessage = (err) => (err instanceof Error ? err.message : String(err));
export const DEFAULT_SOUL_CATALOG_ID = 'sparkbubble/agy-soul-cards';
export const DEFAULT_SOUL_MARKET_REPO = 'SparkBubble/agy-soul-cards';
export const DEFAULT_PAGES_BASE_URL = 'https://sparkbubble.github.io/agy-soul-cards';
export const DEFAULT_CDN_BASE_URL = 'https://cdn.jsdelivr.net/gh/SparkBubble/agy-soul-cards@main';
export const DEFAULT_RAW_BASE_URL = 'https://raw.githubusercontent.com/SparkBubble/agy-soul-cards/main';
export const SOUL_SUBMIT_GUIDE_URL = `https://github.com/${DEFAULT_SOUL_MARKET_REPO}/blob/main/CONTRIBUTING.md`;
export const DEFAULT_SOUL_CHANNELS = Object.freeze([
    Object.freeze({
        id: 'pages',
        name: 'GitHub Pages',
        baseUrl: DEFAULT_PAGES_BASE_URL,
        indexUrl: `${DEFAULT_PAGES_BASE_URL}/index.json`,
    }),
    Object.freeze({
        id: 'jsdelivr',
        name: 'jsDelivr CDN',
        baseUrl: DEFAULT_CDN_BASE_URL,
        indexUrl: `${DEFAULT_CDN_BASE_URL}/index.json`,
    }),
    Object.freeze({
        id: 'raw',
        name: 'GitHub Raw',
        baseUrl: DEFAULT_RAW_BASE_URL,
        indexUrl: `${DEFAULT_RAW_BASE_URL}/index.json`,
    }),
]);
export const LANGUAGE_FALLBACK_ORDER = Object.freeze(['zh-CN', 'en', 'ja']);
export const SOUL_MARKET_CATEGORIES = Object.freeze([
    'all',
    'featured',
    'companion',
    'coding',
    'creative',
    'immersive',
    'assistant',
]);
export const MARKET_KEY_RE = /^(?:characters\/)?([a-z0-9][a-z0-9_-]{0,63})$/i;
const SAFE_LANG_RE = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/;
export const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const GITHUB_IO_HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.github\.io$/;
const EXACT_ALLOWLIST_HOSTS = new Set([
    'github.com',
    'raw.githubusercontent.com',
    'cdn.jsdelivr.net',
    'api.github.com',
]);
export const CATALOG_TTL_MS = 5 * 60_000;
export const CATALOG_TIMEOUT_MS = 8_000;
export const ASSET_TIMEOUT_MS = 10_000;
export const MAX_CATALOG_BYTES = 2 * 1024 * 1024;
export const MAX_CARD_MARKDOWN_BYTES = 64 * 1024;
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
export const MAX_REDIRECT_HOPS = 3;
export const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MIME_TO_AVATAR_EXT = Object.freeze({
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/webp': '.webp',
    'image/svg+xml': '.svg',
});
export function sha256Hex(input) {
    return createHash('sha256').update(input).digest('hex');
}
export function makeMarketError(code, message, statusCode = 400, extra = {}) {
    return Object.assign(new Error(message), { code, statusCode }, extra);
}
export function isInsideDir(baseDir, targetPath) {
    const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
    return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}
export function defaultAtomicWriteJson(filePath, data) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, filePath);
}
export function readJsonSafeLocal(filePath, fallback) {
    try {
        if (!fs.existsSync(filePath))
            return fallback;
        const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
        return JSON.parse(raw);
    }
    catch {
        return fallback;
    }
}
export function normalizeVariantLanguage(lang) {
    if (typeof lang !== 'string')
        return '';
    const trimmed = lang.trim();
    if (!trimmed)
        return '';
    const lower = trimmed.toLowerCase();
    if (lower === 'all' || lower === '*')
        return 'all';
    if (lower === 'zh' || lower.startsWith('zh-') || lower.startsWith('zh_'))
        return 'zh-CN';
    if (lower === 'ja' || lower === 'jp' || lower.startsWith('ja-') || lower.startsWith('ja_'))
        return 'ja';
    if (lower === 'en' || lower.startsWith('en-') || lower.startsWith('en_'))
        return 'en';
    const hyphenated = trimmed.replace(/_/g, '-');
    return SAFE_LANG_RE.test(hyphenated) ? hyphenated : '';
}
export function computeCardBodyHash(body) {
    const normalized = String(body ?? '')
        .replace(/\r\n?/g, '\n')
        .trimEnd();
    return sha256Hex(Buffer.from(normalized, 'utf8'));
}
export function estimateCardTokens(text) {
    const s = String(text ?? '');
    if (!s)
        return 0;
    const cjkMatches = s.match(/[\u3000-\u303F\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/g);
    const cjkCount = cjkMatches ? cjkMatches.length : 0;
    return Math.ceil(cjkCount * 0.65 + (s.length - cjkCount) / 3.8);
}
export function isPrivateOrIpHostname(hostname) {
    const raw = String(hostname || '')
        .trim()
        .toLowerCase();
    if (!raw)
        return true;
    const bare = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
    if (!bare || net.isIP(bare) !== 0)
        return true;
    if (bare === 'localhost' ||
        bare.endsWith('.localhost') ||
        bare.endsWith('.local') ||
        bare.endsWith('.internal') ||
        bare.endsWith('.lan') ||
        bare.endsWith('.home') ||
        !bare.includes('.')) {
        return true;
    }
    return false;
}
export function isAllowlistedSoulMarketHost(hostname, extraAllowedHosts = null) {
    const host = String(hostname || '')
        .trim()
        .toLowerCase();
    if (!host || isPrivateOrIpHostname(host))
        return false;
    if (EXACT_ALLOWLIST_HOSTS.has(host))
        return true;
    if (GITHUB_IO_HOST_RE.test(host))
        return true;
    if (extraAllowedHosts) {
        for (const h of extraAllowedHosts) {
            if (String(h || '')
                .trim()
                .toLowerCase() === host)
                return true;
        }
    }
    return false;
}
export function validateSoulMarketUrl(rawUrl, { allowedHosts = null } = {}) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
        throw makeMarketError('ERR_INVALID_URL', 'URL 不能为空', 400);
    }
    const input = rawUrl.trim();
    if (input.includes('\0') || input.includes('\\')) {
        throw makeMarketError('ERR_UNSAFE_URL', 'URL 包含非法字符', 400);
    }
    const schemeIdx = input.indexOf('://');
    if (schemeIdx !== -1) {
        const afterScheme = input.slice(schemeIdx + 3);
        const slashIdx = afterScheme.indexOf('/');
        if (slashIdx !== -1) {
            const rawPathOnly = afterScheme.slice(slashIdx).split(/[?#]/)[0] ?? '';
            for (const seg of rawPathOnly.split('/')) {
                if (seg === '..')
                    throw makeMarketError('ERR_UNSAFE_URL', '拒绝包含路径穿越 (..) 的 URL', 400);
                let dec = '';
                try {
                    dec = decodeURIComponent(seg);
                }
                catch {
                    throw makeMarketError('ERR_UNSAFE_URL', 'URL 百分号编码格式错误', 400);
                }
                if (dec === '..' ||
                    dec.includes('..') ||
                    dec.includes('/') ||
                    dec.includes('\\') ||
                    dec.includes('\0')) {
                    throw makeMarketError('ERR_UNSAFE_URL', '拒绝包含编码路径穿越的 URL', 400);
                }
            }
        }
    }
    let parsed;
    try {
        parsed = new URL(input);
    }
    catch {
        throw makeMarketError('ERR_INVALID_URL', '无效的 URL 格式', 400);
    }
    if (parsed.protocol !== 'https:') {
        throw makeMarketError('ERR_UNSAFE_URL', '仅允许 HTTPS 安全链接', 400);
    }
    if (parsed.username || parsed.password) {
        throw makeMarketError('ERR_UNSAFE_URL', 'URL 不允许携带账号凭据', 400);
    }
    if (!isAllowlistedSoulMarketHost(parsed.hostname, allowedHosts)) {
        throw makeMarketError('ERR_HOST_NOT_ALLOWED', `域名不在人格集市安全白名单内: ${parsed.hostname}`, 400);
    }
    return parsed.toString();
}
export function assertSafeRelativeAssetPath(relPath) {
    if (typeof relPath !== 'string' || !relPath.trim()) {
        throw makeMarketError('ERR_INVALID_ASSET_PATH', '缺少资源相对路径', 400);
    }
    const raw = relPath.trim();
    if (raw.startsWith('/') ||
        raw.startsWith('\\') ||
        raw.includes('\\') ||
        raw.includes('\0') ||
        /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
        throw makeMarketError('ERR_INVALID_ASSET_PATH', `不安全的资源路径: ${raw}`, 400);
    }
    for (const seg of raw.split('/')) {
        if (!seg || seg === '.' || seg === '..') {
            throw makeMarketError('ERR_INVALID_ASSET_PATH', `拒绝路径穿越资源路径: ${raw}`, 400);
        }
        let decoded = '';
        try {
            decoded = decodeURIComponent(seg);
        }
        catch {
            throw makeMarketError('ERR_INVALID_ASSET_PATH', `资源路径编码错误: ${raw}`, 400);
        }
        if (decoded === '.' ||
            decoded === '..' ||
            decoded.includes('/') ||
            decoded.includes('\\') ||
            decoded.includes('\0')) {
            throw makeMarketError('ERR_INVALID_ASSET_PATH', `资源路径段不安全: ${raw}`, 400);
        }
    }
    return raw;
}
/**
 * 检测并校验角色卡头像字节（支持 PNG / JPEG / WebP 以及严格无脚本的受限 SVG）。
 */
export function detectAndValidateRoleAvatar(buf, hintFileName = '') {
    if (!Buffer.isBuffer(buf) || buf.length === 0) {
        throw makeMarketError('ERR_INVALID_AVATAR', '头像数据为空', 400);
    }
    if (buf.length > MAX_AVATAR_BYTES) {
        throw makeMarketError('ERR_AVATAR_TOO_LARGE', `头像体积超出上限 (${(buf.length / 1024).toFixed(0)} KB > 2048 KB)`, 400);
    }
    const rasterMime = detectRefImageMime(buf);
    if (rasterMime) {
        return { mimeType: rasterMime, ext: MIME_TO_AVATAR_EXT[rasterMime], isRaster: true };
    }
    const headText = buf.subarray(0, Math.min(buf.length, 4096)).toString('utf8').trimStart();
    const looksSvg = (hintFileName && /\.svg$/i.test(hintFileName)) ||
        /^<(?:!DOCTYPE\s+svg|\?xml[\s\S]*?<svg|svg\b)/i.test(headText);
    if (looksSvg) {
        const fullSvg = buf.toString('utf8');
        if (!/<svg[\s>]/i.test(fullSvg) || !/<\/svg\s*>/i.test(fullSvg)) {
            throw makeMarketError('ERR_INVALID_SVG', '无效的 SVG 头像结构', 400);
        }
        if (/<script\b/i.test(fullSvg) ||
            /<foreignObject\b/i.test(fullSvg) ||
            /<iframe\b/i.test(fullSvg) ||
            /\bon[a-z]+\s*=/i.test(fullSvg) ||
            /javascript\s*:/i.test(fullSvg) ||
            /(?:href|xlink:href)\s*=\s*["']\s*https?:/i.test(fullSvg)) {
            throw makeMarketError('ERR_UNSAFE_SVG', 'SVG 头像包含不安全脚本或外链引用，已拒绝', 400);
        }
        return { mimeType: 'image/svg+xml', ext: '.svg', isRaster: false };
    }
    throw makeMarketError('ERR_UNSUPPORTED_AVATAR', '仅支持 PNG、JPEG、WebP 或安全无脚本的 SVG 头像', 400);
}
/**
 * 解析用户粘贴的 GitHub 卡片链接：
 * - 单文件：`https://github.com/<owner>/<repo>/blob/<ref>/<path>.md` 或 `https://raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>.md`
 * - 角色目录：`https://github.com/<owner>/<repo>/tree/<ref>/<dirPath>`（含 `meta.json` + `card.<lang>.md`）
 */
export function parseGitHubCardUrl(rawInput) {
    const cleaned = validateSoulMarketUrl(rawInput);
    const u = new URL(cleaned);
    const host = u.hostname.toLowerCase();
    const segs = u.pathname.split('/').filter(Boolean);
    if (host === 'raw.githubusercontent.com') {
        if (segs.length < 4) {
            throw makeMarketError('ERR_INVALID_GITHUB_URL', 'GitHub Raw 链接路径不完整', 400);
        }
        const [owner, repo, ref, ...rest] = segs;
        const filePath = assertSafeRelativeAssetPath(rest.join('/'));
        if (!/\.md$/i.test(filePath)) {
            throw makeMarketError('ERR_INVALID_GITHUB_URL', '单文件链接必须指向 .md Markdown 角色卡', 400);
        }
        const dirParts = rest.slice(0, -1);
        const rawDirBase = `https://raw.githubusercontent.com/${owner}/${repo}/${ref}${dirParts.length ? `/${dirParts.join('/')}` : ''}`;
        return {
            kind: 'markdown',
            owner,
            repo,
            ref,
            filePath,
            rawFileUrl: cleaned,
            rawDirBase,
            sourceLabel: `github:${owner}/${repo}@${ref}/${filePath}`,
        };
    }
    if (host === 'github.com') {
        if (segs.length >= 5 && segs[2] === 'blob') {
            const [owner, repo, , ref, ...rest] = segs;
            const filePath = assertSafeRelativeAssetPath(rest.join('/'));
            if (!/\.md$/i.test(filePath)) {
                throw makeMarketError('ERR_INVALID_GITHUB_URL', 'GitHub blob 链接必须指向 .md 角色卡文件', 400);
            }
            const dirParts = rest.slice(0, -1);
            const rawDirBase = `https://raw.githubusercontent.com/${owner}/${repo}/${ref}${dirParts.length ? `/${dirParts.join('/')}` : ''}`;
            return {
                kind: 'markdown',
                owner,
                repo,
                ref,
                filePath,
                rawFileUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${filePath}`,
                rawDirBase,
                sourceLabel: `github:${owner}/${repo}@${ref}/${filePath}`,
            };
        }
        if (segs.length >= 5 && segs[2] === 'tree') {
            const [owner, repo, , ref, ...rest] = segs;
            const dirPath = assertSafeRelativeAssetPath(rest.join('/'));
            const slug = rest[rest.length - 1];
            return {
                kind: 'directory',
                owner,
                repo,
                ref,
                dirPath,
                slug,
                rawDirBase: `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${dirPath}`,
                sourceLabel: `github:${owner}/${repo}@${ref}/${dirPath}`,
            };
        }
    }
    if (/\.md$/i.test(u.pathname)) {
        const baseHref = cleaned.slice(0, cleaned.lastIndexOf('/'));
        return {
            kind: 'markdown',
            owner: '',
            repo: '',
            ref: '',
            filePath: segs.join('/'),
            rawFileUrl: cleaned,
            rawDirBase: baseHref,
            sourceLabel: cleaned,
        };
    }
    throw makeMarketError('ERR_UNSUPPORTED_CARD_URL', '请粘贴 GitHub 上的角色卡 .md 文件链接（blob / raw）或含 meta.json 的角色目录链接（tree）', 400);
}
export function chooseVariantLanguage(availableLangs = [], preferredLang = 'zh-CN', cardDefaultLang = '') {
    const list = Array.isArray(availableLangs) ? availableLangs.filter(Boolean) : [];
    if (!list.length)
        return '';
    const normPref = normalizeVariantLanguage(preferredLang);
    if (normPref && normPref !== 'all') {
        const exact = list.find((l) => l.toLowerCase() === normPref.toLowerCase());
        if (exact)
            return exact;
    }
    for (const fb of LANGUAGE_FALLBACK_ORDER) {
        const hit = list.find((l) => l.toLowerCase() === fb.toLowerCase());
        if (hit)
            return hit;
    }
    if (cardDefaultLang) {
        const defHit = list.find((l) => l.toLowerCase() === String(cardDefaultLang).toLowerCase());
        if (defHit)
            return defHit;
    }
    return list[0] ?? '';
}
