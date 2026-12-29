/**
 * SQLite 分层记忆、三维权限矩阵与沉默判官 HTTP 路由模块 (src/routes/memory-v2.js)
 */
import { createHmac, randomBytes } from 'node:crypto';
import { normalizeSilenceJudgeConfig } from '../silence-judge.js';
import {
  hasInsecureFallbackKey,
  hasMemoryLlmReady,
  normalizeChannelBase,
  memoryModelConfigError,
  maskSemanticAuxConfig as maskSemanticConfig,
  normalizeSemanticAuxConfig as normalizeSemanticConfig,
  protectSemanticAuxKeys,
} from '../semantic-backend.js';
import { applyAffectionMood } from '../affection-mood.js';
import { getOrCreateBuiltinHakimiHeart } from '../memory/hakimi-heart-core.js';
import path from 'node:path';
import { normalizeAffectionConfig } from '../affection-system.js';
import { extractPromisesFromText } from '../cat-memory-v20.js';
import { isVirtualSystemFriend } from '../contacts-filter.js';
import { contactCompositeKey } from '../platform-key.js';
import { normalizeProfileGroupId, normalizeProfileUserId } from '../memory/text-and-member-heuristics.js';
import { createMemberConsolidationJobs } from './member-consolidation-jobs.js';
import { profileSessionKey } from '../memory/sqlite-identity-and-epochs.js';
import {
  cleanQqAccountRef,
  cleanWechatAccountRef,
  normalizeIdentityLinkItem,
  normalizeIdentityLinks,
} from '../identity-links.js';
import {
  inspectLinkedGroupDiagnostics,
  normalizeLinkedGroupConfigItem,
  normalizeLinkedGroupsConfigList,
  normalizeLinkedGroupScopeRef,
} from '../memory/linked-groups.js';
import {
  computeNextSpecialDayOccurrence,
  describeSpecialDayCountdown,
  formatLunarMonthDay,
  getUpcomingMajorFestival,
  solarToLunar,
  toBeijingYmd,
} from '../lunar-days.js';

const profilePlatform = (gid) => /^wechat:/i.test(String(gid || '')) ? 'wechat' : 'qq';
const isPrivateProfile = (gid) => gid === 'private' || gid === 'wechat:private';

// 缓存的裸号索引在两平台同号时没有该条记录，优先查询带平台的索引。
function memoryFriend(contacts, gid, uid, includeVirtual = false) {
  const platform = profilePlatform(gid);
  const key = contactCompositeKey(platform, uid);
  const friend = contacts.friendPlatformMap?.get(key) || contacts.friendMap?.get(String(uid));
  if (!friend || (friend.platform || 'qq') !== platform || (!includeVirtual && isVirtualSystemFriend(friend))) return null;
  return friend;
}

function isDismissedFriend(keys, platform, uid) {
  return keys?.has(contactCompositeKey(platform, uid)) || (platform === 'qq' && keys?.has(uid));
}

function memoryGroupNames(contacts) {
  return Object.fromEntries([...(contacts.groupMap || []), ...(contacts.groupPlatformMap || [])]);
}

function memoryGroupName(names, gid) {
  const id = normalizeProfileGroupId(gid);
  if (id === 'private') return '私聊好友';
  if (id === 'wechat:private') return '微信私聊';
  const bare = id.replace(/^wechat:/, '');
  const platform = profilePlatform(id);
  const scoped = (p) => names[contactCompositeKey(p, bare)] || names[`${p}:group:${bare}`];
  return scoped(platform) || (!scoped(platform === 'qq' ? 'wechat' : 'qq') && names[bare]) || '';
}

/**
 * 创建权限矩阵 / 沉默判官 / SQLite 记忆路由处理器。
 * @param {object} ctx
 */
export function createMemoryV2Routes(ctx) {
  const memberJobs = createMemberConsolidationJobs();
  // 列表版本随顺序、启停或密钥变动而改变。进程密钥仅驻留内存，重启后旧表单需刷新。
  const revisionKey = randomBytes(32);
  const fallbackRevision = (sem) => createHmac('sha256', revisionKey)
    .update(JSON.stringify(sem?.openaiFallbacks ?? [])).digest('hex');
  const maskedConfig = (sem) => ({ ...maskFn(sem), openaiFallbacksRevision: fallbackRevision(sem) });
  function rejectStaleList(sendJson) {
    sendJson({ ok: false, error: '备用列表已变更，草稿已保留。请点击“重载备用列表”后重试' }, 409);
    return true;
  }
  function acceptChannelEdit(patch, previous, sendJson) {
    if (String(patch?.embeddingBaseUrl ?? '').trim() && !normalizeChannelBase(patch.embeddingBaseUrl)) {
      sendJson({ ok: false, error: '向量模型地址无效，请填写完整的 HTTP(S) 地址，不要包含凭据、查询参数或片段。' }, 400);
      return false;
    }
    if (String(patch?.memoryOpenaiBaseUrl ?? '').trim() && !normalizeChannelBase(patch.memoryOpenaiBaseUrl)) {
      sendJson({ ok: false, error: '记忆模型地址无效，请填写完整的 HTTP(S) 地址，不要包含凭据、查询参数或片段。' }, 400);
      return false;
    }
    if (patch && ['memoryOpenaiBaseUrl', 'memoryOpenaiApiKey', 'memoryOpenaiModel', 'memoryModelBackend',
      'memoryAntigravityModel', 'memoryModelFallbackToDefault', 'openaiBaseUrl', 'openaiApiKey'].some(field => Object.hasOwn(patch, field))) {
      const error = memoryModelConfigError(normFn(patch, previous));
      if (error) {
        sendJson({ ok: false, error }, 400);
        return false;
      }
    }
    if (!patch || !Object.hasOwn(patch, 'openaiFallbacks')) return true;
    if (patch.openaiFallbacksRevision !== fallbackRevision(previous)) {
      rejectStaleList(sendJson);
      return false;
    }
    const rows = patch.openaiFallbacks;
    const normalized = Array.isArray(rows) ? normFn({ openaiFallbacks: rows }, previous).openaiFallbacks : null;
    if (!normalized || normalized.length !== rows.length) {
      sendJson({ ok: false, error: '请检查备用模型配置，最多可添加 5 个有效通道' }, 400);
      return false;
    }
    const unsafe = normalized.findIndex(hasInsecureFallbackKey);
    if (unsafe !== -1) {
      sendJson({ ok: false, error: `备用模型 ${unsafe + 1} 不能通过非回环 HTTP 地址发送密钥，请改用 HTTPS 或清除密钥` }, 400);
      return false;
    }
    return true;
  }

  const {
    getCfg,
    ROOT,
    readConfigObject,
    atomicWriteJson,
    botPermissions,
    silenceJudge,
    sqliteMemory,
    semanticAux,
    normalizeSemanticAuxConfig: normFn = normalizeSemanticConfig,
    maskSemanticAuxConfig: maskFn = maskSemanticConfig,
    runSleepWithSemantic,
    embedSingleFactQuietly,
    currentEmbeddingModelLabel,
    getMemContactsCached,
    dismissFriendProfile = () => false,
    undismissFriendProfile = () => false,
    sanitizeDisplayName,
    getRoleName = () => '哈基米',
    log = () => {},
  } = ctx;

  function restorePrivateFriend(gid, uid) {
    if (!uid || !isPrivateProfile(gid)) return;
    try {
      // 兼容仅支持裸号的旧版通讯录实现。
      if (gid === 'private' && /^\d+$/.test(uid)) undismissFriendProfile(uid);
      undismissFriendProfile(contactCompositeKey(profilePlatform(gid), uid));
    } catch {
      return '档案已写入，但未能解除隐藏。请检查通讯录快照写权限后重试。';
    }
  }

  // 进程内记录 /api/memory-v2/flush 的无可用语料跳过状态、瞬时失败退避与轮转游标，避免坏候选长期霸占前 3 槽位饿死其他成员
  const FLUSH_ERROR_BACKOFF_MS = 5 * 60_000;
  const FLUSH_NO_EVENTS_TTL_MS = 30 * 60_000;
  const FLUSH_CACHE_LIMIT = 500;
  const flushNoEventsState = new Map();
  const flushErrorBackoff = new Map();
  let flushNextScanKey = '';
  const putBoundedMap = (map, key, val) => {
    map.delete(key);
    map.set(key, val);
    if (map.size > FLUSH_CACHE_LIMIT) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
  };

  return async function handleMemoryV2Routes(req, _res, url, { readBody, sendJson }) {
    let cfg = getCfg();

    if (url.pathname === '/api/permissions') {
      if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
        return true;
      }
      if (req.method === 'GET') {
        sendJson({ ok: true, config: botPermissions.getConfig(), allowGroups: cfg.allow?.groups || [] });
        return true;
      }
      if (req.method === 'POST') {
        const body = await readBody();
        const next = botPermissions.updateConfig(body && typeof body === 'object' ? body : {});
        log('控制台：三维 QQ 动作权限矩阵已更新并热生效');
        import('../client-ls-runner.js')
          .then((m) => m.refreshClientLsOnebotMcp?.({ fetchImpl: ctx.fetchImpl || fetch, log }))
          .catch(() => {});
        sendJson({ ok: true, config: next });
        return true;
      }
    }

    if (url.pathname === '/api/silence-judge') {
      if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
        return true;
      }
      if (req.method === 'GET') {
        sendJson({ ok: true, stats: silenceJudge.getStats(), config: silenceJudge.getConfig() });
        return true;
      }
      if (req.method === 'POST') {
        const body = await readBody();
        if (body?.resetStats === true) silenceJudge.resetStats();
        const next = silenceJudge.updateConfig(body && typeof body === 'object' ? body : {});
        const configFile = path.join(ROOT, 'config.json');
        const file = readConfigObject(configFile);
        file.socialV2 = { ...(file.socialV2 ?? {}), silenceJudge: next };
        atomicWriteJson(configFile, file);
        if (!cfg.socialV2 || typeof cfg.socialV2 !== 'object') cfg.socialV2 = {};
        cfg.socialV2.silenceJudge = next;
        log(`控制台：沉默轮旁路判官已更新 (mode=${next.mode}, threshold=${next.threshold}, driver=${next.judgeDriver})`);
        sendJson({ ok: true, config: next, stats: silenceJudge.getStats() });
        return true;
      }
    }

    if (url.pathname === '/api/small-model-hub') {
      if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
      }
      const buildSnapshot = () => {
        const cg = cfg.socialV2?.contextGovernance || {};
        const aff = cfg.socialV2?.affection || {};
        return {
          ok: true,
          semanticAux: maskedConfig(cfg.semanticAux),
          silenceJudge: silenceJudge.getConfig(),
          silenceStats: silenceJudge.getStats(),
          tasks: {
            sleepLlmEnabled: Boolean(cfg.semanticAux?.sleepLlmEnabled),
            autoMemberConsolidateEnabled: Boolean(cfg.semanticAux?.autoMemberConsolidateEnabled),
            rolloverAutoSummary: cg.compressMode !== 'zero_token',
            affectionAutoBg: Boolean(aff.autoBackgroundEval),
          },
        };
      };
      if (req.method === 'GET') {
        sendJson(buildSnapshot());
        return true;
      }
      if (req.method === 'POST') {
        const body = (await readBody()) || {};
        cfg = getCfg();
        if (!acceptChannelEdit(body.semanticAux, cfg.semanticAux, sendJson)) return true;

        const configFile = path.join(ROOT, 'config.json');
        const file = { ...readConfigObject(configFile) };
        const social = {};
        const stageSocial = (key, patch) => {
          social[key] = { ...cfg.socialV2?.[key], ...patch };
          file.socialV2 = { ...file.socialV2, [key]: { ...file.socialV2?.[key], ...patch } };
        };

        if (body.silenceJudge && typeof body.silenceJudge === 'object' && !Array.isArray(body.silenceJudge)) {
          stageSocial('silenceJudge', normalizeSilenceJudgeConfig({ ...silenceJudge.getConfig(), ...body.silenceJudge }));
        }

        // 交给同一规范化器合并部分更新，保留旧表单未提交的向量、密钥和备用字段。
        const patchSem = body.semanticAux && typeof body.semanticAux === 'object' && !Array.isArray(body.semanticAux)
          ? { ...body.semanticAux } : {};

        if (body.tasks && typeof body.tasks === 'object' && !Array.isArray(body.tasks)) {
          if (typeof body.tasks.sleepLlmEnabled === 'boolean') {
            patchSem.sleepLlmEnabled = body.tasks.sleepLlmEnabled;
          }
          if (typeof body.tasks.autoMemberConsolidateEnabled === 'boolean') {
            patchSem.autoMemberConsolidateEnabled = body.tasks.autoMemberConsolidateEnabled;
          }
          if (typeof body.tasks.rolloverAutoSummary === 'boolean') {
            const modeVal = body.tasks.rolloverAutoSummary ? 'auto' : 'zero_token';
            stageSocial('contextGovernance', { compressMode: modeVal, privateCompressMode: modeVal });
          }
          if (typeof body.tasks.affectionAutoBg === 'boolean') {
            stageSocial('affection', { autoBackgroundEval: body.tasks.affectionAutoBg });
          }
        }

        const nextSem = Object.keys(patchSem).length ? normFn(patchSem, cfg.semanticAux) : null;
        if (nextSem) file.semanticAux = nextSem;
        atomicWriteJson(configFile, file, { allowInPlace: false });
        if (nextSem) {
          protectSemanticAuxKeys(nextSem, ctx.rememberProtectedCredential);
          cfg.semanticAux = nextSem;
        }
        if (Object.keys(social).length) Object.assign(cfg.socialV2 ??= {}, social);
        if (social.silenceJudge) silenceJudge.updateConfig(social.silenceJudge);
        if (social.affection) sqliteMemory?.setAffectionConfig?.(social.affection);
        if (body.resetStats === true) silenceJudge.resetStats();
        log(`控制台：小模型与唤醒预判中枢已更新 (aux=${Boolean(cfg.semanticAux?.enabled)}, sj=${cfg.socialV2?.silenceJudge?.mode}/${cfg.socialV2?.silenceJudge?.judgeDriver})`);
        sendJson(buildSnapshot());
        return true;
      }
    }

    if (url.pathname === '/api/semantic-aux' || url.pathname.startsWith('/api/semantic-aux/')) {
      if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
      }
      const resolveActiveEmbedModel = () => {
        const lbl = typeof currentEmbeddingModelLabel === 'function' ? String(currentEmbeddingModelLabel() || '').trim() : '';
        return lbl && lbl !== 'none' ? lbl : '';
      };
      if (req.method === 'GET' && url.pathname === '/api/semantic-aux') {
        const activeModel = resolveActiveEmbedModel();
        sendJson({
          ok: true,
          config: maskedConfig(cfg.semanticAux),
          embeddingStats: sqliteMemory?.getEmbeddingStats?.(activeModel) || { totalFacts: 0, embeddedFacts: 0, missingFacts: 0, mismatchedFacts: 0, models: [] },
          silenceStats: silenceJudge?.getStats?.() || {},
        });
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/api/semantic-aux') {
        const body = await readBody();
        cfg = getCfg();
        if (!acceptChannelEdit(body, cfg.semanticAux, sendJson)) return true;
        const next = normFn(body && typeof body === 'object' ? body : {}, cfg.semanticAux);
        const configFile = path.join(ROOT, 'config.json');
        const file = { ...readConfigObject(configFile) };
        file.semanticAux = next;
        atomicWriteJson(configFile, file, { allowInPlace: false });
        protectSemanticAuxKeys(next, ctx.rememberProtectedCredential);
        cfg.semanticAux = next;
        const activeModel = resolveActiveEmbedModel();
        let autoSynced = null;
        if (next.enabled && next.embeddingEnabled && next.embeddingBackend === 'local-hash' && semanticAux && typeof sqliteMemory?.syncMissingEmbeddings === 'function') {
          try {
            const modelLabel = activeModel || 'local-hash-256d';
            autoSynced = await sqliteMemory.syncMissingEmbeddings({
              embedFn: (txt) => semanticAux.embedText(txt),
              modelName: modelLabel,
              limit: 500,
            });
          } catch {}
        }
        log(`控制台：可选语义增强配置已更新 (enabled=${next.enabled}, backend=${next.backend}, embed=${next.embeddingEnabled ? next.embeddingBackend : 'off'})`);
        sendJson({
          ok: true,
          config: maskedConfig(next),
          autoSynced,
          embeddingStats: sqliteMemory?.getEmbeddingStats?.(activeModel) || { totalFacts: 0, embeddedFacts: 0, missingFacts: 0, mismatchedFacts: 0, models: [] },
        });
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/api/semantic-aux/test') {
        if (!semanticAux) {
          sendJson({ ok: false, error: '语义辅助客户端未初始化' }, 503);
          return true;
        }
        let body = {};
        try { body = await readBody(); } catch { body = {}; }
        const { openaiFallbacksRevision: revision, ...overrides } = body || {};
        const stale = () => revision !== undefined && revision !== fallbackRevision(getCfg().semanticAux);
        if (stale()) return rejectStaleList(sendJson);
        // 旧版主通道表单不应悄悄使用已保存的备用列表。空请求仍测试已保存的完整顺序。
        const overrideCfg = Object.keys(overrides).length ? { openaiFallbacks: [], ...overrides } : null;
        const testRes = await semanticAux.testConnectivity(overrideCfg);
        if (stale()) return rejectStaleList(sendJson);
        sendJson(testRes, 200);
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/api/semantic-aux/sync-embeddings') {
        if (!semanticAux || !sqliteMemory?.syncMissingEmbeddings) {
          sendJson({ ok: false, error: '向量索引模块未就绪' }, 503);
          return true;
        }
        const body = await readBody();
        const forceAll = body?.rebuild === true || body?.forceAll === true;
        const limit = Math.min(2000, Math.max(1, Number(body?.limit) || (forceAll ? 500 : 200)));
        const modelLabel = resolveActiveEmbedModel();
        const syncRes = await sqliteMemory.syncMissingEmbeddings({
          embedFn: (txt) => semanticAux.embedText(txt),
          modelName: modelLabel,
          limit,
          includeMismatched: body?.includeMismatched !== false,
          forceAll,
        });
        sendJson({ ok: true, ...syncRes, embeddingStats: sqliteMemory.getEmbeddingStats(modelLabel) });
        return true;
      }
      sendJson({ ok: false, error: 'not found' }, 404);
      return true;
    }

    if (url.pathname.startsWith('/api/hakimi-heart/')) {
      if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
      }
      const builtinHeart = getOrCreateBuiltinHakimiHeart({ stateDir: ctx.STATE_DIR || ROOT || '', log: ctx.log });
      if (req.method === 'GET' && url.pathname === '/api/hakimi-heart/state') {
        sendJson(builtinHeart.getUiSnapshot({ id: String(url.searchParams.get('id') || '') }));
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/api/hakimi-heart/action') {
        const body = (await readBody()) || {};
        sendJson(builtinHeart.performUiAction({ id: String(body.id || ''), action: String(body.action || ''), k: String(body.k || '') }));
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/api/hakimi-heart/settings') {
        const body = (await readBody()) || {};
        sendJson({ ok: true, config: builtinHeart.updateConfig(body) });
        return true;
      }
      return false;
    }

    if (!url.pathname.startsWith('/api/memory-v2/')) return false;

    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
      sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
      return true;
    }

    const collectSelfAndOwnerExclusions = () => {
      const excludeQqIds = new Set(
        [
          cfg.ownerQq,
          cfg.ownerQQ,
          cfg.allow?.owner,
          ...(Array.isArray(cfg.allow?.owners) ? cfg.allow.owners : []),
          ctx.bot?.selfInfo?.user_id,
          ctx.selfUserId,
        ]
          .flatMap((v) => String(v ?? '').split(/[,\s]+/))
          .map((s) => cleanQqAccountRef(s))
          .filter(Boolean),
      );
      const excludeWechatIds = new Set();
      const rawOwnerWx = String(cfg.wechat?.ownerWechatId || '').trim();
      if (rawOwnerWx) excludeWechatIds.add(rawOwnerWx);
      const resolvedOwnerWx = (typeof ctx.resolveOwnerWechatUid === 'function' ? String(ctx.resolveOwnerWechatUid() || '').trim() : '')
        || cleanWechatAccountRef(rawOwnerWx);
      if (resolvedOwnerWx) excludeWechatIds.add(resolvedOwnerWx);
      const wxSelf = ctx.wechatBot?.selfInfo || null;
      for (const v of [wxSelf?.user_id, wxSelf?.id, wxSelf?.wxid, wxSelf?.rawId]) {
        const s = String(v ?? '').trim();
        if (s) excludeWechatIds.add(s);
      }
      return {
        excludeQqIds: [...excludeQqIds],
        excludeWechatIds: [...excludeWechatIds],
      };
    };

    if (url.pathname === '/api/memory-v2/identity-links') {
      const ownerQqSet = new Set(
        [
          cfg.ownerQq,
          cfg.ownerQQ,
          cfg.allow?.owner,
          ...(Array.isArray(cfg.allow?.owners) ? cfg.allow.owners : []),
        ]
          .flatMap((v) => String(v ?? '').split(/[,\s]+/))
          .map((s) => cleanQqAccountRef(s))
          .filter(Boolean),
      );
      const ownerQQ = [...ownerQqSet][0] || '';
      const rawOwnerWechat = String(cfg.wechat?.ownerWechatId || '').trim();
      const resolvedOwnerWechatUid = (typeof ctx.resolveOwnerWechatUid === 'function' ? String(ctx.resolveOwnerWechatUid() || '').trim() : '')
        || cleanWechatAccountRef(rawOwnerWechat);
      const ownerPair = {
        ownerQQ,
        ownerWechatId: rawOwnerWechat,
        resolvedOwnerWechatUid,
        dualConfigured: Boolean(ownerQQ && rawOwnerWechat),
      };
      if (req.method === 'GET') {
        const links = normalizeIdentityLinks(cfg.socialV2?.identityLinks);
        let cached = null;
        try {
          cached = typeof getMemContactsCached === 'function' ? await getMemContactsCached() : null;
        } catch {}
        const resolvedLinks = typeof ctx.getResolvedIdentityLinks === 'function'
          ? ctx.getResolvedIdentityLinks()
          : [];
        const refreshedOwnerWxUid = (typeof ctx.resolveOwnerWechatUid === 'function'
          ? String(ctx.resolveOwnerWechatUid() || '').trim()
          : '') || ownerPair.resolvedOwnerWechatUid;
        if (refreshedOwnerWxUid) ownerPair.resolvedOwnerWechatUid = refreshedOwnerWxUid;
        const { excludeQqIds, excludeWechatIds } = collectSelfAndOwnerExclusions();
        const exQqSet = new Set(excludeQqIds);
        const exWxSet = new Set(excludeWechatIds.map((x) => x.toLowerCase()));
        const availableContacts = { qq: [], wechat: [] };
        for (const f of (Array.isArray(cached?.friends) ? cached.friends : [])) {
          if (!f) continue;
          const uid = String(f.user_id ?? f.id ?? '').trim();
          if (!uid) continue;
          const plat = f.platform === 'wechat' ? 'wechat' : 'qq';
          const nick = String(f.nickname || f.name || '').replace(/^\[微信\]\s*/i, '').trim();
          const remark = String(f.remark || '').replace(/^\[微信\]\s*/i, '').trim();
          const display = remark && nick && remark !== nick ? `${remark} (${nick})` : (remark || nick || uid);
          if (plat === 'qq') {
            if (!/^\d{4,20}$/.test(uid) || exQqSet.has(uid)) continue;
            availableContacts.qq.push({ id: uid, name: display, nick, remark });
          } else {
            const rawRef = String(f.wechatId || f.alias || f.wxid || f.rawId || '').trim();
            if (exWxSet.has(uid.toLowerCase()) || (rawRef && exWxSet.has(rawRef.toLowerCase()))) continue;
            availableContacts.wechat.push({ id: uid, rawId: rawRef, name: display, nick, remark });
          }
        }
        sendJson({ ok: true, ownerPair, links, resolvedLinks, availableContacts });
        return true;
      }
      if (req.method === 'POST') {
        const body = await readBody();
        const action = String(body?.action || '').trim().toLowerCase();
        const curLinks = normalizeIdentityLinks(cfg.socialV2?.identityLinks);
        let candidateLinks = curLinks;
        const checkOwnerCollision = (item) => {
          if (!item) return '';
          const qqClean = cleanQqAccountRef(item.qq);
          const wxClean = cleanWechatAccountRef(item.wechat);
          if (qqClean && ownerQqSet.has(qqClean)) {
            return '主人双端身份已通过「管理员 QQ + 主人微信 ID」自动互通，普通绑定不可占用主人 QQ';
          }
          const lowerWx = wxClean.toLowerCase();
          if (
            wxClean
            && (
              (rawOwnerWechat && lowerWx === cleanWechatAccountRef(rawOwnerWechat).toLowerCase())
              || (resolvedOwnerWechatUid && wxClean === resolvedOwnerWechatUid)
            )
          ) {
            return '主人双端身份已通过「管理员 QQ + 主人微信 ID」自动互通，普通绑定不可占用主人微信 ID';
          }
          return '';
        };
        if (action === 'delete') {
          const targetId = String(body?.id || '').trim();
          if (!targetId) {
            sendJson({ ok: false, error: '请指定待删除的绑定 ID' }, 400);
            return true;
          }
          candidateLinks = curLinks.filter((x) => x.id !== targetId);
        } else if (action === 'upsert') {
          const normItem = normalizeIdentityLinkItem(body?.item || body, curLinks.length);
          if (!normItem) {
            sendJson({ ok: false, error: '请填写有效的数字 QQ 号与微信会话 ID / wxid / 备注' }, 400);
            return true;
          }
          const errMsg = checkOwnerCollision(normItem);
          if (errMsg) {
            sendJson({ ok: false, error: errMsg }, 400);
            return true;
          }
          const filtered = curLinks.filter(
            (x) => x.id !== normItem.id && x.qq !== normItem.qq && x.wechat.toLowerCase() !== normItem.wechat.toLowerCase(),
          );
          candidateLinks = [...filtered, normItem];
        } else if (Array.isArray(body?.links)) {
          for (const raw of body.links) {
            const errMsg = checkOwnerCollision(raw);
            if (errMsg) {
              sendJson({ ok: false, error: errMsg }, 400);
              return true;
            }
          }
          candidateLinks = normalizeIdentityLinks(body.links);
        } else {
          sendJson({ ok: false, error: '无效的身份绑定请求参数' }, 400);
          return true;
        }
        const nextLinks = normalizeIdentityLinks(candidateLinks.filter((x) => !checkOwnerCollision(x)));
        const configFile = path.join(ROOT, 'config.json');
        const file = readConfigObject(configFile);
        file.socialV2 = { ...(file.socialV2 ?? {}), identityLinks: nextLinks };
        atomicWriteJson(configFile, file);
        if (!cfg.socialV2 || typeof cfg.socialV2 !== 'object') cfg.socialV2 = {};
        cfg.socialV2.identityLinks = nextLinks;
        let merged = null;
        try { merged = sqliteMemory?.mergeAllUsersAffectionNow?.() || null; } catch {}
        const resolvedLinks = typeof ctx.getResolvedIdentityLinks === 'function'
          ? ctx.getResolvedIdentityLinks()
          : [];
        log(`控制台：跨平台同人身份绑定已更新（共 ${nextLinks.length} 组）`);
        sendJson({ ok: true, ownerPair, links: nextLinks, resolvedLinks, merged });
        return true;
      }
    }

    if (url.pathname === '/api/memory-v2/linked-groups') {
      const collectGroupsAndDiagnostics = async (rules) => {
        const map = new Map();
        let cachedFriends = [];
        try {
          const cached = typeof getMemContactsCached === 'function' ? await getMemContactsCached() : null;
          cachedFriends = Array.isArray(cached?.friends) ? cached.friends : [];
          for (const g of (Array.isArray(cached?.groups) ? cached.groups : [])) {
            const gid = String(g?.group_id ?? g?.id ?? '').trim();
            if (!gid) continue;
            const plat = g?.platform === 'wechat' ? 'wechat' : 'qq';
            const scope = `${plat}:group:${gid}`;
            const name = String(g?.group_name || g?.name || '').trim();
            map.set(scope, {
              scope,
              platform: plat,
              name,
              label: `[${plat === 'wechat' ? '微信' : 'QQ'}] ${name ? `${name} (${gid})` : gid}`,
            });
          }
          if (cached?.groupMap instanceof Map) {
            for (const [k, name] of cached.groupMap.entries()) {
              const ks = String(k || '').trim();
              if (!ks) continue;
              const isWx = ks.toLowerCase().startsWith('wechat:');
              const bare = isWx ? ks.slice('wechat:'.length) : ks;
              const scope = `${isWx ? 'wechat' : 'qq'}:group:${bare}`;
              if (!map.has(scope)) {
                map.set(scope, {
                  scope,
                  platform: isWx ? 'wechat' : 'qq',
                  name: String(name || ''),
                  label: `[${isWx ? '微信' : 'QQ'}] ${name ? `${name} (${bare})` : bare}`,
                });
              }
            }
          }
        } catch {}
        for (const rawG of (Array.isArray(cfg.allow?.groups) ? cfg.allow.groups : [])) {
          const scope = normalizeLinkedGroupScopeRef(rawG);
          if (scope && !map.has(scope)) {
            const isWx = scope.startsWith('wechat:');
            const bare = scope.split(':')[2] || scope;
            map.set(scope, {
              scope,
              platform: isWx ? 'wechat' : 'qq',
              name: '',
              label: `[${isWx ? '微信' : 'QQ'}] 群 ${bare}`,
            });
          }
        }
        const identityLinks = typeof ctx.getResolvedIdentityLinks === 'function'
          ? ctx.getResolvedIdentityLinks({ includeUnresolved: true })
          : normalizeIdentityLinks(cfg.socialV2?.identityLinks);
        const { excludeQqIds, excludeWechatIds } = collectSelfAndOwnerExclusions();
        const diag = inspectLinkedGroupDiagnostics({
          linkedGroups: rules,
          identityLinks,
          friends: cachedFriends,
          resolveWechatUid: typeof ctx.resolveWechatUid === 'function' ? ctx.resolveWechatUid : null,
          excludeQqIds,
          excludeWechatIds,
        });
        return {
          availableGroups: [...map.values()],
          unresolved: diag.unresolved,
          candidateMatches: diag.candidateMatches,
        };
      };

      if (req.method === 'GET') {
        const linkedGroups = normalizeLinkedGroupsConfigList(cfg.socialV2?.memoryV2?.linkedGroups);
        const extra = await collectGroupsAndDiagnostics(linkedGroups);
        sendJson({ ok: true, linkedGroups, ...extra });
        return true;
      }
      if (req.method === 'POST') {
        const body = (await readBody()) || {};
        const action = String(body.action || '').trim().toLowerCase();
        const curList = normalizeLinkedGroupsConfigList(cfg.socialV2?.memoryV2?.linkedGroups);
        let nextList = curList;
        if (action === 'delete') {
          const targetId = String(body.id || '').trim();
          if (!targetId) {
            sendJson({ ok: false, error: '请指定待删除的联动群规则 ID' }, 400);
            return true;
          }
          nextList = curList.filter((x) => x.id !== targetId);
        } else if (action === 'toggle') {
          const targetId = String(body.id || '').trim();
          const hit = curList.find((x) => x.id === targetId);
          if (!hit) {
            sendJson({ ok: false, error: '未找到对应的联动群规则' }, 404);
            return true;
          }
          const nextEnabled = typeof body.enabled === 'boolean' ? body.enabled : !hit.enabled;
          nextList = curList.map((x) => (x.id === targetId ? { ...x, enabled: nextEnabled } : x));
        } else if (action === 'upsert') {
          const normItem = normalizeLinkedGroupConfigItem(body.item || body, curList.length);
          if (!normItem) {
            sendJson({ ok: false, error: '请填写两个不同且有效的群作用域（例如 qq:group:123456 与 wechat:group:800001）' }, 400);
            return true;
          }
          const idxById = curList.findIndex((x) => x.id === normItem.id);
          if (idxById >= 0) {
            nextList = curList.map((x, idx) => (idx === idxById ? normItem : x));
          } else {
            const filtered = curList.filter(
              (x) => !(x.sourceScope === normItem.sourceScope && x.targetScope === normItem.targetScope),
            );
            nextList = [...filtered, normItem];
          }
          nextList = normalizeLinkedGroupsConfigList(nextList);
        } else if (Array.isArray(body.linkedGroups)) {
          nextList = normalizeLinkedGroupsConfigList(body.linkedGroups);
        } else {
          sendJson({ ok: false, error: '无效的联动群请求参数' }, 400);
          return true;
        }
        const configFile = path.join(ROOT, 'config.json');
        const file = readConfigObject(configFile);
        file.socialV2 = {
          ...(file.socialV2 ?? {}),
          memoryV2: {
            ...(file.socialV2?.memoryV2 ?? {}),
            linkedGroups: nextList,
          },
        };
        atomicWriteJson(configFile, file);
        if (!cfg.socialV2 || typeof cfg.socialV2 !== 'object') cfg.socialV2 = {};
        if (!cfg.socialV2.memoryV2 || typeof cfg.socialV2.memoryV2 !== 'object') cfg.socialV2.memoryV2 = {};
        cfg.socialV2.memoryV2.linkedGroups = nextList;
        const extra = await collectGroupsAndDiagnostics(nextList);
        log(`控制台：跨平台联动群记忆规则已更新（共 ${nextList.length} 组）`);
        sendJson({ ok: true, linkedGroups: nextList, ...extra });
        return true;
      }
    }

    if (req.method === 'GET' && url.pathname === '/api/memory-v2/overview') {
      const groupId = String(url.searchParams.get('groupId') ?? '').trim();
      const scope = String(url.searchParams.get('scope') ?? '').trim();
      const query = String(url.searchParams.get('q') ?? '').trim();
      const forceContacts = url.searchParams.get('refresh') === '1';
      const ov = sqliteMemory.getOverview({ groupId, scope, factQuery: query });
      const contacts = await getMemContactsCached(forceContacts);
      const { friends, dismissedFriendUids } = contacts;
      const groupNames = memoryGroupNames(contacts);
      const visibleFriends = (Array.isArray(friends) ? friends : []).filter((f) => !isVirtualSystemFriend(f));
      const rawProfiles = Array.isArray(ov.profiles) ? ov.profiles : [];
      const uidFallbackNick = new Map();
      for (const p of rawProfiles) {
        const n = sanitizeDisplayName(p?.nickname, 40);
        if (p?.userId && n && n !== '私聊') uidFallbackNick.set(contactCompositeKey(profilePlatform(p.groupId), p.userId), n);
      }
      const enriched = rawProfiles.map((p) => {
        const platform = profilePlatform(p.groupId);
        const fInfo = memoryFriend(contacts, p.groupId, p.userId);
        const gName = memoryGroupName(groupNames, p.groupId);
        const curNick = sanitizeDisplayName(p.nickname, 40);
        const resolvedNick = (curNick && curNick !== '私聊')
          ? curNick
          : (fInfo?.nickname || uidFallbackNick.get(contactCompositeKey(platform, p.userId)) || '');
        return {
          ...p,
          platform,
          nickname: resolvedNick,
          isFriend: Boolean(fInfo),
          remark: fInfo?.remark || '',
          qqNickname: fInfo?.nickname || '',
          groupName: gName,
        };
      });
      const selected = normalizeProfileGroupId(groupId);
      if (!groupId || isPrivateProfile(selected)) {
        const existing = new Set();
        const linked = new Map();
        const links = ctx.getResolvedIdentityLinks?.() || [];
        for (const { qq, wechat, label, isOwner } of links) {
          if (!qq || !wechat) continue;
          const identity = { qq, wechat, label, isOwner };
          linked.set(contactCompositeKey('qq', qq), identity);
          linked.set(contactCompositeKey('wechat', wechat), identity);
        }
        for (const p of enriched) {
          const key = contactCompositeKey(p.platform, p.userId);
          if (isPrivateProfile(p.groupId)) existing.add(key);
          if (p.linkedIdentity) linked.set(key, p.linkedIdentity);
        }
        for (const f of visibleFriends) {
          const uid = String(f.user_id || '').trim();
          const platform = f.platform === 'wechat' ? 'wechat' : 'qq';
          const gid = platform === 'wechat' ? 'wechat:private' : 'private';
          const key = contactCompositeKey(platform, uid);
          if (!uid || (selected && gid !== selected) || existing.has(key)
            || isDismissedFriend(dismissedFriendUids, platform, uid)) continue;
          existing.add(key);
          enriched.push({
            groupId: gid,
            platform,
            userId: uid,
            linkedIdentity: linked.get(key) || null,
            nickname: f.nickname || uid,
            summary: '',
            tags: [],
            msgCount: 0,
            interactionCount: 0,
            affinity: 0,
            lastSeenAt: 0,
            updatedAt: 0,
            isFriend: true,
            remark: f.remark || '',
            qqNickname: f.nickname || '',
            groupName: memoryGroupName(groupNames, gid),
          });
        }
      }
      sendJson({
        ...ov,
        profiles: enriched,
        groups: cfg.allow?.groups || [],
        groupNames,
        friendsCount: visibleFriends.length,
      });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/fact') {
      const body = await readBody();
      const res = sqliteMemory.addFact({
        scope: String(body?.scope || 'global').trim(),
        kind: String(body?.kind || 'fact').trim(),
        category: String(body?.category || '其他').trim(),
        factKey: String(body?.factKey || '').trim(),
        eventDate: String(body?.eventDate || '').trim(),
        ownerUid: String(body?.ownerUid || '').trim(),
        visibility: String(body?.visibility || 'public').trim(),
        noInject: Boolean(body?.noInject),
        content: String(body?.content || '').trim(),
        importance: Number(body?.importance) || 3,
        source: String(body?.source || '').trim(),
        autoSupersede: body?.autoSupersede !== undefined ? Boolean(body.autoSupersede) : undefined,
      });
      if (res?.ok && res?.id && typeof embedSingleFactQuietly === 'function') {
        void embedSingleFactQuietly(res.id, String(body?.content || '').trim());
      }
      sendJson(res, res.ok ? 200 : 400);
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/fact-update') {
      const body = await readBody();
      const res = sqliteMemory.updateFact({
        id: body?.id,
        content: body?.content,
        category: body?.category,
        kind: body?.kind,
        importance: body?.importance,
        factKey: body?.factKey,
        eventDate: body?.eventDate,
        visibility: body?.visibility,
        noInject: body?.noInject !== undefined ? Boolean(body.noInject) : undefined,
      });
      sendJson(res, res.ok ? 200 : 400);
      return true;
    }

    if (url.pathname === '/api/memory-v2/growth' && ['GET','POST'].includes(req.method)) {
      const growth = sqliteMemory.growth;
      if (!growth) { sendJson({ ok: false }, 503); return true; }
      let message = '';
      if (req.method === 'POST') {
        const { scope, action, item } = await readBody() || {};
        const profile = growth.snapshot(scope);
        if (!['撤销','停用','恢复','暂停','断开','开启','联动'].includes(action)
          || !profile || (profile.group && ['联动','断开'].includes(action)) || (cfg.socialV2?.memoryV2?.enabled === false && ['开启','联动'].includes(action))) {
          sendJson({ ok: false, error: '请先在主人私聊中开启成长与长期记忆。' }, 400);
          return true;
        }
        message = growth.command(scope, action, item);
      }
      sendJson({ ok:true, profiles:growth.profiles(), message });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/habit-review') {
      const body = await readBody();
      const ok = sqliteMemory.reviewPrivateHabit(body?.id, body?.action);
      sendJson({ ok }, ok ? 200 : 400);
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/topic-approval') {
      const body = await readBody();
      const ok = sqliteMemory.setTopicApproval(body?.id, body?.enabled);
      sendJson({ ok }, ok ? 200 : 400);
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/fact-archive') {
      const body = await readBody();
      sendJson({ ok: sqliteMemory.archiveFact(body?.id) });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/fact-restore') {
      const body = await readBody();
      sendJson({ ok: sqliteMemory.restoreFact(body?.id) });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/fact-undo-supersede') {
      const body = await readBody();
      const res = typeof sqliteMemory.undoSupersedeFact === 'function'
        ? sqliteMemory.undoSupersedeFact(body?.id)
        : { ok: false, reason: 'not_supported' };
      sendJson(res, res?.ok ? 200 : 400);
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/fact-delete') {
      const body = await readBody();
      sendJson({ ok: sqliteMemory.deleteFact(body?.id) });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/sleep') {
      const result = typeof runSleepWithSemantic === 'function'
        ? await runSleepWithSemantic()
        : sqliteMemory.runSleepConsolidation();
      sendJson({ ok: true, result });
      return true;
    }

    const formatRouteMemberScope = (gid, uid) => {
      const cleanGid = String(gid || '').trim();
      const cleanUid = String(uid || '').trim();
      if (cleanGid === 'wechat:private') return `wechat:private:${cleanUid}`;
      if (cleanGid === 'private') return `private:${cleanUid}`;
      if (/^wechat:/i.test(cleanGid)) return `wechat:group:${cleanGid.slice('wechat:'.length)}`;
      return `group:${cleanGid}`;
    };
    const embedRecentMemberFacts = (gid, uid, addedFacts = null, { partial = false } = {}) => {
      if (typeof embedSingleFactQuietly !== 'function') return;
      try {
        const seenIds = new Set();
        if (Array.isArray(addedFacts) && addedFacts.length > 0) {
          for (const f of addedFacts) {
            if (f?.id && f?.content && !seenIds.has(f.id)) {
              const current = sqliteMemory.isCurrentFactContent?.(f.id, f.content);
              if (current === false || (partial && !current)) continue;
              seenIds.add(f.id);
              void embedSingleFactQuietly(f.id, f.content);
            }
          }
        }
        // 失败可能由档案删除或重建引起，只处理可核实的已提交事实，不能扫入新档案。
        if (partial) return;
        const cleanGid = String(gid || '').trim();
        const cleanUid = String(uid || '').trim();
        const scopeNow = formatRouteMemberScope(cleanGid, cleanUid);
        const isPriv = cleanGid === 'private' || cleanGid === 'wechat:private';
        const validScopes = new Set([
          scopeNow,
          ...(!/^wechat:/i.test(scopeNow) ? [`qq:${scopeNow}`] : []),
        ]);
        const det = sqliteMemory.getMemberDetail({ groupId: cleanGid, userId: cleanUid });
        const list = isPriv ? (det?.dmFacts || []) : (det?.publicFacts || []);
        for (const f of list.filter((x) => x?.id && x?.content && validScopes.has(String(x.scope || ''))).slice(0, 8)) {
          if (!seenIds.has(f.id)) {
            seenIds.add(f.id);
            void embedSingleFactQuietly(f.id, f.content);
          }
        }
      } catch {}
    };

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/flush') {
      const base = typeof sqliteMemory.flushBacklogAsync === 'function'
        ? await sqliteMemory.flushBacklogAsync()
        : sqliteMemory.flushBacklog();
      const sc = cfg?.semanticAux || {};
      const canUseLlm = typeof semanticAux?.consolidateMemberProfileWithLlm === 'function'
        && hasMemoryLlmReady(sc, { manual: true });
      const canScanProfiles = typeof sqliteMemory.listStaleProfilesForConsolidation === 'function'
        || typeof sqliteMemory.listProfiles === 'function';
      const deepChecked = Boolean(base?.ok && canUseLlm && canScanProfiles);
      let deepConsolidated = 0;
      let deepPendingProfiles = 0;
      if (deepChecked) {
        const autoSummaryRe = /^(?:私聊好友|私聊常联系好友|私聊认识的好友|高频互动活跃群友|熟识群友|群里冒泡群友|群聊成员)(?:（群内常称[^）]*）)?（累计 \d+ 条发言/;
        const isPrioritySummary = (p) => {
          const isPriv = p?.groupId === 'private' || p?.groupId === 'wechat:private';
          const sum = String((isPriv ? p?.dmSummary : p?.summary) || '').trim();
          return !sum || autoSummaryRe.test(sum);
        };
        const isNeedsUpgrade = (p) => {
          const isPriv = p?.groupId === 'private' || p?.groupId === 'wechat:private';
          const src = String((isPriv ? p?.dmSummarySource : p?.summarySource) || '');
          return src !== 'llm';
        };
        const profileKeyOf = (p) => `${String(p?.groupId || '')}:${String(p?.userId || '')}`;
        const isErrorBackedOff = (p, nowTs) => {
          const entry = flushErrorBackoff.get(profileKeyOf(p));
          if (!entry) return false;
          const curSeen = Number(p?.lastSeenAt) || 0;
          if (curSeen > entry.lastSeenAt || (nowTs - entry.attemptedAt) >= FLUSH_ERROR_BACKOFF_MS) {
            flushErrorBackoff.delete(profileKeyOf(p));
            return false;
          }
          return true;
        };
        const isNoEventsCached = (p, nowTs) => {
          const key = profileKeyOf(p);
          const skipEntry = flushNoEventsState.get(key);
          if (!skipEntry) return false;
          const curSeen = Number(p?.lastSeenAt) || 0;
          if (curSeen <= skipEntry.lastSeenAt && (nowTs - skipEntry.attemptedAt) < FLUSH_NO_EVENTS_TTL_MS) {
            return true;
          }
          flushNoEventsState.delete(key);
          return false;
        };
        // 返回不因无语料缓存而删元素的稳定队列，避免缓存淘汰引发游标坐标漂移
        const collectStableFlushQueue = (nowTs) => {
          const rawList = typeof sqliteMemory.listStaleProfilesForConsolidation === 'function'
            ? sqliteMemory.listStaleProfilesForConsolidation({ minMsgCount: 5 })
            : sqliteMemory.listProfiles({ limit: 300 }).filter((p) => {
                if ((Number(p?.msgCount) || 0) < 5) return false;
                const isPriv = p?.groupId === 'private' || p?.groupId === 'wechat:private';
                const src = String((isPriv ? p?.dmSummarySource : p?.summarySource) || '');
                if (src === 'manual') return false;
                const lastSeenAt = Number(p?.lastSeenAt) || 0;
                const consolidatedAt = Number(p?.consolidatedAt) || 0;
                return isPrioritySummary(p) || src !== 'llm' || (lastSeenAt > 0 && lastSeenAt > consolidatedAt);
              });
          return rawList.sort((a, b) => (
            (Number(isErrorBackedOff(a, nowTs)) - Number(isErrorBackedOff(b, nowTs)))
            || (Number(isPrioritySummary(b)) - Number(isPrioritySummary(a)))
            || (Number(isNeedsUpgrade(b)) - Number(isNeedsUpgrade(a)))
            || ((Number(a?.consolidatedAt) || 0) - (Number(b?.consolidatedAt) || 0))
            || ((Number(b?.lastSeenAt) || 0) - (Number(a?.lastSeenAt) || 0))
            || profileKeyOf(a).localeCompare(profileKeyOf(b))
          ));
        };

        const scanNow = Date.now();
        const stableQueue = collectStableFlushQueue(scanNow);
        const MAX_LLM_ATTEMPTS = 3;
        const MAX_PROBES = 200;
        let startIdx = 0;
        if (flushNextScanKey && stableQueue.length > 0) {
          const nextIdx = stableQueue.findIndex((x) => profileKeyOf(x) === flushNextScanKey);
          if (
            nextIdx >= 0
            && !(isErrorBackedOff(stableQueue[nextIdx], scanNow) && !isErrorBackedOff(stableQueue[0], scanNow))
          ) {
            startIdx = nextIdx;
          }
        }
        let llmAttempts = 0;
        let probes = 0;
        let visited = 0;
        for (; visited < stableQueue.length && probes < MAX_PROBES && llmAttempts < MAX_LLM_ATTEMPTS; visited += 1) {
          const idx = (startIdx + visited) % stableQueue.length;
          const p = stableQueue[idx];
          const key = profileKeyOf(p);
          if (isNoEventsCached(p, scanNow)) continue;
          probes += 1;
          try {
            const cr = await sqliteMemory.consolidateMemberAsync({
              groupId: p.groupId,
              userId: p.userId,
              requireLlmEvents: true,
              llmConsolidate: (args) => semanticAux.consolidateMemberProfileWithLlm({ ...args, roleName: ctx.resolveSessionRole?.(profileSessionKey(p)) || ctx.getSelfDisplayName?.() || '' }),
            });
            if (cr?.insufficientEvents) {
              putBoundedMap(flushNoEventsState, key, { attemptedAt: Date.now(), lastSeenAt: Number(p.lastSeenAt) || 0 });
              continue;
            }
            llmAttempts += 1;
            if (cr?.ok && cr.factsAdded > 0) {
              embedRecentMemberFacts(p.groupId, p.userId, cr.addedFacts);
            }
            if (cr?.ok && cr.mode === 'llm') {
              deepConsolidated += 1;
              flushNoEventsState.delete(key);
              flushErrorBackoff.delete(key);
            } else {
              putBoundedMap(flushErrorBackoff, key, { attemptedAt: Date.now(), lastSeenAt: Number(p.lastSeenAt) || 0 });
            }
          } catch {
            llmAttempts += 1;
            putBoundedMap(flushErrorBackoff, key, { attemptedAt: Date.now(), lastSeenAt: Number(p.lastSeenAt) || 0 });
          }
        }
        if (visited >= stableQueue.length || stableQueue.length === 0) {
          flushNextScanKey = '';
        } else {
          const resumeItem = stableQueue[(startIdx + visited) % stableQueue.length];
          flushNextScanKey = resumeItem ? profileKeyOf(resumeItem) : '';
        }
        const afterNow = Date.now();
        deepPendingProfiles = collectStableFlushQueue(afterNow)
          .filter((p) => !isNoEventsCached(p, afterNow))
          .length;
      }
      if (base?.sleep && deepConsolidated > 0) {
        base.sleep.updatedProfiles = (Number(base.sleep.updatedProfiles) || 0) + deepConsolidated;
      }
      if (base && typeof base === 'object') {
        base.deepChecked = deepChecked;
        base.deepConsolidated = deepConsolidated;
        base.deepPendingProfiles = deepPendingProfiles;
      }
      sendJson(base);
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/profile') {
      const body = await readBody();
      const targetGroupId = normalizeProfileGroupId(body?.groupId);
      const targetUserId = String(body?.userId || '').trim();
      // 群成员的 dm_* 字段也会同步写入同平台私聊行，检查必须早于整次 upsert。
      const writesDm = isPrivateProfile(targetGroupId)
        || ['dmNickname', 'dmRelation', 'dmSummary'].some(key => body?.[key] !== undefined);
      const platform = profilePlatform(targetGroupId);
      let restore = false;
      if (writesDm) {
        const contacts = ctx.memContactsCache;
        const cached = contacts?.hydrated ? contacts : await getMemContactsCached?.();
        if (isDismissedFriend(cached?.dismissedFriendUids, platform, targetUserId)) {
          // 旧版 QQ 手动重建只提交昵称和摘要。缺少 autoSave 的单字段编辑不代表恢复。
          const legacyQq = targetGroupId === 'private' && body.nickname && body.summary
            && Object.keys(body).every(key => ['groupId', 'userId', 'nickname', 'summary'].includes(key));
          restore = body.autoSave !== true && (body.restorePrivate === true || Boolean(legacyQq));
          if (!restore) {
            sendJson({ ok: false, restoreRequired: true, error: '该私聊档案已隐藏，请刷新后再编辑' }, 409);
            return true;
          }
        }
      }
      const ok = sqliteMemory.upsertProfile({
        groupId: targetGroupId,
        userId: targetUserId,
        nickname: body?.nickname !== undefined ? String(body.nickname || '').trim() : undefined,
        summary: body?.summary !== undefined ? String(body.summary || '').trim() : undefined,
        tags: Array.isArray(body?.tags) ? body.tags : null,
        aliases: Array.isArray(body?.aliases) ? body.aliases : null,
        relation: body?.relation,
        dmNickname: body?.dmNickname,
        dmRelation: body?.dmRelation,
        dmSummary: body?.dmSummary,
        jokes: Array.isArray(body?.jokes) ? body.jokes : null,
        archivedJokes: Array.isArray(body?.archivedJokes) ? body.archivedJokes : null,
        affinity: body?.affinity,
        affinityLocked: body?.affinityLocked,
        affinityNote: body?.affinityNote,
      });
      const warning = ok && restore ? restorePrivateFriend(platform === 'wechat' ? 'wechat:private' : 'private', targetUserId) : undefined;
      sendJson({ ok, ...(warning && { warning }) }, ok ? 200 : 400);
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/memory-v2/affection') {
      const groupId = String(url.searchParams.get('groupId') ?? '').trim();
      const stage = String(url.searchParams.get('stage') ?? '').trim();
      const lockedOnly = url.searchParams.get('locked') === '1';
      const query = String(url.searchParams.get('q') ?? '').trim();
      const forceContacts = url.searchParams.get('refresh') === '1';
      const ov = sqliteMemory.getAffectionOverview({ groupId, stage, lockedOnly, query });
      const contacts = await getMemContactsCached(forceContacts);
      const groupNames = memoryGroupNames(contacts);
      const enriched = (Array.isArray(ov.profiles) ? ov.profiles : []).map((p) => {
        const fInfo = memoryFriend(contacts, p.groupId, p.userId);
        const gName = memoryGroupName(groupNames, p.groupId);
        const curNick = sanitizeDisplayName(p.nickname, 40);
        const mergedScopes = Array.isArray(p.mergedGroupIds) && p.mergedGroupIds.length > 0
          ? p.mergedGroupIds.map((gid) => ({
              groupId: String(gid),
              name: memoryGroupName(groupNames, gid),
            }))
          : undefined;
        return {
          ...p,
          platform: profilePlatform(p.groupId),
          nickname: (curNick && curNick !== '私聊') ? curNick : (fInfo?.nickname || p.userId || ''),
          isFriend: Boolean(fInfo),
          remark: fInfo?.remark || '',
          qqNickname: fInfo?.nickname || '',
          groupName: gName,
          ...(mergedScopes ? { mergedScopes } : {}),
        };
      });
      sendJson({
        ...ov,
        profiles: enriched,
        groups: cfg.allow?.groups || [],
        groupNames,
      });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/affection/config') {
      const body = await readBody();
      const next = normalizeAffectionConfig(body && typeof body === 'object' ? body : {}, cfg.socialV2?.affection);
      const configFile = path.join(ROOT, 'config.json');
      const file = readConfigObject(configFile);
      file.socialV2 = { ...(file.socialV2 ?? {}), affection: next };
      atomicWriteJson(configFile, file);
      if (!cfg.socialV2 || typeof cfg.socialV2 !== 'object') cfg.socialV2 = {};
      cfg.socialV2.affection = next;
      sqliteMemory.setAffectionConfig?.(next);
      if (next.mergeAllUserAffection !== false) {
        try { sqliteMemory.mergeAllUsersAffectionNow?.(); } catch {}
      } else if (next.mergeOwnerAffection !== false) {
        try { sqliteMemory.mergeOwnerAffectionNow?.(); } catch {}
      }
      log(`控制台：好感度系统参数已更新 (enabled=${next.enabled}, llm=${next.llmEvalEnabled}, damper>=${next.highDamperThreshold}×${next.highDamperMultiplier}, dailyMaxDrop=${next.dailyMaxDrop})`);
      sendJson({ ok: true, config: next });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/affection/set') {
      const body = await readBody();
      const res = sqliteMemory.setMemberAffection({
        groupId: String(body?.groupId || '').trim(),
        userId: String(body?.userId || '').trim(),
        nickname: String(body?.nickname || '').trim(),
        affinity: body?.affinity,
        trust: body?.trust,
        intimacy: body?.intimacy,
        locked: body?.locked,
        note: body?.note,
        clearImprint: Boolean(body?.clearImprint),
        reason: body?.reason,
      });
      sendJson(res, res?.ok ? 200 : 400);
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/affection/eval') {
      const body = await readBody();
      const groupId = String(body?.groupId || '').trim();
      const userId = String(body?.userId || '').trim();
      if (!groupId || !userId) {
        sendJson({ ok: false, error: '请指定 groupId 与 userId' }, 400);
        return true;
      }
      const det = sqliteMemory.getMemberDetail({ groupId, userId });
      if (det?.profile?.affinityLocked) {
        sendJson({ ok: false, locked: true, error: '该成员好感度已锁定，请先解锁后再运行 AI 自动评估' }, 409);
        return true;
      }
      if (!semanticAux || typeof semanticAux.evaluateAffectionWithLlm !== 'function') {
        sendJson({ ok: false, error: '语义评估客户端未就绪' }, 503);
        return true;
      }
      const isPrivEval = groupId === 'private' || groupId === 'wechat:private';
      const scope = formatRouteMemberScope(groupId, userId);
      let dialogueEvents = [];
      if (!isPrivEval && typeof sqliteMemory.collectMemberContextBundle === 'function') {
        const bundle = sqliteMemory.collectMemberContextBundle({
          groupId,
          userId,
          nickname: det?.profile?.nickname || '',
          ownLimit: 12,
          contextLimit: 24,
        });
        if (Array.isArray(bundle?.ownEvents) && bundle.ownEvents.length > 0) {
          dialogueEvents = Array.isArray(bundle.dialogueEvents) ? bundle.dialogueEvents : [];
        }
      } else {
        const hist = sqliteMemory.listHistoryPage?.({ scope, limit: 24 });
        dialogueEvents = Array.isArray(hist?.items) && hist.items.length > 0
          ? hist.items
          : [...(det?.events || [])].reverse();
      }
      if (!dialogueEvents.length) {
        sendJson({ ok: false, error: '该成员近期无有效发言互动记录可供评估' }, 400);
        return true;
      }
      try {
        const evalOut = await semanticAux.evaluateAffectionWithLlm({
          roleName: typeof getRoleName === 'function' ? getRoleName(scope) : '哈基米',
          nickname: det?.profile?.nickname || userId,
          userId,
          currentScore: det?.profile?.affinity ?? 0,
          currentTrust: det?.profile?.trust ?? 0,
          currentIntimacy: det?.profile?.intimacy ?? 0,
          currentStage: det?.profile?.affinityStage?.label || '正常',
          dialogueEvents,
        });
        const applied = sqliteMemory.applyAffectionDelta({
          groupId,
          userId,
          nickname: det?.profile?.nickname || '',
          delta: evalOut.delta,
          trustDelta: evalOut.trustDelta,
          intimacyDelta: evalOut.intimacyDelta,
          emotionTag: evalOut.emotionTag,
          emotionLabel: evalOut.emotionLabel,
          milestone: evalOut.milestone,
          isFriendlyBanter: evalOut.isFriendlyBanter,
          reason: evalOut.reason,
          source: 'llm_webui',
        });
        applyAffectionMood(ctx.companionState, applied, evalOut.isFriendlyBanter);
        sendJson({ ok: true, evaluation: evalOut, result: applied });
      } catch (err) {
        sendJson({ ok: false, error: `AI 好感评估失败：${err?.message ?? err}` }, 502, { safeError: true });
      }
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/profile-delete') {
      const body = await readBody();
      const groupId = normalizeProfileGroupId(body?.groupId);
      const userId = String(body?.userId || '').trim();
      const cascade = body?.cascade === true;
      const scopeList = Array.isArray(body?.scopes) && body.scopes.length
        ? body.scopes.map((s) => ({
            groupId: normalizeProfileGroupId(s?.groupId ?? s),
            userId: String(s?.userId || userId || '').trim(),
          })).filter((s) => s.groupId && s.userId)
        : (groupId && userId ? [{ groupId, userId }] : []);
      let dismissed = false;
      for (const sc of scopeList) {
        if (isPrivateProfile(sc.groupId) && sc.userId) {
          try {
            // 先持久化隐藏键。离线时以尚未删除的档案为依据，写盘失败后仍可原样重试。
            const allowMissing = Boolean(sqliteMemory.hasProfile?.({ groupId: sc.groupId, userId: sc.userId }));
            const did = Boolean((sc.groupId === 'private' && /^\d+$/.test(sc.userId) && dismissFriendProfile(sc.userId))
              || dismissFriendProfile(contactCompositeKey(profilePlatform(sc.groupId), sc.userId), { allowMissing }));
            if (did) dismissed = true;
          } catch {
            sendJson({ ok: false, deletedRow: false, dismissed: false, error: '未能保存好友隐藏状态，档案未删除，请重试' }, 500, { safeError: true });
            return true;
          }
        }
      }
      let deletedRow = false;
      for (const sc of scopeList) {
        if (sqliteMemory.deleteProfile({ groupId: sc.groupId, userId: sc.userId, cascade })) deletedRow = true;
        sqliteMemory.markProfileDeleted?.(sc.groupId, sc.userId);
      }
      sendJson({ ok: Boolean(deletedRow || dismissed), deletedRow, dismissed, deletedCount: scopeList.length });
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/memory-v2/member-consolidate/status') {
      const job = memberJobs.get(url.searchParams.get('taskId'));
      if (job) sendJson(job);
      else sendJson({ ok: false, error: '任务已过期或服务已重启，请刷新档案后继续整理。' }, 404);
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/member-consolidate') {
      const body = await readBody();
      const groupId = normalizeProfileGroupId(body?.groupId);
      const userId = normalizeProfileUserId(body?.userId);
      if (!groupId || !userId) {
        sendJson({ ok: false, error: '请指定有效的成员和范围。' }, 400);
        return true;
      }
      const job = memberJobs.start(JSON.stringify([groupId, userId]), async onProgress => {
        const useSemantic = body?.ruleOnly !== true && hasMemoryLlmReady(getCfg()?.semanticAux, { manual: true })
          && typeof semanticAux?.consolidateMemberProfileWithLlm === 'function';
        const res = await sqliteMemory.consolidateMemberAsync({
          groupId, userId, onProgress,
          forceOverwrite: body?.forceOverwrite === true,
          resetWatermark: body?.forceOverwrite === true || body?.resetWatermark === true,
          drainAllBatches: body?.singleBatch !== true,
          maxBatches: 25,
          allowBootstrapPrivate: true,
          llmConsolidate: useSemantic ? (args) => semanticAux.consolidateMemberProfileWithLlm({
            ...args, roleName: ctx.resolveSessionRole?.(profileSessionKey({ groupId, userId })) || ctx.getSelfDisplayName?.() || '',
          }) : null,
        });
        if (res?.factsAdded > 0) embedRecentMemberFacts(groupId, userId, res.addedFacts, { partial: !res.ok });
        if (!res?.ok) return res;
        return { ...res, warning: restorePrivateFriend(groupId, userId) };
      });
      if (!job.ok) {
        sendJson(job, 429);
        return true;
      }
      // 旧客户端仍可获得立即完成的本地结果，绝不在 HTTP 请求中等待网络或多批排空。
      if (!body?.background && !job.deduplicated) {
        await new Promise(resolve => setImmediate(resolve));
        const immediate = memberJobs.get(job.taskId);
        if (immediate && immediate.status !== 'running') {
          sendJson(immediate, immediate.ok ? 200 : 400);
          return true;
        }
      }
      sendJson(job, 202);
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/memory-v2/member-detail') {
      const groupId = String(url.searchParams.get('groupId') ?? '').trim();
      const userId = String(url.searchParams.get('userId') ?? '').trim();
      const detail = sqliteMemory.getMemberDetail({ groupId, userId });
      const contacts = await getMemContactsCached();
      const fInfo = memoryFriend(contacts, groupId, userId);
      const gName = memoryGroupName(memoryGroupNames(contacts), groupId);
      sendJson({
        ...detail,
        friendMeta: {
          isFriend: Boolean(fInfo),
          remark: fInfo?.remark || '',
          qqNickname: fInfo?.nickname || '',
          groupName: gName,
        },
      });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/relation') {
      const body = await readBody();
      const res = sqliteMemory.upsertRelation({
        scope: String(body?.scope || '').trim(),
        ownerUid: String(body?.ownerUid || '').trim(),
        targetUid: String(body?.targetUid || '').trim(),
        targetName: String(body?.targetName || '').trim(),
        relation: String(body?.relation || '').trim(),
        note: String(body?.note || '').trim(),
      });
      sendJson(res, res.ok ? 200 : 400);
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/relation-delete') {
      const body = await readBody();
      sendJson({ ok: sqliteMemory.deleteRelation(body?.id) });
      return true;
    }

    if (url.pathname === '/api/memory-v2/episodes') {
      if (req.method === 'GET') {
        const scope = url.searchParams.get('scope') || '';
        const page = sqliteMemory.episodes.timeline(scope, url.searchParams.get('q') || '', url.searchParams.get('offset'));
        if (page.ok) {
          const key = scope.replace(/^qq:/, '');
          const bills = [key,'qq:'+key].map(sessionKey => ctx.runtimeDb?.queryDailyBill?.({days:1,sessionKey})?.totals);
          page.input = bills.reduce((sum,b)=>sum+(b?.inputTokens||0),0);
          page.cached = bills.reduce((sum,b)=>sum+(b?.cacheReadTokens||0),0);
          page.enabled = cfg.socialV2?.memoryV2?.enabled !== false && cfg.socialV2?.memoryV2?.groupEpisodes !== false;
        }
        sendJson(page);
        return true;
      }
      if (req.method === 'POST') {
        sendJson(sqliteMemory.episodes.manage(await readBody()));
        return true;
      }
    }

    if (req.method === 'GET' && url.pathname === '/api/memory-v2/group-detail') {
      const scope = String(url.searchParams.get('scope') ?? 'global').trim();
      sendJson(sqliteMemory.getGroupDetail(scope));
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/group-summary') {
      const body = await readBody();
      const ok = sqliteMemory.saveGroupMemory({
        scope: String(body?.scope || 'global').trim(),
        summary: String(body?.summary || '').trim(),
      });
      sendJson({ ok }, ok ? 200 : 400);
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/memory-v2/conflicts') {
      const status = String(url.searchParams.get('status') ?? 'pending').trim();
      sendJson({ ok: true, conflicts: sqliteMemory.listConflicts({ status }) });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/conflict-resolve') {
      const body = await readBody();
      const res = sqliteMemory.resolveConflict({
        id: body?.id,
        resolution: String(body?.resolution || 'keep_left').trim(),
      });
      sendJson(res, res.ok ? 200 : 400);
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/memory-v2/events') {
      const groupId = String(url.searchParams.get('groupId') ?? '').trim();
      const userId = String(url.searchParams.get('userId') ?? '').trim();
      const limit = Number(url.searchParams.get('limit') ?? 30) || 30;
      sendJson({ ok: true, events: sqliteMemory.listMemberEvents({ groupId, userId, limit }) });
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/memory-v2/dlq') {
      const status = String(url.searchParams.get('status') ?? 'pending').trim();
      const limit = Number(url.searchParams.get('limit') ?? 50) || 50;
      const items = typeof sqliteMemory.listDlq === 'function' ? sqliteMemory.listDlq({ status, limit }) : [];
      const stats = typeof sqliteMemory.getDlqStats === 'function' ? sqliteMemory.getDlqStats() : {};
      sendJson({ ok: true, stats, items });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/dlq-replay') {
      const body = await readBody();
      const resolveRoleFor = (sc = '') => (typeof ctx.resolveSessionRole === 'function' ? ctx.resolveSessionRole(sc) : '') || (typeof ctx.getSelfDisplayName === 'function' ? ctx.getSelfDisplayName() : '') || '';
      const llmScopeFn = typeof semanticAux?.consolidateEventsWithLlm === 'function'
        ? (args) => semanticAux.consolidateEventsWithLlm({ ...args, roleName: resolveRoleFor(args?.scope) })
        : (typeof semanticAux?.consolidateSleepWithLlm === 'function'
            ? (args) => semanticAux.consolidateSleepWithLlm(args)
            : null);
      const llmMemberFn = typeof semanticAux?.consolidateMemberProfileWithLlm === 'function'
        ? (args) => semanticAux.consolidateMemberProfileWithLlm({ ...args, roleName: resolveRoleFor(profileSessionKey(args)) })
        : null;
      if (body?.all === true) {
        const res = await sqliteMemory.replayAllPendingDlq({
          llmConsolidate: llmScopeFn,
          llmMemberConsolidate: llmMemberFn,
          limit: Number(body?.limit) || 20,
        });
        sendJson(res);
        return true;
      }
      const res = await sqliteMemory.replayDlqItem(body?.id, {
        llmConsolidate: llmScopeFn,
        llmMemberConsolidate: llmMemberFn,
      });
      sendJson(res, res.ok ? 200 : 400);
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/dlq-discard') {
      const body = await readBody();
      const ok = typeof sqliteMemory.discardDlqItem === 'function' ? sqliteMemory.discardDlqItem(body?.id) : false;
      sendJson({ ok }, ok ? 200 : 404);
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/memory-v2/wiki') {
      if (url.searchParams.get('rebuild') === '1' && typeof sqliteMemory.rebuildWikiPages === 'function') {
        sqliteMemory.rebuildWikiPages();
      }
      const wikiKey = String(url.searchParams.get('wikiKey') ?? '').trim();
      if (wikiKey) {
        const page = typeof sqliteMemory.getWikiPage === 'function' ? sqliteMemory.getWikiPage(wikiKey) : null;
        sendJson(page ? { ok: true, page } : { ok: false, error: '未找到指定 Wiki 知识页' }, page ? 200 : 404);
        return true;
      }
      const scope = String(url.searchParams.get('scope') ?? '').trim();
      const kind = String(url.searchParams.get('kind') ?? '').trim();
      const query = String(url.searchParams.get('q') ?? '').trim();
      const limit = Number(url.searchParams.get('limit') ?? 50) || 50;
      const pages = typeof sqliteMemory.listWikiPages === 'function'
        ? sqliteMemory.listWikiPages({ scope, kind, query, limit })
        : [];
      const watermarks = typeof sqliteMemory.listWatermarks === 'function'
        ? sqliteMemory.listWatermarks({ limit: 30 })
        : [];
      sendJson({ ok: true, pages, watermarks });
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/memory-v2/starmap') {
      const groupId = String(url.searchParams.get('groupId') ?? '').trim();
      const scope = String(url.searchParams.get('scope') ?? '').trim();
      const limitNodes = Number(url.searchParams.get('limitNodes') ?? 140) || 140;
      const graph = typeof sqliteMemory.getStarMapGraph === 'function'
        ? sqliteMemory.getStarMapGraph({ groupId, scope, limitNodes })
        : { ok: false, nodes: [], edges: [], stats: {} };
      const contacts = await getMemContactsCached();
      const groupNames = memoryGroupNames(contacts);
      const cleanNameFn = typeof sanitizeDisplayName === 'function'
        ? sanitizeDisplayName
        : ((s, n = 32) => String(s || '').trim().slice(0, n));
      const ownerSet = new Set(
        [
          cfg.ownerQQ,
          cfg.ownerQq,
          cfg.allow?.owner,
          ...(Array.isArray(cfg.allow?.owners) ? cfg.allow.owners : []),
        ]
          .flatMap((v) => String(v ?? '').split(/[,\s]+/))
          .map((s) => cleanQqAccountRef(s) || s.trim())
          .filter(Boolean),
      );
      const privContactMap = new Map();
      const pendingWxAllowIds = [];
      const allowPrivCandidates = [
        ...(Array.isArray(cfg.allow?.users) ? cfg.allow.users : []),
        ...(Array.isArray(cfg.allow?.private) ? cfg.allow.private : []),
        ...(Array.isArray(cfg.allow?.privates) ? cfg.allow.privates : []),
      ];
      for (const rawU of allowPrivCandidates) {
        const rawStr = String(rawU ?? '').trim();
        if (!rawStr) continue;
        if (/^wechat:/i.test(rawStr)) {
          const wxUid = rawStr.replace(/^wechat:(?:private:)?/i, '').trim();
          if (wxUid) pendingWxAllowIds.push(wxUid);
          continue;
        }
        const u = rawStr.replace(/^(?:qq:)?(?:private:)?/i, '').replace(/\D/g, '');
        if (!u) continue;
        const fInfo = memoryFriend(contacts, 'private', u, true);
        if (fInfo && isVirtualSystemFriend(fInfo)) continue;
        privContactMap.set(u, cleanNameFn(fInfo?.remark || fInfo?.nickname || u, 28) || u);
      }
      for (const u of ownerSet) {
        if (/^\d{5,12}$/.test(u) && !privContactMap.has(u)) {
          const fInfo = memoryFriend(contacts, 'private', u);
          privContactMap.set(u, cleanNameFn(fInfo?.remark || fInfo?.nickname || u, 28) || u);
        }
      }
      if (typeof sqliteMemory.listProfiles === 'function') {
        for (const p of sqliteMemory.listProfiles({ groupId: 'private', limit: 60 })) {
          const u = String(p?.userId || '').trim();
          if (!u || u.startsWith('name:')) continue;
          const fInfo = memoryFriend(contacts, 'private', u, true);
          if (fInfo && isVirtualSystemFriend(fInfo)) continue;
          const lbl = cleanNameFn(fInfo?.remark || p.nickname || fInfo?.nickname || u, 28) || u;
          privContactMap.set(u, lbl);
        }
      }
      const resolvedOwnerWx = (typeof ctx.resolveOwnerWechatUid === 'function' ? String(ctx.resolveOwnerWechatUid() || '').trim() : '')
        || cleanWechatAccountRef(cfg.wechat?.ownerWechatId);
      const wxPrivContactMap = new Map();
      for (const wxUid of pendingWxAllowIds) {
        if (!wxPrivContactMap.has(wxUid)) wxPrivContactMap.set(wxUid, wxUid);
      }
      if (typeof sqliteMemory.listProfiles === 'function') {
        for (const p of sqliteMemory.listProfiles({ groupId: 'wechat:private', limit: 60 })) {
          const u = String(p?.userId || '').trim();
          if (!u || u.startsWith('name:')) continue;
          const lbl = cleanNameFn(p.nickname || p.dmNickname || u, 28) || u;
          wxPrivContactMap.set(u, lbl);
        }
      }
      if (/^\d{5,24}$/.test(resolvedOwnerWx) && !wxPrivContactMap.has(resolvedOwnerWx)) {
        wxPrivContactMap.set(resolvedOwnerWx, `主人微信 (${resolvedOwnerWx})`);
      }
      const privTargetMatch = /^(?:(qq|wechat):)?private:([^:\s]+)$/i.exec(scope || groupId);
      const privTargetUid = privTargetMatch?.[2] ? String(privTargetMatch[2]).trim() : '';
      const targetPlatform = privTargetMatch?.[1]?.toLowerCase() || 'qq';
      const peer = privTargetUid ? ctx.resolveLinkedPeer?.(privTargetUid, targetPlatform) : null;
      const enrichedNodes = (Array.isArray(graph?.nodes) ? graph.nodes : []).map((n) => {
        if (n.type === 'group') {
          if (n.groupId === 'private' || n.groupId === 'wechat:private') {
            const isNodeWc = n.groupId === 'wechat:private';
            const platform = profilePlatform(n.groupId);
            const uid = platform === targetPlatform ? privTargetUid : (peer?.peerPlatform === platform ? peer.peerUid : '');
            const pName = uid ? ((isNodeWc ? wxPrivContactMap : privContactMap).get(uid) || uid) : '';
            const prefix = isNodeWc ? '🔒 微信私聊猫窝' : '🔒 私聊猫窝';
            return { ...n, label: pName ? `${prefix} · ${pName}` : prefix };
          }
          if (n.groupId && n.groupId !== 'global') {
            const gName = memoryGroupName(groupNames, n.groupId);
            return gName ? { ...n, label: `${gName} (${n.groupId})` } : n;
          }
          return n;
        }
        if (n.type === 'member' && n.userId) {
          const uidStr = String(n.userId);
          const isNodeWc = String(n.groupId || '').toLowerCase().startsWith('wechat:');
          const fInfo = memoryFriend(contacts, n.groupId, uidStr);
          const display = cleanNameFn(fInfo?.remark || n.label || fInfo?.nickname || uidStr, 32);
          const isNodeOwner = isNodeWc
            ? Boolean(resolvedOwnerWx && uidStr === resolvedOwnerWx)
            : ownerSet.has(uidStr);
          return {
            ...n,
            label: display || uidStr,
            isOwner: isNodeOwner || Boolean(n.linkedIdentity?.isOwner),
          };
        }
        return n;
      });
      const privateContacts = [
        ...[...privContactMap.entries()].slice(0, 40).map(([uid, label]) => ({
          uid,
          scope: `private:${uid}`,
          platform: 'qq',
          label,
          isOwner: ownerSet.has(uid),
        })),
        ...[...wxPrivContactMap.entries()].slice(0, 20).map(([uid, label]) => ({
          uid,
          scope: `wechat:private:${uid}`,
          platform: 'wechat',
          label: `[微信] ${label}`,
          isOwner: Boolean(resolvedOwnerWx && uid === resolvedOwnerWx),
        })),
      ];
      sendJson({
        ...graph,
        nodes: enrichedNodes,
        groups: cfg.allow?.groups || [],
        groupNames,
        privateContacts,
      });
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/memory-v2/recalls') {
      const scope = String(url.searchParams.get('scope') ?? '').trim();
      const limit = Number(url.searchParams.get('limit') ?? 40) || 40;
      const recalls = typeof sqliteMemory.listRecentRecalls === 'function'
        ? sqliteMemory.listRecentRecalls({ scope, limit })
        : [];
      sendJson({ ok: true, recalls });
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/memory-v2/preview') {
      const scope = String(url.searchParams.get('scope') ?? 'global').trim();
      const query = String(url.searchParams.get('query') ?? '').trim();
      const speakerId = String(url.searchParams.get('speakerId') ?? '').trim();
      const mode = String(url.searchParams.get('mode') ?? '').trim();
      const hasExplain = typeof sqliteMemory.explainRecall === 'function';
      if (mode === 'both' || mode === 'group' || mode === 'dm') {
        const privM = /^(?:(?:qq|wechat):)?private:(\d+)$/i.exec(scope);
        const grpM = /^((?:qq|wechat):)?group:(\d+)$/i.exec(scope);
        const uid = speakerId || (privM ? privM[1] : '');
        const groupScope = grpM ? scope : 'global';
        const dmScope = uid ? (privM ? scope : `private:${uid}`) : scope;
        const lgCfg = cfg.socialV2?.memoryV2?.linkedGroups || [];
        const groupPrompt = sqliteMemory.buildPromptInjection({ scope: groupScope, query, speakerId: uid, linkedGroups: lgCfg });
        const dmPrompt = sqliteMemory.buildPromptInjection({ scope: dmScope, query, speakerId: uid, linkedGroups: lgCfg });
        const groupExplain = hasExplain
          ? sqliteMemory.explainRecall({ scope: groupScope, query, speakerId: uid, limit: 4, includeDm: false })
          : null;
        const dmExplain = (hasExplain && uid)
          ? sqliteMemory.explainRecall({ scope: dmScope, query, speakerId: uid, limit: 4, includeDm: true })
          : null;
        sendJson({
          ok: true,
          groupPrompt,
          dmPrompt,
          prompt: mode === 'dm' ? dmPrompt : groupPrompt,
          groupExplain,
          dmExplain,
          explain: mode === 'dm' ? dmExplain : groupExplain,
        });
      } else {
        const prompt = sqliteMemory.buildPromptInjection({ scope, query, speakerId, linkedGroups: cfg.socialV2?.memoryV2?.linkedGroups || [] });
        const explain = hasExplain ? sqliteMemory.explainRecall({ scope, query, speakerId, limit: 4 }) : null;
        sendJson({ ok: true, prompt, explain });
      }
      return true;
    }

    function summarizeWordGraph(sc = '', wgQuery = '') {
      const targetSc = String(sc || '').trim();
      const wg = targetSc && typeof sqliteMemory.getWordGraph === 'function'
        ? sqliteMemory.getWordGraph(targetSc)
        : null;
      if (!wg) {
        return { scope: targetSc, hasGraph: false, wordCount: 0, edgeCount: 0, builtAt: 0, topEdges: [], expanded: [] };
      }
      const snap = wg.toSnapshot();
      const edges = Array.isArray(snap.edges) ? snap.edges : [];
      const q = String(wgQuery || '').trim();
      return {
        scope: targetSc,
        hasGraph: edges.length > 0,
        wordCount: wg.adj instanceof Map ? wg.adj.size : 0,
        edgeCount: edges.length,
        builtAt: Number(snap.builtAt) || 0,
        topEdges: edges.slice(0, 16).map((e) => ({
          a: e.a,
          b: e.b,
          co: e.co,
          dayCount: Array.isArray(e.days) ? e.days.length : 0,
          weight: e.weight,
        })),
        expanded: q ? wg.expandQuery(q, { topKPerWord: 5, maxTotal: 8, minWeight: 0.04 }) : [],
      };
    }

    if (req.method === 'GET' && url.pathname === '/api/memory-v2/v20-hub') {
      const now = Date.now();
      const scope = String(url.searchParams.get('scope') ?? '').trim();
      const wgScope = String(url.searchParams.get('wgScope') ?? scope).trim();
      const wgQuery = String(url.searchParams.get('wgQuery') ?? '').trim();
      const promiseStatus = String(url.searchParams.get('promiseStatus') ?? 'all').trim();
      const bj = toBeijingYmd(now);
      const lunarNow = solarToLunar(bj.year, bj.month, bj.day);
      const todayLunarText = lunarNow
        ? `农历${lunarNow.year}年${formatLunarMonthDay(lunarNow.month, lunarNow.day, lunarNow.isLeap)}`
        : '';
      const fest = getUpcomingMajorFestival(now, 7);
      const selfFacts = typeof sqliteMemory.listSelfFacts === 'function'
        ? sqliteMemory.listSelfFacts({ scope: scope || 'global', limit: 40 })
        : [];
      const promises = typeof sqliteMemory.listPromises === 'function'
        ? sqliteMemory.listPromises({ scope, status: promiseStatus || 'all', limit: 40 })
        : [];
      const rawDays = typeof sqliteMemory.listSpecialDays === 'function'
        ? sqliteMemory.listSpecialDays({ scope, limit: 50 })
        : [];
      const specialDays = rawDays.map((row) => {
        const entry = {
          id: row.id,
          scope: row.scope,
          ownerUid: row.owner_uid || '',
          title: row.title,
          kind: row.kind,
          calendar: row.calendar,
          year: Number(row.year) || 0,
          month: Number(row.month) || 0,
          day: Number(row.day) || 0,
          isLeap: Boolean(row.is_leap),
        };
        const occ = computeNextSpecialDayOccurrence(entry, now);
        const dateLabel = entry.calendar === 'lunar'
          ? `农历${entry.year ? `${entry.year}年` : ''}${formatLunarMonthDay(entry.month, entry.day, entry.isLeap)}`
          : `公历${entry.year ? `${entry.year}-` : ''}${String(entry.month).padStart(2, '0')}-${String(entry.day).padStart(2, '0')}`;
        return {
          ...entry,
          dateLabel,
          daysUntil: occ ? occ.daysUntil : 999,
          nextSolar: occ?.solarDate || null,
          countdownText: occ ? describeSpecialDayCountdown(entry, occ) : dateLabel,
        };
      }).sort((a, b) => a.daysUntil - b.daysUntil || a.id - b.id);
      sendJson({
        ok: true,
        todaySolar: `${bj.year}-${String(bj.month).padStart(2, '0')}-${String(bj.day).padStart(2, '0')}`,
        todayLunar: todayLunarText,
        upcomingFestival: fest || null,
        selfFacts,
        promises,
        specialDays,
        wordGraph: summarizeWordGraph(wgScope, wgQuery),
      });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/self-fact-delete') {
      const body = await readBody();
      const ok = typeof sqliteMemory.deleteSelfFact === 'function'
        ? sqliteMemory.deleteSelfFact(body?.id)
        : false;
      sendJson({ ok }, ok ? 200 : 400);
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/promise') {
      const body = await readBody();
      const action = String(body?.action || 'add').trim().toLowerCase();
      if (action === 'complete') {
        const ok = sqliteMemory.completePromise?.(body?.id) || false;
        sendJson({ ok }, ok ? 200 : 400);
        return true;
      }
      if (action === 'cancel') {
        const ok = sqliteMemory.cancelPromise?.(body?.id) || false;
        sendJson({ ok }, ok ? 200 : 400);
        return true;
      }
      const now = Date.now();
      const content = String(body?.content || '').trim();
      let dueAt = Number(body?.dueAt) || 0;
      const dueMin = Number(body?.dueMin) || 0;
      if (!dueAt && dueMin > 0) {
        dueAt = now + Math.round(dueMin * 60_000);
      } else if (!dueAt && content) {
        const parsed = extractPromisesFromText(content, { isSelf: body?.actor === 'bot', nowMs: now });
        if (parsed[0]?.dueAt > 0) dueAt = parsed[0].dueAt;
      }
      const res = sqliteMemory.addPromise?.({
        scope: String(body?.scope || 'global').trim() || 'global',
        ownerUid: String(body?.ownerUid || '').trim(),
        actor: body?.actor === 'bot' ? 'bot' : 'owner',
        content,
        dueAt,
        nowMs: now,
      }) || { ok: false, reason: 'not_supported' };
      sendJson(res, res.ok ? 200 : 400);
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/special-day') {
      const body = await readBody();
      const action = String(body?.action || 'add').trim().toLowerCase();
      if (action === 'delete') {
        const ok = sqliteMemory.removeSpecialDay?.(body?.id) || false;
        sendJson({ ok }, ok ? 200 : 400);
        return true;
      }
      const added = sqliteMemory.addSpecialDay?.({
        scope: String(body?.scope || 'global').trim() || 'global',
        ownerUid: String(body?.ownerUid || '').trim(),
        title: String(body?.title || '').trim(),
        kind: String(body?.kind || '生日').trim(),
        calendar: body?.calendar === 'lunar' ? 'lunar' : 'solar',
        year: Number(body?.year) || 0,
        month: Number(body?.month) || 0,
        day: Number(body?.day) || 0,
        isLeap: Boolean(body?.isLeap),
      });
      sendJson(added ? { ok: true, item: added } : { ok: false, error: '请填写有效标题与月份(1-12)/日期(1-31)' }, added ? 200 : 400);
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/memory-v2/word-graph-rebuild') {
      const body = await readBody();
      const scope = String(body?.scope || '').trim();
      if (!scope) {
        sendJson({ ok: false, error: '请先选择要构建词图的会话作用域' }, 400);
        return true;
      }
      sqliteMemory.rebuildWordGraphForScope?.(scope);
      sendJson({ ok: true, wordGraph: summarizeWordGraph(scope, String(body?.wgQuery || '')) });
      return true;
    }

    return false;
  };
}
