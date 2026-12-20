import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_DOWNLOADS_DIR = path.join(
  os.homedir(),
  '.gemini',
  'qq-file-bridge',
  'downloads',
);
export const DEFAULT_MAX_BYTES = 50 * 1024 * 1024; // 50 MB

const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

const SENSITIVE_DIR_SEGMENTS = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.azure',
  '.gcloud',
  '.docker',
]);

const SENSITIVE_BASENAMES = new Set([
  '.env',
  'webui.json',
  'console-token',
  'desktop-owner-token',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '_netrc',
  '.git-credentials',
  'credentials.json',
]);

const SENSITIVE_BASENAME_PATTERNS = [
  /^\.env\..+$/i,
  /^onebot11_.*\.json$/i,
  /^napcat.*\.json$/i,
  /\.(pem|key|p12|pfx|ppk|jks)$/i,
  /token$/i,
];

const TEXT_PREVIEW_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.csv',
  '.tsv',
  '.xml',
  '.html',
  '.htm',
  '.css',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.java',
  '.go',
  '.rs',
  '.c',
  '.cpp',
  '.h',
  '.hpp',
  '.cs',
  '.sh',
  '.ps1',
  '.bat',
  '.sql',
  '.log',
]);

/**
 * Sanitizes an untrusted filename to prevent path traversal, control characters,
 * Windows reserved device names, and illegal filesystem characters.
 */
export function sanitizeFilename(rawName, fallback = 'qq-file.bin') {
  let s = String(rawName ?? '');
  // Remove ASCII control characters and null bytes
  s = s.replace(/[\x00-\x1f\x7f]/g, '');
  // Extract basename across both POSIX and Windows separators
  const parts = s.split(/[\\/]+/).filter(Boolean);
  s = parts.length > 0 ? parts[parts.length - 1] : '';
  // Replace Windows-illegal filename chars
  s = s.replace(/[<>:"/\\|?*]/g, '_');
  // Strip leading/trailing whitespace and dots
  s = s.replace(/^[\s.]+|[\s.]+$/g, '');

  if (!s || s === '.' || s === '..') {
    s = fallback;
  }

  if (WINDOWS_RESERVED_NAMES.test(s)) {
    s = `_${s}`;
  }

  // Enforce reasonable filename length while preserving extension
  const MAX_LEN = 180;
  if (s.length > MAX_LEN) {
    const ext = path.extname(s);
    const safeExt = ext.length <= 20 ? ext : '';
    const stem = s.slice(0, MAX_LEN - safeExt.length);
    s = `${stem}${safeExt}`;
  }

  return s;
}

function toPosixLower(filePath) {
  return path.resolve(filePath).replace(/\\/g, '/').toLowerCase();
}

function hasDisallowedColon(filePath) {
  const s = String(filePath || '').trim();
  const withoutDrive = /^[a-zA-Z]:[\\/]/.test(s) ? s.slice(2) : s;
  return withoutDrive.includes(':');
}

/**
 * Checks whether a resolved path points to a sensitive credential/config file.
 * Returns a reason string if blocked, or null if allowed.
 */
export function checkSensitivePath(candidatePath) {
  if (hasDisallowedColon(candidatePath)) {
    return 'NTFS Alternate Data Stream or colon in path is protected';
  }
  const norm = toPosixLower(candidatePath);
  const segments = norm.split('/').filter(Boolean);
  const base = segments.length > 0 ? segments[segments.length - 1] : '';

  // Block entire agy-hakimipara state dir (config.json, tokens, db, etc.)
  const hakimiparaDir = toPosixLower(path.join(os.homedir(), '.gemini', 'agy-hakimipara'));
  if (norm === hakimiparaDir || norm.startsWith(`${hakimiparaDir}/`)) {
    return 'agy-hakimipara state/config directory is protected';
  }

  // Block Antigravity user config.json & qq-file-bridge config.json
  const agyUserConfig = toPosixLower(path.join(os.homedir(), '.gemini', 'config', 'config.json'));
  if (norm === agyUserConfig) {
    return 'Antigravity config.json is protected';
  }
  const bridgeConfig = toPosixLower(
    path.join(os.homedir(), '.gemini', 'qq-file-bridge', 'config.json'),
  );
  if (norm === bridgeConfig) {
    return 'qq-file-bridge config.json is protected';
  }

  // Block agy-hakimipara/config.json anywhere
  if (norm.endsWith('/agy-hakimipara/config.json')) {
    return 'agy-hakimipara/config.json is protected';
  }

  // Block Windows SAM/SECURITY hive directory
  if (norm.includes('/windows/system32/config/')) {
    return 'Windows system config directory is protected';
  }

  // Block sensitive directory segments (.ssh, .aws, .gnupg, etc.)
  for (const seg of segments.slice(0, -1)) {
    if (SENSITIVE_DIR_SEGMENTS.has(seg)) {
      return `sensitive directory (${seg}) is protected`;
    }
  }

  // Block sensitive basenames & patterns
  if (SENSITIVE_BASENAMES.has(base)) {
    return `sensitive filename (${base}) is protected`;
  }
  for (const re of SENSITIVE_BASENAME_PATTERNS) {
    if (re.test(base)) {
      return `sensitive filename pattern (${base}) is protected`;
    }
  }

  return null;
}

/**
 * Validates an outbound local file before uploading to QQ.
 * Resolves symlinks, enforces regular file & size cap, and blocks sensitive paths.
 */
export function validateOutboundFile(inputPath, { maxBytes = DEFAULT_MAX_BYTES } = {}) {
  if (typeof inputPath !== 'string' || !inputPath.trim()) {
    throw new Error('file_path must be a non-empty string');
  }

  const trimmedInput = inputPath.trim();
  if (hasDisallowedColon(trimmedInput)) {
    throw new Error('Blocked sensitive file path: NTFS Alternate Data Stream or colon in path is not allowed');
  }

  const resolvedInput = path.resolve(trimmedInput);
  const preReason = checkSensitivePath(resolvedInput);
  if (preReason) {
    throw new Error(`Blocked sensitive file path: ${preReason}`);
  }

  if (!fs.existsSync(resolvedInput)) {
    throw new Error(`File does not exist: ${resolvedInput}`);
  }

  const realPath = fs.realpathSync(resolvedInput);
  const realReason = checkSensitivePath(realPath);
  if (realReason) {
    throw new Error(`Blocked sensitive file path (resolved): ${realReason}`);
  }

  const stat = fs.statSync(realPath);
  if (!stat.isFile()) {
    throw new Error(`Path is not a regular file: ${realPath}`);
  }

  if (stat.size > maxBytes) {
    throw new Error(
      `File exceeds size limit (${stat.size} bytes > ${maxBytes} bytes max)`,
    );
  }

  return {
    realPath,
    size: stat.size,
    defaultName: sanitizeFilename(path.basename(realPath), 'upload.bin'),
  };
}

function isPrivateOrReservedIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 192 && b === 0) return true; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateOrReservedIp(ip) {
  const ipType = net.isIP(ip);
  if (ipType === 4) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (ipType === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::' || lower === '0:0:0:0:0:0:0:1') return true;
    // IPv4-mapped IPv6 ::ffff:a.b.c.d
    const v4Mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (v4Mapped) {
      return isPrivateOrReservedIpv4(v4Mapped[1]);
    }
    // Unique local fc00::/7, link-local fe80::/10, multicast ff00::/8
    if (/^(fc|fd|fe[89ab]|ff)/i.test(lower)) return true;
    return false;
  }
  return true;
}

/**
 * SSRF guard for fallback HTTP downloads from QQ file URLs.
 * Only allows http/https to public (non-loopback, non-RFC1918, non-link-local) IPs.
 */
export async function assertSafeDownloadUrl(urlStr) {
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new Error('Invalid download URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported download URL protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Download URL must not contain embedded credentials');
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost')) {
    throw new Error(`Blocked private/loopback download host: ${hostname}`);
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error(`Blocked private/reserved IP in download URL: ${hostname}`);
    }
    return parsed;
  }

  let records;
  try {
    records = await dns.lookup(hostname, { all: true });
  } catch (err) {
    throw new Error(`Failed to resolve download host ${hostname}: ${err.message}`);
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(`No DNS records found for download host: ${hostname}`);
  }

  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error(
        `Blocked download host ${hostname} resolving to private/reserved IP ${rec.address}`,
      );
    }
  }

  return parsed;
}

function allocateTargetPath(downloadsDir, desiredName) {
  fs.mkdirSync(downloadsDir, { recursive: true });
  const safeName = sanitizeFilename(desiredName, 'qq-file.bin');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const rand = crypto.randomBytes(3).toString('hex');
  const ext = path.extname(safeName);
  const stem = safeName.slice(0, safeName.length - ext.length);
  const finalName = `${stamp}_${rand}_${stem}${ext}`;
  const targetPath = path.resolve(downloadsDir, finalName);

  const resolvedDir = path.resolve(downloadsDir);
  if (
    !targetPath.toLowerCase().startsWith(resolvedDir.toLowerCase() + path.sep) &&
    targetPath.toLowerCase() !== resolvedDir.toLowerCase()
  ) {
    throw new Error('Computed download path escapes downloads directory');
  }

  return { targetPath, safeName };
}

/**
 * Copies a local file (e.g., returned by OneBot's get_file) into the plugin's
 * managed downloads directory, enforcing the size cap and computing SHA-256.
 */
export async function stageLocalFile(
  sourcePath,
  desiredName,
  { downloadsDir = DEFAULT_DOWNLOADS_DIR, maxBytes = DEFAULT_MAX_BYTES } = {},
) {
  if (!sourcePath || !fs.existsSync(sourcePath)) {
    throw new Error(`OneBot local file does not exist: ${sourcePath}`);
  }

  const preReason = checkSensitivePath(sourcePath);
  if (preReason) {
    throw new Error(`Blocked sensitive source file path: ${preReason}`);
  }

  const realSrc = fs.realpathSync(sourcePath);
  const realReason = checkSensitivePath(realSrc);
  if (realReason) {
    throw new Error(`Blocked sensitive source file path (resolved): ${realReason}`);
  }

  const stat = fs.statSync(realSrc);
  if (!stat.isFile()) {
    throw new Error(`OneBot local path is not a regular file: ${realSrc}`);
  }
  if (stat.size > maxBytes) {
    throw new Error(
      `Downloaded file exceeds size limit (${stat.size} bytes > ${maxBytes} bytes max)`,
    );
  }

  const { targetPath, safeName } = allocateTargetPath(
    downloadsDir,
    desiredName || path.basename(realSrc),
  );

  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    const reader = fs.createReadStream(realSrc);
    const writer = fs.createWriteStream(targetPath);
    reader.on('data', (chunk) => hash.update(chunk));
    reader.on('error', reject);
    writer.on('error', reject);
    writer.on('finish', resolve);
    reader.pipe(writer);
  });

  return {
    local_path: targetPath,
    file_name: safeName,
    file_size: stat.size,
    sha256: hash.digest('hex'),
  };
}

/**
 * Decodes an inline base64 file payload (returned by Lagrange / LLOneBot get_file)
 * into the managed downloads directory, enforcing the size cap and computing SHA-256.
 */
export async function stageBase64File(
  base64Input,
  desiredName,
  { downloadsDir = DEFAULT_DOWNLOADS_DIR, maxBytes = DEFAULT_MAX_BYTES } = {},
) {
  if (typeof base64Input !== 'string' || !base64Input.trim()) {
    throw new Error('Base64 file payload is empty');
  }

  let cleaned = base64Input.trim();
  const dataUriMatch = cleaned.match(/^data:[^;,]+;base64,(.+)$/is);
  if (dataUriMatch) {
    cleaned = dataUriMatch[1];
  }
  cleaned = cleaned.replace(/\s+/g, '');

  if (!cleaned) {
    throw new Error('Base64 file payload is empty');
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 === 1) {
    throw new Error('Invalid base64 file payload');
  }

  // Fast pre-check before allocating full decoded buffer
  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
  const estimatedBytes = Math.floor((cleaned.length * 3) / 4) - padding;
  if (estimatedBytes > maxBytes) {
    throw new Error(
      `Base64 file exceeds size limit (${estimatedBytes} bytes > ${maxBytes} bytes max)`,
    );
  }

  const buf = Buffer.from(cleaned, 'base64');
  if (buf.length > maxBytes) {
    throw new Error(
      `Base64 file exceeds size limit (${buf.length} bytes > ${maxBytes} bytes max)`,
    );
  }

  const { targetPath, safeName } = allocateTargetPath(downloadsDir, desiredName || 'qq-file.bin');
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  await fs.promises.writeFile(targetPath, buf);

  return {
    local_path: targetPath,
    file_name: safeName,
    file_size: buf.length,
    sha256,
  };
}

/**
 * Downloads a file from an SSRF-checked URL into the managed downloads directory,
 * enforcing redirect safety, timeout, and strict streaming byte cap.
 */
export async function downloadFromUrl(
  urlStr,
  desiredName,
  {
    downloadsDir = DEFAULT_DOWNLOADS_DIR,
    maxBytes = DEFAULT_MAX_BYTES,
    timeoutMs = 120_000,
    maxRedirects = 5,
  } = {},
) {
  let currentUrl = urlStr;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let response = null;
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      await assertSafeDownloadUrl(currentUrl);
      response = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        const loc = response.headers.get('location');
        if (!loc) {
          throw new Error(`HTTP ${response.status} redirect missing Location header`);
        }
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }
      break;
    }

    if (!response || !response.ok) {
      throw new Error(`HTTP download failed with status ${response?.status ?? 'unknown'}`);
    }

    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw new Error(
        `Remote file exceeds size limit (${contentLength} bytes > ${maxBytes} bytes max)`,
      );
    }

    const { targetPath, safeName } = allocateTargetPath(downloadsDir, desiredName);
    const hash = crypto.createHash('sha256');
    const writer = fs.createWriteStream(targetPath);
    let totalBytes = 0;

    try {
      if (!response.body) {
        throw new Error('Download response has no body');
      }
      for await (const chunk of response.body) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > maxBytes) {
          throw new Error(`Remote file exceeded size limit (${maxBytes} bytes max)`);
        }
        hash.update(buf);
        if (!writer.write(buf)) {
          await new Promise((resolve) => writer.once('drain', resolve));
        }
      }
      await new Promise((resolve, reject) => {
        writer.on('error', reject);
        writer.end(resolve);
      });
    } catch (err) {
      writer.destroy();
      try {
        if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
      } catch {
        // ignore cleanup error
      }
      throw err;
    }

    return {
      local_path: targetPath,
      file_name: safeName,
      file_size: totalBytes,
      sha256: hash.digest('hex'),
    };
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error(`HTTP download timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Generates a short UTF-8 text preview if the file looks like plain text, or null for binary files.
 */
export function generateTextPreview(filePath, maxChars = 2000) {
  try {
    const ext = path.extname(filePath).toLowerCase();
    const fd = fs.openSync(filePath, 'r');
    try {
      const sampleBuf = Buffer.alloc(Math.min(8192, maxChars * 4));
      const bytesRead = fs.readSync(fd, sampleBuf, 0, sampleBuf.length, 0);
      if (bytesRead === 0) return '';
      const slice = sampleBuf.subarray(0, bytesRead);

      // Binary check: NUL byte means binary
      if (slice.includes(0)) return null;

      if (!TEXT_PREVIEW_EXTENSIONS.has(ext)) {
        // Heuristic: reject if >10% non-printable ASCII control chars
        let controlCount = 0;
        for (let i = 0; i < slice.length; i += 1) {
          const b = slice[i];
          if (b < 32 && b !== 9 && b !== 10 && b !== 13) {
            controlCount += 1;
          }
        }
        if (controlCount / slice.length > 0.1) return null;
      }

      const text = slice.toString('utf8');
      if (text.length > maxChars) {
        return `${text.slice(0, maxChars)}\n...[truncated]`;
      }
      return text;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}
