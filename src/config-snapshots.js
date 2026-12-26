/**
 * 配置自动快照回滚与脱敏换机迁移包管理器 (src/config-snapshots.js)
 *
 * - 在每次覆写 config.json 前自动留存最多 maxSnapshots 份去重快照；
 * - 支持一键回滚到任意历史快照（回滚前自动保存 before_restore 保护点）；
 * - 支持导出/导入脱敏换机迁移包（默认剥离全部密钥与机器专属绝对路径，可选打包角色卡与黑话词库）；
 * - 导入时若目标包密钥/本机路径为空且 mergeSecretsFromCurrent=true，则自动保留当前机器已填凭据与路径。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MIGRATION_BUNDLE_FORMAT = 'agy-hakimipara-migration-v1';

const SECRET_KEY_RE = /(?:api[_-]?key|token|secret|cookie|password|passwd|access[_-]?key|sessdata|bili[_-]?jct|dedeuserid)/i;
const MACHINE_PATH_KEY_RE = /^(?:binaryPath|botAgyHome|executablePath|chromePath|chromiumPath|browserPath|pythonPath|ffmpegPath|soxPath|edgePath|dataDir|workspaceDir|napcatPath|onebotPath|napcatDir|installDir|nodePath|codexPath|uvPath)$/i;
const SAFE_ROLE_FILE_RE = /^[a-zA-Z0-9_\u4e00-\u9fa5 .\-()（）]{1,80}\.md$/;

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function cloneJson(val) {
  return JSON.parse(JSON.stringify(val));
}

function hashText(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 16);
}

function atomicWriteTextLocal(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

function safeReadJson(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? { raw, parsed } : null;
  } catch {
    return null;
  }
}

function extractConfigSummary(cfgObj) {
  const c = isPlainObject(cfgObj) ? cfgObj : {};
  const allowGroups = Array.isArray(c.allowGroups) ? c.allowGroups.length
    : (Array.isArray(c.whitelist?.groups) ? c.whitelist.groups.length : 0);
  return {
    ownerQQ: String(c.ownerQQ || '').trim(),
    allowGroupsCount: allowGroups,
    model: String(c.agy?.model || c.dsh?.model || '').trim(),
    backendMode: String(c.agy?.backendMode || c.agy?.mode || 'auto').trim(),
    role: String(c.role || '').trim(),
  };
}

function sanitizeConfigTree(node, { includeSecrets = false, prefix = '', strippedFields = [] } = {}) {
  if (Array.isArray(node)) {
    return node.map((item, idx) => sanitizeConfigTree(item, { includeSecrets, prefix: `${prefix}[${idx}]`, strippedFields }));
  }
  if (!isPlainObject(node)) return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    const fieldPath = prefix ? `${prefix}.${k}` : k;
    if (MACHINE_PATH_KEY_RE.test(k) && typeof v === 'string' && v.trim()) {
      out[k] = '';
      strippedFields.push(fieldPath);
      continue;
    }
    if (!includeSecrets && SECRET_KEY_RE.test(k) && typeof v === 'string' && v.trim()) {
      out[k] = '';
      strippedFields.push(fieldPath);
      continue;
    }
    out[k] = sanitizeConfigTree(v, { includeSecrets, prefix: fieldPath, strippedFields });
  }
  return out;
}

function mergeEmptyProtectedFields(incoming, current) {
  if (Array.isArray(incoming)) return incoming;
  if (!isPlainObject(incoming) || !isPlainObject(current)) return incoming;
  const out = { ...incoming };
  for (const [k, curVal] of Object.entries(current)) {
    const isProtected = SECRET_KEY_RE.test(k) || MACHINE_PATH_KEY_RE.test(k);
    if (!(k in out)) {
      if (isProtected && typeof curVal === 'string' && curVal.trim()) {
        out[k] = curVal;
      }
      continue;
    }
    const incVal = out[k];
    if (isProtected && (incVal === '' || incVal === null || incVal === undefined) && typeof curVal === 'string' && curVal.trim()) {
      out[k] = curVal;
    } else if (isPlainObject(incVal) && isPlainObject(curVal)) {
      out[k] = mergeEmptyProtectedFields(incVal, curVal);
    }
  }
  return out;
}

/**
 * 创建配置自动快照与换机迁移包管理器。
 */
export function createConfigSnapshotManager({
  dataDir = '',
  stateDir = '',
  maxSnapshots = 5,
  nowMs = Date.now,
  getAppVersion = () => '',
  log = () => {},
} = {}) {
  const absDataDir = dataDir ? path.resolve(dataDir) : '';
  const absStateDir = stateDir ? path.resolve(stateDir) : (absDataDir ? path.join(absDataDir, 'state') : '');
  const snapDir = absStateDir ? path.join(absStateDir, 'config-snapshots') : '';
  const cap = Math.min(20, Math.max(1, Math.round(Number(maxSnapshots) || 5)));
  const defaultConfigPath = absDataDir ? path.join(absDataDir, 'config.json') : '';

  function ensureSnapDir() {
    if (!snapDir) return false;
    try {
      fs.mkdirSync(snapDir, { recursive: true });
      return true;
    } catch {
      return false;
    }
  }

  function readSnapshotFilesSorted() {
    if (!snapDir || !fs.existsSync(snapDir)) return [];
    return fs.readdirSync(snapDir)
      .filter((n) => /^snap-\d+-[a-z0-9]+\.json$/i.test(n))
      .sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
  }

  function pruneOldSnapshots() {
    const files = readSnapshotFilesSorted();
    for (const oldName of files.slice(cap)) {
      try { fs.unlinkSync(path.join(snapDir, oldName)); } catch {}
    }
  }

  function captureBeforeWrite(configPath = defaultConfigPath, reason = 'auto') {
    try {
      if (!ensureSnapDir() || !configPath || !fs.existsSync(configPath)) return null;
      const cur = safeReadJson(configPath);
      if (!cur) return null;
      const curHash = hashText(cur.raw);
      const existingFiles = readSnapshotFilesSorted();
      if (existingFiles.length > 0) {
        const latest = safeReadJson(path.join(snapDir, existingFiles[0]));
        if (latest?.parsed?.hash === curHash) {
          return { skipped: true, id: latest.parsed.id, hash: curHash };
        }
      }
      // The suffix is random, so it cannot order writes within the same millisecond.
      const previous = Number(existingFiles[0]?.split('-')[1]);
      const now = Math.max(nowMs(), Number.isSafeInteger(previous) ? previous + 1 : 0);
      const shortRand = crypto.randomBytes(3).toString('hex');
      const id = `${now}-${shortRand}`;
      const fileName = `snap-${now}-${shortRand}.json`;
      const record = {
        id,
        createdAt: now,
        reason: String(reason || 'auto').slice(0, 40),
        hash: curHash,
        summary: extractConfigSummary(cur.parsed),
        config: cur.parsed,
      };
      const serialized = `${JSON.stringify(record, null, 2)}\n`;
      atomicWriteTextLocal(path.join(snapDir, fileName), serialized);
      pruneOldSnapshots();
      return { id, createdAt: now, reason: record.reason, hash: curHash, bytes: Buffer.byteLength(serialized, 'utf8') };
    } catch (err) {
      try { log(`[config-snapshots] 自动快照失败（不影响写入）: ${err?.message ?? err}`); } catch {}
      return null;
    }
  }

  function listSnapshots() {
    if (!snapDir || !fs.existsSync(snapDir)) return [];
    const out = [];
    for (const fileName of readSnapshotFilesSorted()) {
      const fp = path.join(snapDir, fileName);
      try {
        const st = fs.statSync(fp);
        const snap = safeReadJson(fp)?.parsed;
        if (!snap || !snap.id || !isPlainObject(snap.config)) continue;
        out.push({
          id: String(snap.id),
          createdAt: Number(snap.createdAt) || st.mtimeMs,
          reason: String(snap.reason || 'auto'),
          bytes: st.size,
          summary: snap.summary || extractConfigSummary(snap.config),
        });
      } catch {}
    }
    return out;
  }

  function restoreSnapshot(id, configPath = defaultConfigPath) {
    const cleanId = String(id || '').trim();
    if (!/^\d+-[a-z0-9]+$/i.test(cleanId)) {
      throw new Error('快照 ID 格式无效');
    }
    if (!snapDir || !fs.existsSync(snapDir)) {
      throw new Error('快照目录不存在');
    }
    const targetFile = path.join(snapDir, `snap-${cleanId}.json`);
    const snap = safeReadJson(targetFile)?.parsed;
    if (!snap || !isPlainObject(snap.config)) {
      throw new Error('未找到指定配置快照或快照已损坏');
    }
    // 回滚前先保留当前状态保护快照
    captureBeforeWrite(configPath, 'before_restore');
    atomicWriteTextLocal(configPath, `${JSON.stringify(snap.config, null, 2)}\n`);
    return { ok: true, id: cleanId, config: cloneJson(snap.config), summary: extractConfigSummary(snap.config) };
  }

  function exportMigrationBundle({
    configPath = defaultConfigPath,
    includeSecrets = false,
    includeRoles = true,
    includeSlang = true,
  } = {}) {
    const cur = safeReadJson(configPath);
    const rawCfg = cur?.parsed || {};
    const strippedFields = [];
    const sanitizedConfig = sanitizeConfigTree(cloneJson(rawCfg), {
      includeSecrets: Boolean(includeSecrets),
      strippedFields,
    });
    const bundle = {
      format: MIGRATION_BUNDLE_FORMAT,
      exportedAt: Date.now(),
      appVersion: String(typeof getAppVersion === 'function' ? getAppVersion() : '').trim(),
      includeSecrets: Boolean(includeSecrets),
      strippedFields,
      config: sanitizedConfig,
    };

    if (includeRoles && absDataDir) {
      const rolesDir = path.join(absDataDir, 'roles');
      const roles = {};
      if (fs.existsSync(rolesDir)) {
        for (const name of fs.readdirSync(rolesDir)) {
          if (!SAFE_ROLE_FILE_RE.test(name)) continue;
          const full = path.join(rolesDir, name);
          try {
            const st = fs.statSync(full);
            if (!st.isFile() || st.size > 512 * 1024) continue;
            roles[name] = fs.readFileSync(full, 'utf8');
          } catch {}
        }
      }
      bundle.roles = roles;
    }

    if (includeSlang && absDataDir) {
      const slangPath = path.join(absDataDir, 'slang.json');
      const slangParsed = safeReadJson(slangPath)?.parsed;
      if (slangParsed) bundle.slang = slangParsed;
      else if (fs.existsSync(slangPath)) {
        try {
          const parsedArr = JSON.parse(fs.readFileSync(slangPath, 'utf8'));
          if (Array.isArray(parsedArr)) bundle.slang = parsedArr;
        } catch {}
      }
    }

    return bundle;
  }

  function importMigrationBundle(bundle, {
    configPath = defaultConfigPath,
    applyConfig = true,
    applyRoles = true,
    applySlang = true,
    mergeSecretsFromCurrent = true,
  } = {}) {
    if (!isPlainObject(bundle) || bundle.format !== MIGRATION_BUNDLE_FORMAT) {
      throw new Error('迁移包格式无效，仅支持 agy-hakimipara-migration-v1');
    }
    if (applyConfig && !isPlainObject(bundle.config)) {
      throw new Error('迁移包缺少有效的 config 对象');
    }

    const result = { ok: true, appliedConfig: false, appliedRoles: 0, appliedSlang: false, backupId: '' };

    if (applyConfig) {
      const snap = captureBeforeWrite(configPath, 'before_import');
      if (snap?.id) result.backupId = snap.id;
      const curCfg = safeReadJson(configPath)?.parsed || {};
      const nextCfg = mergeSecretsFromCurrent
        ? mergeEmptyProtectedFields(cloneJson(bundle.config), curCfg)
        : cloneJson(bundle.config);
      atomicWriteTextLocal(configPath, `${JSON.stringify(nextCfg, null, 2)}\n`);
      result.appliedConfig = true;
      result.summary = extractConfigSummary(nextCfg);
    }

    if (applyRoles && isPlainObject(bundle.roles) && absDataDir) {
      const rolesDir = path.join(absDataDir, 'roles');
      fs.mkdirSync(rolesDir, { recursive: true });
      for (const [name, content] of Object.entries(bundle.roles)) {
        if (!SAFE_ROLE_FILE_RE.test(name) || name.includes('..') || name.includes('/') || name.includes('\\')) continue;
        if (typeof content !== 'string' || content.length > 512 * 1024) continue;
        atomicWriteTextLocal(path.join(rolesDir, name), content);
        result.appliedRoles += 1;
      }
    }

    if (applySlang && bundle.slang && (isPlainObject(bundle.slang) || Array.isArray(bundle.slang)) && absDataDir) {
      atomicWriteTextLocal(path.join(absDataDir, 'slang.json'), `${JSON.stringify(bundle.slang, null, 2)}\n`);
      result.appliedSlang = true;
    }

    return result;
  }

  return {
    snapDir,
    captureBeforeWrite,
    listSnapshots,
    restoreSnapshot,
    exportMigrationBundle,
    importMigrationBundle,
  };
}
