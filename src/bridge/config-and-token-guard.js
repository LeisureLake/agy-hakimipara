import { codexConfig } from '../codex-app-server.js';
import { initialSocialConfig, applySocialConfig } from './v5-social-config.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { performanceOptions } from '../turn-performance.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { normalizeOneBotConfig } from '../onebot-client.js';
import { DEFAULT_ONEBOT_LAUNCHER_CONFIG, normalizeOneBotLauncherConfig } from '../onebot-launcher.js';
import { BRIDGE_BACKEND_MODES, normalizeMaxConcurrentTurns, resolveEffectiveBotAgyHome, validateSafeBotAgyHomePath } from '../agy-client.js';
import { isExternalChatBackendMode, normalizeExternalApiConfig } from '../external-chat-backend.js';
import { normalizeBiliConfig } from '../bili/helpers-and-wbi.js';
import { normalizeCompanionConfig } from '../companion-state.js';
import { normalizeGroupStyleConfig } from '../group-style.js';
import { DEFAULT_DOUYIN_CONFIG, normalizeDouyinConfig } from '../v5/douyin-policy.js';
import { normalizeQzoneConfig } from '../v5/qzone-client-services.js';
import { normalizeSharedMemoryConfig } from '../shared-memory.js';
import { normalizeGenericChannelConfig } from '../generic-adapter.js';
import { normalizeNcmConfig } from '../ncm-together.js';
import { SUPPORTED_PLATFORMS, parsePlatformKey, canonicalPlatformSessionKey } from '../platform-key.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { normalizeRemoteTaskConfig } from '../remote-task-runner.js';
import { normalizeJoinRequestsConfig } from '../join-requests.js';
import { normalizeUpdaterConfig } from '../self-updater.js';
import { hasInsecureFallbackKey, normalizeSemanticAuxConfig, protectSemanticAuxKeys } from '../semantic-backend.js';
import { normalizeDesktopPetConfig } from '../desktop-pet.js';
import { cleanWechatAccountRef } from '../identity-links.js';
import { ROLE_INJECT_MAX_CHARS_DEFAULT, applyRoleInjectLimit } from './role-preset-files.js';
import {
  readJsonSafe,
  REASONING_EFFORT_DEFAULT,
  AGY_DEFAULT_MODEL,
  AGY_DEFAULT_EFFORT,
  normalizeReasoningEffort,
  normalizeOwnerQQ,
  normalizeAdminQQs,
  normalizeAccessMode,
  isQqAdminOrOwner,
  normalizeIdList,
  normalizeWechatConfig,
  sanitizeMediaSummary,
} from './bootstrap-fs-and-lock.js';
function attachSections(cfg, sections) {
  Object.assign(cfg, sections);
}
export function sanitizeOwnerTitle(raw, fallback = '') {
  const clean = String(raw ?? '')
    .replace(/[\r\n\t\p{Cc}]/gu, '')
    .trim()
    .slice(0, 16);
  return clean || fallback;
}
export function formatOwnerLabel(cfg, { key = '', userId = '', isOwner = false } = {}) {
  if (!isOwner) return '';
  const ownerTitle = sanitizeOwnerTitle(cfg?.ownerTitle, '管理员');
  const subAdminTitle = sanitizeOwnerTitle(cfg?.subAdminTitle, '副管理员');
  if (String(key || '').startsWith('wechat:')) {
    return `${ownerTitle}（微信 ${userId ?? cfg?.wechat?.ownerWechatId ?? ''}）`;
  }
  const uid = String(userId ?? '').trim();
  const isPrimary = cfg?.ownerQQ != null && (!uid || uid === String(cfg.ownerQQ));
  return isPrimary ? `${ownerTitle}（ownerQQ ${cfg?.ownerQQ ?? ''}）` : `${subAdminTitle}（adminQQ ${uid}）`;
}
export const SEND_TIMEOUT_MS = 15000;
export function qqSendOptions(kind, budgetMs = SEND_TIMEOUT_MS, channel = 'qq') {
  if (channel !== 'qq') return undefined;
  const budget = Math.max(1, Math.floor(Number(budgetMs) || SEND_TIMEOUT_MS));
  const margin = Math.min(100, Math.floor(budget / 10));
  const reserve = kind === 'group' ? Math.min(4500, Math.floor(budget * 0.3)) : margin;
  return { timeoutMs: budget - reserve, deadlineMs: Date.now() + budget - margin };
}
export const DSH_CONTROL_TIMEOUT_MS = 15000;
export const BOUND_SESSION_ID_RE = /^qqb-[gp]-\d+(?:-[a-f0-9]{32})?$/;
export const APPROVE_WORDS = new Set(['通过', '同意', '允许', '批准', 'yes', 'y', 'approve', 'ok']);
export const REJECT_WORDS = new Set(['拒绝', '不同意', '不允许', '驳回', 'no', 'n', 'reject', 'deny']);
const TOKEN_FRAGMENT_WIDTH = 12;
const MAX_INDEXED_FRAGMENTS = 32768;
function containsProtectedFragment(value, tokens) {
  for (const token of tokens) {
    if (!token) continue;
    for (let i = 0; i + TOKEN_FRAGMENT_WIDTH <= token.length; i++) {
      if (value.includes(token.slice(i, i + TOKEN_FRAGMENT_WIDTH))) return true;
    }
  }
  return false;
}
// 两个集合可由控制台直接清空，索引与集合一起维护。共享片段按出现次数计数。
class ProtectedTokenSet extends Set {
  #counts = new Map();
  #overflow = new Set();
  #update(token, delta) {
    for (let i = 0; i + TOKEN_FRAGMENT_WIDTH <= token.length; i++) {
      const fragment = token.slice(i, i + TOKEN_FRAGMENT_WIDTH);
      const count = (this.#counts.get(fragment) || 0) + delta;
      if (count) this.#counts.set(fragment, count);
      else this.#counts.delete(fragment);
    }
  }
  add(token) {
    if (this.has(token)) return this;
    if (typeof token !== 'string' || this.#counts.size + token.length > MAX_INDEXED_FRAGMENTS) {
      this.#overflow.add(token);
    } else {
      this.#update(token, 1);
    }
    return super.add(token);
  }
  delete(token) {
    if (!super.delete(token)) return false;
    if (!this.#overflow.delete(token)) this.#update(token, -1);
    return true;
  }
  clear() {
    super.clear();
    this.#counts.clear();
    this.#overflow.clear();
  }
  matches(value) {
    if (!this.size) return false;
    // 少量令牌配长文本时，原生字符串查找比逐字切片更省。
    if (value.length > this.#counts.size * 2) return containsProtectedFragment(value, this);
    for (let i = 0; i + TOKEN_FRAGMENT_WIDTH <= value.length; i++) {
      if (this.#counts.has(value.slice(i, i + TOKEN_FRAGMENT_WIDTH))) return true;
    }
    return this.#overflow.size > 0 && containsProtectedFragment(value, this.#overflow);
  }
}
function createTokenStore() {
  const KNOWN_AGENT_TOKENS = new ProtectedTokenSet();
  const CONVERSATION_TOKENS = new Map();
  const MAX_KNOWN_AGENT_TOKENS = 512;
  const EXTRA_PROTECTED_TOKENS = new ProtectedTokenSet();
  function rememberAgentToken(key, token) {
    const tk = String(token ?? '');
    if (!tk) return;
    const prev = CONVERSATION_TOKENS.get(key);
    if (prev && prev[0] === tk) return;
    const next = prev ? [tk, prev[0]] : [tk];
    if (prev && prev[1]) KNOWN_AGENT_TOKENS.delete(prev[1]);
    CONVERSATION_TOKENS.set(key, next);
    KNOWN_AGENT_TOKENS.add(tk);
    if (KNOWN_AGENT_TOKENS.size > MAX_KNOWN_AGENT_TOKENS) {
      const live = new Set([...CONVERSATION_TOKENS.values()].map((pair) => pair[0]));
      for (const old of [...KNOWN_AGENT_TOKENS]) {
        if (KNOWN_AGENT_TOKENS.size <= MAX_KNOWN_AGENT_TOKENS) break;
        if (!live.has(old)) KNOWN_AGENT_TOKENS.delete(old);
      }
    }
  }
  function forgetAgentToken(key) {
    const prev = CONVERSATION_TOKENS.get(key);
    if (!prev) return;
    for (const tk of prev) KNOWN_AGENT_TOKENS.delete(tk);
    CONVERSATION_TOKENS.delete(key);
  }
  function rememberProtectedCredential(token) {
    const tk = String(token ?? '').trim();
    if (tk && tk.length >= TOKEN_FRAGMENT_WIDTH) EXTRA_PROTECTED_TOKENS.add(tk);
  }
  function hasKnownTokenFragment(text) {
    const value = String(text ?? '');
    if (value.length < TOKEN_FRAGMENT_WIDTH) return false;
    return KNOWN_AGENT_TOKENS.matches(value) || EXTRA_PROTECTED_TOKENS.matches(value);
  }
  function redactSensitiveText(text) {
    let raw = String(text ?? '');
    try {
      const flags = SENSITIVE_RE.flags.includes('g') ? SENSITIVE_RE.flags : SENSITIVE_RE.flags + 'g';
      raw = raw.replace(new RegExp(SENSITIVE_RE.source, flags), '***');
    } catch (cause) {
      fallbackChannel.publish('bridge.config-and-token-guard:fallback:redactSensitiveText.replace', cause);
    }
    for (const setRef of [KNOWN_AGENT_TOKENS, EXTRA_PROTECTED_TOKENS]) {
      for (const token of setRef) {
        if (token && raw.includes(token)) raw = raw.split(token).join('***');
      }
    }
    return hasKnownTokenFragment(raw) ? '***' : raw;
  }
  return {
    KNOWN_AGENT_TOKENS,
    CONVERSATION_TOKENS,
    EXTRA_PROTECTED_TOKENS,
    rememberAgentToken,
    forgetAgentToken,
    rememberProtectedCredential,
    hasKnownTokenFragment,
    redactSensitiveText,
  };
}
function extractMediaFromSegments(segments) {
  const media = [];
  const fileMedia = (d) => {
    const fname = String(d.name ?? d.file ?? '').trim();
    const kind = /\.(?:mp4|webm|mov|mkv|avi)$/i.test(fname) ? 'video' : /\.(?:mp3|wav|ogg|flac|m4a|aac|amr)$/i.test(fname) ? 'audio' : null;
    if (!kind) return;
    media.push({
      kind,
      file: String(d.file ?? ''),
      url: String(d.url ?? ''),
      fileId: String(d.file_id ?? d.fileId ?? ''),
      summary: sanitizeMediaSummary(fname),
    });
  };
  for (const seg of segments ?? []) {
    if (!seg || typeof seg !== 'object') continue;
    const d = seg.data ?? {};
    if (seg.type === 'file') {
      fileMedia(d);
    } else if (seg.type === 'image' || seg.type === 'mface') {
      const sticker = seg.type === 'mface';
      media.push({
        kind: sticker ? 'sticker' : 'image',
        file: String(d.file ?? ''),
        url: String(d.url ?? ''),
        subType: sticker ? '1' : String(d.sub_type ?? d.subType ?? ''),
        summary: sanitizeMediaSummary(d.summary),
        emojiId: String(d.emoji_id ?? d.emojiId ?? ''),
        emojiPackageId: String(d.emoji_package_id ?? d.emojiPackageId ?? ''),
        emojiKey: String(d.key ?? ''),
      });
    } else if (seg.type === 'face') {
      media.push({
        kind: 'face',
        faceId: String(d.id ?? ''),
        url: String(d.url ?? ''),
        summary: sanitizeMediaSummary(d.summary),
      });
    } else if (seg.type === 'video' || seg.type === 'record') {
      const video = seg.type === 'video';
      media.push({
        kind: video ? 'video' : 'audio',
        file: String(d.file ?? ''),
        url: String(d.url ?? ''),
        fileId: String(d.file_id ?? d.fileId ?? ''),
        summary: sanitizeMediaSummary(d.summary || (video ? d.file_name || d.name : d.text) || ''),
      });
    }
  }
  return media;
}
function createAccessRules(resolveOwnerWechatUid) {
  function matchesPlatformScopedList(list, kind, idStr, normPlat) {
    for (const raw of Array.isArray(list) ? list : []) {
      const entry = String(raw ?? '').trim();
      if (!entry) continue;
      const m = /^(qq|wechat):(?:(group|private):)?(\d+)$/i.exec(entry);
      if (m) {
        const ePlat = m[1].toLowerCase();
        const eKind = m[2] ? m[2].toLowerCase() : '';
        const eId = String(Number(m[3]));
        if (eId !== String(Number(idStr))) continue;
        if (eKind && eKind !== kind) continue;
        if (normPlat && normPlat === ePlat) return true;
        continue;
      }
      if (entry === idStr) return true;
    }
    return false;
  }
  function allowed(kind, id, cfg, platform = '', { ownerWechatUid } = {}) {
    const s = String(id);
    const p = String(platform ?? '')
      .trim()
      .toLowerCase();
    const normPlat = SUPPORTED_PLATFORMS.some((platform) => platform === p) ? p : '';
    const denyList = cfg?.deny?.[kind] ?? cfg?.deny?.[kind + 's'] ?? [];
    if (matchesPlatformScopedList(denyList, kind, s, normPlat)) return false;
    if (kind === 'private' && (!normPlat || normPlat === 'qq') && isQqAdminOrOwner(s, cfg)) {
      return true;
    }
    if (kind === 'private' && normPlat === 'wechat') {
      const ownerWx =
        (ownerWechatUid ?? (typeof resolveOwnerWechatUid === 'function' ? String(resolveOwnerWechatUid() || '').trim() : '')) ||
        (() => {
          const raw = cleanWechatAccountRef(cfg?.wechat?.ownerWechatId ?? '');
          return /^\d+$/.test(raw) ? raw : '';
        })();
      if (ownerWx && s === ownerWx) return true;
    }
    const effAccessMode =
      kind === 'group'
        ? cfg?.groupAccessMode !== undefined
          ? normalizeAccessMode(cfg.groupAccessMode)
          : normalizeAccessMode(cfg?.accessMode)
        : cfg?.privateAccessMode !== undefined
          ? normalizeAccessMode(cfg.privateAccessMode)
          : normalizeAccessMode(cfg?.accessMode);
    if (effAccessMode === 'blacklist') return true;
    const allowList = cfg?.allow?.[kind] ?? cfg?.allow?.[kind + 's'] ?? [];
    if (allowList.length > 0) return matchesPlatformScopedList(allowList, kind, s, normPlat);
    return Boolean(cfg?.allowAllWhenEmpty);
  }
  function canonicalV2Key(key) {
    return canonicalPlatformSessionKey(key);
  }
  function encodeSelfKey(key) {
    const canonical = canonicalV2Key(key);
    if (!canonical) return '';
    const parsed = parsePlatformKey(canonical);
    if (!parsed) return '';
    return `qqb-${parsed.kind === 'group' ? 'g' : 'p'}-${parsed.id}-${crypto.randomBytes(16).toString('hex')}`;
  }
  return { matchesPlatformScopedList, allowed, canonicalV2Key, encodeSelfKey };
}
export function createConfigAndTokenGuard({ ROOT, safeResolveAgyBinary, setRoleInjectMaxChars, resolveOwnerWechatUid = null, log }) {
  const tokens = createTokenStore();
  const { rememberProtectedCredential } = tokens;
  const rules = createAccessRules(resolveOwnerWechatUid);
  return {
    ...tokens,
    loadConfig: loadConfig.bind({
      ROOT,
      safeResolveAgyBinary,
      setRoleInjectMaxChars,
      log,
      rememberProtectedCredential,
    }),
    extractMediaFromSegments,
    ...rules,
  };
}
function resolveAgyConfig(file, ROOT, safeResolveAgyBinary, rememberProtectedCredential) {
  const wsDir = file.agy?.workspaceDir ? path.resolve(ROOT, String(file.agy.workspaceDir)) : path.join(ROOT, 'cat-workspace');
  const iso = resolveEffectiveBotAgyHome(file.agy || {}, { dataDir: ROOT });
  const safeHomeCheck = iso.effectiveHome ? validateSafeBotAgyHomePath(iso.effectiveHome, { dataDir: ROOT, workspaceDir: wsDir }) : { ok: true, value: '' };
  const effBotHome = safeHomeCheck.ok ? safeHomeCheck.value : '';
  const externalApi = normalizeExternalApiConfig(file.agy?.externalApi);
  if (externalApi.openaiApiKey) rememberProtectedCredential(externalApi.openaiApiKey);
  if (externalApi.geminiApiKey) rememberProtectedCredential(externalApi.geminiApiKey);
  return {
    performance: performanceOptions(file.agy?.performance),
    codex: codexConfig(file.agy?.codex),
    backendMode: BRIDGE_BACKEND_MODES.includes(String(file.agy?.backendMode || '').trim()) ? String(file.agy?.backendMode).trim() : 'auto',
    externalApi,
    botAgyHomeEnabled: Boolean(effBotHome) && iso.enabled,
    botAgyHomePath: safeHomeCheck.ok ? iso.customPath : '',
    botAgyHome: effBotHome,
    binaryPath: safeResolveAgyBinary(file.agy?.binaryPath),
    workspaceDir: wsDir,
    model: String(file.agy?.model || AGY_DEFAULT_MODEL).trim() || AGY_DEFAULT_MODEL,
    effort: String(file.agy?.effort || AGY_DEFAULT_EFFORT).trim() || AGY_DEFAULT_EFFORT,
    turnTimeoutMs: (() => {
      const n = Number(file.agy?.turnTimeoutMs);
      return Number.isFinite(n) && n >= 10_000 ? Math.round(n) : 600_000;
    })(),
    toolStallTimeoutMs: (() => {
      const raw = file.agy?.toolStallTimeoutMs;
      if (raw === 0) return 0;
      const n = Number(raw);
      return Number.isFinite(n) && n >= 10_000 ? Math.min(600_000, Math.round(n)) : 150_000;
    })(),
    toolStallSlowTimeoutMs: (() => {
      const n = Number(file.agy?.toolStallSlowTimeoutMs);
      return Number.isFinite(n) && n >= 10_000 ? Math.min(600_000, Math.round(n)) : 300_000;
    })(),
    maxThinkingMs: (() => {
      const raw = file.agy?.maxThinkingMs;
      if (raw === 0) return 0;
      const n = Number(raw);
      return Number.isFinite(n) && n >= 10_000 ? Math.min(300_000, Math.round(n)) : 75_000;
    })(),
    maxThinkingChars: (() => {
      const raw = file.agy?.maxThinkingChars;
      if (raw === 0) return 0;
      const n = Number(raw);
      return Number.isFinite(n) && n >= 500 ? Math.min(50_000, Math.round(n)) : 5500;
    })(),
    warmIdleTtlMs: (() => {
      const n = Number(file.agy?.warmIdleTtlMs);
      return Number.isFinite(n) && n >= 60_000 ? Math.min(24 * 3600_000, Math.round(n)) : 2 * 60 * 60_000;
    })(),
    autoCleanupArchivedHours: (() => {
      const raw = file.agy?.autoCleanupArchivedHours;
      if (raw === undefined || raw === null || raw === '') return 0;
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? Math.min(8760, Math.max(1, Math.round(n))) : 0;
    })(),
    maxConcurrentTurns: normalizeMaxConcurrentTurns(file.agy?.maxConcurrentTurns, 2),
    contextGuard:
      file.agy?.contextGuard && typeof file.agy.contextGuard === 'object' && !Array.isArray(file.agy.contextGuard) ? { ...file.agy.contextGuard } : undefined,
    sessionModelOverrides: (() => {
      const raw = file.agy?.sessionModelOverrides;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
      const out = {};
      for (const [rawKey, entry] of Object.entries(raw)) {
        const k = String(rawKey ?? '').trim();
        if (!k || k.length > 120 || /\p{Cc}/u.test(k)) continue;
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const model = String(entry.model ?? '').trim();
        if (!model || model.length > 160 || /\p{Cc}/u.test(model)) continue;
        const effort = String(entry.effort ?? '')
          .trim()
          .toLowerCase();
        out[k] = { model, ...(effort ? { effort } : {}) };
      }
      return out;
    })(),
  };
}
function initialBackend(file, ROOT, safeResolveAgyBinary, rememberProtectedCredential) {
  const cfg = {
    // Only local, explicit installs can enable scheduled plugin notifications.
    extensions: {
      scheduler: {
        enabled: file.extensions?.scheduler?.enabled === true,
        allowedExtensions: Array.isArray(file.extensions?.scheduler?.allowedExtensions) ? file.extensions.scheduler.allowedExtensions.slice(0, 8) : [],
      },
    },
    backend: 'agy-cli',
    dsh: {
      baseUrl: 'http://127.0.0.1:3080',
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      reasoningEffort: 'max',
      authToken: '',
      authHeader: 'authorization',
      authPrefix: 'Bearer',
      allowRemote: false,
      autoDiscoverPort: true,
      ...(file.dsh ?? {}),
    },
    agy: resolveAgyConfig(file, ROOT, safeResolveAgyBinary, rememberProtectedCredential),
  };
  return cfg;
}
function initialCommunity(slang, social) {
  return {
    slang: {
      enabled: false,
      autoExtract: false,
      extractMinMessages: 30,
      extractCooldownMs: 30 * 60 * 1000,
      inferenceThresholds: [3, 6, 12],
      injectMax: 8,
      learnerPreset: 'qq-chat',
      workspaceTitle: 'QQ 黑话学习',
      autoResearch: false,
      autoConfirm: false,
      onlineLookup: true,
      ...(slang ?? {}),
    },
    social: {
      enabled: true,
      triggerProbability: 0.1,
      contextWindow: 20,
      activeCheckMinMs: 10 * 1000,
      activeCheckMaxMs: 30 * 1000,
      activeReplyDelayMinMs: 2 * 1000,
      activeReplyDelayMaxMs: 8 * 1000,
      activeDurationEnabled: true,
      activeDurationMinMs: 15 * 60 * 1000,
      activeDurationMaxMs: 30 * 60 * 1000,
      idleWindowMs: 6 * 60 * 1000,
      idleRetryProbability: 0.25,
      idleRetryWaitMs: 2 * 60 * 1000,
      proactiveEnabled: false,
      proactiveIdleThresholdMs: 30 * 60 * 1000,
      proactiveCheckMinMs: 45 * 60 * 1000,
      proactiveCheckMaxMs: 90 * 60 * 1000,
      proactiveProbability: 0.2,
      skipProbability: 0.15,
      surrenderProbability: 0,
      maxReplyChars: 500,
      mustReplyKeywords: ['哈基米', '小猫', '猫猫', '咪', 'gemini', '在吗'],
      burstEnabled: true,
      burstIntervalMinMs: 350,
      adaptiveShortGap: true,
      burstIntervalMaxMs: 900,
      longGapProbability: 0.1,
      longGapMinMs: 2500,
      longGapMaxMs: 5000,
      ...(social ?? {}),
    },
  };
}
function applyBackend(cfg, log) {
  if (cfg.backend === 'agy-cli') {
    try {
      cfg.agy.effort = normalizeReasoningEffort(cfg.agy.effort ?? AGY_DEFAULT_EFFORT);
    } catch (error) {
      log(`⚠️ config.json 的 agy.effort「${cfg.agy.effort}」非法，已回退 ${AGY_DEFAULT_EFFORT}（${error instanceof Error ? error.message : error}）`);
      cfg.agy.effort = AGY_DEFAULT_EFFORT;
    }
    const extMode = isExternalChatBackendMode(cfg.agy.backendMode);
    cfg.dsh.provider = extMode ? cfg.agy.backendMode : 'antigravity';
    cfg.dsh.model =
      cfg.agy.backendMode === 'openai-compat'
        ? cfg.agy.externalApi?.openaiModel || cfg.agy.model
        : cfg.agy.backendMode === 'gemini-api'
          ? cfg.agy.externalApi?.geminiModel || cfg.agy.model
          : cfg.agy.model;
    cfg.dsh.reasoningEffort = extMode ? 'none' : cfg.agy.effort;
    if (cfg.agy.backendMode === 'codex-cli') {
      cfg.dsh.provider = 'codex-cli';
      cfg.dsh.model = cfg.agy.codex.model;
      cfg.dsh.reasoningEffort = cfg.agy.codex.effort;
    }
    cfg.dsh.authTokenExplicit = false;
  } else {
    cfg.dsh.authTokenExplicit = Boolean(cfg.dsh.authToken);
    try {
      cfg.dsh.reasoningEffort = normalizeReasoningEffort(cfg.dsh.reasoningEffort ?? REASONING_EFFORT_DEFAULT);
    } catch (error) {
      log(
        `⚠️ config.json 的 dsh.reasoningEffort「${cfg.dsh.reasoningEffort}」非法，已回退 ${REASONING_EFFORT_DEFAULT}（${error instanceof Error ? error.message : error}）`,
      );
      cfg.dsh.reasoningEffort = REASONING_EFFORT_DEFAULT;
    }
  }
}
function runtimeModeOption(value) {
  // Preserve legacy config shapes until the user explicitly saves a preference.
  return typeof value === 'boolean' ? { liteRuntime: value } : {};
}
function loadConfig() {
  const { ROOT, safeResolveAgyBinary, setRoleInjectMaxChars, log, rememberProtectedCredential } = this;
  const p = path.join(ROOT, 'config.json');
  const file = readJsonSafe(p, null, true);
  if (!file || typeof file !== 'object' || Array.isArray(file)) throw new Error(`配置格式错误：${p}`);
  const cfg = {
    ...initialBackend(file, ROOT, safeResolveAgyBinary, rememberProtectedCredential),
    onebot: normalizeOneBotConfig(file.onebot ?? {}),
    onebotLauncher: normalizeOneBotLauncherConfig(file.onebot?.launcher ?? file.onebotLauncher ?? DEFAULT_ONEBOT_LAUNCHER_CONFIG),
    wechat: normalizeWechatConfig(file.wechat ?? {}),
    ncm: normalizeNcmConfig(file.ncm ?? {}),
    sessionCwd: file.sessionCwd ?? '',
    agentPreset: file.agentPreset ?? 'qq-chat',
    workspaceTitle: file.workspaceTitle ?? 'QQ 聊天',
    ownerQQ: normalizeOwnerQQ(file.ownerQQ),
    ownerTitle: sanitizeOwnerTitle(file.ownerTitle, ''),
    subAdminTitle: sanitizeOwnerTitle(file.subAdminTitle, ''),
    adminQQs: normalizeAdminQQs(file.adminQQs, normalizeOwnerQQ(file.ownerQQ)),
    accessMode: normalizeAccessMode(file.accessMode),
    groupAccessMode: file.groupAccessMode !== undefined ? normalizeAccessMode(file.groupAccessMode) : normalizeAccessMode(file.accessMode),
    privateAccessMode: file.privateAccessMode !== undefined ? normalizeAccessMode(file.privateAccessMode) : normalizeAccessMode(file.accessMode),
    proactiveGroupIds: normalizeIdList(file.proactiveGroupIds),
    allow: {
      private: normalizeIdList(file.allow?.private ?? file.allow?.privates ?? []),
      groups: normalizeIdList(file.allow?.groups ?? file.allow?.group ?? []),
    },
    deny: {
      private: normalizeIdList(file.deny?.private ?? file.deny?.privates ?? []),
      groups: normalizeIdList(file.deny?.groups ?? file.deny?.group ?? []),
    },
    ignore: { sendQQ: normalizeIdList(file.ignore?.sendQQ ?? file.ignore?.senders ?? []) },
    allowAllWhenEmpty: file.allowAllWhenEmpty === true,
    ackMessage: file.ackMessage ?? '🤔 收到，正在思考…',
    sendDelayMs: file.sendDelayMs ?? 300,
    questionTimeoutMs: file.questionTimeoutMs ?? 5 * 60 * 1000,
    ...runtimeModeOption(file.liteRuntime),
    consolePort: file.consolePort ?? 3120,
    consoleToken: file.consoleToken ?? '',
    pricing: file.pricing ?? null,
    remoteTask: normalizeRemoteTaskConfig(file.remoteTask),
    joinRequests: normalizeJoinRequestsConfig(file.joinRequests),
    security: {
      interceptNotify: true,
      interceptNotifyOwner: true,
      ...(file.security ?? {}),
      normalSessionPolicy: file.security?.normalSessionPolicy === 'conservative' ? 'conservative' : 'permissive',
    },
    ...initialCommunity(file.slang, file.social),
    socialV2: initialSocialConfig({ socialV2: file.socialV2 }),
  };
  const rawFileV2 = applySocialConfig(cfg, file);
  applyBackend(cfg, log);
  attachSections(cfg, {
    role: {
      maxInjectChars: ROLE_INJECT_MAX_CHARS_DEFAULT,
      injectEveryNWakes: 12,
      injectDedupeWindowMs: 8000,
      ...(file.role ?? {}),
    },
  });
  if (rawFileV2?.activePreset !== 'custom' && Number(cfg.role.injectEveryNWakes) === 4) {
    cfg.role.injectEveryNWakes = 12;
  }
  const nextMaxChars = applyRoleInjectLimit(cfg.role.maxInjectChars);
  setRoleInjectMaxChars(nextMaxChars);
  if (nextMaxChars !== cfg.role.maxInjectChars) {
    log(`人格注入上限已按范围校正为 ${nextMaxChars} 字符（配置值 ${cfg.role.maxInjectChars}，允许 1000~20000）`);
  }
  const semanticAux = normalizeSemanticAuxConfig(file.semanticAux);
  protectSemanticAuxKeys(semanticAux, rememberProtectedCredential);
  if (semanticAux.openaiFallbacks.some(hasInsecureFallbackKey)) {
    log('已停用携带密钥的非回环 HTTP 备用模型，请改用 HTTPS 或清除密钥。');
  }
  const douyin = normalizeDouyinConfig(file.douyin ?? DEFAULT_DOUYIN_CONFIG);
  const bilibili = normalizeBiliConfig(file.bilibili);
  const sharedMemory = normalizeSharedMemoryConfig(file.sharedMemory);
  const genericChannel = normalizeGenericChannelConfig(file.genericChannel);
  const companion = normalizeCompanionConfig(file.companion);
  const groupStyle = normalizeGroupStyleConfig(file.groupStyle);
  const updater = normalizeUpdaterConfig(file.updater);
  const desktopPet = normalizeDesktopPetConfig(file.desktopPet);
  const qzone = normalizeQzoneConfig(file.qzone);
  attachSections(cfg, {
    semanticAux,
    douyin,
    bilibili,
    sharedMemory,
    genericChannel,
    companion,
    groupStyle,
    updater,
    desktopPet,
    qzone,
  });
  return cfg;
}
