import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteJson } from './bridge/bootstrap-fs-and-lock.js';
import { normalizeReverseImageSearchConfig } from './p2-enhancements.js';

// Keep this opt-in and its secret out of config.json, config snapshots and MCP.
function fileName(stateDir) {
  if (!stateDir) throw new Error('Missing state directory');
  return path.join(stateDir, 'reverse-image-search.json');
}

function readLocal(stateDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(fileName(stateDir), 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid settings');
    return raw;
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
}

function normalize(raw) {
  const options = normalizeReverseImageSearchConfig(raw);
  // Existing opt-ins from the Vision-only version still authorize that engine.
  const engine = raw.engine ?? (options.enabled ? 'google_vision' : 'lens');
  if (engine !== 'lens' && engine !== 'google_vision') throw new Error('Invalid search engine');
  return {
    enabled: options.enabled,
    engine,
    visionFallback: engine === 'lens' && raw.visionFallback === true,
    allowPublicUpload: options.allowPublicUpload,
    allowMembers: raw.allowMembers === true,
    maxResultsPerEngine: Math.min(5, options.maxResultsPerEngine),
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
  };
}

function effective(local) {
  const envKey = process.env.HAKIMI_GOOGLE_VISION_API_KEY?.trim();
  return {
    ...local,
    apiKey: envKey || local.apiKey,
    keySource: envKey ? 'env' : local.apiKey ? 'file' : 'none',
  };
}

export function readReverseImageSettings(stateDir) {
  return effective(normalize(readLocal(stateDir)));
}

function publicView({ enabled, engine, visionFallback, allowPublicUpload, allowMembers, maxResultsPerEngine, keySource }) {
  return { enabled, engine, visionFallback, allowPublicUpload, allowMembers, maxResultsPerEngine, keySource, hasApiKey: keySource !== 'none' };
}

export function createReverseImageRoutes(ctx) {
  return async (req, _res, url, { readBody, sendJson, consoleAuthenticated }) => {
    if (url.pathname !== '/api/reverse-image-search/config') return false;
    const fail = (error, status = 400) => { sendJson({ ok: false, error }, status); return true; };
    if (!consoleAuthenticated || req.headers['x-agent-token'] !== undefined || req.headers['x-agent-call'] !== undefined) {
      return fail('仅控制台管理员可设置以图搜图。', 403);
    }
    if (!['GET', 'POST'].includes(req.method)) return fail('不支持该方法。', 405);
    let input;
    if (req.method === 'POST') {
      try { input = await readBody({ maxBytes: 4096 }); }
      catch { return fail('请检查搜图设置的格式和长度。'); }
      if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('设置格式错误。');
      if ('engine' in input && !['lens', 'google_vision'].includes(input.engine)) return fail('不支持该搜图引擎。');
      for (const flag of ['enabled', 'visionFallback', 'allowPublicUpload', 'allowMembers', 'clearApiKey']) {
        if (flag in input && typeof input[flag] !== 'boolean') return fail('请检查开关值。');
      }
      const n = input.maxResultsPerEngine;
      if (n !== undefined && (!Number.isInteger(n) || n < 1 || n > 5)) return fail('结果数量应为 1 至 5 的整数。');
      if ('apiKey' in input && (typeof input.apiKey !== 'string' || !/^[\x21-\x7e]{0,256}$/.test(input.apiKey.trim()))) {
        return fail('密钥格式不正确。');
      }
    }
    try {
      const local = normalize(readLocal(ctx.STATE_DIR));
      let settings = effective(local);
      if (input) {
        const newKey = input.apiKey?.trim();
        if (newKey && (input.clearApiKey || settings.keySource === 'env')) return fail('当前无法替换本地密钥。');
        const next = normalize({ ...local, ...input, apiKey: newKey || local.apiKey });
        if (input.clearApiKey) {
          next.apiKey = '';
          next.visionFallback = false;
          if (next.engine === 'google_vision') Object.assign(next, { enabled: false, allowPublicUpload: false });
        }
        settings = effective(next);
        if (settings.enabled && !settings.allowPublicUpload) return fail('启用前须允许将指定图片发送给 Google。');
        if (settings.enabled && (settings.engine === 'google_vision' || settings.visionFallback) && !settings.apiKey) {
          return fail('请先配置 Google Cloud Vision API 密钥，或只使用 Lens。');
        }
        atomicWriteJson(fileName(ctx.STATE_DIR), next, { allowInPlace: false });
      }
      sendJson({ ok: true, config: publicView(settings) });
      return true;
    } catch {
      return fail('无法读写本地搜图设置，请检查数据目录权限和文件格式。', 500);
    }
  };
}
