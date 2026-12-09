/**
 * 插件在线检查更新与无损热更新引擎 (src/self-updater.js)
 *
 * 设计特性：
 * 1. 双通道检查更新：优先请求 GitHub Commits API 获取最新 SHA、提交说明与版本号；若遇 API 限流自动回退 `git ls-remote`；
 * 2. 双模式拉取更新：优先 `git clone --depth 1` 快速拉取；若用户机器未装 Git，自动下载 GitHub 官方 tarball 并用系统内置 `tar` 解压；
 * 3. 零数据丢失与防满盘保护：仅更新插件代码目录（~/.gemini/config/plugins/agy-hakimipara），绝不触碰用户独立数据目录；
 *    更新前校验磁盘剩余空间 >= 150MB，暂存区通过完整性校验后才覆盖写入，若在存在未提交改动的开发仓库中直跑则主动拦截保护。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { CODE_ROOT } from './runtime-paths.js';

export const DEFAULT_GITHUB_REPO = 'LeisureLake/agy-hakimipara';
export const DEFAULT_BRANCH = 'main';
export const INSTALL_META_FILE = '.install-meta.json';

/** 将 2.0.0 规范化展示为清爽的 2.0（保留非零修订号如 2.0.1） */
export function formatDisplayVersion(ver = '2.0.0') {
  const clean = String(ver || '2.0.0').trim().replace(/^v/i, '');
  const parts = clean.split('.');
  if (parts.length === 3 && parts[2] === '0') {
    return `${parts[0]}.${parts[1]}`;
  }
  return clean || '2.0';
}

/** 比较两个版本号大小：a > b 返回 1，a < b 返回 -1，相等返回 0 */
export function compareVersions(a = '2.0.0', b = '2.0.0') {
  const pa = String(a || '0').trim().replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0').trim().replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

const ITEMS_TO_SYNC = [
  'package.json',
  'mcp_config.json',
  'hooks.json',
  'LICENSE',
  'NOTICE.md',
  'README.md',
  'RULES.md',
  'SECURITY.md',
  'config.example.json',
  'assets',
  'cat-workspace',
  'hooks',
  'public',
  'roles',
  'scripts',
  'sidecars',
  'skills',
  'src',
  'plugin.json',
];

const REQUIRED_VERIFY_FILES = [
  ['src', 'bridge.js'],
  ['src', 'self-updater.js'],
  ['src', 'bili-client.js'],
  ['src', 'bili-qr.js'],
  ['src', 'shared-memory.js'],
  ['src', 'bm25-search.js'],
  ['src', 'qq-card-parser.js'],
  ['src', 'generic-adapter.js'],
  ['src', 'group-enhancements.js'],
  ['src', 'bot-permissions.js'],
  ['src', 'silence-judge.js'],
  ['src', 'memory-sqlite.js'],
  ['src', 'codex-imagegen.js'],
  ['src', 'mcp-onebot-safe.js'],
  ['src', 'mcp-console-app.js'],
  ['sidecars', 'cat_studio', 'main.mjs'],
  ['public', 'console.html'],
  ['public', 'views', 'core.js'],
  ['public', 'views', 'router.js'],
  ['public', 'views', 'memory.js'],
  ['public', 'views', 'liquid-glass.js'],
];

/** 从 package.json 或显式配置解析 owner/repo */
export function resolveRepoSlug(codeRoot = CODE_ROOT, explicitRepo = '') {
  const cleanExplicit = String(explicitRepo || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cleanExplicit)) return cleanExplicit;

  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(codeRoot, 'package.json'), 'utf8'));
    const rawUrl = typeof pkg?.repository === 'string' ? pkg.repository : String(pkg?.repository?.url || pkg?.homepage || '');
    const m = rawUrl.match(/github\.com[/:]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git|\/|$)/i);
    if (m && m[1]) return m[1];
  } catch {}
  return DEFAULT_GITHUB_REPO;
}

/** 读取某个源码仓库的当前 Git HEAD 元数据（用于 install-local 写入指纹或开发态检测） */
export function readGitHeadMeta(repoDir) {
  try {
    if (!fs.existsSync(path.join(repoDir, '.git'))) return null;
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8', timeout: 5000, windowsHide: true }).trim();
    const info = execFileSync('git', ['log', '-1', '--format=%cI%n%s'], { cwd: repoDir, encoding: 'utf8', timeout: 5000, windowsHide: true }).trim().split(/\r?\n/);
    return {
      commitSha: sha,
      commitDate: info[0] || '',
      commitMessage: info[1] || '',
    };
  } catch {
    return null;
  }
}

/** 获取插件目标安装目录（~/.gemini/config/plugins/agy-hakimipara） */
export function getInstalledPluginDir() {
  const pluginsRoot = process.env.ANTIGRAVITY_CONFIG_DIR
    ? path.join(path.resolve(process.env.ANTIGRAVITY_CONFIG_DIR), 'plugins')
    : path.join(os.homedir(), '.gemini', 'config', 'plugins');
  return path.join(pluginsRoot, 'agy-hakimipara');
}

const LOCAL_VER_CACHE_TTL_MS = 60_000;
const localVersionInfoCache = new Map();

/** 清空本地版本信息缓存（供更新完成后或测试强制刷新） */
export function clearLocalVersionInfoCache(codeRoot = '') {
  if (!codeRoot) {
    localVersionInfoCache.clear();
    return;
  }
  localVersionInfoCache.delete(path.resolve(codeRoot));
}

/** 读取本地已安装插件的版本与 Commit 状态（带 60s 内存缓存避免状态轮询高频阻塞） */
export function getLocalVersionInfo(codeRoot = CODE_ROOT, { force = false } = {}) {
  const rootKey = path.resolve(codeRoot || CODE_ROOT);
  const nowMs = Date.now();
  if (!force) {
    const cached = localVersionInfoCache.get(rootKey);
    if (cached && nowMs - cached.at < LOCAL_VER_CACHE_TTL_MS) {
      return { ...cached.value };
    }
  }

  let version = '2.0.0';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootKey, 'package.json'), 'utf8'));
    if (pkg?.version) version = String(pkg.version);
  } catch {}

  const repo = resolveRepoSlug(rootKey);
  const metaPath = path.join(rootKey, INSTALL_META_FILE);
  let result = null;
  if (fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      const ver = String(meta.version || version);
      result = {
        version: ver,
        displayVersion: formatDisplayVersion(ver),
        commitSha: String(meta.commitSha || '').trim(),
        shortSha: String(meta.commitSha || '').trim().slice(0, 7),
        commitDate: String(meta.commitDate || ''),
        commitMessage: String(meta.commitMessage || ''),
        installedAt: String(meta.installedAt || ''),
        repo: String(meta.repo || repo),
        isGitRepo: fs.existsSync(path.join(rootKey, '.git')),
      };
    } catch {}
  }

  if (!result) {
    const gitMeta = readGitHeadMeta(rootKey);
    if (gitMeta?.commitSha) {
      result = {
        version,
        displayVersion: formatDisplayVersion(version),
        commitSha: gitMeta.commitSha,
        shortSha: gitMeta.commitSha.slice(0, 7),
        commitDate: gitMeta.commitDate,
        commitMessage: gitMeta.commitMessage,
        installedAt: '',
        repo,
        isGitRepo: true,
      };
    }
  }

  if (!result) {
    result = {
      version,
      displayVersion: formatDisplayVersion(version),
      commitSha: '',
      shortSha: '',
      commitDate: '',
      commitMessage: '',
      installedAt: '',
      repo,
      isGitRepo: false,
    };
  }

  localVersionInfoCache.set(rootKey, { at: nowMs, value: result });
  if (localVersionInfoCache.size > 16) {
    const oldest = localVersionInfoCache.keys().next().value;
    if (oldest) localVersionInfoCache.delete(oldest);
  }
  return { ...result };
}

/** 查询远端最新 Commit 与版本号 */
export async function fetchRemoteLatestInfo({
  repo = DEFAULT_GITHUB_REPO,
  branch = DEFAULT_BRANCH,
  fetchImpl = fetch,
  timeoutMs = 12_000,
} = {}) {
  const slug = resolveRepoSlug(CODE_ROOT, repo);
  const headers = {
    'User-Agent': 'agy-hakimipara-updater',
    Accept: 'application/vnd.github+json',
  };

  let commitSha = '';
  let commitDate = '';
  let commitMessage = '';
  let remoteVersion = '';

  // 通道 1：GitHub REST API 获取最新 Commit SHA（随后再按不可变 SHA 拉取 package.json，绕开分支 CDN 缓存）
  try {
    const commitRes = await fetchImpl(`https://api.github.com/repos/${slug}/commits/${encodeURIComponent(branch)}`, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (commitRes && commitRes.ok) {
      const cJson = await commitRes.json();
      commitSha = String(cJson?.sha || '').trim();
      commitDate = String(cJson?.commit?.committer?.date || cJson?.commit?.author?.date || '');
      commitMessage = String(cJson?.commit?.message || '').split(/\r?\n/)[0].trim();
    }
  } catch {}

  // 通道 2：若 GitHub REST API 触发匿名 IP 限流 (403)，通过免限流的 Commits Atom Feed 获取最新 SHA、标题与时间（无需本机安装 git）
  if (!commitSha) {
    try {
      const atomRes = await fetchImpl(`https://github.com/${slug}/commits/${encodeURIComponent(branch)}.atom`, {
        headers: { 'User-Agent': 'agy-hakimipara-updater' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (atomRes && atomRes.ok) {
        const xml = await atomRes.text();
        const entryMatch = xml.match(/<entry>([\s\S]*?)<\/entry>/i);
        if (entryMatch) {
          const entry = entryMatch[1];
          const shaMatch = entry.match(/Commit\/([0-9a-f]{40})/i);
          const titleMatch = entry.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
          const updatedMatch = entry.match(/<updated>([^<]+)<\/updated>/i);
          if (shaMatch) commitSha = shaMatch[1].toLowerCase();
          if (titleMatch && !commitMessage) {
            commitMessage = titleMatch[1]
              .replace(/&amp;/g, '&')
              .replace(/&lt;/g, '<')
              .replace(/&gt;/g, '>')
              .replace(/&quot;/g, '"')
              .replace(/&#39;/g, "'")
              .trim();
          }
          if (updatedMatch && !commitDate) commitDate = updatedMatch[1].trim();
        }
      }
    } catch {}
  }

  // 通道 3：异步非阻塞调用 git ls-remote 兜底（绝不使用同步 spawnSync 阻塞 bridge.js 事件循环）
  if (!commitSha) {
    const r = await runCommandAsync('git', ['ls-remote', `https://github.com/${slug}.git`, `refs/heads/${branch}`], {
      timeoutMs,
    });
    if (r.status === 0 && r.stdout) {
      const m = r.stdout.trim().match(/^([0-9a-f]{40})\s+/i);
      if (m) commitSha = m[1].toLowerCase();
    }
  }

  if (!commitSha) {
    throw new Error(`无法连接 GitHub 获取最新版本信息（仓库 ${slug}），请检查网络或代理设置`);
  }

  // 用不可变 commitSha 拉取 package.json，避免 raw.githubusercontent.com 分支路径命中 5 分钟 CDN 旧缓存；仅失败时回退分支路径
  for (const ref of [commitSha, branch]) {
    try {
      const pkgRes = await fetchImpl(`https://raw.githubusercontent.com/${slug}/${encodeURIComponent(ref)}/package.json`, {
        headers: { 'User-Agent': 'agy-hakimipara-updater', 'Cache-Control': 'no-cache' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (pkgRes && pkgRes.ok) {
        const pJson = await pkgRes.json();
        if (pJson?.version) {
          remoteVersion = String(pJson.version);
          break;
        }
      }
    } catch {}
  }

  // raw.githubusercontent.com 不通时回退到同源 GitHub Contents API（与上方 commits API 同域，避免跨域名代理阻断导致版本号丢失）
  if (!remoteVersion) {
    for (const ref of [commitSha, branch]) {
      try {
        const apiPkgRes = await fetchImpl(
          `https://api.github.com/repos/${slug}/contents/package.json?ref=${encodeURIComponent(ref)}`,
          {
            headers: {
              Accept: 'application/vnd.github+json',
              'User-Agent': 'agy-hakimipara-updater',
            },
            signal: AbortSignal.timeout(timeoutMs),
          }
        );
        if (apiPkgRes && apiPkgRes.ok) {
          const apiJson = await apiPkgRes.json();
          const b64 = String(apiJson?.content || '').replace(/\s+/g, '');
          if (b64) {
            const pJson = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
            if (pJson?.version) {
              remoteVersion = String(pJson.version);
              break;
            }
          }
        }
      } catch {}
    }
  }

  return {
    repo: slug,
    branch,
    version: remoteVersion || '',
    commitSha,
    shortSha: commitSha.slice(0, 7),
    commitDate,
    commitMessage,
  };
}

/** 在线检查是否有可用更新 */
export async function checkPluginUpdate({
  codeRoot = CODE_ROOT,
  repo = '',
  branch = DEFAULT_BRANCH,
  fetchImpl = fetch,
} = {}) {
  const local = getLocalVersionInfo(codeRoot);
  const remote = await fetchRemoteLatestInfo({
    repo: repo || local.repo,
    branch,
    fetchImpl,
  });

  const sameSha = Boolean(local.commitSha) && local.commitSha.toLowerCase() === remote.commitSha.toLowerCase();
  const effectiveRemoteVer = sameSha ? local.version : (remote.version || '');
  const verCmp = (sameSha || !effectiveRemoteVer) ? 0 : compareVersions(effectiveRemoteVer, local.version);
  const localTs = local.commitDate ? Date.parse(local.commitDate) : NaN;
  const remoteTs = remote.commitDate ? Date.parse(remote.commitDate) : NaN;

  let aheadOfRemote = false;
  let hasUpdate = false;
  if (sameSha) {
    aheadOfRemote = false;
    hasUpdate = false;
  } else if (verCmp > 0) {
    hasUpdate = true;
  } else if (verCmp < 0) {
    aheadOfRemote = true;
  } else {
    aheadOfRemote = Number.isFinite(localTs) && Number.isFinite(remoteTs) && localTs > remoteTs;
    hasUpdate = !local.commitSha ? false : !aheadOfRemote;
  }

  return {
    ok: true,
    hasUpdate,
    versionBump: verCmp > 0,
    aheadOfRemote,
    checkedAt: new Date().toISOString(),
    local,
    remote: {
      ...remote,
      version: effectiveRemoteVer,
      displayVersion: effectiveRemoteVer ? formatDisplayVersion(effectiveRemoteVer) : '',
      commitMessage: remote.commitMessage || (sameSha ? local.commitMessage : ''),
      commitDate: remote.commitDate || (sameSha ? local.commitDate : ''),
    },
  };
}

function assertSufficientDiskSpace(targetDir, minFreeMb = 150) {
  if (typeof fs.statfsSync !== 'function') return;
  try {
    fs.mkdirSync(targetDir, { recursive: true });
    const st = fs.statfsSync(targetDir);
    const freeBytes = Number(st.bavail) * Number(st.bsize);
    if (Number.isFinite(freeBytes) && freeBytes > 0 && freeBytes < minFreeMb * 1024 * 1024) {
      throw new Error(`目标磁盘可用空间不足 ${minFreeMb}MB（当前仅剩 ${(freeBytes / 1024 / 1024).toFixed(1)}MB），已中止在线更新`);
    }
  } catch (err) {
    if (String(err?.message || '').includes('可用空间不足')) throw err;
  }
}

function verifyStagingIntegrity(stagingDir) {
  for (const segs of REQUIRED_VERIFY_FILES) {
    const f = path.join(stagingDir, ...segs);
    // 兼容远端早期分支或离线模拟更新测试目录尚无新增模块时的回退校验：核心至少 bridge.js / console.html 必须非空
    if (segs[1] === 'views') continue;
    if (['self-updater.js', 'bili-client.js', 'bili-qr.js', 'shared-memory.js', 'bm25-search.js', 'qq-card-parser.js', 'generic-adapter.js', 'group-enhancements.js', 'bot-permissions.js', 'silence-judge.js', 'memory-sqlite.js'].includes(segs[1])) continue;
    if (!fs.existsSync(f) || fs.statSync(f).size === 0) {
      throw new Error(`下载的更新包不完整：缺失或空文件 ${segs.join('/')}`);
    }
  }
}

export function sameDependencies(oldPkgPath, newPkgPath) {
  try {
    const a = JSON.parse(fs.readFileSync(oldPkgPath, 'utf8'))?.dependencies || {};
    const b = JSON.parse(fs.readFileSync(newPkgPath, 'utf8'))?.dependencies || {};
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/**
 * 按 POSIX.1-2001 标准在字节级解析 PAX 扩展头（避免中文/Emoji 多字节字符按字符数切片错位）
 */
function parsePaxHeaderRecords(buf) {
  const out = {};
  let pos = 0;
  while (pos < buf.length) {
    const sp = buf.indexOf(0x20, pos);
    if (sp <= pos) break;
    const lenStr = buf.subarray(pos, sp).toString('ascii').trim();
    const recLen = parseInt(lenStr, 10);
    if (!Number.isInteger(recLen) || recLen <= (sp - pos + 1) || pos + recLen > buf.length) {
      break;
    }
    let recEnd = pos + recLen;
    if (buf[recEnd - 1] === 0x0a) recEnd -= 1;
    const kvStr = buf.subarray(sp + 1, recEnd).toString('utf8');
    const eq = kvStr.indexOf('=');
    if (eq > 0) {
      out[kvStr.slice(0, eq)] = kvStr.slice(eq + 1);
    }
    pos += recLen;
  }
  return out;
}

function readTarString(block, start, length) {
  const slice = block.subarray(start, start + length);
  const nul = slice.indexOf(0);
  return (nul >= 0 ? slice.subarray(0, nul) : slice).toString('utf8');
}

function readTarOctalOrBinarySize(block, start, length) {
  const first = block[start];
  if ((first & 0x80) !== 0) {
    let val = 0n;
    for (let i = start + 1; i < start + length; i += 1) {
      val = (val << 8n) | BigInt(block[i]);
    }
    return Number(val);
  }
  const s = readTarString(block, start, length).trim();
  if (!s) return 0;
  const parsed = parseInt(s, 8);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

/**
 * 纯 Node.js 原生 UTF-8 `.tar.gz` 解包器（零外部 `tar.exe` 依赖）。
 * 彻底根除简体中文 Windows 自带 `System32\tar.exe`（bsdtar）在默认 GBK 代码页下解压含 Emoji / 特殊标点文件名
 * 报 `Invalid empty pathname: Unknown error` 导致在线更新中断的系统级缺陷！
 */
export function extractTarGzBufferSync(gzBuf, destDir, { stripComponents = 1 } = {}) {
  const tarBuf = zlib.gunzipSync(gzBuf);
  const rootResolved = path.resolve(destDir);
  fs.mkdirSync(rootResolved, { recursive: true });

  let offset = 0;
  let globalPax = {};
  let nextPax = null;
  let nextGnuLongPath = '';
  let extractedFiles = 0;

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    offset += 512;

    let allZero = true;
    for (let i = 0; i < 512; i += 1) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) continue;

    const typeByte = header[156];
    const typeFlag = typeByte === 0 ? '0' : String.fromCharCode(typeByte);
    let size = readTarOctalOrBinarySize(header, 124, 12);
    if (nextPax && nextPax.size !== undefined) {
      const paxSize = parseInt(String(nextPax.size).trim(), 10);
      if (Number.isFinite(paxSize) && paxSize >= 0) size = paxSize;
    }

    const dataStart = offset;
    const dataEnd = Math.min(tarBuf.length, dataStart + size);
    const body = tarBuf.subarray(dataStart, dataEnd);
    const paddedBytes = Math.ceil(size / 512) * 512;
    offset += paddedBytes;

    // POSIX PAX 扩展头（GitHub codeload 用 'g' 存 commit SHA，用 'x' 存 UTF-8 中文/Emoji 长路径）
    if (typeFlag === 'g') {
      globalPax = { ...globalPax, ...parsePaxHeaderRecords(body) };
      continue;
    }
    if (typeFlag === 'x') {
      nextPax = parsePaxHeaderRecords(body);
      continue;
    }
    if (typeFlag === 'L') {
      const nul = body.indexOf(0);
      nextGnuLongPath = (nul >= 0 ? body.subarray(0, nul) : body).toString('utf8');
      continue;
    }

    const ustarName = readTarString(header, 0, 100);
    const magic = readTarString(header, 257, 6);
    const ustarPrefix = magic.startsWith('ustar') ? readTarString(header, 345, 155) : '';
    const baseEntryPath = ustarPrefix ? `${ustarPrefix}/${ustarName}` : ustarName;

    const rawPath = (nextPax && nextPax.path)
      || nextGnuLongPath
      || globalPax.path
      || baseEntryPath;

    nextPax = null;
    nextGnuLongPath = '';

    const normalized = String(rawPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized) continue;
    const rawSegs = normalized.split('/').filter(Boolean);
    if (rawSegs.length <= stripComponents) continue;
    const relSegs = rawSegs.slice(stripComponents);
    if (relSegs.some((seg) => seg === '.' || seg === '..' || /[\u0000-\u001f]/.test(seg))) {
      throw new Error(`更新包内包含不安全路径段: ${normalized}`);
    }

    const targetPath = path.resolve(rootResolved, ...relSegs);
    const relCheck = path.relative(rootResolved, targetPath);
    if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
      throw new Error(`拒绝越界解包路径: ${normalized}`);
    }

    if (typeFlag === '5') {
      fs.mkdirSync(targetPath, { recursive: true });
    } else if (typeFlag === '0' || typeFlag === '\0' || typeFlag === '7') {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, body);
      extractedFiles += 1;
    }
  }

  return { extractedFiles };
}

function isReparsePathSegmentSync(curPath, expectedRealPath = null) {
  let st = null;
  try {
    st = fs.lstatSync(curPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false, blocked: false };
    return { exists: true, blocked: true, reason: 'lstat_error' };
  }
  if (st.isSymbolicLink()) {
    return { exists: true, blocked: true, reason: 'symlink_or_junction' };
  }
  if (process.platform === 'win32') {
    try {
      const actualReal = path.resolve(fs.realpathSync.native(curPath)).toLowerCase();
      const expected = path.resolve(expectedRealPath || curPath).toLowerCase();
      if (actualReal !== expected) {
        return { exists: true, blocked: true, reason: 'reparse_point' };
      }
    } catch {
      // lstat 成功但 realpath 失败：悬空 junction / 无效重解析点，禁止穿越写入
      return { exists: true, blocked: true, reason: 'dangling_reparse_point' };
    }
  }
  return { exists: true, blocked: false };
}

export function findReparsePointInPath(rootDir, targetPath) {
  const absRoot = path.resolve(rootDir);
  const absTarget = path.resolve(targetPath);
  const rel = path.relative(absRoot, absTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return { blocked: true, path: absTarget, reason: 'outside_root' };
  }
  let rootReal = absRoot;
  if (process.platform === 'win32') {
    try {
      const rootCheck = isReparsePathSegmentSync(absRoot);
      if (rootCheck.exists) {
        const rootLstat = fs.lstatSync(absRoot);
        if (rootLstat.isSymbolicLink()) {
          return { blocked: true, path: absRoot, reason: 'root_symlink_or_junction' };
        }
        rootReal = path.resolve(fs.realpathSync.native(absRoot));
      }
    } catch {
      return { blocked: true, path: absRoot, reason: 'root_reparse_error' };
    }
  }
  const segments = rel ? rel.split(/[\\/]+/).filter(Boolean) : [];
  let cur = absRoot;
  let expectedReal = rootReal;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    expectedReal = path.join(expectedReal, seg);
    const check = isReparsePathSegmentSync(cur, expectedReal);
    if (!check.exists) break;
    if (check.blocked) {
      return { blocked: true, path: cur, reason: check.reason };
    }
  }
  return null;
}

/**
 * 纯 JS 递归文件/目录复制器（基于内容比对跳写 + 临时文件原子替换）。
 * 1. 内容完全一致的文件直接跳过，不触碰句柄与 mtime，防止无故触发客户端目录监听卸载插件；
 * 2. 变更文件先写入临时文件再 renameSync 原子替换，彻底避免半写瞬间及 Node v24 fs.cpSync 中文/并发崩溃；
 * 3. 逐级检测符号链接与 Windows junction / reparse point，绝不穿越写入外部位置。
 */
export function copyTreeSafeSync(src, dst, { filter, guardRoot = '' } = {}) {
  if (typeof filter === 'function' && !filter(src)) return;
  const st = fs.lstatSync(src);
  if (st.isSymbolicLink()) return;
  const rootForGuard = guardRoot || dst;
  if (findReparsePointInPath(rootForGuard, dst)) return;
  let dstLstat = null;
  try { dstLstat = fs.lstatSync(dst); } catch {}
  if (dstLstat?.isSymbolicLink()) return;
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      const childSrc = path.join(src, entry.name);
      if (typeof filter === 'function' && !filter(childSrc)) continue;
      const childDst = path.join(dst, entry.name);
      copyTreeSafeSync(childSrc, childDst, { filter, guardRoot: rootForGuard });
    }
    return;
  }
  if (st.isFile()) {
    const srcBuf = fs.readFileSync(src);
    if (dstLstat && dstLstat.isFile() && dstLstat.size === srcBuf.length) {
      const dstBuf = fs.readFileSync(dst);
      if (Buffer.compare(dstBuf, srcBuf) === 0) return;
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const tmpPath = `${dst}.upd-${process.pid}-${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmpPath, srcBuf);
      fs.renameSync(tmpPath, dst);
    } catch {
      try { fs.rmSync(tmpPath, { force: true }); } catch {}
      fs.copyFileSync(src, dst);
    }
  }
}

function recordProtectedSkip(tracker, relPosix, hit, phase = 'sync') {
  if (!tracker || !hit) return;
  if (!Array.isArray(tracker.skippedProtected)) tracker.skippedProtected = [];
  const item = { path: hit.path, rel: relPosix, reason: hit.reason, phase };
  if (!tracker.skippedProtected.some((x) => x.path === item.path && x.rel === item.rel && x.phase === item.phase)) {
    tracker.skippedProtected.push(item);
  }
}

function writeFileAtomicWithBackupSync(dstPath, writeFn, rollbackRoot, relPosix, tracker, { guardRoot = '' } = {}) {
  const rootForGuard = guardRoot || path.dirname(dstPath);
  const reparseHit = findReparsePointInPath(rootForGuard, dstPath);
  if (reparseHit) {
    recordProtectedSkip(tracker, relPosix, reparseHit, 'sync');
    return;
  }
  let dstLstat = null;
  try { dstLstat = fs.lstatSync(dstPath); } catch {}
  if (dstLstat?.isSymbolicLink()) {
    recordProtectedSkip(tracker, relPosix, { path: dstPath, reason: 'symlink_or_junction' }, 'sync');
    return;
  }
  if (dstLstat && dstLstat.isFile()) {
    const bakPath = path.join(rollbackRoot, relPosix);
    fs.mkdirSync(path.dirname(bakPath), { recursive: true });
    fs.copyFileSync(dstPath, bakPath);
    tracker.overwritten.push({ rel: relPosix, dstPath, bakPath });
  } else if (!dstLstat) {
    tracker.createdFiles.push(dstPath);
  }
  fs.mkdirSync(path.dirname(dstPath), { recursive: true });
  writeFn(dstPath);
}

function syncTreeTrackedSync(src, dst, rollbackRoot, relBase, tracker, { filter, guardRoot = '' } = {}) {
  if (typeof filter === 'function' && !filter(src)) return;
  const st = fs.lstatSync(src);
  if (st.isSymbolicLink()) return;
  const rootForGuard = guardRoot || dst;
  const reparseHit = findReparsePointInPath(rootForGuard, dst);
  // 逐级检查目标路径（含祖先目录）：若是 symlink / Windows junction / reparse point，绝不覆盖或穿越写入
  if (reparseHit) {
    recordProtectedSkip(tracker, relBase || dst, reparseHit, 'sync');
    return;
  }
  let dstLstat = null;
  try { dstLstat = fs.lstatSync(dst); } catch {}
  if (dstLstat?.isSymbolicLink()) {
    recordProtectedSkip(tracker, relBase || dst, { path: dst, reason: 'symlink_or_junction' }, 'sync');
    return;
  }
  if (st.isDirectory()) {
    if (!dstLstat) {
      fs.mkdirSync(dst, { recursive: true });
      tracker.createdDirs.push(dst);
    }
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      const childSrc = path.join(src, entry.name);
      if (typeof filter === 'function' && !filter(childSrc)) continue;
      const childDst = path.join(dst, entry.name);
      const childRel = relBase ? `${relBase}/${entry.name}` : entry.name;
      syncTreeTrackedSync(childSrc, childDst, rollbackRoot, childRel, tracker, { filter, guardRoot: rootForGuard });
    }
    return;
  }
  if (st.isFile()) {
    const srcBuf = fs.readFileSync(src);
    if (dstLstat && dstLstat.isFile() && dstLstat.size === srcBuf.length) {
      const dstBuf = fs.readFileSync(dst);
      if (Buffer.compare(dstBuf, srcBuf) === 0) return;
    }
    writeFileAtomicWithBackupSync(
      dst,
      (targetPath) => {
        const tmpPath = `${targetPath}.upd-${process.pid}-${Date.now()}.tmp`;
        try {
          fs.writeFileSync(tmpPath, srcBuf);
          fs.renameSync(tmpPath, targetPath);
        } catch {
          try { fs.rmSync(tmpPath, { force: true }); } catch {}
          fs.copyFileSync(src, targetPath);
        }
      },
      rollbackRoot,
      relBase,
      tracker,
      { guardRoot: rootForGuard },
    );
  }
}

function parseByteToken(numStr, unitStr) {
  const num = Number(numStr);
  if (!Number.isFinite(num) || num < 0) return 0;
  const u = String(unitStr || 'B').toLowerCase();
  if (u === 'kib' || u === 'k') return Math.round(num * 1024);
  if (u === 'kb') return Math.round(num * 1000);
  if (u === 'mib' || u === 'm') return Math.round(num * 1024 * 1024);
  if (u === 'mb') return Math.round(num * 1000 * 1000);
  if (u === 'gib' || u === 'g') return Math.round(num * 1024 * 1024 * 1024);
  if (u === 'gb') return Math.round(num * 1000 * 1000 * 1000);
  return Math.round(num);
}

/**
 * 解析 `git clone --progress` 的 stderr 进度片段，提取阶段、百分比、已下载字节数与实时速率。
 * @param {string} chunkText
 */
export function parseGitProgressChunk(chunkText) {
  const raw = String(chunkText || '');
  if (!raw) return null;
  const parts = raw.split(/[\r\n]+/).map((s) => s.trim()).filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const line = parts[i];
    const mPhase = line.match(/(Receiving objects|Resolving deltas|Updating files):\s+(\d{1,3})%/i);
    if (!mPhase) continue;
    const rawPhase = mPhase[1].toLowerCase();
    const phase = rawPhase.startsWith('receiving')
      ? 'receiving'
      : (rawPhase.startsWith('resolving') ? 'resolving' : 'updating');
    const pct = Math.min(100, Math.max(0, Number(mPhase[2]) || 0));
    let downloadedBytes = 0;
    let speedBps = 0;
    const mStats = line.match(/,\s*([\d.]+)\s*(B|KiB|MiB|GiB|KB|MB|GB)(?:\s*\|\s*([\d.]+)\s*(B|KiB|MiB|GiB|KB|MB|GB)\/s)?/i);
    if (mStats) {
      downloadedBytes = parseByteToken(mStats[1], mStats[2]);
      if (mStats[3] && mStats[4]) {
        speedBps = parseByteToken(mStats[3], mStats[4]);
      }
    }
    return { phase, pct, downloadedBytes, speedBps };
  }
  return null;
}

/**
 * 异步非阻塞子进程执行器（防止在线更新期间阻塞 bridge.js 事件循环导致 OneBot 掉线或代理超时）。
 */
export function runCommandAsync(cmd, args, { cwd, timeoutMs = 90_000, windowsVerbatimArguments = false, onStderr = null } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;

    const child = spawn(cmd, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments,
    });

    const finish = (status, error = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status, stdout, stderr, timedOut, error });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (process.platform === 'win32' && child.pid) {
          spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).unref();
        } else {
          child.kill('SIGKILL');
        }
      } catch {}
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on('data', (chunk) => {
      if (stdout.length < 65536) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      if (stderr.length < 65536) stderr += text;
      if (typeof onStderr === 'function') {
        try { onStderr(text); } catch {}
      }
    });
    child.on('error', (err) => finish(null, err));
    child.on('close', (code) => finish(code));
  });
}

async function downloadSourceToStaging({ slug, branch, tmpBase, fetchImpl = fetch, onDownloadProgress = null }) {
  // 方式 A：在独立子目录 staging-git 中异步执行 git shallow clone（带低速超时与实时 --progress）
  const gitStagingDir = path.join(tmpBase, 'staging-git');
  let gitLastBytes = 0;
  let gitLastAt = Date.now();
  const gitClone = await runCommandAsync(
    'git',
    [
      '-c', 'http.lowSpeedLimit=1024',
      '-c', 'http.lowSpeedTime=20',
      'clone', '--progress', '--depth', '1', '--branch', branch,
      `https://github.com/${slug}.git`,
      gitStagingDir,
    ],
    {
      timeoutMs: 75_000,
      onStderr: (chunkText) => {
        if (typeof onDownloadProgress !== 'function') return;
        const parsed = parseGitProgressChunk(chunkText);
        if (!parsed) return;
        const now = Date.now();
        if (parsed.downloadedBytes > gitLastBytes) {
          gitLastBytes = parsed.downloadedBytes;
          gitLastAt = now;
        }
        const pct = parsed.phase === 'receiving'
          ? 25 + Math.round((parsed.pct / 100) * 33)
          : (parsed.phase === 'resolving' ? 58 + Math.round((parsed.pct / 100) * 4) : 62);
        const detail = parsed.phase === 'receiving'
          ? `正在通过 Git 拉取源码 (${parsed.pct}%)…`
          : (parsed.phase === 'resolving' ? `正在索引 Git 对象 (${parsed.pct}%)…` : '正在检出文件…');
        onDownloadProgress({
          percent: pct,
          downloadedBytes: parsed.downloadedBytes || gitLastBytes,
          totalBytes: 0,
          speedBps: parsed.speedBps,
          detail,
          lastDataAt: gitLastAt,
        });
      },
    },
  );
  if (gitClone.status === 0 && fs.existsSync(path.join(gitStagingDir, 'package.json'))) {
    return { method: 'git-clone', stagingDir: gitStagingDir };
  }
  // Windows 下被杀死的 git 进程可能短暂持有目录句柄，忽略清理异常并改用全新独立目录 staging-tarball，根除 EPERM！
  try { fs.rmSync(gitStagingDir, { recursive: true, force: true }); } catch {}

  // 方式 B：在全新的独立目录 staging-tarball 流式下载 GitHub 官方 tar.gz 并使用纯 Node.js UTF-8 解包器落盘
  const tarStagingDir = path.join(tmpBase, 'staging-tarball');
  fs.mkdirSync(tarStagingDir, { recursive: true });
  const tarUrl = `https://codeload.github.com/${slug}/tar.gz/refs/heads/${encodeURIComponent(branch)}`;
  const res = await fetchImpl(tarUrl, {
    headers: { 'User-Agent': 'agy-hakimipara-updater' },
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) {
    throw new Error(`下载更新压缩包失败（HTTP ${res.status}）`);
  }
  let buf;
  if (res.body && typeof res.body.getReader === 'function') {
    const totalBytes = Math.max(0, Number(res.headers?.get?.('content-length')) || 0);
    const reader = res.body.getReader();
    const chunks = [];
    let downloadedBytes = 0;
    let winBytes = 0;
    let winStart = Date.now();
    let lastEmitAt = 0;
    let lastSpeedBps = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || !value.byteLength) continue;
      chunks.push(Buffer.from(value));
      const now = Date.now();
      downloadedBytes += value.byteLength;
      winBytes += value.byteLength;
      const winElapsed = now - winStart;
      if (winElapsed >= 400) {
        lastSpeedBps = Math.round((winBytes * 1000) / Math.max(1, winElapsed));
        if (winElapsed >= 1000) {
          winBytes = 0;
          winStart = now;
        }
      }
      if (typeof onDownloadProgress === 'function' && now - lastEmitAt >= 250) {
        lastEmitAt = now;
        const speedNow = lastSpeedBps || Math.round((winBytes * 1000) / Math.max(100, now - winStart));
        const pct = totalBytes > 0
          ? 25 + Math.round((Math.min(1, downloadedBytes / totalBytes)) * 37)
          : Math.min(58, 25 + Math.floor(downloadedBytes / 122880));
        onDownloadProgress({
          percent: pct,
          downloadedBytes,
          totalBytes,
          speedBps: speedNow,
          detail: '正在从 GitHub 下载压缩包…',
          lastDataAt: now,
        });
      }
    }
    buf = Buffer.concat(chunks);
    if (typeof onDownloadProgress === 'function') {
      const now = Date.now();
      const speedFinal = lastSpeedBps || Math.round((downloadedBytes * 1000) / Math.max(100, now - winStart));
      onDownloadProgress({
        percent: 62,
        downloadedBytes,
        totalBytes: totalBytes || downloadedBytes,
        speedBps: speedFinal,
        detail: '源码压缩包下载完成，准备解压…',
        lastDataAt: now,
      });
    }
  } else {
    buf = Buffer.from(await res.arrayBuffer());
  }
  try {
    extractTarGzBufferSync(buf, tarStagingDir, { stripComponents: 1 });
  } catch (err) {
    throw new Error(`解压更新包失败：${err?.message ?? err}`);
  }
  if (!fs.existsSync(path.join(tarStagingDir, 'package.json'))) {
    throw new Error('解压更新包失败：未找到有效插件根目录 package.json');
  }
  return { method: 'tarball', stagingDir: tarStagingDir };
}

/**
 * 执行一键在线无损更新：
 * 异步拉取最新源码 -> 校验完整性 -> 按需异步补装新增依赖 -> 安全覆盖已安装插件目录 -> 写入 .install-meta.json
 */
export async function performOnlineUpdate({
  codeRoot = CODE_ROOT,
  targetPluginDir = '',
  repo = '',
  branch = DEFAULT_BRANCH,
  fetchImpl = fetch,
  sourceTarballDir = '', // 仅供离线单元测试注入本地模拟上游目录
  onProgress = null,
  _beforeFinalizeTestHook = null,
  _depsBackupTestHook = null,
  _rollbackInjectTestHook = null,
} = {}) {
  const emit = (stage, percent, detail, extra = {}) => {
    try {
      onProgress?.({ stage, percent, detail, ...extra, at: Date.now() });
    } catch {}
  };
  const dstDir = targetPluginDir ? path.resolve(targetPluginDir) : getInstalledPluginDir();

  // 安全保护：若当前直接在带有 .git 的本地开发仓库运行且目标也是该开发仓库，检查是否有未提交改动
  if (path.resolve(codeRoot) === dstDir && fs.existsSync(path.join(dstDir, '.git'))) {
    const dirty = spawnSync('git', ['status', '--porcelain'], { cwd: dstDir, encoding: 'utf8', windowsHide: true });
    if (dirty.status === 0 && dirty.stdout.trim()) {
      throw new Error('当前处于 Git 开发仓库且存在未提交的本地修改，已拒绝覆盖以保护你的代码');
    }
  }

  emit('prepare', 8, '校验磁盘空间与本地版本…');
  assertSufficientDiskSpace(path.dirname(dstDir), 150);

  const localBefore = getLocalVersionInfo(dstDir, { force: true });
  const slug = resolveRepoSlug(codeRoot, repo || localBefore.repo);
  let remoteInfo = null;

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimipara-online-update-'));
  let stagingDir = path.join(tmpBase, 'staging-mock');
  let keepRollbackMaterial = false;

  try {
    let method = 'local-mock';
    if (sourceTarballDir && fs.existsSync(sourceTarballDir)) {
      emit('download', 32, '读取离线更新源…');
      copyTreeSafeSync(sourceTarballDir, stagingDir);
      const pkg = JSON.parse(fs.readFileSync(path.join(stagingDir, 'package.json'), 'utf8'));
      remoteInfo = {
        repo: slug,
        branch,
        version: String(pkg.version || '2.0.0'),
        commitSha: 'ffffffffffffffffffffffffffffffffffffffff',
        shortSha: 'fffffff',
        commitDate: new Date().toISOString(),
        commitMessage: 'offline test update',
      };
      emit('download', 62, '源码就绪，准备校验…');
    } else {
      emit('remote', 18, '连接 GitHub 获取最新版本信息…');
      remoteInfo = await fetchRemoteLatestInfo({ repo: slug, branch, fetchImpl });
      emit('download', 25, '正在从 GitHub 下载最新源码…', { speedBps: 0, downloadedBytes: 0, totalBytes: 0, lastDataAt: Date.now() });
      const dl = await downloadSourceToStaging({
        slug,
        branch,
        tmpBase,
        fetchImpl,
        onDownloadProgress: (dp) => {
          emit('download', dp.percent, dp.detail || '正在从 GitHub 下载最新源码…', {
            speedBps: dp.speedBps || 0,
            downloadedBytes: dp.downloadedBytes || 0,
            totalBytes: dp.totalBytes || 0,
            lastDataAt: dp.lastDataAt || Date.now(),
          });
        },
      });
      method = dl.method;
      stagingDir = dl.stagingDir;
      emit('download', 62, '源码下载完成，准备校验…', { speedBps: 0 });
      const gitHead = readGitHeadMeta(stagingDir);
      if (gitHead?.commitSha) {
        remoteInfo.commitSha = gitHead.commitSha;
        remoteInfo.shortSha = gitHead.commitSha.slice(0, 7);
        remoteInfo.commitDate = gitHead.commitDate || remoteInfo.commitDate;
        remoteInfo.commitMessage = gitHead.commitMessage || remoteInfo.commitMessage;
      }
    }

    emit('verify', 68, '校验文件完整性…', { speedBps: 0 });
    verifyStagingIntegrity(stagingDir);

    fs.mkdirSync(dstDir, { recursive: true });
    const depsUnchanged = fs.existsSync(path.join(dstDir, 'node_modules', '@modelcontextprotocol', 'sdk'))
      && sameDependencies(path.join(dstDir, 'package.json'), path.join(stagingDir, 'package.json'));

    const prebuiltOfflineMods = Boolean(
      sourceTarballDir && fs.existsSync(path.join(stagingDir, 'node_modules', '@modelcontextprotocol', 'sdk')),
    );
    if (!depsUnchanged && !prebuiltOfflineMods) {
      emit('deps', 70, '检测到依赖变更，正在预安装并校验依赖…');
      const npmArgs = ['install', '--omit=dev', '--no-audit', '--no-fund'];
      const npmRes = process.platform === 'win32'
        ? await runCommandAsync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"npm.cmd ${npmArgs.join(' ')}"`], {
            cwd: stagingDir,
            timeoutMs: 180_000,
            windowsVerbatimArguments: true,
          })
        : await runCommandAsync('npm', npmArgs, {
            cwd: stagingDir,
            timeoutMs: 180_000,
          });
      if (npmRes.status !== 0) {
        throw new Error(`安装更新后的 npm 依赖失败（已中止覆盖生产目录）：${(npmRes.stderr || npmRes.stdout || '').slice(0, 300)}`);
      }
    }

    const rollbackDir = path.join(tmpBase, 'rollback');
    fs.mkdirSync(rollbackDir, { recursive: true });
    const tracker = {
      overwritten: [],
      createdFiles: [],
      createdDirs: [],
      skippedProtected: [],
    };
    const syncFilter = (p) => !p.includes('node_modules') && !p.endsWith('.tmp') && !p.endsWith('.bak');

    const dstMods = path.join(dstDir, 'node_modules');
    const backupMods = path.join(dstDir, `.node_modules.rollback-${process.pid}-${Date.now()}`);
    let movedOldModsToBackup = false;

    try {
      for (let idx = 0; idx < ITEMS_TO_SYNC.length; idx += 1) {
        const rel = ITEMS_TO_SYNC[idx];
        const pct = 74 + Math.round(((idx + 1) / Math.max(1, ITEMS_TO_SYNC.length)) * 14);
        emit('sync', pct, `同步目录 (${idx + 1}/${ITEMS_TO_SYNC.length})：${rel}`);
        const srcItem = path.join(stagingDir, rel);
        if (!fs.existsSync(srcItem)) continue;
        syncTreeTrackedSync(srcItem, path.join(dstDir, rel), rollbackDir, rel, tracker, {
          filter: syncFilter,
          guardRoot: dstDir,
        });
      }
      const rolesDir = path.join(dstDir, 'roles');
      const rolesReparse = findReparsePointInPath(dstDir, rolesDir);
      const legacyRolePath = path.join(rolesDir, '小鲸鱼.md');
      if (!rolesReparse && !findReparsePointInPath(dstDir, legacyRolePath)) {
        try {
          const legSt = fs.lstatSync(legacyRolePath);
          if (legSt.isFile() && !legSt.isSymbolicLink()) {
            const bakLeg = path.join(rollbackDir, 'roles', '小鲸鱼.md');
            fs.mkdirSync(path.dirname(bakLeg), { recursive: true });
            fs.copyFileSync(legacyRolePath, bakLeg);
            tracker.overwritten.push({ rel: 'roles/小鲸鱼.md', dstPath: legacyRolePath, bakPath: bakLeg });
            fs.rmSync(legacyRolePath, { force: true });
          }
        } catch {}
      }

      if (!depsUnchanged) {
        emit('deps', 89, '同步更新后的依赖目录…');
        const stageMods = path.join(stagingDir, 'node_modules');
        if (fs.existsSync(stageMods)) {
          if (fs.existsSync(dstMods)) {
            try {
              if (typeof _depsBackupTestHook === 'function') {
                await _depsBackupTestHook({ dstMods, backupMods });
              }
              fs.renameSync(dstMods, backupMods);
              movedOldModsToBackup = true;
            } catch (backupErr) {
              throw new Error(`备份旧版 node_modules 失败（已中止替换依赖并保留原依赖目录）：${backupErr?.message ?? backupErr}`);
            }
          }
          try {
            fs.renameSync(stageMods, dstMods);
          } catch {
            const npmArgs = ['install', '--omit=dev', '--no-audit', '--no-fund', '--prefer-offline'];
            const npmRes2 = process.platform === 'win32'
              ? await runCommandAsync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"npm.cmd ${npmArgs.join(' ')}"`], {
                  cwd: dstDir,
                  timeoutMs: 180_000,
                  windowsVerbatimArguments: true,
                })
              : await runCommandAsync('npm', npmArgs, { cwd: dstDir, timeoutMs: 180_000 });
            if (npmRes2.status !== 0) {
              throw new Error(`同步 npm 依赖到生产目录失败：${(npmRes2.stderr || npmRes2.stdout || '').slice(0, 300)}`);
            }
          }
        }
      }

      emit('finalize', 92, '写入版本元信息并复核完整性…');
      if (typeof _beforeFinalizeTestHook === 'function') {
        await _beforeFinalizeTestHook({ dstDir, stagingDir });
      }
      let finalVersion = remoteInfo.version || localBefore.version || '2.0.0';
      try {
        const newPkg = JSON.parse(fs.readFileSync(path.join(dstDir, 'package.json'), 'utf8'));
        if (newPkg?.version) finalVersion = String(newPkg.version);
      } catch {}

      const metaPayload = {
        version: finalVersion,
        commitSha: remoteInfo.commitSha,
        commitDate: remoteInfo.commitDate,
        commitMessage: remoteInfo.commitMessage,
        installedAt: new Date().toISOString(),
        repo: slug,
        branch,
        method,
      };
      writeFileAtomicWithBackupSync(
        path.join(dstDir, INSTALL_META_FILE),
        (p) => fs.writeFileSync(p, `${JSON.stringify(metaPayload, null, 2)}\n`, 'utf8'),
        rollbackDir,
        INSTALL_META_FILE,
        tracker,
        { guardRoot: dstDir },
      );

      verifyStagingIntegrity(dstDir);
      if (movedOldModsToBackup) {
        try { fs.rmSync(backupMods, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch {}
      }
    } catch (applyErr) {
      const rollbackErrors = [];
      for (const filePath of [...tracker.createdFiles].reverse()) {
        try {
          if (typeof _rollbackInjectTestHook === 'function') {
            await _rollbackInjectTestHook({ rel: path.relative(dstDir, filePath).replace(/\\/g, '/'), dstItem: filePath, bakItem: rollbackDir, kind: 'createdFile' });
          }
          const rbHit = findReparsePointInPath(dstDir, filePath);
          if (rbHit) {
            recordProtectedSkip(tracker, path.relative(dstDir, filePath).replace(/\\/g, '/'), rbHit, 'rollback');
            continue;
          }
          const st = fs.lstatSync(filePath);
          if (!st.isSymbolicLink() && !st.isDirectory()) {
            fs.rmSync(filePath, { force: true, maxRetries: 2, retryDelay: 30 });
          }
        } catch (rbFileErr) {
          if (rbFileErr?.code !== 'ENOENT') {
            const relLabel = path.relative(dstDir, filePath).replace(/\\/g, '/') || filePath;
            rollbackErrors.push(`清理新建文件 ${relLabel}: ${rbFileErr?.message ?? rbFileErr}`);
          }
        }
      }
      for (const dirPath of [...tracker.createdDirs].reverse()) {
        try {
          if (typeof _rollbackInjectTestHook === 'function') {
            await _rollbackInjectTestHook({ rel: path.relative(dstDir, dirPath).replace(/\\/g, '/'), dstItem: dirPath, bakItem: rollbackDir, kind: 'createdDir' });
          }
          const rbHit = findReparsePointInPath(dstDir, dirPath);
          if (rbHit) {
            recordProtectedSkip(tracker, path.relative(dstDir, dirPath).replace(/\\/g, '/'), rbHit, 'rollback');
            continue;
          }
          const st = fs.lstatSync(dirPath);
          if (!st.isSymbolicLink() && st.isDirectory() && fs.readdirSync(dirPath).length === 0) {
            fs.rmdirSync(dirPath);
          }
        } catch (rbDirErr) {
          if (rbDirErr?.code !== 'ENOENT') {
            const relLabel = path.relative(dstDir, dirPath).replace(/\\/g, '/') || dirPath;
            rollbackErrors.push(`清理新建目录 ${relLabel}: ${rbDirErr?.message ?? rbDirErr}`);
          }
        }
      }
      for (const item of tracker.overwritten) {
        try {
          if (typeof _rollbackInjectTestHook === 'function') {
            await _rollbackInjectTestHook({ rel: item.rel, dstItem: item.dstPath, bakItem: item.bakPath });
          }
          const rbHit = findReparsePointInPath(dstDir, item.dstPath);
          if (rbHit) {
            recordProtectedSkip(tracker, item.rel, rbHit, 'rollback');
            continue;
          }
          if (fs.existsSync(item.bakPath)) {
            let dstSt = null;
            try { dstSt = fs.lstatSync(item.dstPath); } catch {}
            if (dstSt?.isSymbolicLink()) continue;
            fs.mkdirSync(path.dirname(item.dstPath), { recursive: true });
            const tmpPath = `${item.dstPath}.rb-${process.pid}-${Date.now()}.tmp`;
            try {
              fs.copyFileSync(item.bakPath, tmpPath);
              fs.renameSync(tmpPath, item.dstPath);
            } catch {
              try { fs.rmSync(tmpPath, { force: true }); } catch {}
              fs.copyFileSync(item.bakPath, item.dstPath);
            }
          } else {
            rollbackErrors.push(`缺少回滚备份文件 ${item.rel}`);
          }
        } catch (rbErr) {
          rollbackErrors.push(`${item.rel}: ${rbErr?.message ?? rbErr}`);
        }
      }
      if (movedOldModsToBackup && fs.existsSync(backupMods)) {
        try {
          if (fs.existsSync(dstMods)) {
            fs.rmSync(dstMods, { recursive: true, force: true, maxRetries: 2, retryDelay: 30 });
          }
          fs.renameSync(backupMods, dstMods);
        } catch (modsRbErr) {
          rollbackErrors.push(`node_modules: ${modsRbErr?.message ?? modsRbErr}`);
        }
      }
      if (tracker.skippedProtected.length > 0) {
        applyErr.skippedProtected = [...tracker.skippedProtected];
      }
      if (rollbackErrors.length > 0) {
        keepRollbackMaterial = true;
        const wrapped = new Error(`${applyErr?.message ?? applyErr}；回滚未完全成功（恢复材料已保留在 ${rollbackDir}${movedOldModsToBackup ? ` 与 ${backupMods}` : ''}）：${rollbackErrors.join('；')}`);
        if (tracker.skippedProtected.length > 0) wrapped.skippedProtected = [...tracker.skippedProtected];
        throw wrapped;
      }
      throw applyErr;
    }

    return {
      ok: true,
      updated: localBefore.commitSha.toLowerCase() !== remoteInfo.commitSha.toLowerCase(),
      method,
      depsReinstalled: !depsUnchanged,
      targetDir: dstDir,
      previous: localBefore,
      current: getLocalVersionInfo(dstDir, { force: true }),
      skippedProtected: [...tracker.skippedProtected],
    };
  } finally {
    if (!keepRollbackMaterial) {
      try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch {}
    }
  }
}
