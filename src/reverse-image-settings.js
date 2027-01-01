import fs from 'node:fs';
import path from 'node:path';
import { serpUsage } from './serpapi-quota.js';
import { atomicWriteJson } from './bridge/bootstrap-fs-and-lock.js';
import { normalizeReverseImageSearchConfig } from './p2-enhancements.js';

// Keep these opt-ins and secrets out of config.json, config snapshots and MCP.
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

const limits = { serpDailyLimit: [8, 10000], serpMonthlyLimit: [240, 100000] };
function normalize(raw) {
  const budget = {};
  for (const [field, [fallback, max]] of Object.entries(limits)) {
    const value = raw[field] === undefined ? fallback : raw[field];
    if (!Number.isInteger(value) || value < 1 || value > max) throw new Error('Invalid quota');
    budget[field] = value;
  }
  const options = normalizeReverseImageSearchConfig(raw);
  // Existing opt-ins from the Vision-only version still authorize that engine.
  const engine = raw.engine ?? (options.enabled ? 'google_vision' : 'lens');
  if (engine !== 'lens' && engine !== 'google_vision') throw new Error('Invalid search engine');
  return {
    enabled: options.enabled,
    engine,
    prewarmEnabled: raw.prewarmEnabled !== false,
    cacheEnabled: raw.cacheEnabled !== false,
    persistentCacheEnabled: raw.cacheEnabled !== false && raw.persistentCacheEnabled === true,
    naturalLanguageEnabled: raw.naturalLanguageEnabled === true,
    serpApiFallback: engine === 'lens' && raw.serpApiFallback === true && raw.visionFallback !== true,
    serpApiKey: typeof raw.serpApiKey === 'string' ? raw.serpApiKey.trim() : '',
    ...budget,
    smartRouting: raw.smartRouting !== false,
    traceMoeEnabled: raw.smartRouting !== false && raw.traceMoeEnabled === true,
    sauceNaoEnabled: raw.smartRouting !== false && raw.sauceNaoEnabled === true,
    sauceApiKey: typeof raw.sauceApiKey === 'string' ? raw.sauceApiKey.trim() : '',
    visionFallback: engine === 'lens' && raw.visionFallback === true,
    allowPublicUpload: options.allowPublicUpload,
    allowMembers: raw.allowMembers === true,
    maxResultsPerEngine: Math.min(5, options.maxResultsPerEngine),
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
  };
}

function effective(local) {
  const envKey = process.env.HAKIMI_GOOGLE_VISION_API_KEY?.trim();
  const sauceKey = process.env.HAKIMI_SAUCENAO_API_KEY?.trim();
  const serpKey = process.env.HAKIMI_SERPAPI_KEY?.trim();
  return {
    ...local,
    serpApiKey: serpKey || local.serpApiKey,
    serpKeySource: serpKey ? 'env' : local.serpApiKey ? 'file' : 'none',
    sauceApiKey: sauceKey || local.sauceApiKey,
    sauceKeySource: sauceKey ? 'env' : local.sauceApiKey ? 'file' : 'none',
    apiKey: envKey || local.apiKey,
    keySource: envKey ? 'env' : local.apiKey ? 'file' : 'none',
  };
}

export function readReverseImageSettings(stateDir) {
  return effective(normalize(readLocal(stateDir)));
}

function publicView(settings, dir) {
  const {
    persistentCacheEnabled, naturalLanguageEnabled, serpApiFallback, serpKeySource, serpDailyLimit, serpMonthlyLimit,
    engine, enabled, prewarmEnabled, cacheEnabled, smartRouting, traceMoeEnabled, sauceNaoEnabled,
    visionFallback, allowPublicUpload, allowMembers, maxResultsPerEngine, keySource, sauceKeySource,
  } = settings;
  return {
    persistentCacheEnabled, naturalLanguageEnabled, serpApiFallback, serpKeySource, serpDailyLimit, serpMonthlyLimit,
    ...serpUsage(dir), hasSerpApiKey: Boolean(settings.serpApiKey),
    engine, enabled, prewarmEnabled, cacheEnabled, smartRouting, traceMoeEnabled, sauceNaoEnabled,
    visionFallback, allowPublicUpload, allowMembers, maxResultsPerEngine, keySource, sauceKeySource,
    hasApiKey: Boolean(settings.apiKey), hasSauceApiKey: Boolean(settings.sauceApiKey),
  };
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
      for (const flag of ['enabled', 'visionFallback', 'allowPublicUpload', 'allowMembers', 'clearApiKey',
        'persistentCacheEnabled', 'naturalLanguageEnabled', 'serpApiFallback', 'clearSerpApiKey',
        'prewarmEnabled', 'cacheEnabled', 'smartRouting', 'traceMoeEnabled', 'sauceNaoEnabled', 'clearSauceApiKey']) {
        if (flag in input && typeof input[flag] !== 'boolean') return fail('请检查开关值。');
      }
      const n = input.maxResultsPerEngine;
      if (n !== undefined && (!Number.isInteger(n) || n < 1 || n > 5)) return fail('结果数量应为 1 至 5 的整数。');
      for (const [field, [, max]] of Object.entries(limits)) {
        const value = input[field];
        if (field in input && (!Number.isInteger(value) || value < 1 || value > max)) {
          return fail('SerpApi 限额应为 1 至 ' + max + ' 的整数。');
        }
      }
      for (const field of ['apiKey', 'sauceApiKey', 'serpApiKey']) {
        if (field in input && (typeof input[field] !== 'string' || !/^[\x21-\x7e]{0,256}$/.test(input[field].trim()))) {
          return fail('密钥格式不正确。');
        }
      }
    }
    try {
      const local = normalize(readLocal(ctx.STATE_DIR));
      let settings = effective(local);
      if (input) {
        const newKey = input.apiKey?.trim();
        if (newKey && (input.clearApiKey || settings.keySource === 'env')) return fail('当前无法替换本地密钥。');
        const newSauceKey = input.sauceApiKey?.trim();
        if (newSauceKey && (input.clearSauceApiKey || settings.sauceKeySource === 'env')) return fail('当前无法替换本地密钥。');
        const newSerpKey = input.serpApiKey?.trim();
        if (newSerpKey && (input.clearSerpApiKey || settings.serpKeySource === 'env')) return fail('当前无法替换本地密钥。');
        if ((input.serpApiFallback ?? local.serpApiFallback) && (input.visionFallback ?? local.visionFallback)
            && (input.engine ?? local.engine) === 'lens') return fail('只能选择一个 Lens 备用服务。');
        const next = normalize({
          ...local, ...input, serpApiKey: newSerpKey || local.serpApiKey,
          apiKey: newKey || local.apiKey, sauceApiKey: newSauceKey || local.sauceApiKey,
        });
        if (input.clearSerpApiKey) Object.assign(next, { serpApiKey: '', serpApiFallback: false });
        if (input.clearSauceApiKey) Object.assign(next, { sauceApiKey: '', sauceNaoEnabled: false });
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
        if (settings.serpApiFallback && !settings.serpApiKey) return fail('请配置 SerpApi 密钥，或关闭 SerpApi 备用。');
        if (settings.sauceNaoEnabled && !settings.sauceApiKey) return fail('请配置 SauceNAO 密钥，或关闭插画搜索。');
        atomicWriteJson(fileName(ctx.STATE_DIR), next, { allowInPlace: false });
        ctx.onImageSearchSettingsChanged?.();
      }
      sendJson({ ok: true, config: publicView(settings, ctx.STATE_DIR) });
      return true;
    } catch {
      return fail('无法读写本地搜图设置，请检查数据目录权限和文件格式。', 500);
    }
  };
}
