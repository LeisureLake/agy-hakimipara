/**
 * 表情包库批量运维工具 (src/sticker-ops.js)
 *
 * 1. dHash (64-bit 感知差值哈希) 相似图去重：优先使用 ffmpeg 解码 9x8 灰度采样，
 *    无 ffmpeg 时内置 PNG 解码与结构字节降采样兜底；
 * 2. WebUI / 接口多图批量入库：自动魔数校验、体积限制、MD5 + dHash 去重并落盘至用户自定义表情目录；
 * 3. 批量自动打标：支持外部视觉模型回调或零成本离线语义词典/动静态特征补全标签与用途备注。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { resolveFfmpeg } from './voice-core.js';
import { sanitizeStickerText } from './sticker-lib.js';

const MAX_IMPORT_FILES = 30;
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

export function detectImageExtension(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return '';
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  // GIF: GIF87a / GIF89a
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return '.gif';
  // WEBP: RIFF....WEBP
  if (
    buf.toString('ascii', 0, 4) === 'RIFF'
    && buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return '.webp';
  }
  return '';
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * 纯 Node 内置标准 8-bit PNG 无损解码为 9x8 灰度矩阵（无第三方 sharp/canvas 依赖时的精准降级）。
 */
function tryDecodePngTo9x8Gray(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33) return null;
  if (detectImageExtension(buf) !== '.png') return null;
  try {
    let pos = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    const idatChunks = [];

    while (pos + 8 <= buf.length) {
      const len = buf.readUInt32BE(pos);
      const type = buf.toString('ascii', pos + 4, pos + 8);
      const dataStart = pos + 8;
      const dataEnd = dataStart + len;
      if (dataEnd + 4 > buf.length) break;
      if (type === 'IHDR' && len >= 13) {
        width = buf.readUInt32BE(dataStart);
        height = buf.readUInt32BE(dataStart + 4);
        bitDepth = buf[dataStart + 8];
        colorType = buf[dataStart + 9];
        interlace = buf[dataStart + 12];
      } else if (type === 'IDAT') {
        idatChunks.push(buf.subarray(dataStart, dataEnd));
      } else if (type === 'IEND') {
        break;
      }
      pos = dataEnd + 4;
    }

    if (!width || !height || width > 8192 || height > 8192 || bitDepth !== 8 || interlace !== 0 || idatChunks.length === 0) {
      return null;
    }
    const channelsMap = { 0: 1, 2: 3, 4: 2, 6: 4 };
    const bpp = channelsMap[colorType];
    if (!bpp) return null;

    const raw = zlib.inflateSync(Buffer.concat(idatChunks), { maxOutputLength: 32 * 1024 * 1024 });
    const stride = width * bpp;
    if (raw.length < (stride + 1) * height) return null;

    const pixels = new Uint8Array(width * height);
    let prevRow = new Uint8Array(stride);
    for (let y = 0; y < height; y += 1) {
      const rowOffset = y * (stride + 1);
      const filter = raw[rowOffset];
      const curRow = new Uint8Array(stride);
      for (let x = 0; x < stride; x += 1) {
        const val = raw[rowOffset + 1 + x];
        const a = x >= bpp ? curRow[x - bpp] : 0;
        const b = prevRow[x];
        const c = x >= bpp ? prevRow[x - bpp] : 0;
        if (filter === 0) curRow[x] = val;
        else if (filter === 1) curRow[x] = (val + a) & 0xff;
        else if (filter === 2) curRow[x] = (val + b) & 0xff;
        else if (filter === 3) curRow[x] = (val + ((a + b) >> 1)) & 0xff;
        else if (filter === 4) curRow[x] = (val + paethPredictor(a, b, c)) & 0xff;
        else return null;
      }
      for (let px = 0; px < width; px += 1) {
        const idx = px * bpp;
        let lum = 0;
        if (bpp === 1 || bpp === 2) lum = curRow[idx];
        else lum = Math.round(0.299 * curRow[idx] + 0.587 * curRow[idx + 1] + 0.114 * curRow[idx + 2]);
        pixels[y * width + px] = lum;
      }
      prevRow = curRow;
    }

    const out = new Uint8Array(9 * 8);
    for (let gy = 0; gy < 8; gy += 1) {
      const sy = Math.min(height - 1, Math.floor(((gy + 0.5) * height) / 8));
      for (let gx = 0; gx < 9; gx += 1) {
        const sx = Math.min(width - 1, Math.floor(((gx + 0.5) * width) / 9));
        out[gy * 9 + gx] = pixels[sy * width + sx];
      }
    }
    return out;
  } catch {
    return null;
  }
}

function buildFfmpegSpawnSpec(ffmpegPath, args) {
  const bin = String(ffmpegPath || '').trim();
  if (/\.(?:mjs|cjs|js)$/i.test(bin)) {
    return {
      command: process.execPath,
      args: [bin, ...args],
      options: { stdio: 'ignore', windowsHide: true, shell: false },
    };
  }
  if (process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(bin)) {
    const q = (s) => `"${String(s).replace(/"/g, '""')}"`;
    const cmdLine = `"${[q(bin), ...args.map(q)].join(' ')}"`;
    return {
      command: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', cmdLine],
      options: { stdio: 'ignore', windowsHide: true, shell: false, windowsVerbatimArguments: true },
    };
  }
  return {
    command: bin,
    args,
    options: { stdio: 'ignore', windowsHide: true, shell: false },
  };
}

function tryDecodeWithFfmpeg(buf, ffmpegPath) {
  if (!ffmpegPath || !Buffer.isBuffer(buf) || buf.length === 0) return null;
  const ext = detectImageExtension(buf) || '.png';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-dhash-'));
  const inFile = path.join(tmpDir, `in${ext}`);
  const outFile = path.join(tmpDir, 'out.gray');
  try {
    fs.writeFileSync(inFile, buf);
    const spec = buildFfmpegSpawnSpec(ffmpegPath, [
      '-y',
      '-v', 'error',
      '-i', inFile,
      '-frames:v', '1',
      '-vf', 'scale=9:8:flags=area,format=gray',
      '-f', 'rawvideo',
      outFile,
    ]);
    const res = spawnSync(spec.command, spec.args, { ...spec.options, timeout: 8000 });
    if (res.status === 0 && fs.existsSync(outFile)) {
      const raw = fs.readFileSync(outFile);
      if (raw.length >= 72) return raw.subarray(0, 72);
    }
  } catch {}
  finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
  return null;
}

async function tryDecodeWithFfmpegAsync(buf, ffmpegPath) {
  if (!ffmpegPath || !Buffer.isBuffer(buf) || buf.length === 0) return null;
  const ext = detectImageExtension(buf) || '.png';
  let tmpDir = '';
  try {
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hakimi-dhash-'));
    const inFile = path.join(tmpDir, `in${ext}`);
    const outFile = path.join(tmpDir, 'out.gray');
    await fs.promises.writeFile(inFile, buf);
    const spec = buildFfmpegSpawnSpec(ffmpegPath, [
      '-y',
      '-v', 'error',
      '-i', inFile,
      '-frames:v', '1',
      '-vf', 'scale=9:8:flags=area,format=gray',
      '-f', 'rawvideo',
      outFile,
    ]);
    const ok = await new Promise((resolve) => {
      let settled = false;
      const child = spawn(spec.command, spec.args, spec.options);
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { child.kill('SIGKILL'); } catch {}
        resolve(false);
      }, 8000);
      const finish = (success) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(success);
      };
      child.once('error', () => finish(false));
      child.once('close', (code) => finish(code === 0));
    });
    if (ok) {
      const raw = await fs.promises.readFile(outFile).catch(() => null);
      if (raw && raw.length >= 72) return raw.subarray(0, 72);
    }
  } catch {}
  finally {
    if (tmpDir) {
      await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
  return null;
}

function dhashHexFromGray72(gray72) {
  let bits = 0n;
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const left = gray72[row * 9 + col];
      const right = gray72[row * 9 + col + 1];
      bits = (bits << 1n) | (left > right ? 1n : 0n);
    }
  }
  return bits.toString(16).padStart(16, '0');
}

function fallbackByteGrid72(buf) {
  const start = Math.min(buf.length, 32);
  const span = Math.max(1, buf.length - start);
  const out = new Uint8Array(72);
  for (let i = 0; i < 72; i += 1) {
    const s = start + Math.floor((i * span) / 72);
    const e = Math.max(s + 1, start + Math.floor(((i + 1) * span) / 72));
    let sum = 0;
    const step = Math.max(1, Math.floor((e - s) / 16));
    let cnt = 0;
    for (let p = s; p < e; p += step) {
      sum += buf[p];
      cnt += 1;
    }
    out[i] = cnt > 0 ? Math.round(sum / cnt) : 0;
  }
  return out;
}

/**
 * 计算图片 64-bit 感知差值哈希 (16 位小写 hex)。
 * 优先走标准 PNG 解码 / ffmpeg 9x8 灰度采样；无可用解码器时回退字节均值分桶。
 */
export function computeImageDHash(buffer, { ffmpegPath = '' } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return '';
  const pngGray = tryDecodePngTo9x8Gray(buffer);
  if (pngGray) return dhashHexFromGray72(pngGray);

  const ff = ffmpegPath || resolveFfmpeg();
  const ffGray = ff ? tryDecodeWithFfmpeg(buffer, ff) : null;
  if (ffGray) return dhashHexFromGray72(ffGray);

  return dhashHexFromGray72(fallbackByteGrid72(buffer));
}

/**
 * 异步非阻塞版 64-bit 感知差值哈希计算（使用 execFile 避免阻塞主事件循环）。
 */
export async function computeImageDHashAsync(buffer, { ffmpegPath = '' } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return '';
  const pngGray = tryDecodePngTo9x8Gray(buffer);
  if (pngGray) return dhashHexFromGray72(pngGray);

  const ff = ffmpegPath || resolveFfmpeg();
  const ffGray = ff ? await tryDecodeWithFfmpegAsync(buffer, ff) : null;
  if (ffGray) return dhashHexFromGray72(ffGray);

  return dhashHexFromGray72(fallbackByteGrid72(buffer));
}

export function hammingDistanceHex(a, b) {
  const ha = String(a || '').trim().toLowerCase();
  const hb = String(b || '').trim().toLowerCase();
  if (!/^[0-9a-f]{16}$/.test(ha) || !/^[0-9a-f]{16}$/.test(hb)) return 64;
  let xor = BigInt(`0x${ha}`) ^ BigInt(`0x${hb}`);
  let dist = 0;
  while (xor > 0n) {
    xor &= xor - 1n;
    dist += 1;
  }
  return dist;
}

function scoreKeepPriority(entry) {
  let score = (Number(entry?.useCount) || 0) * 10;
  if (entry?.source === 'manual') score += 5;
  if (entry?.localNote) score += 4;
  if (entry?.desc) score += 2;
  if (Array.isArray(entry?.tags)) score += Math.min(5, entry.tags.length);
  return score;
}

/**
 * 按 MD5 与 dHash 汉明距离聚类检测重复表情包。
 */
export function findDuplicateStickers(entries = [], { maxDistance = 6 } = {}) {
  const parsedDist = Number(maxDistance);
  const threshold = Math.min(16, Math.max(0, Math.round(Number.isFinite(parsedDist) ? parsedDist : 6)));
  const list = Array.isArray(entries) ? entries.filter((e) => e && e.id) : [];
  const sorted = [...list].sort((a, b) => scoreKeepPriority(b) - scoreKeepPriority(a));

  const kept = [];
  const groupMap = new Map();
  let totalDuplicates = 0;

  for (const item of sorted) {
    const md5 = String(item.md5 || '').trim().toUpperCase();
    const dhash = String(item.dhash || '').trim().toLowerCase();
    let matchedKeep = null;
    let matchReason = '';
    let matchDistance = 0;

    for (const anchor of kept) {
      if (md5 && anchor.md5 && md5 === anchor.md5) {
        matchedKeep = anchor;
        matchReason = 'md5_exact';
        matchDistance = 0;
        break;
      }
      if (/^[0-9a-f]{16}$/.test(dhash) && /^[0-9a-f]{16}$/.test(anchor.dhash || '')) {
        const dist = hammingDistanceHex(dhash, anchor.dhash);
        if (dist <= threshold) {
          matchedKeep = anchor;
          matchReason = dist === 0 ? 'dhash_exact' : 'dhash_similar';
          matchDistance = dist;
          break;
        }
      }
    }

    if (matchedKeep) {
      totalDuplicates += 1;
      let grp = groupMap.get(matchedKeep.id);
      if (!grp) {
        grp = {
          keepId: matchedKeep.id,
          keepDesc: matchedKeep.localNote || matchedKeep.desc || matchedKeep.id,
          duplicates: [],
        };
        groupMap.set(matchedKeep.id, grp);
      }
      grp.duplicates.push({
        id: item.id,
        desc: item.localNote || item.desc || item.id,
        reason: matchReason,
        distance: matchDistance,
      });
    } else {
      kept.push(item);
    }
  }

  return {
    totalScanned: list.length,
    uniqueCount: kept.length,
    totalDuplicates,
    maxDistance: threshold,
    groups: [...groupMap.values()],
  };
}

function sanitizePackSegment(pack) {
  const clean = String(pack || 'custom').trim().replace(/[^a-zA-Z0-9_\u4e00-\u9fff-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return clean || 'custom';
}

function sanitizeFileStem(name) {
  const base = path.basename(String(name || 'sticker')).replace(/\.[^.]+$/, '');
  const clean = base.replace(/[^\w\u4e00-\u9fff.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48);
  return clean || 'sticker';
}

/**
 * 批量校验、dHash 去重并入库用户上传的多张表情包。
 */
export function importStickerBatch({
  files = [],
  pack = 'custom',
  userStickersDir,
  existingEntries = [],
  maxDistance = 6,
  ffmpegPath = '',
} = {}) {
  if (!userStickersDir) throw new Error('userStickersDir 不能为空');
  const safePack = sanitizePackSegment(pack);
  const targetDir = path.join(path.resolve(userStickersDir), safePack);
  fs.mkdirSync(targetDir, { recursive: true });

  const inputList = Array.isArray(files) ? files.slice(0, MAX_IMPORT_FILES) : [];
  const parsedDist = Number(maxDistance);
  const threshold = Math.min(16, Math.max(0, Math.round(Number.isFinite(parsedDist) ? parsedDist : 6)));
  const pool = [...(Array.isArray(existingEntries) ? existingEntries : [])];

  const imported = [];
  const skipped = [];

  for (let i = 0; i < inputList.length; i += 1) {
    const f = inputList[i];
    const origName = String(f?.name || `sticker-${i + 1}`);
    let buf = null;
    if (Buffer.isBuffer(f?.buffer)) {
      buf = f.buffer;
    } else if (typeof f?.dataBase64 === 'string' && f.dataBase64.trim()) {
      const b64 = f.dataBase64.replace(/^data:[^;]+;base64,/, '').trim();
      buf = Buffer.from(b64, 'base64');
    }
    if (!buf || buf.length === 0) {
      skipped.push({ name: origName, reason: 'empty_data' });
      continue;
    }
    if (buf.length > MAX_IMPORT_BYTES) {
      skipped.push({ name: origName, reason: 'too_large' });
      continue;
    }
    const ext = detectImageExtension(buf);
    if (!ext) {
      skipped.push({ name: origName, reason: 'unsupported_format' });
      continue;
    }

    const md5 = crypto.createHash('md5').update(buf).digest('hex').toUpperCase();
    const dhash = computeImageDHash(buf, { ffmpegPath });

    const dup = pool.find((e) => {
      if (e?.md5 && String(e.md5).toUpperCase() === md5) return true;
      if (dhash && e?.dhash && hammingDistanceHex(dhash, e.dhash) <= threshold) return true;
      return false;
    });
    if (dup) {
      skipped.push({ name: origName, reason: 'duplicate', duplicateOf: dup.id });
      continue;
    }

    const stem = sanitizeFileStem(origName);
    let fileName = `${stem}${ext}`;
    let outPath = path.join(targetDir, fileName);
    if (fs.existsSync(outPath)) {
      fileName = `${stem}_${md5.slice(0, 6).toLowerCase()}${ext}`;
      outPath = path.join(targetDir, fileName);
    }
    fs.writeFileSync(outPath, buf);

    const rel = `${safePack}/${fileName}`;
    const entry = {
      id: `local:${rel}`,
      resId: `local:${rel}`,
      url: `local://${rel}`,
      md5,
      dhash,
      desc: sanitizeStickerText(`${safePack} ${stem.replace(/[_-]+/g, ' ')}`, 120),
      tags: [safePack, ...stem.split(/[_-]+/).filter((t) => t && t.length <= 20)].slice(0, 8),
      source: 'manual',
      noteScope: 'global',
    };
    pool.push(entry);
    imported.push(entry);
  }

  return {
    pack: safePack,
    importedCount: imported.length,
    skippedCount: skipped.length,
    imported,
    skipped,
  };
}

/**
 * 异步非阻塞版批量校验、dHash 去重并入库表情包（热路径与 HTTP 路由专用，不阻塞主事件循环）。
 */
export async function importStickerBatchAsync({
  files = [],
  pack = 'custom',
  userStickersDir,
  existingEntries = [],
  maxDistance = 6,
  ffmpegPath = '',
} = {}) {
  if (!userStickersDir) throw new Error('userStickersDir 不能为空');
  const safePack = sanitizePackSegment(pack);
  const targetDir = path.join(path.resolve(userStickersDir), safePack);
  await fs.promises.mkdir(targetDir, { recursive: true });

  const inputList = Array.isArray(files) ? files.slice(0, MAX_IMPORT_FILES) : [];
  const parsedDist = Number(maxDistance);
  const threshold = Math.min(16, Math.max(0, Math.round(Number.isFinite(parsedDist) ? parsedDist : 6)));
  const pool = [...(Array.isArray(existingEntries) ? existingEntries : [])];

  const imported = [];
  const skipped = [];

  for (let i = 0; i < inputList.length; i += 1) {
    const f = inputList[i];
    const origName = String(f?.name || `sticker-${i + 1}`);
    let buf = null;
    if (Buffer.isBuffer(f?.buffer)) {
      buf = f.buffer;
    } else if (typeof f?.dataBase64 === 'string' && f.dataBase64.trim()) {
      const b64 = f.dataBase64.replace(/^data:[^;]+;base64,/, '').trim();
      buf = Buffer.from(b64, 'base64');
    }
    if (!buf || buf.length === 0) {
      skipped.push({ name: origName, reason: 'empty_data' });
      continue;
    }
    if (buf.length > MAX_IMPORT_BYTES) {
      skipped.push({ name: origName, reason: 'too_large' });
      continue;
    }
    const ext = detectImageExtension(buf);
    if (!ext) {
      skipped.push({ name: origName, reason: 'unsupported_format' });
      continue;
    }

    const md5 = crypto.createHash('md5').update(buf).digest('hex').toUpperCase();
    const dhash = await computeImageDHashAsync(buf, { ffmpegPath });

    const dup = pool.find((e) => {
      if (e?.md5 && String(e.md5).toUpperCase() === md5) return true;
      if (dhash && e?.dhash && hammingDistanceHex(dhash, e.dhash) <= threshold) return true;
      return false;
    });
    if (dup) {
      skipped.push({ name: origName, reason: 'duplicate', duplicateOf: dup.id });
      continue;
    }

    const stem = sanitizeFileStem(origName);
    let fileName = `${stem}${ext}`;
    let outPath = path.join(targetDir, fileName);
    const existsFirst = await fs.promises.access(outPath).then(() => true).catch(() => false);
    if (existsFirst) {
      fileName = `${stem}_${md5.slice(0, 6).toLowerCase()}${ext}`;
      outPath = path.join(targetDir, fileName);
    }
    await fs.promises.writeFile(outPath, buf);

    const rel = `${safePack}/${fileName}`;
    const entry = {
      id: `local:${rel}`,
      resId: `local:${rel}`,
      url: `local://${rel}`,
      md5,
      dhash,
      desc: sanitizeStickerText(`${safePack} ${stem.replace(/[_-]+/g, ' ')}`, 120),
      tags: [safePack, ...stem.split(/[_-]+/).filter((t) => t && t.length <= 20)].slice(0, 8),
      source: 'manual',
      noteScope: 'global',
    };
    pool.push(entry);
    imported.push(entry);
  }

  return {
    pack: safePack,
    importedCount: imported.length,
    skippedCount: skipped.length,
    imported,
    skipped,
  };
}

const KEYWORD_EMOTION_DICT = [
  [/笑|乐|草|哈哈|坏笑|滑稽|滑|开心|高兴|喜|欢/i, ['搞笑', '开心'], '群友发好笑内容或整活时接梗'],
  [/哭|泪|难受|emo|委屈|惨/i, ['委屈', '难过'], '吐槽翻车、被欺负或求安慰时使用'],
  [/怒|气|刀|锤|咬|打|拳/i, ['生气', '抗议'], '表达不满或开玩笑回怼时使用'],
  [/抱抱|贴贴|拥抱|安慰/i, ['抱抱', '安慰'], '安慰对方、表达想抱抱或亲近时使用'],
  [/猫|喵|哈基米|neko/i, ['可爱', '猫咪'], '卖萌、日常撒娇或自称猫猫时使用'],
  [/睡|困|晚安|摸鱼|躺/i, ['摸鱼', '犯困'], '熬夜、准备睡觉或摆烂时使用'],
  [/赞|好耶|棒|牛|6|酷|wink/i, ['点赞', '夸夸'], '赞同群友或庆祝好消息时使用'],
  [/吓|震惊|懵|问号|啊这|\?/i, ['震惊', '疑惑'], '遇到离谱发言或没看懂时追问'],
];

/**
 * 批量自动打标：跳过已有本地备注、用途且至少两个标签的条目；
 * 优先调用可选 `tagWithVision({ entry, buffer })`，否则走离线词典+动静态特征兜底。
 */
export async function runStickerBatchAutoTag({
  entries = [],
  readImageBuffer = null,
  tagWithVision = null,
  limit = 20,
} = {}) {
  const maxItems = Math.min(100, Math.max(1, Math.round(Number(limit) || 20)));
  const list = Array.isArray(entries) ? entries : [];
  const candidates = list.filter((e) => {
    if (!e || !e.id) return false;
    const hasNote = Boolean(String(e.localNote || '').trim());
    const hasRichTags = Array.isArray(e.tags) && e.tags.length >= 2;
    const hasUsage = Boolean(String(e.usage || '').trim());
    return !hasNote || !hasRichTags || !hasUsage;
  }).slice(0, maxItems);

  const updated = [];
  for (const entry of candidates) {
    let visionRes = null;
    if (typeof tagWithVision === 'function' && typeof readImageBuffer === 'function') {
      try {
        const media = await readImageBuffer(entry);
        if (media?.buffer) {
          visionRes = await tagWithVision({ entry, buffer: media.buffer, mime: media.mime || '' });
        }
      } catch {}
    }

    const baseText = [entry.desc, entry.localNote, entry.id, ...(Array.isArray(entry.tags) ? entry.tags : [])].join(' ');
    const tagsSet = new Set(Array.isArray(entry.tags) ? entry.tags : []);
    let note = String(entry.localNote || '').trim();
    let usage = String(entry.usage || '').trim();

    if (visionRes && typeof visionRes === 'object') {
      if (!note && visionRes.note) note = sanitizeStickerText(visionRes.note, 200);
      if (!usage && visionRes.usage) usage = sanitizeStickerText(visionRes.usage, 200);
      for (const t of (Array.isArray(visionRes.tags) ? visionRes.tags : [])) {
        const ct = sanitizeStickerText(t, 24);
        if (ct) tagsSet.add(ct);
      }
    }

    if (!note || tagsSet.size < 2 || !usage) {
      const needsTags = !note || tagsSet.size < 2;
      for (const [re, matchedTags, matchedUsage] of KEYWORD_EMOTION_DICT) {
        if (re.test(baseText)) {
          if (needsTags) for (const t of matchedTags) tagsSet.add(t);
          if (!usage) usage = matchedUsage;
        }
      }
      if (needsTags && /\.gif$/i.test(String(entry.id || ''))) tagsSet.add('动图');
      if (!note) {
        const cleanDesc = sanitizeStickerText(entry.desc || entry.id.replace(/^local:/, ''), 100);
        note = sanitizeStickerText(cleanDesc || '日常表情', 200);
      }
      if (!usage) usage = '日常接话配图，调节气氛';
      if (tagsSet.size === 0) tagsSet.add('日常');
    }

    const nextTags = [...tagsSet].slice(0, 12);
    entry.localNote = note;
    entry.usage = usage;
    entry.tags = nextTags;
    entry.updatedAt = new Date().toISOString();
    updated.push({
      id: entry.id,
      localNote: entry.localNote,
      tags: entry.tags,
      usage: entry.usage,
      mode: visionRes ? 'vision' : 'offline_heuristic',
    });
  }

  return {
    scanned: list.length,
    candidates: candidates.length,
    updatedCount: updated.length,
    updated,
  };
}
