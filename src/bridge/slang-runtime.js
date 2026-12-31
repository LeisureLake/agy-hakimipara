import { inOrder, writeJsonAsync } from '../v5/atomic-json-writer.js';
import { allowsBackground } from '../v5/lite-runtime-mode.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { unwrap } from '../turn-collector.js';
import { truncateText } from '../md-to-plain.js';
import {
  saveSlang,
  applySlangExtractionBatch,
  selectSlangExtractionHints,
  applySlangReactionFeedback,
  buildSlangContext,
  selectConfirmedSlangForPrompt,
  buildExtractionPrompt,
  normalizeSlangExtractMinMessages,
  parseExtractionJson,
  precheckResearchCandidates,
  normalizeSlangScope,
  slangScopeVisible,
  shouldReinferSlangEntry,
  parseInlineSlangTeaching,
  upsertSlangEntry,
  SLANG_STATUS,
  SLANG_KIND,
  SLANG_MAX_ENTRIES,
} from '../slang-learner.js';
import { unsafeSlang } from '../slang-packs.js';
import { createSlangVectorIndex } from '../slang-vector-index.js';
import { createMemeWikiStore } from '../meme-wiki-store.js';
import { evaluateSlangReaction } from '../turn-micro-tactics.js';
import { isOnDemandPromptProfile, resolvePromptProfileFromConfig } from '../prompt-profile.js';
function setupSlang({ storage, learning, conversation }) {
  const { STATE_DIR, SLANG_FILE, SLANG_SESSION_FILE, getSlangEntries, setSlangEntries, getSlangStoreWritable, readJsonSafe, atomicWriteJson, log } = storage;
  const {
    getCfg,
    getApi,
    getIsAgyBackend,
    getDshReady,
    getCurrentMode,
    getSlangLearnerSessionId,
    setSlangLearnerSessionId,
    learnerSessions,
    learnerCollectors,
    learnerWaiters,
    getModelAppliedSessions,
    resolvePresetName,
    stopRetiredSessionWork,
    ensureChatModel,
  } = learning;
  const {
    slangWindows,
    slangExtractionCooldowns,
    slangSubmitTimes,
    canonicalV2Key,
    getSocialV2State,
    maybeQueueSlangResearch,
    semanticAux = null,
  } = conversation;
  const slangVectorIndex = createSlangVectorIndex({ stateDir: STATE_DIR, getCfg, semanticAux });
  let memeWikiStore = null;
  try {
    memeWikiStore = createMemeWikiStore({ stateDir: STATE_DIR || '', lazyFile: true });
  } catch (error) {
    log?.('初始化离线梗百科底库失败（已降级跳过）:', error?.message ?? error);
  }
  return {
    getSlangStoreWritable,
    log,
    SLANG_FILE,
    getSlangEntries,
    setSlangEntries,
    semanticAux,
    getCfg,
    slangVectorIndex,
    getApi,
    getSlangLearnerSessionId,
    setSlangLearnerSessionId,
    learnerWaiters,
    learnerCollectors,
    learnerSessions,
    getModelAppliedSessions,
    SLANG_SESSION_FILE,
    getIsAgyBackend,
    resolvePresetName,
    readJsonSafe,
    stopRetiredSessionWork,
    ensureChatModel,
    STATE_DIR,
    atomicWriteJson,
    slangWindows,
    getDshReady,
    canonicalV2Key,
    maybeQueueSlangResearch,
    slangExtractionCooldowns,
    slangSubmitTimes,
    getCurrentMode,
    getSocialV2State,
    memeWikiStore,
  };
}
function createSlangStore({
  getSlangStoreWritable,
  log,
  SLANG_FILE,
  getSlangEntries,
  setSlangEntries,
  semanticAux,
  getCfg,
  slangVectorIndex,
  getApi,
  getSlangLearnerSessionId,
  setSlangLearnerSessionId,
  learnerWaiters,
  learnerCollectors,
  learnerSessions,
  getModelAppliedSessions,
  SLANG_SESSION_FILE,
}) {
  let slangTaskChain = Promise.resolve();
  function saveSlangStore() {
    if (!getSlangStoreWritable()) {
      log('⚠️ 黑话库处于只读降级状态（启动时加载失败），本次改动不落盘');
      return;
    }
    try {
      const result = saveSlang(SLANG_FILE, getSlangEntries(), { pruneStale: getCfg().slang?.pruneStale === true });
      if (result.expired || result.dropped) {
        setSlangEntries(result.entries);
        if (result.expired) log('已清理过期黑话 ' + result.expired + ' 条');
        if (result.dropped) log(`黑话库超过 ${SLANG_MAX_ENTRIES} 条上限，已按「已确认优先」丢弃 ${result.dropped} 条最不活跃的词条`);
      }
      if (semanticAux && getCfg()?.semanticAux?.embeddingEnabled === true) {
        void slangVectorIndex
          .syncMissingSlangEmbeddings(getSlangEntries(), { maxPerRun: 30 })
          .catch((cause) => fallbackChannel.publish('bridge.slang-runtime:write:saveSlangStore.syncMissingSlangEmbeddings', cause));
      }
    } catch (error) {
      log('保存黑话库失败:', error?.message ?? error);
    }
  }
  function queueSlangTask(fn) {
    slangTaskChain = slangTaskChain.then(fn).catch((error) => log('黑话学习任务异常:', error?.message ?? error));
    return slangTaskChain;
  }
  let revision = 0;
  function invalidateSlangLearnerSession() {
    revision++;
    const api = getApi();
    const oldId = getSlangLearnerSessionId();
    setSlangLearnerSessionId(null);
    if (oldId && !learnerWaiters.has(oldId) && !learnerCollectors.has(oldId)) {
      learnerSessions.delete(oldId);
      api?.events?.forget?.(oldId);
      getModelAppliedSessions()?.delete(oldId);
    }
    try {
      fs.unlinkSync(SLANG_SESSION_FILE);
    } catch (cause) {
      fallbackChannel.publish('bridge.slang-runtime:cleanup:invalidateSlangLearnerSession.unlinkSync', cause);
    }
  }
  return { revision: () => revision, invalidateSlangLearnerSession, saveSlangStore, queueSlangTask };
}
function createLearner(
  {
    getCfg,
    getApi,
    getIsAgyBackend,
    resolvePresetName,
    readJsonSafe,
    SLANG_SESSION_FILE,
    getSlangLearnerSessionId,
    learnerWaiters,
    learnerCollectors,
    stopRetiredSessionWork,
    learnerSessions,
    setSlangLearnerSessionId,
    ensureChatModel,
    STATE_DIR,
    atomicWriteJson,
    log,
  },
  { invalidateSlangLearnerSession, revision },
) {
  function resetLearner(api, id) {
    try {
      api.rotateSessionConversation?.(id, 'slang_stateless_reset');
    } catch (cause) {
      fallbackChannel.publish('bridge.slang-runtime:fallback:ensureSlangLearnerSession.rotateSessionConversation', cause);
    }
  }
  let nextLearnerWaiterId = 0;
  async function applyLearnerModel(id, model) {
    if (!model) return ensureChatModel(id);
    const result = await ensureChatModel(id, '', model);
    if (result !== 'applied') throw Error('黑话学习模型不可用，已暂停本次任务');
    return result;
  }
  async function ensureSlangLearnerSession(scope = 'global') {
    const cfg = getCfg();
    const api = getApi();
    const isAgyBackend = getIsAgyBackend();
    const learnerScope = normalizeSlangScope(scope);
    const preset = resolvePresetName(cfg.slang?.learnerPreset || cfg.agentPreset, { strict: true });
    if (!preset) throw new Error('黑话学习缺少已验证的安全 preset，拒绝创建或复用会话');
    const learnerModel = String(cfg.slang?.learnerModel || '').trim();
    const saved = readJsonSafe(SLANG_SESSION_FILE, null);
    const compatible = saved?.preset === preset && saved.scope === learnerScope && (saved.learnerModel || '') === learnerModel;
    if (!compatible) {
      const oldId = getSlangLearnerSessionId() || saved?.sessionId;
      invalidateSlangLearnerSession();
      if (oldId) {
        if (!learnerWaiters.has(oldId) && !learnerCollectors.has(oldId)) api.events.forget?.(String(oldId));
        stopRetiredSessionWork(String(oldId), 'slang');
      }
    }
    const generation = revision();
    const currentId = getSlangLearnerSessionId();
    const reusable = compatible && saved.sessionId;
    if (currentId || reusable) {
      const id = String(currentId || reusable);
      learnerSessions.add(id);
      api.events.follow(id);
      if (isAgyBackend) resetLearner(api, id);
      if (!currentId) await applyLearnerModel(id, learnerModel);
      if (revision() !== generation) throw new Error('黑话学习会话已撤销');
      if (!currentId) setSlangLearnerSessionId(id);
      return id;
    }
    const dir = path.join(STATE_DIR, 'slang-agent');
    await fs.promises.mkdir(dir, { recursive: true });
    const wsValue = unwrap(await api.workspace.create({ path: dir }), 'slang workspace.create');
    const workspaceTitle = cfg.slang?.workspaceTitle || 'QQ 黑话学习';
    if (wsValue.created && workspaceTitle) {
      try {
        await api.workspace.rename({ workspaceId: wsValue.workspace.workspaceId, title: workspaceTitle });
      } catch (cause) {
        fallbackChannel.publish('bridge.slang-runtime:write:ensureSlangLearnerSession.rename', cause);
      }
    }
    const params = { workspaceId: wsValue.workspace.workspaceId, agentPreset: preset };
    const value = unwrap(await api.sessions.create(params), 'slang session.create');
    await registerSession(value.sessionId, preset, learnerScope, generation, learnerModel);
    setSlangLearnerSessionId(value.sessionId);
    learnerSessions.add(value.sessionId);
    api.events.follow(value.sessionId);
    log(`黑话学习会话已创建：${value.sessionId}`);
    return value.sessionId;
  }
  async function registerSession(createdId, preset, learnerScope, generation, learnerModel) {
    try {
      await applyLearnerModel(createdId, learnerModel);
      await fs.promises.mkdir(STATE_DIR, { recursive: true });
      if (revision() !== generation) throw new Error('黑话学习会话已撤销');
      await writeJsonAsync(atomicWriteJson, SLANG_SESSION_FILE, { sessionId: createdId, preset, scope: learnerScope, learnerModel });
      if (revision() !== generation) {
        await fs.promises.rm(SLANG_SESSION_FILE, { force: true });
        throw new Error('黑话学习会话已撤销');
      }
    } catch (error) {
      stopRetiredSessionWork(createdId, 'slang');
      throw error;
    }
  }
  function waitLearnerTurn(sessionId, timeoutMs = 120000, opts) {
    let cancelFn = () => {};
    const waiterId = ++nextLearnerWaiterId;
    const onDelta = typeof opts?.onDelta === 'function' ? opts.onDelta : null;
    const promise = new Promise((resolve, reject) => {
      const removeWaiter = (targetId) => {
        const arr = learnerWaiters.get(sessionId) ?? [];
        const idx = arr.findIndex((w) => w.waiterId === targetId);
        if (idx >= 0) arr.splice(idx, 1);
        if (arr.length === 0) learnerWaiters.delete(sessionId);
      };
      const timer = setTimeout(() => {
        removeWaiter(waiterId);
        reject(new Error(`等待学习会话 turn 超时(${timeoutMs}ms)`));
      }, timeoutMs);
      const waiter = { waiterId, resolve, reject, timer, onDelta, _accumText: '' };
      const arr = learnerWaiters.get(sessionId) ?? [];
      arr.push(waiter);
      learnerWaiters.set(sessionId, arr);
      cancelFn = (reason = 'cancelled') => {
        clearTimeout(timer);
        removeWaiter(waiterId);
        reject(new Error(reason));
      };
    });
    return Object.assign(promise, { cancel: cancelFn, waiterId });
  }
  return {
    ensureSlangLearnerSession: (scope = 'global') => {
      const requested = revision();
      const acquire = async () => {
        if (requested !== revision()) throw new Error('黑话学习会话已撤销');
        return ensureSlangLearnerSession(scope);
      };
      // Older in-memory adapters reuse a live session without a file to lock.
      if (SLANG_SESSION_FILE) return inOrder(SLANG_SESSION_FILE, acquire);
      if (!getSlangLearnerSessionId()) return Promise.reject(new Error('黑话学习缺少会话存储路径'));
      return acquire();
    },
    waitLearnerTurn,
  };
}
function createExtraction(
  { slangWindows, getCfg, getApi, getIsAgyBackend, getDshReady, log, canonicalV2Key, getSlangEntries, maybeQueueSlangResearch, slangExtractionCooldowns },
  { saveSlangStore, invalidateSlangLearnerSession, queueSlangTask },
  { ensureSlangLearnerSession, waitLearnerTurn },
) {
  function discardExtractedSlangMessages(key, messages) {
    const win = slangWindows.get(key) ?? [];
    const last = messages.at(-1);
    if (!last) return;
    const cutoff = win.indexOf(last);
    // The rolling window may already have evicted this batch while the model ran.
    // In that case all remaining messages are newer; don't remove any of them.
    if (cutoff >= 0) slangWindows.set(key, win.slice(cutoff + 1));
  }
  function learnerReady(cfg) {
    return cfg.slang?.enabled !== false && allowsBackground() && getDshReady();
  }
  async function runSlangExtraction(key) {
    const cfg = getCfg();
    const api = getApi();
    const isAgyBackend = getIsAgyBackend();
    if (!learnerReady(cfg)) return;
    const min = normalizeSlangExtractMinMessages(cfg.slang?.extractMinMessages);
    const win = slangWindows.get(key) ?? [];
    if (win.length < min) return;
    const messages = win.slice(-Math.max(80, min));
    let sessionId;
    try {
      sessionId = await ensureSlangLearnerSession(key);
    } catch (error) {
      log(`黑话学习会话创建失败 (${key}):`, error?.message ?? error);
      return;
    }
    const scope = canonicalV2Key(key) || key;
    const promptText = buildExtractionPrompt(messages, selectSlangExtractionHints(getSlangEntries(), scope, messages));
    // A local engine may emit turn/end before prompt() acknowledges the request.
    let waiter;
    try {
      waiter = waitLearnerTurn(sessionId);
      const reply = waiter.catch((error) => ({ error }));
      const accepted = await api.sessions.prompt({
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: promptText }],
        ...(isAgyBackend ? { priority: 'background' } : {}),
      });
      if (!accepted.result.ok) {
        log(`黑话提取被拒 (${key}): ${accepted.result.error.code}: ${accepted.result.error.message}`);
        return;
      }
      const output = await reply;
      waiter = undefined;
      if (typeof output !== 'string') throw output.error;
      const items = parseExtractionJson(output);
      if (!items.length) {
        log(`黑话提取：${key} 未发现候选`);
        discardExtractedSlangMessages(key, messages);
        return;
      }
      const policy = { thresholds: cfg.slang?.inferenceThresholds };
      const entries = getSlangEntries();
      const { added, updated, researchable } = applySlangExtractionBatch(entries, items, messages, scope);
      const researchCandidates = researchable.filter((entry) => !String(entry.meaning || '').trim() && shouldReinferSlangEntry(entry, policy));
      const queuedIds = new Set(researchCandidates.map((e) => e.id || e.content));
      const reinferCandidates = [];
      for (const entry of entries || []) {
        if (!entry || !slangScopeVisible(entry.scope, scope)) continue;
        const k = entry.id || entry.content;
        if (queuedIds.has(k)) continue;
        if (shouldReinferSlangEntry(entry, policy)) {
          reinferCandidates.push(entry);
          queuedIds.add(k);
          if (reinferCandidates.length >= 3) break;
        }
      }
      const allResearchCandidates = [...researchCandidates, ...reinferCandidates];
      const pre = precheckResearchCandidates(allResearchCandidates, {
        autoConfirm: cfg.slang?.autoConfirm === true,
      });
      discardExtractedSlangMessages(key, messages);
      if (added || updated || pre.resolvedLocally.length) saveSlangStore();
      log(
        `黑话提取：${key} 新增 ${added} 条，更新 ${updated} 条${pre.logSuffix}${reinferCandidates.length ? `，触发阶梯纠偏重修 ${reinferCandidates.length} 条` : ''}`,
      );
      if (pre.toResearch.length) {
        maybeQueueSlangResearch(pre.toResearch);
      }
    } catch (error) {
      const errMsg = String(error?.message ?? error);
      if (/turn 超时|timeout/i.test(errMsg)) {
        try {
          await api.stopSessionWork?.(sessionId);
        } catch (cause) {
          fallbackChannel.publish('bridge.slang-runtime:cleanup:runSlangExtraction.stopSessionWork', cause);
        }
      } else if (/会话不存在|session.*not found|unknown session|404/i.test(errMsg)) {
        invalidateSlangLearnerSession();
      }
      log(`黑话提取失败 (${key}):`, errMsg);
    } finally {
      waiter?.cancel?.('黑话任务未获受理');
      if (isAgyBackend && sessionId) {
        try {
          api.rotateSessionConversation?.(sessionId, 'slang_stateless_reset');
        } catch (cause) {
          fallbackChannel.publish('bridge.slang-runtime:fallback:runSlangExtraction.rotateSessionConversation', cause);
        }
      }
    }
  }
  function maybeQueueSlangExtraction(key) {
    const cfg = getCfg();
    if (cfg.slang?.enabled !== true || cfg.slang?.autoExtract !== true) return;
    if (!getDshReady()) return;
    const cooldown = Number(cfg.slang?.extractCooldownMs ?? 1_800_000);
    const last = slangExtractionCooldowns.get(key) ?? 0;
    if (Date.now() - last < cooldown) return;
    const messages = slangWindows.get(key) ?? [];
    const min = normalizeSlangExtractMinMessages(cfg.slang?.extractMinMessages);
    if (messages.length < min) return;
    slangExtractionCooldowns.set(key, Date.now());
    queueSlangTask(() => runSlangExtraction(key));
  }
  return { maybeQueueSlangExtraction, runSlangExtraction };
}
function createTeaching({ getCfg, canonicalV2Key, getSlangEntries, log, slangWindows, slangSubmitTimes }, { saveSlangStore }, { maybeQueueSlangExtraction }) {
  function tryCaptureInlineSlangTeaching(key, rawText, { sender = '', isOwner = false } = {}) {
    const cfg = getCfg();
    if (cfg.slang?.enabled === false) return { captured: false };
    const parsed = parseInlineSlangTeaching(rawText);
    const term = String(parsed?.content ?? '').trim();
    if (!parsed || !term) return { captured: false };
    const combinedCheck = `${term} ${parsed.meaning || ''} ${parsed.replyHint || ''}`;
    if (unsafeSlang(combinedCheck)) {
      return { captured: false, blocked: true };
    }
    const scope = normalizeSlangScope(canonicalV2Key(key) || key);
    const entries = getSlangEntries();
    const evidenceText = truncateText(String(rawText || '').trim(), 200);
    const existing = entries.find(
      (e) =>
        String(e?.content || '')
          .trim()
          .toLowerCase() === term.toLowerCase() && normalizeSlangScope(e?.scope) === scope,
    );
    if (isOwner) {
      const { entry } = upsertSlangEntry(entries, term, {
        meaning: parsed.meaning,
        usage: parsed.usage || '',
        kind: parsed.kind || SLANG_KIND.TERM,
        replyHint: parsed.replyHint || '',
        status: SLANG_STATUS.CONFIRMED,
        source: 'manual',
        scope,
        evidence: [{ text: evidenceText }],
      });
      saveSlangStore();
      log?.(`[slang-teach] 主人现场教学已入库 (${scope}): ${term} (${parsed.kind})`);
      return { captured: true, confirmed: true, entry };
    }
    if (existing && existing.status === SLANG_STATUS.CONFIRMED && existing.source === 'manual') {
      return { captured: false, protected: true };
    }
    const { entry } = upsertSlangEntry(entries, term, {
      meaning: existing?.meaning || parsed.meaning,
      usage: existing?.usage || parsed.usage || '',
      kind: existing?.kind || parsed.kind || SLANG_KIND.TERM,
      replyHint: existing?.replyHint || parsed.replyHint || '',
      status: existing?.status === SLANG_STATUS.CONFIRMED ? SLANG_STATUS.CONFIRMED : SLANG_STATUS.CANDIDATE,
      source: existing?.source || 'ai',
      scope,
      evidence: [{ text: sender ? `${sender}: ${evidenceText}` : evidenceText }],
    });
    saveSlangStore();
    return { captured: true, confirmed: false, entry };
  }
  function feedSlangWindow(key, sender, plainContent, opts) {
    if (!allowsBackground()) return;
    const cfg = getCfg();
    if (cfg.slang?.enabled === false) return;
    if (!key || !plainContent || typeof plainContent !== 'string') return;
    const text = plainContent.trim();
    if (!text || text.startsWith('/')) return;
    if (/进入角色扮演|退出角色扮演|切换角色|设置角色|改角色|换角色|关闭角色扮演|开启角色扮演/.test(text)) return;
    tryCaptureInlineSlangTeaching(key, text, { sender, isOwner: Boolean(opts?.isOwner) });
    if (!slangWindows.has(key)) slangWindows.set(key, []);
    const win = slangWindows.get(key);
    win.push({ sender: String(sender || '未知'), text: truncateText(text, 200), time: Date.now() });
    const limit = Math.max(80, normalizeSlangExtractMinMessages(cfg.slang?.extractMinMessages));
    if (win.length > limit) win.splice(0, win.length - limit);
    maybeQueueSlangExtraction(key);
  }
  function allowSlangSubmit(key) {
    const now = Date.now();
    const arr = (slangSubmitTimes.get(key) ?? []).filter((t) => now - t < 60 * 60 * 1000);
    const recentMinute = arr.filter((t) => now - t < 60 * 1000).length;
    const MAX_PER_MINUTE = 2;
    const MAX_PER_HOUR = 10;
    if (recentMinute >= MAX_PER_MINUTE || arr.length >= MAX_PER_HOUR) return false;
    arr.push(now);
    slangSubmitTimes.set(key, arr);
    return true;
  }
  function publicSlangEntry(e) {
    return {
      id: e?.id ?? '',
      content: e?.content ?? '',
      meaning: e?.meaning ?? '',
      usage: e?.usage ?? '',
      example: e?.example ?? '',
      risk: e?.risk ?? '',
      kind: e?.kind === SLANG_KIND.CALL_RESPONSE ? SLANG_KIND.CALL_RESPONSE : SLANG_KIND.TERM,
      replyHint: e?.replyHint ?? '',
      status: e?.status ?? SLANG_STATUS.CANDIDATE,
      source: e?.source ?? 'ai',
      count: Number(e?.count) || 0,
      goodCount: Number(e?.goodCount) || 0,
      coldCount: Number(e?.coldCount) || 0,
      updatedAt: e?.updatedAt ?? '',
    };
  }
  return { publicSlangEntry, tryCaptureInlineSlangTeaching, feedSlangWindow, allowSlangSubmit };
}
function createFeedback({ getCfg, getSlangEntries, log }, { saveSlangStore }) {
  function recordSlangUsedOnSendV2(key, st, sentList) {
    const cfg = getCfg();
    if (cfg.slang?.enabled === false || !st || !Array.isArray(sentList) || !sentList.length) return 0;
    const joined = sentList
      .map((x) => String(x ?? ''))
      .join('\n')
      .toLowerCase();
    if (!joined.trim()) return 0;
    const matchedIds = [];
    for (const e of getSlangEntries() || []) {
      if (!e || e.status !== SLANG_STATUS.CONFIRMED) continue;
      const term = String(e.content ?? '')
        .trim()
        .toLowerCase();
      if (term.length < 2 || !slangScopeVisible(e.scope, key)) continue;
      if (joined.includes(term)) {
        matchedIds.push(e.id || e.content);
        if (matchedIds.length >= 6) break;
      }
    }
    if (matchedIds.length > 0) {
      st.lastUsedSlang = { ids: matchedIds, at: Date.now() };
    }
    return matchedIds.length;
  }
  function observeIncomingSlangReactionV2(key, st, incomingText) {
    const cfg = getCfg();
    if (cfg.slang?.enabled === false || !st?.lastUsedSlang) return '';
    const prev = st.lastUsedSlang;
    st.lastUsedSlang = null;
    if (!Array.isArray(prev.ids) || !prev.ids.length) return '';
    if (Date.now() - (Number(prev.at) || 0) > 10 * 60_000) return '';
    const reaction = evaluateSlangReaction(incomingText);
    if ((reaction === 'good' || reaction === 'cold') && applySlangReactionFeedback(getSlangEntries(), prev.ids, reaction) > 0) {
      saveSlangStore();
      log(`[slang-feedback] ${key} 黑话接梗反馈=${reaction} (ids=${prev.ids.join(',')})`);
    }
    return reaction;
  }
  function scoreSlangQueryMatch(entry, q) {
    if (!q) return 1;
    const content = String(entry?.content ?? '').toLowerCase();
    const meaning = String(entry?.meaning ?? '').toLowerCase();
    const usage = String(entry?.usage ?? '').toLowerCase();
    const example = String(entry?.example ?? '').toLowerCase();
    if (content === q) return 5;
    if (content.startsWith(q)) return 4;
    if (content.includes(q)) return 3;
    if (content.length >= 1 && q.includes(content)) return 2;
    if (meaning.includes(q) || usage.includes(q) || example.includes(q)) return 1;
    return 0;
  }
  return { scoreSlangQueryMatch, recordSlangUsedOnSendV2, observeIncomingSlangReactionV2 };
}
function createSlangQuery(
  { getCfg, getSlangEntries, getCurrentMode, getSocialV2State, slangVectorIndex, semanticAux, memeWikiStore },
  { publicSlangEntry },
  { scoreSlangQueryMatch },
) {
  function confirmedSlangListV2(currentKey, opts) {
    const cfg = getCfg();
    const isExplicitSearch = Boolean(
      opts && typeof opts === 'object' && (Object.prototype.hasOwnProperty.call(opts, 'query') || Object.prototype.hasOwnProperty.call(opts, 'limit')),
    );
    if (isExplicitSearch && opts) {
      const q = String(opts.query ?? '')
        .trim()
        .toLowerCase();
      const max = Math.max(1, Math.min(2000, Number(opts.limit) || 200));
      return getSlangEntries()
        .map((e, idx) => ({ e, idx, score: scoreSlangQueryMatch(e, q) }))
        .filter(({ e, score }) => e && e.status === SLANG_STATUS.CONFIRMED && e.content && e.meaning && slangScopeVisible(e.scope, currentKey) && score > 0)
        .sort(
          (a, b) =>
            b.score - a.score ||
            (Number(b.e.count) || 0) - (Number(a.e.count) || 0) ||
            String(b.e.updatedAt ?? '').localeCompare(String(a.e.updatedAt ?? '')) ||
            b.idx - a.idx,
        )
        .slice(0, max)
        .map(({ e }) => publicSlangEntry(e));
    }
    const injectMax = Math.max(1, Math.min(30, Number(cfg.slang?.injectMax) || 8));
    const promptOpts = opts && typeof opts === 'object' ? opts : {};
    return selectConfirmedSlangForPrompt(getSlangEntries(), injectMax, currentKey, promptOpts).map((e) => publicSlangEntry(e));
  }
  function withSlangContext(promptText, currentKey = '', opts) {
    const cfg = getCfg();
    const currentMode = getCurrentMode();
    const now = new Date();
    const timeLine = `【当前时间】${now.toLocaleString('zh-CN', { hour12: false })}（${Intl.DateTimeFormat().resolvedOptions().timeZone}）`;
    const parts = [timeLine];
    if (currentMode === 'closed-agent' && currentKey === `private:${String(cfg.ownerQQ ?? '')}`) {
      const st = getSocialV2State(currentKey);
      parts.push(`【私聊媒体工具】key="${currentKey}"；【会话令牌】${st.agentToken}。查看或发送收藏表情时必须带上此 key 和 token；仅限当前管理员私聊。`);
    }
    if (cfg.slang?.enabled !== false) {
      const matchOnly = opts?.matchOnly !== undefined ? Boolean(opts.matchOnly) : isOnDemandPromptProfile(resolvePromptProfileFromConfig(cfg));
      const hasExplicitCtx = Boolean(opts && typeof opts === 'object' && Object.prototype.hasOwnProperty.call(opts, 'contextQuery'));
      const contextQuery = hasExplicitCtx ? String(opts?.contextQuery ?? '') : matchOnly ? '' : String(promptText ?? '');
      const vectorScores = contextQuery ? slangVectorIndex.getSlangVectorScoresSync(contextQuery) : null;
      if (contextQuery && !vectorScores && semanticAux && cfg.semanticAux?.embeddingEnabled === true) {
        void slangVectorIndex
          .querySlangVectorScores(contextQuery)
          .catch((cause) => fallbackChannel.publish('bridge.slang-runtime:fallback:withSlangContext.querySlangVectorScores', cause));
      }
      const block = buildSlangContext(getSlangEntries(), cfg.slang?.injectMax ?? 8, currentKey, {
        contextQuery,
        matchOnly,
        ...(vectorScores ? { vectorScores } : {}),
        ...(opts && typeof opts === 'object' && typeof opts.rng === 'function' ? { rng: opts.rng } : {}),
        ...(opts && typeof opts === 'object' && opts.nowMs !== undefined ? { nowMs: opts.nowMs } : {}),
      });
      if (block) parts.push(block);
      if (contextQuery && memeWikiStore) {
        try {
          const blockLower = String(block || '').toLowerCase();
          const wikiHits = memeWikiStore
            .lookupMemeWiki(contextQuery, { limit: 2 })
            .filter((item) => item?.term && !blockLower.includes(`「${String(item.term).toLowerCase()}」`));
          if (wikiHits.length > 0) {
            parts.push(
              '【离线梗百科参考】\n' + wikiHits.map((item) => `- 「${item.term}」：${item.meaning}${item.usage ? `（用法：${item.usage}）` : ''}`).join('\n'),
            );
          }
        } catch (cause) {
          fallbackChannel.publish('bridge.slang-runtime:fallback:withSlangContext.toLowerCase', cause);
        }
      }
    }
    return parts.join('\n\n') + '\n\n' + promptText;
  }
  return { confirmedSlangListV2, withSlangContext };
}
export function createSlangRuntime(options) {
  return assembleSlangRuntime({ storage: options, learning: options, conversation: options });
}
export function assembleSlangRuntime(options) {
  const input = setupSlang(options);
  const slangStore = createSlangStore(input);
  const learner = createLearner(input, slangStore);
  const extraction = createExtraction(input, slangStore, learner);
  const teaching = createTeaching(input, slangStore, extraction);
  const feedback = createFeedback(input, slangStore);
  const slangQuery = createSlangQuery(input, teaching, feedback);
  return {
    saveSlangStore: slangStore.saveSlangStore,
    queueSlangTask: slangStore.queueSlangTask,
    ensureSlangLearnerSession: learner.ensureSlangLearnerSession,
    invalidateSlangLearnerSession: slangStore.invalidateSlangLearnerSession,
    waitLearnerTurn: learner.waitLearnerTurn,
    runSlangExtraction: extraction.runSlangExtraction,
    maybeQueueSlangExtraction: extraction.maybeQueueSlangExtraction,
    tryCaptureInlineSlangTeaching: teaching.tryCaptureInlineSlangTeaching,
    feedSlangWindow: teaching.feedSlangWindow,
    allowSlangSubmit: teaching.allowSlangSubmit,
    publicSlangEntry: teaching.publicSlangEntry,
    confirmedSlangListV2: slangQuery.confirmedSlangListV2,
    withSlangContext: slangQuery.withSlangContext,
    recordSlangUsedOnSendV2: feedback.recordSlangUsedOnSendV2,
    observeIncomingSlangReactionV2: feedback.observeIncomingSlangReactionV2,
    slangVectorIndex: input.slangVectorIndex,
    memeWikiStore: input.memeWikiStore,
  };
}
