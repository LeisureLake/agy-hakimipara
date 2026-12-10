// Antigravity QQ 猫猫桥接主程序（通用 OneBot v11 ↔ Antigravity CLI & 客户端内嵌 Sidecar 服务）。
//
// 支持 NapCatQQ / Lagrange.OneBot / LLOneBot 等任意标准 OneBot v11 机器人框架，
// 支持反向 WebSocket、正向 WebSocket 与 HTTP API 多模式热切换。
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync, spawn as spawnDetached } from 'node:child_process';
import { GEN1_ROLE_LINE_RE, parseRoleSections, roleCharStats, selectRoleText } from './role-card.js';
import { createPromptAuditStore } from './prompt-audit.js';
import { fileURLToPath } from 'node:url';
import { OneBotClient, normalizeOneBotConfig, text } from './onebot-client.js';
import {
  DEFAULT_ONEBOT_LAUNCHER_CONFIG,
  createOneBotLauncher,
  normalizeOneBotLauncherConfig,
} from './onebot-launcher.js';
import { unwrap, createTurnCollector } from './turn-collector.js';
import { AgyApiClient, AGY_ACCEPTED_EFFORT_OPTIONS, AGY_EFFORT_OPTIONS, DEFAULT_AGY_MODEL, executeAgyCliPrintTurn, inspectBotAgyHomeCredentials, mapWakeReasonToPreviewTag, normalizeContextGuardConfig, normalizeMaxConcurrentTurns, resolveAgyBinary, resolveEffectiveBotAgyHome, resolveEffectiveContextGuard, summarizePromptForLivePreview, syncBotAgyHomeCredentials, validateSafeAgyBinaryPath, validateSafeBotAgyHomePath } from './agy-client.js';
import { CODE_ROOT, ensureRuntimeInitialized, resolveNodeRuntimeExecutable } from './runtime-paths.js';
import { resolveCodexBinary } from './codex-imagegen.js';
import { BiliAuthError, createBiliClient, normalizeBiliConfig, parseRoamShareTargets } from './bili-client.js';
import { createCompanionStateManager, normalizeCompanionConfig } from './companion-state.js';
import { createAgyDailySchedule } from './agy-daily-schedule.js';
import { createGroupStyleManager, normalizeGroupStyleConfig } from './group-style.js';
import { createDouyinCdpController } from './douyin-cdp.js';
import { DEFAULT_DOUYIN_CONFIG, createDouyinWatchManager, normalizeDouyinConfig } from './douyin-watch.js';
import { createSharedMemoryStore, normalizeSharedMemoryConfig } from './shared-memory.js';
import { createGenericChannelAdapter, normalizeGenericChannelConfig } from './generic-adapter.js';
import { buildPrivateCrossGroupMemory, selectHybridMemories } from './bm25-search.js';
import {
  DEFAULT_GROUP_WELCOME_CONFIG,
  DEFAULT_LONG_FORWARD_CONFIG,
  DEFAULT_REPEAT_CHAIN_CONFIG,
  DEFAULT_SMART_CHIME_CONFIG,
  buildLongForwardNodes,
  createGroupWelcomeTracker,
  createRepeatChainTracker,
  evaluateGroupRhythmGuardrails,
  evaluateGroupSmartChime,
  isInNightQuietHours,
  isUpstreamQuotaOrAuthError,
  normalizeSmartChimeConfig,
  observeSmartChimeIncoming,
  recordSmartChimeReply,
  shouldPackLongForward,
  transcribeIncomingVoiceSegments,
} from './group-enhancements.js';
import { detectAudioFormat } from './native-media.js';
import { createBotPermissionsManager } from './bot-permissions.js';
import { createSilenceJudge } from './silence-judge.js';
import { filterRealFriends, isVirtualSystemFriend, isVirtualSystemUid } from './contacts-filter.js';
import { createRuntimeMetrics } from './runtime-metrics.js';
import { DEFAULT_AFFECTION_CONFIG, normalizeAffectionConfig } from './affection-system.js';
import { createSqliteMemoryEngine, sanitizeDisplayName } from './memory-sqlite.js';
import { parseQqJsonCard, parseQqMusicSegment, parseQqXmlCard } from './qq-card-parser.js';
import { DEFAULT_MUSIC_CONFIG, createMusicClient, normalizeMusicConfig } from './music-client.js';
import { DEFAULT_NCM_CONFIG, createNcmTogetherManager, normalizeNcmConfig } from './ncm-together.js';
import { checkPluginUpdate, getInstalledPluginDir, getLocalVersionInfo, performOnlineUpdate } from './self-updater.js';
import { applySystemProxyToEnv, proxyAwareFetch } from './system-proxy.js';
import { archiveClientConversationQuietly, callClientLsRpc, discoverClientLanguageServer, executeClientLsTurn } from './client-ls-runner.js';
import { mdToPlain, splitForQQ, truncateText, truncateTextTail } from './md-to-plain.js';
import {
  DEFAULT_OWNER_PROACTIVE_SCHEDULE,
  VALID_ALARM_TIERS,
  VALID_OWNER_PROACTIVE_TIERS,
  buildOwnerAlarmPrompt,
  buildOwnerProactivePrompt,
  buildOwnerProactiveToolGuide,
  computeNextNonSleepStartAt,
  containsGoodnightKeyword,
  getBeijingTimeParts,
  normalizeOwnerEventAlarm,
  normalizeOwnerProactiveSchedule,
  normalizeOwnerProactiveState,
  resolveOwnerProactiveSlot,
  stripHiddenProactiveTags,
  validateOwnerScheduleCoverage,
} from './owner-proactive.js';
import {
  SUPPORTED_PLATFORMS,
  parsePlatformKey,
  makePlatformKey,
  canonicalPlatformSessionKey,
  contactCompositeKey,
  resolveLegacyBareKey,
  extractSessionParts,
  isGroupSessionKey,
  isPrivateSessionKey,
} from './platform-key.js';

for (const stream of [process.stdout, process.stderr]) {
  stream?.on?.('error', (err) => {
    if (err?.code === 'EPIPE' || err?.code === 'ERR_STREAM_DESTROYED') return;
    throw err;
  });
}
import { compressImageForSticker } from './media-normalize.js';
import { computeImageDHash, importStickerBatch } from './sticker-ops.js';
import { SENSITIVE_RE } from './sensitive.js';
import { looksLikeUnfinished } from './v2-wait.js';
import {
  computeMessageMergeDelay,
  normalizeMessageMergeConfig,
  resolveExistingWakeUpdate,
  shouldApplyMessageMerge,
} from './message-merge.js';
import { compactModelMessage, describeAge, sanitizeUntrustedText } from './qq-model-view.js';
import { safeFetchBuffer } from './safe-fetch.js';
import { createMediaPipeline, getImageDimensions, mimeFromBuffer, mimeFromUrl } from './bridge/media-pipeline.js';
import { AUDIO_EXTS, cleanupTemp, describeAudio, inspectAudio, listAudioFiles, processAudioVolume, resolveAudioProcessing, resolveAudioSource, safeJoinLibrary } from './send-voice-lib.js';
import { probeFfmpegExecutable } from './voice-core.js';
import {
  DEFAULT_TTS_CONFIG,
  DOUBAO_TTS_VOICES,
  EDGE_TTS_VOICES,
  GOOGLECLOUD_TTS_VOICES,
  maskTtsConfig,
  normalizeTtsConfig,
  synthesizeSpeech,
} from './tts-engine.js';
import {
  createTrpgStore,
  handleTrpgCommand,
  normalizeTrpgConfig,
} from './trpg-dice.js';
import {
  buildFactCheckDirective,
  createFactCheckStore,
  detectFactCheckTrigger,
  isDebunkVerdict,
  normalizeFactCheckConfig,
} from './fact-check.js';
import { createReminderStore } from './reminders.js';
import { hardenDir, manualDirCommand } from './state-acl.mjs';
import { createBridgeRouter } from './routes/index.js';
import { attachOneBotEventDispatch } from './events/onebot-dispatch.js';
import { createExtensionManager } from './extensions-loader.js';
import { createSemanticAuxClient, maskSemanticAuxConfig, normalizeSemanticAuxConfig } from './semantic-backend.js';
import { extractForwardIds, forwardIdFromData, sanitizeForwardId } from './forward.js';
import { GOOGLE_OFFICIAL_PRICE_TABLE, resolvePriceTable } from './model-prices.js';
import { createTokenLedger } from './token-ledger.js';
import {
  loadSlang,
  saveSlang,
  upsertSlangEntry,
  buildSlangContext,
  buildExtractionPrompt,
  buildResearchPrompt,
  parseExtractionJson,
  parseResearchJson,
  normalizeSlangScope,
  slangScopeVisible,
  SLANG_STATUS,
  SLANG_MAX_ENTRIES
} from './slang-learner.js';
import {
  loadStickerStore,
  saveStickerStore,
  normalizeStickerEntry,
  normalizeDisabledPacks,
  filterStickerEntries,
  mergeStickerLibrary,
  findSticker,
  stickerForScope,
  formatStickerList,
  buildStickerContext,
  buildStickerStrategyHint,
  evaluateStickerTurnGate,
  normalizeStickerSendProbability,
  applyStickerNote,
  markStickerUsed,
  normalizeNoteScope,
  noteScopeVisible,
  getStickerPrivacyScope,
} from './sticker-lib.js';
import {
  DEFAULT_KAOMOJI_CONFIG,
  normalizeKaomojiConfig,
  evaluateKaomojiTurnGate,
  buildKaomojiPromptLine,
  replaceKaomojiPlaceholders,
  stripKaomojiPlaceholders,
  stripKaomojiFromText,
} from './kaomoji-lib.js';
import {
  buildRefImagePromptHint,
  createRefImageStore,
  shouldAttachSelfRefForMessage,
} from './ref-image-lib.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RUNTIME_PATHS = ensureRuntimeInitialized();
const ROOT = RUNTIME_PATHS.dataDir;
const PLUGIN_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(CODE_ROOT, 'package.json'), 'utf8'));
    return String(pkg?.version || '').trim() || '3.0.7';
  } catch {
    return '3.0.7';
  }
})();
let _cachedConsoleAssetVer = null;
let _cachedConsoleAssetVerAt = 0;
function getConsoleAssetVer() {
  const now = Date.now();
  if (_cachedConsoleAssetVer && now - _cachedConsoleAssetVerAt < 2000) {
    return _cachedConsoleAssetVer;
  }
  try {
    const h = crypto.createHash('sha256');
    h.update(PLUGIN_VERSION);
    const statTag = (p) => {
      try {
        const st = fs.statSync(p);
        h.update(`${p}:${st.size}:${Math.trunc(st.mtimeMs)};`);
      } catch {}
    };
    statTag(path.join(CODE_ROOT, 'public', 'console.html'));
    for (const sub of ['styles', 'views']) {
      const dir = path.join(CODE_ROOT, 'public', sub);
      if (fs.existsSync(dir)) {
        for (const name of fs.readdirSync(dir).sort()) {
          if (/\.(css|js)$/i.test(name)) statTag(path.join(dir, name));
        }
      }
    }
    _cachedConsoleAssetVer = `${PLUGIN_VERSION}-${h.digest('hex').slice(0, 8)}`;
  } catch {
    _cachedConsoleAssetVer = PLUGIN_VERSION;
  }
  _cachedConsoleAssetVerAt = now;
  return _cachedConsoleAssetVer;
}
const STATE_DIR = path.join(ROOT, 'state');
const STATE_FILE = path.join(STATE_DIR, 'sessions.json');
const ROLE_STATE_FILE = path.join(STATE_DIR, 'current-role.json');
const SLANG_FILE = path.join(STATE_DIR, 'slang.json');
const SLANG_SESSION_FILE = path.join(STATE_DIR, 'slang-session.json');
const SOCIAL_V2_FILE = path.join(STATE_DIR, 'social-v2.json');
// 操作者为每个会话预写的「初始提示词」（见 main() 里的 initialPrompts）。
// 单独一个文件：它属于操作者配置，不能随 social-v2.json 的会话状态一起被重置清掉。
const INITIAL_PROMPTS_FILE = path.join(STATE_DIR, 'initial-prompts.json');
const STICKER_FILE = path.join(STATE_DIR, 'stickers.json');
const SHARED_MEMORY_FILE = path.join(STATE_DIR, 'shared-memory.json');
const FEEDBACK_FILE = path.join(STATE_DIR, 'feedback.json');
const TOOL_LOG_FILE = path.join(STATE_DIR, 'tool-calls.jsonl');
const TOKEN_USAGE_FILE = path.join(STATE_DIR, 'token-usage.jsonl');
const ACTIVITY_LOG = path.join(STATE_DIR, 'qq-activity.log');
const BRIDGE_LOG = path.join(STATE_DIR, 'bridge.log');

/**
 * 模式拼写的**唯一**归一入口（输入边界）。
 *
 * `simulation` 是规范名（可作为 `closed-agent` / `simulation` 两类用户配置的输入拼写），
 * `chat` / `reserved` / `reserved2` 是历史拼写 —— 必须继续被**接受**（线上桥接持久化的全局值
 * 就是 `reserved2`），但进程内部一律用历史拼写存储与比较：`currentMode === 'reserved2'` 这类
 * 判断遍布发送闸门、定时器与 preset 解析，把规范名直接塞进 `currentMode` 会让它们全部变成假。
 *
 * 旧写法是 `VALID_MODES = ['chat','closed-agent','reserved','reserved2']`，控制台那处还抄了
 * 一份同样的字面量数组。后果是：在 DSH 设置或 `state/mode.json` 里写 `simulation` 会被**静默
 * 忽略**，`currentMode` 保持上一次的值（进程刚起来时是 `chat`，即一代仿真 —— preset 与工具面
 * 都和二代不同，`v2ToolEnabled` 之类的闸门也不生效）。用户以为切到了仿真，实际跑的是另一套，
 * 而且没有任何日志。规范名与历史名必须在这里收敛成同一个内部值。
 */
const MODE_INPUT_ALIASES = Object.freeze({
  chat: 'chat',
  reserved: 'reserved',
  reserved2: 'reserved2',
  simulation: 'reserved2',
  'closed-agent': 'closed-agent'
});
/** 内部合法模式集合（由别名表派生，避免"两份名单各自漂移"）。 */
const VALID_MODES = Object.freeze([...new Set(Object.values(MODE_INPUT_ALIASES))]);

/** 输入侧归一：返回内部拼写；无法识别返回 null，由调用方 fail-closed。 */
function normalizeModeInput(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  return Object.prototype.hasOwnProperty.call(MODE_INPUT_ALIASES, key) ? MODE_INPUT_ALIASES[key] : null;
}

/**
 * 从 DSH `settings.describe` 的一个命名空间里读某个键，**user 层优先、value 回退**。
 *
 * 为什么不能只读 `value`：DSH 0.2.0-rc.2 的 `settings/update` 写入的是 user 层
 * （profile patch 的显式 config），当次进程内 `describe().value`（取自插件 fiber 的
 * 运行配置）**不会更新**，要重启 DSH 才变。控制台切模式后 5 秒一次的 `refreshMode()`
 * 会读回旧 `value`，把刚选的模式改回去（issue #22，实测复现）。
 * 写哪读哪：`user` 里有显式值就用它，否则回退 `value`（从没写过时 `user` 是空对象，
 * 老行为不变；DSH 以后修好热更新也继续正确）。
 */
function settingFromDshNamespace(ns, key) {
  if (!ns || typeof ns !== 'object') return undefined;
  for (const layer of [ns.user, ns.value]) {
    if (!layer || typeof layer !== 'object' || Array.isArray(layer)) continue;
    if (Object.prototype.hasOwnProperty.call(layer, key) && layer[key] !== undefined) return layer[key];
  }
  return undefined;
}

// 读取 JSON 文件并容错：Windows 下常见 UTF-8 BOM（\uFEFF）会令 JSON.parse 失败。
// required=true 时文件缺失或解析失败直接抛错（用于启动必需配置，fail-fast）。
function readJsonSafe(file, fallback, required = false) {
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return JSON.parse(text);
  } catch (error) {
    if (required) throw new Error(`配置文件读取/解析失败：${file}（${error?.message ?? error}）`);
    return fallback;
  }
}

/**
 * 读取 config.json，并保证拿到一个**可安全改写的普通对象**。
 *
 * 为什么不是 `readJsonSafe(file, null, true) ?? {}`：控制台这些端点都是
 * 「读整份 config → 改一个字段 → 原子写回」。JSON.parse 对字面量 `null` 是**成功**的，
 * 于是 `file` 可能是 null：`file.socialV2` 直接 TypeError（保存接口 500，且错误信息
 * 完全指不出"配置文件顶层是 null"）；而用 `?? {}` 兜底更糟 —— 回写会把整份配置替换成
 * 只含本次提交字段的新对象，用户的白名单、令牌、模式全被抹掉。
 * 所以：不是普通对象就抛错，让调用方的 try/catch 返回 500（与各端点注释里
 * "配置文件损坏时直接 500，绝不回写" 的既有约定一致）。
 */
function readConfigObject(file) {
  const parsed = readJsonSafe(file, null, true);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const kind = parsed === null ? 'null' : Array.isArray(parsed) ? '数组' : typeof parsed;
    throw new Error(`config.json 顶层不是对象（实际是 ${kind}），已拒绝改写以免覆盖整份配置：${file}`);
  }
  return parsed;
}

/**
 * 原子替换：`fs.renameSync` 覆盖一个「正被别人打开」的目标，在 Windows 上会抛 EPERM
 * （Defender / 编辑器 / 资源管理器预览 / 云同步都可能在这个窗口里碰它）。
 * 实测本机可复现。这里退避重试几次；实在不行才抛，让调用方决定怎么提示。
 */
function renameWithRetry(from, to, attempts = 4) {
  let lastError;
  for (let i = 0; i < attempts; i += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      lastError = error;
      if (error?.code !== 'EPERM' && error?.code !== 'EBUSY' && error?.code !== 'EACCES') throw error;
      // 同步忙等一小会儿：调用点大多在启动/收尾路径，不值得为它改成异步。
      try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40 * (i + 1)); } catch {}
    }
  }
  throw lastError;
}

// 在 Windows / exFAT 或句柄短时占用场景下，就地覆写同步退避重试。
function writeFileSyncWithRetry(file, content, attempts = 3) {
  let lastError;
  for (let i = 0; i < attempts; i += 1) {
    try {
      fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o600 });
      return;
    } catch (error) {
      lastError = error;
      if (error?.code !== 'EPERM' && error?.code !== 'EBUSY' && error?.code !== 'EACCES') throw error;
      try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 35 * (i + 1)); } catch {}
    }
  }
  throw lastError;
}

// 原子写文本文件：优先临时文件 + rename；若目标持续报 EPERM/EBUSY/EACCES 则自动降级为就地覆写。
function atomicWriteText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const content = String(text ?? '');
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
    try {
      renameWithRetry(tmp, file);
    } catch (error) {
      if (error?.code !== 'EPERM' && error?.code !== 'EBUSY' && error?.code !== 'EACCES') throw error;
      writeFileSyncWithRetry(file, content);
    }
  } finally {
    // 无论成功、降级还是失败，都不把随机临时文件留在 state/ 目录里。
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
  }
}

// 原子写 JSON 文件：复用 atomicWriteText，先写唯一临时文件再 rename，避免并发或写入中断损坏配置。
function atomicWriteJson(file, obj) {
  atomicWriteText(file, JSON.stringify(obj, null, 2) + '\n');
}

// 控制台鉴权 token：未配置时自动生成并持久化到 state/console-token，避免默认无鉴权。
function loadOrCreateConsoleToken() {
  const tokenFile = path.join(STATE_DIR, 'console-token');
  try {
    const existing = fs.readFileSync(tokenFile, 'utf8').trim();
    if (existing) return existing;
  } catch {}
  const token = crypto.randomBytes(24).toString('hex');
  atomicWriteText(tokenFile, token);
  return token;
}

// 桌面客户端主人通道独立密钥：不注入猫猫隔离环境变量，供非猫猫桌面宿主证明调用主体
function loadOrCreateDesktopOwnerToken() {
  const tokenFile = path.join(STATE_DIR, 'desktop-owner-token');
  try {
    const existing = fs.readFileSync(tokenFile, 'utf8').trim();
    if (/^[A-Za-z0-9_-]{24,128}$/.test(existing)) return existing;
  } catch {}
  const token = crypto.randomBytes(24).toString('hex');
  atomicWriteText(tokenFile, token);
  return token;
}

/**
 * 收紧 state/ 的访问权限。
 *
 * **Windows 上 `mode: 0o600` 是空操作**（实测：chmod 之后 ACL 不变），文件继承父目录 ACL ——
 * 本机 state/console-token 实测为 `NT AUTHORITY\Authenticated Users:(M)`，也就是任何能登录
 * 这台机器的用户都能读走控制台令牌、OneBot 网关 accessToken、各会话 agentToken 和全部 QQ 聊天记录。
 * 这里用 icacls 切断 state/ 的继承链，只保留「当前用户 + SYSTEM + Administrators」。
 *
 * ⚠️ 具体实现已抽到 `src/state-acl.mjs`（与 scripts/harden-state-acl.mjs 共用同一份）。
 * 这里原本自带一份**会破坏数据**的实现：
 *   · `icacls DIR /inheritance:r /grant:r "u:(OI)(CI)F" /T` —— (OI)(CI) 是目录专用标志，
 *     套到 /T 展开的文件上会失败，而 /inheritance:r 已摘掉文件的继承 ACE，净结果是
 *     **子文件 DACL 被清空、连属主都读不了**（实测 state/ 下 50 个文件变空，桥接读不到
 *     自己的控制台令牌）；启动日志只报「未能收紧」，看不出已经造成破坏。
 *   · 回读自检用 `/\(I\)/` 扫全文，而 DSH 沙箱的 Low 完整性标签行永远带 (I) ——
 *     于是「已收紧」被误判成「未收紧」，**每次启动都重跑一遍那个破坏性命令**。
 * 两处逻辑各写一份正是漂移的根源，故合并。失败时不能只说"可能可读"就完事，
 * 要给出一条**安全**的可复制命令，并把结果回报到控制台（/api/security 的 stateDirHardened）。
 * 宁可明确报"没做成"，也不要假装已经安全。
 */
function hardenStateDirAcl() {
  const result = hardenDir(STATE_DIR);
  if (result.ok) {
    stateDirHardened = true;
    return;
  }
  stateDirHardened = false;
  if (process.platform !== 'win32') {
    log(`⚠️ 收紧 state/ 权限失败（chmod 700）：${result.detail}`);
    return;
  }
  log('⚠️ 未能收紧 state/ 目录权限：本机任何已登录用户都可能读到控制台令牌与 QQ 聊天记录。');
  log(`   原因：${String(result.detail).slice(0, 300)}`);
  log('   改 ACL 需要管理员权限。请用**管理员身份**打开终端后执行下面这几条命令（或在控制台「访问与安全」页点按钮）：');
  log(`   ${manualDirCommand(STATE_DIR)}`);
}

function readActivityTail(n) {
  try {
    const raw = fs.readFileSync(ACTIVITY_LOG, 'utf8');
    const lines = raw.split('\n').filter(Boolean);
    return lines.slice(-n).join('\n');
  } catch {
    return '';
  }
}

function listRoles() {
  try {
    return fs.readdirSync(path.join(ROOT, 'roles'))
      .filter((f) => f.endsWith('.md') && f !== 'README.md')
      .map((f) => f.slice(0, -3))
      .sort((a, b) => a.localeCompare(b, 'zh-CN'));
  } catch {
    return [];
  }
}

// ── 人格文件读写 ────────────────────────────────────────────────────────────
// 人格提示词 = roles/<名称>.md，由桥接在每条消息前注入（热生效，无需重启 DSH）。
const ROLES_DIR = path.join(ROOT, 'roles');
const ROLE_NAME_MAX = 40;
const ROLE_CONTENT_MAX_BYTES = 64 * 1024;
// 注入上限：**按模式筛完小节之后**再截断，避免另一模式的专属内容白白占掉预算。
// 默认 8000（2026-10 起：小鲸鱼卡补了形象/圈层/白饭-token/开发事件梗，6000 会把
// 末尾「你的样子」整段截掉——截断点落在卡尾而不是卡中，比调大预算更危险），
// 仍是每条约 6~8k token 的成本护栏；可用 config.json 的 role.maxInjectChars 调整
// （1000~20000）；启动时由 applyRoleInjectLimit() 写入。
const ROLE_INJECT_MAX_CHARS_DEFAULT = 8000;
let roleInjectMaxChars = ROLE_INJECT_MAX_CHARS_DEFAULT;
function applyRoleInjectLimit(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return ROLE_INJECT_MAX_CHARS_DEFAULT;
  return Math.min(20000, Math.max(1000, Math.round(n)));
}
const ROLE_RESERVED_NAMES = new Set(['README']);
// Windows 保留设备名：roles/CON.md 这类路径会被系统当成设备而不是文件，
// 写入会失败甚至挂起，因此在人格名层面直接拒绝。
const WINDOWS_RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  ...Array.from({ length: 9 }, (_, i) => `COM${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `LPT${i + 1}`),
]);

function roleFilePath(name) {
  return path.join(ROLES_DIR, name + '.md');
}

function firstMeaningfulLine(content) {
  for (const line of String(content ?? '').split('\n')) {
    const t = line.replace(/^#+\s*/, '').replace(/^[-*]\s*/, '').trim();
    if (t) return t.slice(0, 80);
  }
  return '';
}

function roleWarnings(content, mode = 'v2') {
  const text = String(content ?? '');
  const warnings = [];
  const stats = roleCharStats(text);
  const injected = mode === 'v1' ? stats.v1 : stats.v2;
  if (injected > roleInjectMaxChars) {
    warnings.push(`超出注入上限：当前模式实际注入 ${injected} 字符，只有前 ${roleInjectMaxChars} 字符会进入提示词（可在配置里调 role.maxInjectChars）`);
  }
  // 只在「没有用模式标记分开」的小节上提示兜底过滤，避免对已正确标记的卡片误报。
  const untagged = parseRoleSections(text)
    .filter((section) => section.mode === 'all')
    .map((section) => section.lines.join('\n'))
    .join('\n');
  if (GEN1_ROLE_LINE_RE.test(untagged)) {
    warnings.push('未标记的小节里含一代仿真专用指令（[SILENT] / 空格分句 / 自动转发…），二代下这些行会被兜底过滤——建议把它们移到带 〔一代〕 标记的小节里');
  }
  if (/回复示例/.test(untagged) && /[\u4e00-\u9fff]\s+[\u4e00-\u9fff]/.test(untagged)) {
    warnings.push('“回复示例”节里的中文空格会被自动改写成逗号（二代不用空格分条），建议直接写逗号，或把该节标记为 〔一代〕');
  }
  return warnings;
}

function roleSummaries() {
  return listRoles().map((name) => {
    const file = roleFilePath(name);
    try {
      const stat = fs.statSync(file);
      const content = fs.readFileSync(file, 'utf8');
      const stats = roleCharStats(content);
      return {
        name,
        bytes: stat.size,
        chars: content.length,
        lines: content.split('\n').length,
        mtime: stat.mtimeMs,
        excerpt: firstMeaningfulLine(content),
        // 两种模式各自实际会注入多少（已按 〔一代〕/〔二代〕 标记筛过）
        injectedV1: Math.min(stats.v1, roleInjectMaxChars),
        injectedV2: Math.min(stats.v2, roleInjectMaxChars),
        charsV1: stats.v1,
        charsV2: stats.v2,
        hasModeTags: stats.v1Only > 0 || stats.v2Only > 0,
        truncated: stats.v1 > roleInjectMaxChars || stats.v2 > roleInjectMaxChars,
        warnings: roleWarnings(content).length,
      };
    } catch {
      return { name, bytes: 0, chars: 0, lines: 0, mtime: 0, excerpt: '', injectedV1: 0, injectedV2: 0, charsV1: 0, charsV2: 0, hasModeTags: false, truncated: false, warnings: 0 };
    }
  });
}

function validateRoleName(raw) {
  const name = sanitizeRoleName(raw);
  if (!name) throw new Error('人格名不能为空（仅限中文 / 字母 / 数字 / 横线）');
  if (name.length > ROLE_NAME_MAX) throw new Error(`人格名过长（最多 ${ROLE_NAME_MAX} 字）`);
  if (ROLE_RESERVED_NAMES.has(name)) throw new Error(`「${name}」是保留名称`);
  if (WINDOWS_RESERVED_NAMES.has(name.toUpperCase())) throw new Error(`「${name}」是系统保留名称（Windows 设备名），请换一个`);
  return name;
}

function validateRoleContent(raw) {
  const content = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  if (!content) throw new Error('人格内容不能为空');
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > ROLE_CONTENT_MAX_BYTES) {
    throw new Error(`人格内容过长（${(bytes / 1024).toFixed(1)} KB，上限 ${ROLE_CONTENT_MAX_BYTES / 1024} KB）`);
  }
  return content;
}

function readRoleContent(name) {
  return fs.readFileSync(roleFilePath(name), 'utf8');
}

function writeRoleContent(name, content) {
  fs.mkdirSync(ROLES_DIR, { recursive: true });
  atomicWriteText(roleFilePath(name), content + (content.endsWith('\n') ? '' : '\n'));
}

// ── 二代仿真预设提示词（「仿真」层）────────────────────────────────────────
// 与「人格」层的边界：
//   仿真提示词 = 预设内置，规定 AI 怎么调工具、怎么参与群聊（行为与协议）
//   人格提示词 = roles/<名称>.md，规定 AI 是谁、什么性格（人设与语气）
// 仿真层改完需要重启 DSH 才生效（preset 由 DSH 在会话创建时装配）；
// 人格层由桥接按当前模式与注入节奏提供，保存后的下一次唤醒生效。
// 两代仿真各自有独立的预设提示词：一代 qq-chat（空格分条 / [SILENT]），
// 二代 qq-chat-v2（一切皆工具）。控制台可分别查看与修改。
const PRESET_NAMES = { v1: 'qq-chat', v2: 'qq-chat-v2' };
const PRESET_BACKUP_DIR = path.join(STATE_DIR, 'preset-backups');
const PRESET_BACKUP_KEEP = 10;

function knownPresetName(raw) {
  const name = String(raw ?? '').trim();
  if (!name) return PRESET_NAMES.v2;
  return Object.values(PRESET_NAMES).includes(name) ? name : null;
}

function catAgentsMdPath() {
  return path.join(ROOT, 'cat-workspace', 'AGENTS.md');
}

function readPresetPromptText(_name) {
  const file = catAgentsMdPath();
  if (!fs.existsSync(file)) {
    const fallback = path.join(CODE_ROOT, 'cat-workspace', 'AGENTS.md');
    if (fs.existsSync(fallback)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.copyFileSync(fallback, file);
    } else {
      throw new Error('找不到隔离沙箱协议文件 cat-workspace/AGENTS.md');
    }
  }
  const content = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  return { text: content, prefix: content };
}

function presetBackupPrefix(name) {
  return `${name}.AGENTS.md`;
}

function backupPresetFile(name) {
  const file = catAgentsMdPath();
  if (!fs.existsSync(file)) return null;
  fs.mkdirSync(PRESET_BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(PRESET_BACKUP_DIR, `${presetBackupPrefix(name)}.${stamp}`);
  fs.copyFileSync(file, dest);
  const prefix = presetBackupPrefix(name) + '.';
  const backups = fs.readdirSync(PRESET_BACKUP_DIR).filter((f) => f.startsWith(prefix)).sort();
  for (const stale of backups.slice(0, Math.max(0, backups.length - PRESET_BACKUP_KEEP))) {
    try { fs.rmSync(path.join(PRESET_BACKUP_DIR, stale)); } catch {}
  }
  return dest;
}

function listPresetBackups(name) {
  try {
    const prefix = presetBackupPrefix(name) + '.';
    return fs.readdirSync(PRESET_BACKUP_DIR)
      .filter((f) => f.startsWith(prefix))
      .sort().reverse()
      .map((f) => ({ file: f, mtime: fs.statSync(path.join(PRESET_BACKUP_DIR, f)).mtimeMs }));
  } catch {
    return [];
  }
}

function presetStatus(name) {
  return {
    preset: name,
    label: 'Antigravity 猫猫沙箱协议 (cat-workspace/AGENTS.md)',
    sourceFile: 'cat-workspace/AGENTS.md',
    installed: fs.existsSync(catAgentsMdPath()),
    requiresRestart: false,
  };
}

function presetPromptWarnings(content) {
  const s = String(content ?? '');
  const warns = [];
  if (s.length < 200) warns.push('沙箱提示词较短，请确认未误删核心安全边界说明');
  if (!/onebot|qq_send_message|qq_mark_read/i.test(s)) {
    warns.push('提示词中未见常用 QQ MCP 工具说明（如 qq_send_message / qq_mark_read），二代仿真可能不知如何发言');
  }
  return warns;
}

// 回复审计：agent 回复若命中以下特征（本机路径/凭据），硬性拦截不发送。
// 宁可误拦，不可泄露。
// 社交模式“静默标记”：模型输出该标记时，桥接不把内容发到 QQ。
// 用于让 AI 在“不想接话/潜水”时有合法沉默出口，而不是写“（内心戏）”被当成消息发出去。
const SILENT_MARKER = '[SILENT]';
function isSilentMarker(text) {
  return /^\s*\[SILENT\]\s*$/i.test(String(text ?? '').trim());
}

// DSH MCP 发送类工具：一旦 AI 在回合里调用过这些工具，说明消息已经由工具发出，
// 桥接应跳过该回合的自动转发，避免“工具发一条 + 自动转发一条”的重复。
const SEND_TOOL_RE = /^mcp__(?:onebot|onebot-safe)__qq_(send_group_message|send_private_message|reply|send_burst|send_message|send_sticker|send_self_image|send_generated_image|send_web_image|codex_generate_image|speak|send_voice|share_music)$/;
function isSendToolName(name) {
  return SEND_TOOL_RE.test(String(name ?? ''));
}

// 分句规则提示：真人聊天不会主动用空格，因此空格被桥接当作“分条信号”。
// 中英文/数字之间的空格同样会分条，所以不想分条就不要加空格。
const SPACE_SPLIT_HINT = '想分多条消息时用空格分隔；不想分条就不要加空格，用标点连接。注意：中英文/数字之间的空格也会被当作分条信号。';
// 群聊指向性提示：引用/回复段表示“这句话是在对被引用的人说”，避免 AI 把群友之间的对话误当成指向自己。
const DIRECTION_HINT = '注意：消息里的 [引用 某人：...] 表示这句话是在回应被引用的人；引用的是你的消息才是在找你，引用别人时别默认是在找你。';

// 已知的二代 agent token 集合：日志/活动/出站文本统一脱敏，防止令牌被模型泄露到 QQ。
const KNOWN_AGENT_TOKENS = new Set();

// 会话 → 该会话「当前代 + 上一代」agentToken 的索引（见 rememberAgentToken）。
//
// 为什么必须有这份索引：retireSession() 每次轮换 token 都会把**新** token 塞进
// KNOWN_AGENT_TOKENS，而 reconcileSessionPolicies() 在**任何**策略变化（切模式、改白名单、
// preset 清单变动）时都会退役全部会话 —— 于是每切一次模式，每个会话就在集合里永久多留一个
// token，且只有 /reset、/api/session/reset、/api/socialV2/reset 会删。集合只增不减，而
// redactSensitiveText()（每写一行日志）和 redactKnownTokensOnly()/onebotSend()（每条出站消息）
// 都要先复制整个集合再线性扫，长期运行后这两条热路径会被拖垮。
//
// 选择「按会话替换」而不是硬性 LRU 上限：硬上限在会话多的时候会淘汰掉**仍然有效**的 token，
// 那等于把活令牌漏到 QQ，属于削弱安全边界。按会话记账时集合大小 ≈ 会话数 × 2，且每个会话
// 一定保留当前代（活令牌必然可脱敏）与上一代（模型上下文里最可能残留的那一个）；会话被删除
// 时用 forgetAgentToken() 整体摘除。第三代已经在两次轮换之前，不可能还在上下文里，直接丢弃。
const CONVERSATION_TOKENS = new Map();
const MAX_KNOWN_AGENT_TOKENS = 512;

/**
 * 记录某会话的当前 agentToken：丢掉它两代之前的旧 token，避免集合无界增长。
 * 另加一层上限兜底（防止异常路径下会话 key 无界增多），淘汰顺序是「先扔非活代」。
 */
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
    // 只淘汰已经不属于任何会话**当前代**的 token（即更早的旧代）。
    // 当前代一个都不能丢：脱敏漏掉活令牌就是把令牌发到 QQ，比内存占用严重得多。
    const live = new Set([...CONVERSATION_TOKENS.values()].map((pair) => pair[0]));
    for (const old of [...KNOWN_AGENT_TOKENS]) {
      if (KNOWN_AGENT_TOKENS.size <= MAX_KNOWN_AGENT_TOKENS) break;
      if (!live.has(old)) KNOWN_AGENT_TOKENS.delete(old);
    }
  }
}

/** 会话被彻底移除（重置/清空工作区/退订）时，连同它的 token 一起从脱敏集合摘掉。 */
function forgetAgentToken(key) {
  const prev = CONVERSATION_TOKENS.get(key);
  if (!prev) return;
  for (const tk of prev) KNOWN_AGENT_TOKENS.delete(tk);
  CONVERSATION_TOKENS.delete(key);
}

// 读取 DSH 模型能力的在途 Promise：withTimeout 只做 Promise.race，不会取消底层 RPC，
// 因此并发刷新会各自留下一个不可取消的请求。这里做去重，同一时刻只发一个。
let modelCatalogInFlight = null;
// DSH 思考强度（reasoningEffort）热切换代号。
// 控制台改强度后递增它，让已在运行的会话在下一条消息重新 selectModel；
// 放在模块级是为了不依赖 main() 内部声明的执行顺序（避免 TDZ）。
let modelSelectionEpoch = 0;
// 目录不可用时的 DeepSeek 兜底档位。DSH 的档位 id 由适配器定义，其他模型可返回不同取值。
const REASONING_EFFORT_OPTIONS = ['low', 'high', 'max'];
const REASONING_EFFORT_DEFAULT = 'max';
const REASONING_EFFORT_NONE = 'none';
const AGY_DEFAULT_MODEL = DEFAULT_AGY_MODEL;
const AGY_DEFAULT_EFFORT = 'low';
const AGY_FALLBACK_EFFORT_OPTIONS = ['low', 'medium', 'high', 'xhigh', 'max'];
function agyEffortOptions() {
  return (typeof AGY_ACCEPTED_EFFORT_OPTIONS !== 'undefined' && Array.isArray(AGY_ACCEPTED_EFFORT_OPTIONS) && AGY_ACCEPTED_EFFORT_OPTIONS.length > 0)
    ? AGY_ACCEPTED_EFFORT_OPTIONS
    : AGY_FALLBACK_EFFORT_OPTIONS;
}
function safeResolveAgyBinary(configuredPath) {
  const raw = String(configuredPath ?? '').trim();
  if (raw) {
    const chk = validateSafeAgyBinaryPath(raw);
    if (!chk.ok) {
      log(`[security] 已拒绝非官方 binaryPath 配置 (${raw})：${chk.error}`);
      return typeof resolveAgyBinary === 'function' ? resolveAgyBinary('') : '';
    }
  }
  if (typeof resolveAgyBinary === 'function') return resolveAgyBinary(raw);
  return raw;
}
function normalizeReasoningEffort(value) {
  const v = String(value ?? '').trim();
  if (!v || /\p{Cc}/u.test(v)) {
    throw new Error(`思考强度不能为空或包含控制字符；${REASONING_EFFORT_NONE} 表示不指定`);
  }
  // none 是桥接保留的哨兵；其余档位是适配器的精确 ID，不能改写大小写。
  if (v.toLowerCase() === REASONING_EFFORT_NONE) return REASONING_EFFORT_NONE;
  return v;
}

// 敏感文本脱敏：把 SENSITIVE_RE 命中的片段替换为 ***，供日志/反馈/活动记录写入前使用。
// SENSITIVE_RE 未带 g 标志，这里动态补 g 以替换所有命中片段。
//
// ── 为什么还要片段匹配（不只是整串）────────────────────────────────────────
//
// 整串匹配（`raw.includes(token)`）只拦得住"一次性把整个 token 发出去"。模型只要把
// 同一个 token 拆成两条消息、或者中间插一个字符，整串匹配就全部落空 —— 而拆条恰好是
// 这个桥接**鼓励**的行为（SPACE_SPLIT_HINT：想分多条消息时用空格分隔）。于是：
//
//     qq_send_message({ messages: ['前半段 3f2a1b9c', '后半段 8d4e5f60'] })
//
// 两条各自都不含完整 token，闸门放行，QQ 上拼起来就是完整令牌。
//
// 做法：拿每个已知 token 的**所有 12 字符窗口**去比对。12 是权衡值 —— 足够长到不会
// 在日常聊天里误伤（随机 12 字符 hex 段碰撞概率可忽略），又足够短到拆条后每一段仍能命中。
// 窗口数 = token.length - 11，token 本身是 32 位 hex，即每个 token 最多 21 个窗口。
const TOKEN_FRAGMENT_WIDTH = 12;
const EXTRA_PROTECTED_TOKENS = new Set();

function rememberProtectedCredential(token) {
  const tk = String(token ?? '').trim();
  if (tk && tk.length >= TOKEN_FRAGMENT_WIDTH) EXTRA_PROTECTED_TOKENS.add(tk);
}

/** 文本里是否出现任一已知会话令牌、控制台令牌或桌面主人令牌的任意 12 字符窗口。 */
function hasKnownTokenFragment(text) {
  const value = String(text ?? '');
  if (!value) return false;
  for (const setRef of [KNOWN_AGENT_TOKENS, EXTRA_PROTECTED_TOKENS]) {
    for (const token of setRef) {
      if (!token || token.length < TOKEN_FRAGMENT_WIDTH) continue;
      for (let i = 0; i + TOKEN_FRAGMENT_WIDTH <= token.length; i += 1) {
        if (value.includes(token.slice(i, i + TOKEN_FRAGMENT_WIDTH))) return true;
      }
    }
  }
  return false;
}

function redactSensitiveText(text) {
  let raw = String(text ?? '');
  try {
    const flags = SENSITIVE_RE.flags.includes('g') ? SENSITIVE_RE.flags : SENSITIVE_RE.flags + 'g';
    raw = raw.replace(new RegExp(SENSITIVE_RE.source, flags), '***');
  } catch {}
  for (const setRef of [KNOWN_AGENT_TOKENS, EXTRA_PROTECTED_TOKENS]) {
    for (const token of setRef) {
      if (token && raw.includes(token)) raw = raw.split(token).join('***');
    }
  }
  return hasKnownTokenFragment(raw) ? '***' : raw;
}

// 防止底层网关把文本中的 [CQ: 当作 CQ 码解析：替换为全角冒号。
function escapeCqText(text) {
  return String(text ?? '').replace(/\[CQ:/gi, '[CQ：');
}

// 兼容模型把单条消息序列化成 JSON 字符串的情况，例如 "\"你好\"" → "你好"。
function unquoteJsonString(value) {
  if (typeof value !== 'string') return value;
  const t = value.trim();
  if (t.startsWith('"')) {
    try {
      const parsed = JSON.parse(t);
      if (typeof parsed === 'string') return parsed;
    } catch {}
  }
  return value;
}

// QQ 活动日志：每次收发都追加一行，供 WebUI 侧 agent 汇报 QQ 动态。
const appendActivityLog = createCappedLogger(ACTIVITY_LOG, 500);
function appendActivity(line) {
  // 本地时间：此前用 toISOString() 写的是 UTC，日志时间与本地时间差 8 小时，排查时对不上。
  appendActivityLog(`[${localClock()}] ${redactSensitiveText(String(line).replace(/[\r\n]+/g, ' '))}\n`);
}

// 读取角色/模式状态：{"role": "傲娇助手", "mode": "active"|"silent"}（按 mtimeMs/size 缓存，免热路径同步读盘）
let roleStateCache = null;
let roleStateCacheSig = '';

function readRoleState() {
  let sig = 'missing';
  try {
    const st = fs.statSync(ROLE_STATE_FILE);
    sig = `${Math.round(st.mtimeMs)}:${st.size}`;
  } catch {
    sig = 'missing';
  }
  if (roleStateCache && roleStateCacheSig === sig) {
    return { ...roleStateCache, overrides: { ...roleStateCache.overrides } };
  }
  const raw = readJsonSafe(ROLE_STATE_FILE, { role: null, mode: 'active', overrides: {} });
  const overrides = {};
  if (raw?.overrides && typeof raw.overrides === 'object' && !Array.isArray(raw.overrides)) {
    for (const [k, v] of Object.entries(raw.overrides)) {
      const ck = canonicalV2Key(k);
      const rn = sanitizeRoleName(v);
      if (ck && rn) overrides[ck] = rn;
    }
  }
  const parsed = {
    role: raw?.role ? sanitizeRoleName(raw.role) || null : null,
    mode: raw?.mode === 'silent' ? 'silent' : 'active',
    overrides,
  };
  roleStateCache = parsed;
  roleStateCacheSig = sig;
  return { ...parsed, overrides: { ...parsed.overrides } };
}
function writeRoleState(role, mode, overrides = undefined) {
  const prev = overrides === undefined ? readRoleState().overrides : overrides;
  const cleanOverrides = {};
  if (prev && typeof prev === 'object' && !Array.isArray(prev)) {
    for (const [k, v] of Object.entries(prev)) {
      const ck = canonicalV2Key(k);
      const rn = sanitizeRoleName(v);
      if (ck && rn) cleanOverrides[ck] = rn;
    }
  }
  const payload = {
    role: role ?? null,
    mode: mode ?? 'active',
    overrides: cleanOverrides,
  };
  atomicWriteJson(ROLE_STATE_FILE, payload);
  roleStateCache = { ...payload, overrides: { ...cleanOverrides } };
  try {
    const st = fs.statSync(ROLE_STATE_FILE);
    roleStateCacheSig = `${Math.round(st.mtimeMs)}:${st.size}`;
  } catch {
    roleStateCacheSig = '';
  }
}
function sanitizeRoleName(name) {
  return String(name ?? '').replace(/[^\w\u4e00-\u9fff-]/g, '');
}
function resolveSessionRole(key) {
  const rs = readRoleState();
  const ck = key ? canonicalV2Key(key) : '';
  const ov = ck ? rs.overrides?.[ck] : '';
  if (ov) {
    const safeOv = sanitizeRoleName(ov);
    if (safeOv && !safeOv.includes('..') && fs.existsSync(path.join(ROLES_DIR, safeOv + '.md'))) {
      return safeOv;
    }
  }
  return rs.role ?? null;
}
function setSessionRoleOverride(key, rawRoleName) {
  const ck = canonicalV2Key(key);
  if (!ck) throw new Error('无效会话 key');
  const rs = readRoleState();
  const nextOverrides = { ...(rs.overrides || {}) };
  const rawStr = String(rawRoleName ?? '').trim();
  if (!rawStr || rawStr === '__default__' || rawStr === 'default') {
    delete nextOverrides[ck];
    writeRoleState(rs.role, rs.mode, nextOverrides);
    return { key: ck, role: null, effectiveRole: rs.role ?? null, overrides: nextOverrides };
  }
  const cleanName = sanitizeRoleName(rawStr);
  if (!cleanName || !fs.existsSync(path.join(ROLES_DIR, cleanName + '.md'))) {
    throw new Error(`角色卡「${rawStr}」不存在`);
  }
  nextOverrides[ck] = cleanName;
  writeRoleState(rs.role, rs.mode, nextOverrides);
  return { key: ck, role: cleanName, effectiveRole: cleanName, overrides: nextOverrides };
}

// 管理员 QQ（ownerQQ）规范化：空值=未设置；必须是正整数 QQ 号。
function normalizeOwnerQQ(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  if (!s) return null;
  if (!/^\d+$/.test(s)) throw new Error('ownerQQ 必须是 QQ 号（正整数）');
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error('ownerQQ 必须是 QQ 号（正整数）');
  return n;
}

// 白名单/黑名单值规范化：只接受字符串或数字数组，非数组按空列表处理（fail-closed 语义由调用方决定）。
function normalizeIdList(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const v of value) {
    const raw = String(v ?? '').trim();
    if (!raw) continue;
    if (/^\d+$/.test(raw)) {
      out.push(raw);
      continue;
    }
    const m = /^(qq|wechat):(?:(group|private):)?(\d+)$/i.exec(raw);
    if (m) {
      out.push(m[2] ? `${m[1].toLowerCase()}:${m[2].toLowerCase()}:${m[3]}` : `${m[1].toLowerCase()}:${m[3]}`);
    }
  }
  return out;
}

function ignoredSender(id, cfg) {
  const sender = String(id ?? '');
  if (!sender || sender === String(cfg.ownerQQ ?? '')) return false;
  return Array.isArray(cfg.ignore?.sendQQ) && cfg.ignore.sendQQ.includes(sender);
}

const DEFAULT_WECHAT_CONFIG = Object.freeze({
  enabled: false,
  autoStart: false,
  selfName: '微信哈基米',
  watch: '',
  reversePath: '/onebot/v11/wechat',
  launcher: DEFAULT_ONEBOT_LAUNCHER_CONFIG,
});

function normalizeWechatConfig(raw = {}, existing = DEFAULT_WECHAT_CONFIG) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const prev = existing && typeof existing === 'object' ? existing : DEFAULT_WECHAT_CONFIG;
  const revRaw = String(src.reversePath !== undefined ? src.reversePath : (prev.reversePath || '/onebot/v11/wechat')).trim();
  const reversePath = (revRaw.startsWith('/') ? revRaw : `/${revRaw}`).replace(/\/+$/, '') || '/onebot/v11/wechat';
  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : Boolean(prev.enabled),
    autoStart: src.autoStart !== undefined ? Boolean(src.autoStart) : Boolean(prev.autoStart),
    selfName: String(src.selfName !== undefined ? src.selfName : (prev.selfName || '微信哈基米')).trim().slice(0, 40) || '微信哈基米',
    watch: String(src.watch !== undefined ? src.watch : (prev.watch || '')).trim().slice(0, 500),
    reversePath,
    launcher: normalizeOneBotLauncherConfig(
      src.launcher !== undefined ? src.launcher : (prev.launcher ?? DEFAULT_ONEBOT_LAUNCHER_CONFIG),
      prev.launcher ?? DEFAULT_ONEBOT_LAUNCHER_CONFIG,
    ),
  };
}

// ── 配置 ────────────────────────────────────────────────────────────────────
function loadConfig() {
  const p = path.join(ROOT, 'config.json');
  const file = readJsonSafe(p, null, true);
  if (!file || typeof file !== 'object' || Array.isArray(file)) throw new Error(`配置格式错误：${p}`);
  const cfg = {
    backend: 'agy-cli',
    dsh: {
      baseUrl: 'http://127.0.0.1:3080',
      provider: 'deepseek-official',
      // 多模态模型：DeepSeek-V41-Flash（DSH 模型目录里 inputModalities 含 image）。
      // 旧默认 deepseek-v4-flash-vision-exp 已被取代；config.json 未配置时用此兜底。
      model: 'deepseek-flash',
      reasoningEffort: 'max',
      // 兼容新版 DSH 的 API 鉴权：如果 DSH 升级后要求非浏览器客户端带 token，
      // 在这里配置 token；默认走 Authorization: Bearer <token>。
      authToken: '',
      authHeader: 'authorization',
      authPrefix: 'Bearer',
      // 是否允许把 DSH launch token 发往非回环地址（默认 false：那是进程启动凭据）
      allowRemote: false,
      autoDiscoverPort: true,
      ...(file.dsh ?? {})
    },
    agy: (() => {
      const wsDir = file.agy?.workspaceDir ? path.resolve(ROOT, String(file.agy.workspaceDir)) : path.join(ROOT, 'cat-workspace');
      const iso = resolveEffectiveBotAgyHome(file.agy || {}, { dataDir: ROOT });
      const safeHomeCheck = iso.effectiveHome
        ? validateSafeBotAgyHomePath(iso.effectiveHome, { dataDir: ROOT, workspaceDir: wsDir })
        : { ok: true, value: '' };
      const effBotHome = safeHomeCheck.ok ? safeHomeCheck.value : '';
      return {
        backendMode: ['auto', 'client-ls', 'agy-cli'].includes(String(file.agy?.backendMode || '').trim())
          ? String(file.agy.backendMode).trim()
          : 'auto',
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
        maxConcurrentTurns: normalizeMaxConcurrentTurns(file.agy?.maxConcurrentTurns, 2),
        contextGuard: (file.agy?.contextGuard && typeof file.agy.contextGuard === 'object' && !Array.isArray(file.agy.contextGuard))
          ? { ...file.agy.contextGuard }
          : undefined,
      };
    })(),
    onebot: normalizeOneBotConfig(file.onebot ?? {}),
    onebotLauncher: normalizeOneBotLauncherConfig(file.onebot?.launcher ?? file.onebotLauncher ?? DEFAULT_ONEBOT_LAUNCHER_CONFIG),
    wechat: normalizeWechatConfig(file.wechat ?? {}),
    ncm: normalizeNcmConfig(file.ncm ?? {}),
    // 空 => 每个会话在 state/agents/<key> 下建独立工作目录
    sessionCwd: file.sessionCwd ?? '',
    agentPreset: file.agentPreset ?? 'qq-chat',
    workspaceTitle: file.workspaceTitle ?? 'QQ 聊天',
    ownerQQ: normalizeOwnerQQ(file.ownerQQ),
    proactiveGroupIds: normalizeIdList(file.proactiveGroupIds),
    allow: {
      private: normalizeIdList(file.allow?.private ?? file.allow?.privates ?? []),
      groups: normalizeIdList(file.allow?.groups ?? file.allow?.group ?? [])
    },
    deny: {
      private: normalizeIdList(file.deny?.private ?? file.deny?.privates ?? []),
      groups: normalizeIdList(file.deny?.groups ?? file.deny?.group ?? [])
    },
    ignore: { sendQQ: normalizeIdList(file.ignore?.sendQQ ?? file.ignore?.senders ?? []) },
    // 私聊/群聊均未配置白名单时是否放行所有（true 时启动会打警告）
    allowAllWhenEmpty: file.allowAllWhenEmpty === true,
    ackMessage: file.ackMessage ?? '🤔 收到，正在思考…',
    sendDelayMs: file.sendDelayMs ?? 300,
    questionTimeoutMs: file.questionTimeoutMs ?? 5 * 60 * 1000,
    consolePort: file.consolePort ?? 3120,
    consoleToken: file.consoleToken ?? '',
    // 价目表覆盖项（可选）。留空即用 src/model-prices.js 的官方默认价。
    pricing: file.pricing ?? null,
    security: {
      interceptNotify: true,
      ...(file.security ?? {}),
      normalSessionPolicy: file.security?.normalSessionPolicy === 'conservative' ? 'conservative' : 'permissive',
    },
    slang: {
      // enabled 控制黑话词库注入与手动研究；autoExtract 控制是否在后台定时自动唤醒抽词（默认关，防止桌面端频繁弹后台任务完成通知）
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
      ...(file.slang ?? {})
    },
    social: {
      enabled: true,
      // 启动阶段（观望）
      triggerProbability: 0.1,        // 普通消息触发进入活跃的概率
      contextWindow: 20,              // 触发/活跃回复时附带的上下文条数
      // 活跃阶段（对话进行中）
      activeCheckMinMs: 10 * 1000,    // 活跃期检测间隔范围（当前控制台保存值）
      activeCheckMaxMs: 30 * 1000,
      activeReplyDelayMinMs: 2 * 1000, // 活跃期回复延迟范围（当前控制台保存值）
      activeReplyDelayMaxMs: 8 * 1000,
      // 活跃超时主动退出（防止活跃群中一直保持活跃）
      activeDurationEnabled: true,     // 总开关：是否启用“活跃超过时长后主动收尾退场”
      activeDurationMinMs: 15 * 60 * 1000, // 活跃状态最长持续时间下限（进入活跃那一刻起算，分钟）
      activeDurationMaxMs: 30 * 60 * 1000, // 活跃状态最长持续时间上限（分钟）
      // 冷场处理
      idleWindowMs: 6 * 60 * 1000,    // 活跃期多久没人说话算冷场
      idleRetryProbability: 0.25,     // 冷场时 AI 继续说一句（试探群友意愿）的概率
      idleRetryWaitMs: 2 * 60 * 1000, // 试探后等待回应的窗口，仍无人说话则 100% 回观望
      // 二期：观望阶段主动开话题（反重力省流默认关闭，避免无人说话时定时唤醒空烧额度）
      proactiveEnabled: false,        // 总开关
      proactiveIdleThresholdMs: 30 * 60 * 1000, // 群安静多久才进入可判定状态
      proactiveCheckMinMs: 45 * 60 * 1000,      // 判定间隔范围
      proactiveCheckMaxMs: 90 * 60 * 1000,
      proactiveProbability: 0.2,      // 每次判定的成功概率（小概率开口）
      // 选择性沉默/退让
      skipProbability: 0.15,          // 普通闲聊沉默概率（当前控制台保存值）
      surrenderProbability: 0,        // 已弃用：桥接不再直接生成退让短句（避免割裂），保留字段兼容旧配置
      // 摘要与展示
      maxReplyChars: 500,             // 单条 QQ 消息安全长度上限（防 AI 出 bug；分句交给 AI 用空格控制）
      mustReplyKeywords: ['哈基米', '小猫', '猫猫', '咪', 'gemini', '在吗'],
      // 真人式多消息分条发送：按空格分句，AI 用空格表示“这里要分成下一条”
      burstEnabled: true,             // 总开关：是否允许按空格拆成多条 QQ 消息
      burstIntervalMinMs: 350,        // 条间随机间隔下限（毫秒）
      burstIntervalMaxMs: 900,        // 条间随机间隔上限（毫秒）
      longGapProbability: 0.1,        // 长间隔概率（当前控制台保存值）
      longGapMinMs: 2500,             // 长间隔下限（当前控制台保存值）
      longGapMaxMs: 5000,             // 长间隔上限（当前控制台保存值）
      ...(file.social ?? {})
    },
    socialV2: {
      enabled: true,
      autoReplyCheckMs: 30000,
      agentPreset: 'qq-chat-v2',
      provideRecommendations: true,
      activePreset: '',
      customPreset: null,
      tools: {
        getPrompt: true,
        getUnread: true,
        getRecent: true,
        socialState: true,
        sendGroup: true,
        sendPrivate: true,
        reply: true,
        sendBurst: true,
        sendMessage: true,
        waitMessages: true,
        feedback: true,
        getMyRecent: true,
        getMessageDetail: true,
        getActiveMembers: true,
        setWakeConfig: true,
        markRead: true,
        memory: true,
        getImages: true,
        getForwardMsg: true,
        sendPoke: true,
        reactEmoji: true,
        recallMessage: true,
        listStickers: true,
        getStickerImage: true,
        sendSticker: true,
        setStickerRemark: false,
        stickerNote: true,
        collectSticker: true,
        getSelfImage: true,
        sendSelfImage: true,
        sendGeneratedImage: true,
        sendWebImage: true,
        trpgDice: true,
        reminders: true,
        music: true
      },
      music: { ...DEFAULT_MUSIC_CONFIG },
      wake: {
        defaultMode: 'diving',
        preSleepWaitEnabled: false,     // 反重力省流默认关闭 5 分钟强制蹲守（避免单轮无限续杯跑 20+ 步烧额度）
        preSleepWaitMs: 300000,          // 若手动开启沉睡前观察窗口时的时长（毫秒）
        recommendedDefaultInfinite: true, // 默认下一次唤醒是否无限期（true=永久潜水等条件；false=有限时长）
        sleepMinMs: 60000,
        sleepMaxMs: 0,
        recommendedSleepMinMs: 300000,
        recommendedSleepMaxMs: 7200000,
        recommendedProbability: 0.05,
        recommendedKeywords: ['哈基米', '小猫', '猫猫', '咪', 'Gemini', 'gemini'],
        recommendedAtMention: true,
        recommendedNameMention: true,
        recommendedQuestion: false,
        recommendedPoke: true,
        recommendedHint: '推荐一步省流收尾：发言时在 qq_send_message 中直接传入 throughSeq（及可选 stickerId）一步完成回复与已读收尾；不发言则直接调用 qq_mark_read(throughSeq) 结束回合。潜水建议设 infinite: true，普通消息概率 0.05，保留 @/名字/关键词/拍一拍唤醒。',
        batchWindowMs: 2800,
        directBatchWindowMs: 500,
        messageMergeEnabled: true,
        messageMergeWaitMs: 2000,
        privateMessageMergeWaitMs: 600,
        messageMergeMaxWaitMs: 10000,
        maxWakePerMinute: 1,
        maxWakePerHour: 12,
        lockAgentWakeOverride: true,
        noActionLimit: 3,
        maxWakeConfigReminders: 1,
        participationHintEnabled: true,
        proactiveHintEnabled: true,
        chineseThinkingEnabled: true,
        sessionHintOverrides: {},
        sessionWakeOverrides: {}
      },
      send: {
        burstEnabled: true,
        burstMaxMessages: 8,
        burstIntervalMinMs: 350,
        burstIntervalMaxMs: 750,
        longGapProbability: 0,
        longGapMinMs: 5000,
        longGapMaxMs: 10000,
        maxSendPerMinute: 20,
        maxSendPerHour: 150,
        maxMessageChars: 500,
        maxGapMs: 10000,
        gapBaseMs: 350,
        gapPerCharMs: 12,
        stickerGapMs: 240,
        fastReturnAfterFirst: true,
        recommendedHint: '单条消息不要用空格断句，中文短句用逗号/顿号或直接连写；分条时每条都要读起来完整，不要把同一句话拆到两条里；普通闲聊建议一次 1~2 条，轻快自然不拖沓；不要连续刷屏。'
      },
      wait: {
        defaultMs: 30000,
        minMs: 5000,
        maxMs: 600000,
        defaultQuietMs: 8000,
        minQuietAfterNewMs: 10000   // 收到新消息后至少再等这么久（默认 10 秒），防止抢话
      },
      sticker: {
        enabled: true,             // 表情包体系总开关
        includeBuiltinStickers: true, // 是否启用插件自带内置表情包（false 时仅用用户自存与 QQ 收藏）
        disabledPacks: [],           // 按分组名批量禁用的表情分组（小写数组，独立持久化于 config.json）
        syncTtlMs: 60000,          // QQ 收藏表情刷新缓存 TTL（毫秒）
        maxListCount: 100,         // qq_list_stickers 单次最大返回数
        includeInPrompt: true,     // 是否在 qq_get_prompt / 唤醒提示里附带表情摘要与策略
        promptMaxStickers: 8,      // 提示里最多列出的常用表情数
        sendProbability: 1,        // 表情包发送概率上限（0~1 网关硬门控，1 = 不限）
        collect: {
          enabled: true,           // AI 收藏他人表情总开关
          maxPerMinute: 2,         // 每分钟最多收藏次数
          maxPerHour: 10,          // 每小时最多收藏次数
          maxRemarkChars: 20       // 收藏时备注最大长度
        }
      },
      kaomoji: { ...DEFAULT_KAOMOJI_CONFIG },
      proactive: {
        enabled: false,
        ownerPrivateEnabled: false,
        checkIntervalMinMs: 30 * 60 * 1000,
        checkIntervalMaxMs: 90 * 60 * 1000,
        idleThresholdMs: 15 * 60 * 1000,
        probability: 0.2,
        ownerSchedule: normalizeOwnerProactiveSchedule(DEFAULT_OWNER_PROACTIVE_SCHEDULE),
      },
      repeatChain: { ...DEFAULT_REPEAT_CHAIN_CONFIG },
      longForward: { ...DEFAULT_LONG_FORWARD_CONFIG },
      groupWelcome: { ...DEFAULT_GROUP_WELCOME_CONFIG },
      smartChime: { ...DEFAULT_SMART_CHIME_CONFIG },
      silenceJudge: { mode: 'shadow', threshold: 0.45 },
      memoryV2: { enabled: true, sleepHour: 3, sleepMinute: 30, injectMaxChars: 420 },
      feedback: {
        maxLength: 500,
        notifyOwnerOnError: false
      },
      context: {
        recentLimit: 100,
        unreadLimit: 30,
        contextWindow: 20,
        inlineWakeMessages: true,
        wakeMessageLimit: 12,
        wakeRecentLimit: 4,
        wakeMaxChars: 6000,
        privateReadGroupMemory: true,
        privateReadGroupMaxGroups: 3,
        privateReadGroupMaxMessages: 4,
        privateReadGroupMaxChars: 900
      },
      // 操作者在控制台为单个会话预写的「初始提示词」的字数上限（只在首次唤醒时注入一次）。
      // 它不是安全边界，只是防止误粘贴一篇长文把首次唤醒的 prompt 撑爆。
      initialPromptMaxChars: 2000,
      // 图片/表情（含动图）的数量与体积上限。QQ 的动图表情常见 1~4MB，
      // 旧的 4MB 单条总上限会误伤；这里默认 8MB，仍受 DSH 的 20MB/64MP 限制约束。
      media: {
        maxBytes: 8 * 1024 * 1024,
        maxPixels: 64_000_000,
        maxCount: 5
      },
      ...(file.socialV2 ?? {})
    }
  };

  // socialV2.tools 需要与默认值深度合并：旧 config.json 若缺少新增工具开关，
  // 不能因为外层 spread 覆盖而丢失默认开关。
  cfg.socialV2.tools = {
    getPrompt: true,
    getUnread: true,
    getRecent: true,
    socialState: true,
    sendGroup: true,
    sendPrivate: true,
    reply: true,
    sendBurst: true,
    sendMessage: true,
    waitMessages: true,
    feedback: true,
    getMyRecent: true,
    getMessageDetail: true,
    getActiveMembers: true,
    setWakeConfig: true,
    markRead: true,
    memory: true,
    slangQuery: true,
    slangSubmit: true,
    getImages: true,
    getForwardMsg: true,
    sendPoke: true,
    reactEmoji: true,
    recallMessage: true,
    listStickers: true,
    getStickerImage: true,
    sendSticker: true,
    setStickerRemark: false,
    stickerNote: true,
    collectSticker: true,
    getSelfImage: true,
    sendVoice: false,
    sendSelfImage: true,
    sendGeneratedImage: true,
    sendWebImage: true,
    trpgDice: true,
    reminders: true,
    music: true,
    ...(cfg.socialV2.tools ?? {})
  };
  cfg.socialV2.music = normalizeMusicConfig(cfg.socialV2?.music ?? DEFAULT_MUSIC_CONFIG);
  cfg.socialV2.trpg = normalizeTrpgConfig(cfg.socialV2?.trpg ?? {});
  cfg.socialV2.factCheck = normalizeFactCheckConfig(cfg.socialV2?.factCheck ?? {});
  cfg.socialV2.smartChime = normalizeSmartChimeConfig(cfg.socialV2?.smartChime ?? DEFAULT_SMART_CHIME_CONFIG);
  const isPlainCfgObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  const rawFileV2 = isPlainCfgObj(file.socialV2) ? file.socialV2 : null;
  const rawFileWake = isPlainCfgObj(rawFileV2?.wake) ? rawFileV2.wake : null;
  const rawFileSend = isPlainCfgObj(rawFileV2?.send) ? rawFileV2.send : null;
  cfg.socialV2.wake = {
    defaultMode: 'diving',
    preSleepWaitEnabled: false,
    preSleepWaitMs: 300000,
    recommendedDefaultInfinite: true,
    sleepMinMs: 60000,
    sleepMaxMs: 0,
    recommendedSleepMinMs: 300000,
    recommendedSleepMaxMs: 7200000,
    recommendedProbability: 0.05,
    recommendedKeywords: ['哈基米', '小猫', '猫猫', '咪', 'Gemini', 'gemini'],
    recommendedAtMention: true,
    recommendedNameMention: true,
    recommendedQuestion: false,
    recommendedPoke: true,
    recommendedHint: '推荐一步省流收尾：发言时在 qq_send_message 中直接传入 throughSeq（及可选 stickerId）一步完成回复与已读收尾；不发言则直接调用 qq_mark_read(throughSeq) 结束回合。潜水建议设 infinite: true，普通消息概率 0.05，保留 @/名字/关键词/拍一拍唤醒。',
    batchWindowMs: 2800,
    directBatchWindowMs: 500,
    messageMergeEnabled: true,
    messageMergeWaitMs: 2000,
    privateMessageMergeWaitMs: 600,
    messageMergeMaxWaitMs: 10000,
    maxWakePerMinute: 1,
    maxWakePerHour: 12,
    lockAgentWakeOverride: true,
    noActionLimit: 3,
    maxWakeConfigReminders: 1,
    participationHintEnabled: true,
    proactiveHintEnabled: true,
    sessionHintOverrides: {},
    ...(isPlainCfgObj(cfg.socialV2?.wake) ? cfg.socialV2.wake : {}),
  };
  cfg.socialV2.send = {
    burstEnabled: true,
    burstMaxMessages: 8,
    burstIntervalMinMs: 350,
    burstIntervalMaxMs: 750,
    longGapProbability: 0,
    longGapMinMs: 5000,
    longGapMaxMs: 10000,
    maxSendPerMinute: 20,
    maxSendPerHour: 150,
    maxMessageChars: 500,
    maxGapMs: 10000,
    gapBaseMs: 350,
    gapPerCharMs: 12,
    stickerGapMs: 240,
    fastReturnAfterFirst: true,
    recommendedHint: '单条消息不要用空格断句，中文短句用逗号/顿号或直接连写；分条时每条都要读起来完整，不要把同一句话拆到两条里；普通闲聊建议一次 1~2 条，轻快自然不拖沓；不要连续刷屏。',
    ...(isPlainCfgObj(cfg.socialV2?.send) ? cfg.socialV2.send : {}),
  };
  if (rawFileSend && rawFileSend.stickerGapMs === undefined && (rawFileSend.burstIntervalMinMs !== undefined || rawFileSend.gapBaseMs !== undefined)) {
    cfg.socialV2.send.stickerGapMs = 900;
  }
  cfg.socialV2.wait = {
    defaultMs: 30000,
    minMs: 5000,
    maxMs: 600000,
    defaultQuietMs: 8000,
    minQuietAfterNewMs: 10000,
    ...(isPlainCfgObj(cfg.socialV2?.wait) ? cfg.socialV2.wait : {}),
  };
  cfg.socialV2.proactive = {
    enabled: false,
    ownerPrivateEnabled: false,
    checkIntervalMinMs: 30 * 60 * 1000,
    checkIntervalMaxMs: 90 * 60 * 1000,
    idleThresholdMs: 15 * 60 * 1000,
    probability: 0.2,
    ...(isPlainCfgObj(cfg.socialV2?.proactive) ? cfg.socialV2.proactive : {}),
    ownerSchedule: normalizeOwnerProactiveSchedule(cfg.socialV2?.proactive?.ownerSchedule),
  };
  cfg.socialV2.context = {
    recentLimit: 100,
    unreadLimit: 30,
    contextWindow: 20,
    inlineWakeMessages: true,
    wakeMessageLimit: 12,
    wakeRecentLimit: 4,
    wakeMaxChars: 6000,
    privateReadGroupMemory: true,
    privateReadGroupMaxGroups: 3,
    privateReadGroupMaxMessages: 4,
    privateReadGroupMaxChars: 900,
    ...(isPlainCfgObj(cfg.socialV2?.context) ? cfg.socialV2.context : {}),
  };
  const normMerge = normalizeMessageMergeConfig(cfg.socialV2.wake);
  cfg.socialV2.wake.messageMergeEnabled = normMerge.enabled;
  cfg.socialV2.wake.messageMergeWaitMs = normMerge.waitMs;
  cfg.socialV2.wake.messageMergeMaxWaitMs = normMerge.maxWaitMs;
  if (rawFileWake && rawFileWake.privateMessageMergeWaitMs === undefined && rawFileWake.messageMergeWaitMs !== undefined) {
    cfg.socialV2.wake.privateMessageMergeWaitMs = Math.min(30000, Math.max(200, Math.round(Number(cfg.socialV2.wake.messageMergeWaitMs) || 600)));
  }
  cfg.socialV2.wake.participationHintEnabled = cfg.socialV2.wake.participationHintEnabled !== false;
  cfg.socialV2.wake.proactiveHintEnabled = cfg.socialV2.wake.proactiveHintEnabled !== false;
  if (!cfg.socialV2.wake.sessionHintOverrides || typeof cfg.socialV2.wake.sessionHintOverrides !== 'object' || Array.isArray(cfg.socialV2.wake.sessionHintOverrides)) {
    cfg.socialV2.wake.sessionHintOverrides = {};
  }

  // 平滑迁移旧版默认的 0.08 随机唤醒概率至更省流的 0.05（若用户启用了 custom 自定义预设则原样保留）
  const preserveCustomWakeProb = rawFileV2?.activePreset === 'custom'
    || Number(rawFileV2?.customPreset?.socialV2?.wake?.recommendedProbability) === 0.08;
  if (!preserveCustomWakeProb && cfg.socialV2?.wake && Number(cfg.socialV2.wake.recommendedProbability) === 0.08) {
    cfg.socialV2.wake.recommendedProbability = 0.05;
  }

  // socialV2.voice：语音发送（把准备好的音频文件当 QQ 语音发出去）。
  // dir 为相对仓库根目录的语音库路径；AI 的 qq_send_voice 默认只能从这个目录取文件，
  // 绝对路径需要显式开 allowAbsolutePath（默认关，避免 prompt injection 读到任意本地文件）。
  //
  // 默认**关闭**（enabled/sendVoice 均为 false）：语音是"开口说话"的强表达，且需要你先准备好
  // 语音库内容。没放音频就让 AI 发语音只会得到一串错误。把音频放进 audio/ 后，
  // 在控制台「二代仿真 → 语音库与语音发送」里打开开关即可。
  cfg.socialV2.voice = {
    enabled: false,
    dir: 'audio',
    maxSeconds: 300,
    maxBytes: 20 * 1024 * 1024,
    maxPerMinute: 2,
    maxPerHour: 10,
    allowAbsolutePath: false,
    // 音量：默认倍数（1 = 原样）+ 智能音量档位 + ffmpeg 位置（空 = 走 PATH）。
    // OneBot 网关 的 record 段没有增益字段，所以音量必须在本地先调好再发。
    defaultVolume: 1,
    loudness: 'normal',
    ffmpegPath: '',
    autoReadback: true,
    ...(cfg.socialV2?.voice ?? {}),
    tts: normalizeTtsConfig(cfg.socialV2?.voice?.tts ?? {}),
  };

  // socialV2.sticker.collect 也需要深度合并，避免旧配置缺失 collect 子项时丢默认值。
  cfg.socialV2.sticker = {
    enabled: true,
    includeBuiltinStickers: true,
    disabledPacks: [],
    syncTtlMs: 60000,
    maxListCount: 100,
    includeInPrompt: true,
    promptMaxStickers: 8,
    sendProbability: 1,
    collect: {
      enabled: true,
      maxPerMinute: 2,
      maxPerHour: 10,
      maxRemarkChars: 20,
      ...((cfg.socialV2?.sticker?.collect) ?? {})
    },
    ...(cfg.socialV2?.sticker ?? {}),
    collect: {
      enabled: true,
      maxPerMinute: 2,
      maxPerHour: 10,
      maxRemarkChars: 20,
      ...((cfg.socialV2?.sticker?.collect) ?? {})
    }
  };
  cfg.socialV2.sticker.disabledPacks = normalizeDisabledPacks(cfg.socialV2.sticker.disabledPacks);
  cfg.socialV2.sticker.sendProbability = normalizeStickerSendProbability(cfg.socialV2.sticker.sendProbability, 1);
  cfg.socialV2.kaomoji = normalizeKaomojiConfig(cfg.socialV2?.kaomoji, DEFAULT_KAOMOJI_CONFIG);

  // socialV2.media：图片/表情的数量与体积上限。旧配置没有这一段，必须深度合并出默认值，
  // 否则 `{...defaults, ...file.socialV2}` 里缺失的 media 会取到 undefined（等于无上限判断）。
  cfg.socialV2.media = {
    maxBytes: 8 * 1024 * 1024,
    maxPixels: 64_000_000,
    maxCount: 5,
    ...((cfg.socialV2?.media && typeof cfg.socialV2.media === 'object' && !Array.isArray(cfg.socialV2.media)) ? cfg.socialV2.media : {})
  };
  cfg.socialV2.affection = normalizeAffectionConfig(cfg.socialV2?.affection ?? DEFAULT_AFFECTION_CONFIG);

  // socialV2.initialPromptMaxChars：会话「初始提示词」的字数上限。config.json 是用户可编辑的，
  // 手工写进字符串/负数/超大值时要收敛到安全区间，否则要么保存接口永远报"过长"，要么等于没上限。
  {
    const raw = Number(cfg.socialV2?.initialPromptMaxChars);
    cfg.socialV2.initialPromptMaxChars = Number.isFinite(raw) && raw > 0
      ? Math.min(8000, Math.max(100, Math.round(raw)))
      : 2000;
  }

  if (cfg.backend === 'agy-cli') {
    try {
      cfg.agy.effort = normalizeReasoningEffort(cfg.agy.effort ?? AGY_DEFAULT_EFFORT);
    } catch (error) {
      log(`⚠️ config.json 的 agy.effort「${cfg.agy.effort}」非法，已回退 ${AGY_DEFAULT_EFFORT}（${error?.message ?? error}）`);
      cfg.agy.effort = AGY_DEFAULT_EFFORT;
    }
    cfg.dsh.provider = 'antigravity';
    cfg.dsh.model = cfg.agy.model;
    cfg.dsh.reasoningEffort = cfg.agy.effort;
    cfg.dsh.authTokenExplicit = false;
  } else {
    // DSH 0.1.7 起 launch token 是**每进程现生成的 32 字节随机数，只存在内存里**，
    // 不落盘、不可推导；只有启动器把 `dsh web` 的 stdout 重定向到文件时才能从日志读到。
    // 所以这里发现的 token 只是兜底，主路径是客户端用 ~/.dsh 里持久化的签名密钥
    // 离线铸造会话 Cookie（见 dsh-client 的 mintBrowserSessionCookie）。
    // authTokenExplicit 记录「token 是用户填的还是这里猜的」，客户端据此排优先级。
    cfg.dsh.authTokenExplicit = Boolean(cfg.dsh.authToken);
    // DSH legacy branch unused in AGY mode

    // 思考强度可能被手工改成非法值（config.json 是用户可编辑的）。DeepSeek 适配器对非法值
    // 会硬拒绝，若直接透传会让每个会话的 selectModel 每次都失败；这里统一规范化并告警。
    try {
      cfg.dsh.reasoningEffort = normalizeReasoningEffort(cfg.dsh.reasoningEffort ?? REASONING_EFFORT_DEFAULT);
    } catch (error) {
      log(`⚠️ config.json 的 dsh.reasoningEffort「${cfg.dsh.reasoningEffort}」非法，已回退 ${REASONING_EFFORT_DEFAULT}（${error?.message ?? error}）`);
      cfg.dsh.reasoningEffort = REASONING_EFFORT_DEFAULT;
    }
  }

  // 人格卡注入上限（字符）。历史硬编码 6000，现在可配：每条约 4~6k token 的成本护栏。
  cfg.role = {
    maxInjectChars: ROLE_INJECT_MAX_CHARS_DEFAULT,
    // 每 N 次唤醒注入一次完整角色卡；其余唤醒只给一行提醒（省 token）。
    // 新会话/自动轮换瘦身/修改角色卡时都会强制全量注入，同一会话内无需每 4 轮重复塞几千字，默认 12。
    injectEveryNWakes: 12,
    // 同一次唤醒内 buildWakePromptV2 会跑两次，这个窗口内的重复构建沿用上次判定（0 = 关闭去重）
    injectDedupeWindowMs: 8000,
    ...(file.role ?? {})
  };
  // 平滑迁移旧版默认值为 4 的配置至 12（若用户启用了 custom 自定义预设则原样保留）
  if (rawFileV2?.activePreset !== 'custom' && Number(cfg.role.injectEveryNWakes) === 4) {
    cfg.role.injectEveryNWakes = 12;
  }
  roleInjectMaxChars = applyRoleInjectLimit(cfg.role.maxInjectChars);
  if (roleInjectMaxChars !== cfg.role.maxInjectChars) {
    log(`人格注入上限已按范围校正为 ${roleInjectMaxChars} 字符（配置值 ${cfg.role.maxInjectChars}，允许 1000~20000）`);
  }

  cfg.semanticAux = normalizeSemanticAuxConfig(file.semanticAux);
  cfg.douyin = normalizeDouyinConfig(file.douyin ?? DEFAULT_DOUYIN_CONFIG);
  cfg.bilibili = normalizeBiliConfig(file.bilibili);
  cfg.sharedMemory = normalizeSharedMemoryConfig(file.sharedMemory);
  cfg.genericChannel = normalizeGenericChannelConfig(file.genericChannel);
  cfg.companion = normalizeCompanionConfig(file.companion);
  cfg.groupStyle = normalizeGroupStyleConfig(file.groupStyle);
  cfg.updater = {
    notifyOwnerQQ: false,
    repo: '',
    branch: 'main',
    ...(file.updater && typeof file.updater === 'object' && !Array.isArray(file.updater) ? file.updater : {}),
  };
  cfg.updater.notifyOwnerQQ = cfg.updater.notifyOwnerQQ === true;

  return cfg;
}

// ── 状态持久化（QQ 会话 ↔ DSH 会话映射） ─────────────────────────────────────
let state = { sessions: {} };
// sessions.json 读不动/读坏时必须**大声失败**，不能静默回落成空映射：
// 那会让每个 QQ 会话都拿到一个全新的 DSH 会话（上下文全丢），而紧接着的
// saveState() 会把这份空映射原子写回磁盘 —— 一次截断/占用/写满就变成永久丢失。
// 与表情库、黑话库一样走「只读不写」降级：保留原文件，等人来处理。
let stateWritable = true;
function loadState() {
  let raw;
  try {
    raw = fs.readFileSync(STATE_FILE, 'utf8');
  } catch (error) {
    state = { sessions: {}, sessionPolicies: {} };
    if (error?.code !== 'ENOENT') {
      stateWritable = false;
      log(`⚠️ sessions.json 读取失败，已降级为「只读不写」（不会覆盖原文件）：${error?.message ?? error}`);
    }
    return;
  }
  let loaded = null;
  if (raw.trim() !== '') {
    try {
      const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
      loaded = JSON.parse(text);
    } catch (error) {
      state = { sessions: {}, sessionPolicies: {} };
      stateWritable = false;
      log(`⚠️ sessions.json 内容损坏，已降级为「只读不写」（不会覆盖原文件，请先备份再修复）：${error?.message ?? error}`);
      return;
    }
  }
  if (loaded && loaded.sessions && typeof loaded.sessions === 'object') state = loaded;
  else state = { sessions: {} };
  if (!state.sessionPolicies || typeof state.sessionPolicies !== 'object' || Array.isArray(state.sessionPolicies)) state.sessionPolicies = {};
}
function saveState() {
  // 统一走原子写：固定 `.tmp` 名 + 无 mode 的手写版本会在外部进程（杀软/备份）
  // 占住 sessions.json.tmp 时抛 EPERM，且写出的文件权限与其它 state 文件不一致。
  if (!stateWritable) return; // 见 loadState：读失败/损坏时绝不回写，避免把丢失变成永久
  atomicWriteJson(STATE_FILE, state);
}

// ── 单实例锁 ─────────────────────────────────────────────────────────────────
// 防止多个桥接进程同时运行（双实例会抢消息、互相覆盖映射）。
// 锁文件存 PID；启动时若该 PID 仍存活则退出（exit 2 = 已有实例），
// 否则接管。进程退出/崩溃后锁自动失效（PID 校验）。
const LOCK_FILE = path.join(STATE_DIR, 'bridge.lock');

/**
 * 控制台端口是否已被占用 —— 用来判断「是不是真的还有一个桥接在跑」。
 *
 * 为什么需要它：锁文件只存了 PID，而 Windows 会回收 PID。`process.kill(pid, 0)` 成功
 * 只能证明「有进程占着这个号」，EPERM 更是连这一点都证明不了（受保护进程）。
 * 但桥接一定绑定控制台端口（绑不上会自己 exit 2），所以端口占用是一个可靠的判据。
 * 同步探测一次，只在启动期的可疑分支里跑，不影响正常运行。
 */
function consolePortInUse() {
  try {
    const cfg = readJsonSafe(path.join(ROOT, 'config.json'), {});
    const port = Number(cfg?.consolePort) || 3120;
    if (process.platform === 'win32') {
      const out = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
      return new RegExp(`[:.]${port}\\s+\\S+\\s+LISTENING`, 'i').test(out);
    }
    const out = execFileSync('sh', ['-c', 'ss -ltn 2>/dev/null || netstat -ltn 2>/dev/null || true'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    return new RegExp(`[:.]${port}\\s`).test(out);
  } catch {
    // 探测不出来时保守认为「有人在跑」，宁可让用户手动删锁，也不要冒双实例的风险。
    return true;
  }
}

function acquireLock() {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  // 原子创建锁文件：把 PID 一次性写入（flag 'wx'），避免“先建空文件再写 PID”的窗口被第二个进程当作过期锁偷走。
  const tryCreate = () => {
    try {
      fs.writeFileSync(LOCK_FILE, String(process.pid), { flag: 'wx', mode: 0o600 });
      return true;
    } catch (error) {
      if (error?.code === 'EEXIST') return false;
      throw error;
    }
  };
  if (tryCreate()) return;
  // 锁文件已存在：检查 PID 是否仍存活；内容为空视为过期锁（仅兼容旧版本遗留），删除后重试一次。
  let stale = false;
  try {
    const content = fs.readFileSync(LOCK_FILE, 'utf8').trim();
    if (!content) {
      stale = true;
    } else {
      const pid = Number(content);
      if (!Number.isInteger(pid) || pid <= 0) {
        stale = true;
      } else {
        try {
          process.kill(pid, 0);
          // 没抛异常只说明「存在某个持有该 PID 的进程」，不能证明那就是桥接
          // （PID 被回收给别的程序时会误判），所以再加一道端口探测。
          if (!consolePortInUse()) stale = true;
        } catch (error) {
          if (error.code === 'ESRCH') {
            stale = true;
          } else if (error.code === 'EPERM') {
            // EPERM = 该 PID 属于受保护/系统进程（权限不足，无法发信号）。
            // 这**不能**证明桥接还在跑，但旧逻辑把它当成「已有实例」直接 exit(2)：
            // 一旦锁文件里的 PID 被系统回收给一个受保护进程，桥接就永久起不来，
            // 而且提示信息把人引向「已有实例在运行」这个错误方向。
            // 这里改成按「疑似过期」处理，但要先确认控制台端口没有被占用。
            if (consolePortInUse()) {
              console.error(`[bridge] 控制台端口已被占用，判定已有实例在运行（锁文件 PID ${pid} 无权限探测）。`);
              process.exit(2);
            }
            console.error(`[bridge] 锁文件 PID ${pid} 无权限探测（EPERM）且控制台端口空闲，按过期锁处理。`);
            stale = true;
          } else {
            console.error(`[bridge] 已有实例在运行（PID ${pid}，锁文件 ${LOCK_FILE}）。若确认其已死，删除该文件后重试。`);
            process.exit(2);
          }
        }
      }
    }
  } catch (readError) {
    console.error(`[bridge] 无法读取锁文件 ${LOCK_FILE}：${readError?.message ?? readError}`);
    process.exit(1);
  }
  if (stale) {
    console.error(`[bridge] 检测到过期锁文件（PID 不存在或为空），删除后重试…`);
    try { fs.unlinkSync(LOCK_FILE); } catch {}
    if (tryCreate()) return;
  }
  console.error(`[bridge] 已有实例在运行（锁文件 ${LOCK_FILE}）。若确认其已死，删除该文件后重试。`);
  process.exit(2);
}
function releaseLock() {
  try {
    if (fs.existsSync(LOCK_FILE) && Number(fs.readFileSync(LOCK_FILE, 'utf8').trim()) === process.pid) {
      fs.unlinkSync(LOCK_FILE);
    }
  } catch {}
}

// ── 工具 ────────────────────────────────────────────────────────────────────
// 日志同时输出到 stdout 与 state/bridge.log（守护窗口不可见时也能排查）

/** 单条日志的最大长度：一条异常巨大的错误对象不能把整个日志文件变成 5MB。 */
const LOG_LINE_MAX = 1000;

/**
 * 带行数上限的追加写日志。
 *
 * 为什么不能「append 之后再读回整个文件数行数」：那样每写一行都要同步读一遍整个文件，
 * 到上限后还要整文件重写一次。实测 bridge.log 到了 2000 行（约 200KB）时，
 * 单次 log() 要 17ms 左右，而每条 QQ 消息会打 2~4 条日志 —— 每条消息白扔几十毫秒的
 * 事件循环。这里改成**内存计数器**：只在启动时数一次，之后 O(1) 追加，
 * 到上限才轮转，轮转用 rename 到 `.1`（不是整文件重写，也不会写坏）。
 */
function createCappedLogger(file, maxLines) {
  let lines = -1; // -1 = 还没数过
  return function append(text) {
    try {
      fs.mkdirSync(STATE_DIR, { recursive: true });
      if (lines < 0) {
        try {
          lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length;
        } catch {
          lines = 0;
        }
      }
      fs.appendFileSync(file, text, 'utf8');
      lines += 1;
      if (lines > maxLines) {
        // 轮转：当前文件改名为 .1（覆盖上一个备份），新文件从零开始。
        try {
          fs.renameSync(file, `${file}.1`);
        } catch {
          // 改名失败（被占用等）就退化成截断，保证文件不会无限增长。
          fs.writeFileSync(file, '', 'utf8');
        }
        lines = 0;
      }
    } catch {}
  };
}

/** 本地时间 HH:MM:SS。此前用的是 toISOString()，写进日志的是 UTC，和本地时间差 8 小时。 */
function localClock(atMs = Date.now()) {
  const d = new Date(atMs);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

const appendBridgeLog = createCappedLogger(BRIDGE_LOG, 2000);

function log(...args) {
  let line;
  try {
    const body = args
      .map((a) => redactSensitiveText(typeof a === 'string' ? a : JSON.stringify(a)))
      .join(' ')
      .replace(/[\r\n]+/g, ' ');
    line = `${localClock()} [bridge] ${body.length > LOG_LINE_MAX ? `${body.slice(0, LOG_LINE_MAX)}…[截断]` : body}`;
  } catch {
    line = `${localClock()} [bridge] (日志参数无法序列化)`;
  }
  // console.log 必须自成一个 try：stdout 的读者（守护窗口）消失时会抛 EPIPE，
  // 而 log() 是从 socket 事件回调里被调用的 —— 一旦抛出就会变成未捕获异常把进程带走。
  try { console.log(line); } catch {}
  appendBridgeLog(`${line}\n`);
}
// 配置文件、旧状态和控制台输入都可能带来极大值或非有限数。
// Node 会把溢出的 setTimeout 延迟改成 1ms；周期检查因此可能退化成忙循环。
function boundedTimerDelay(value, fallback = 0, min = 0, max = 86400000) {
  const n = Number(value);
  return Math.min(max, Math.max(min, Math.round(Number.isFinite(n) ? n : fallback)));
}
// codeql[js/resource-exhaustion]: boundedTimerDelay 已将延迟限制为 0..86400000ms 的有限整数。
const sleep = (ms) => new Promise((r) => setTimeout(r, boundedTimerDelay(ms)));
const convKey = (kind, id, platform = '') => (
  platform ? makePlatformKey(platform, kind, id) : `${kind}:${id}`
);
const SEND_TIMEOUT_MS = 15000;
// DSH 控制类调用（停任务/归档会话）的超时。这些 await 以前是裸的：DSH 接受了连接但
// 不返回响应时，HTTP handler 永不返回，控制台与群消息一起失去响应（issue #32）。
// 超时后走各自的 catch 记日志，最坏情况只是「这一次重置没做成」，而不是整体挂死。
const DSH_CONTROL_TIMEOUT_MS = 15000;
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`操作超时(${ms}ms)：${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function segmentsToText(segments, options = {}) {
  const { resolveAtName, resolveReply, includeReply = true } = options ?? {};
  // 有些 OneBot 实现直接把纯文本消息放在 message 字段里（string）
  if (typeof segments === 'string') return segments.trim();
  const out = [];
  for (const seg of segments ?? []) {
    const d = seg?.data ?? {};
    switch (seg?.type) {
      case 'text': out.push(d.text ?? ''); break;
      case 'at': {
        if (d.qq === 'all') {
          out.push('@全体成员');
        } else {
          // 优先把 @ 对象解析成群名片/昵称，解析不到再回退成 QQ 号
          let name = null;
          try { name = resolveAtName ? await resolveAtName(String(d.qq)) : null; } catch { name = null; }
          out.push(name ? `@${name}` : `@${d.qq}`);
        }
        break;
      }
      case 'face': out.push(`[表情${d.id ?? ''}]`); break;
      // 市场表情（mface）在部分网关实现里出现：有 summary 就用它，别让模型只看到 "[mface]"。
      case 'mface': out.push(`[表情${d.summary ? `:${d.summary}` : ''}]`); break;
      case 'image': out.push('[图片]'); break;
      case 'record': out.push('[语音]'); break;
      case 'video': out.push('[视频]'); break;
      case 'file': out.push(`[文件${d.name ?? ''}]`); break;
      case 'reply': {
        // 引用/回复段：默认解析成「被引用人 + 原文」，让 AI 能判断这句话是对谁说的；
        // includeReply=false 时跳过该段，得到“当前消息自己的文字”（用于指令/指向性判断）。
        if (!includeReply) break;
        let replyText = '';
        if (resolveReply) {
          try {
            const info = await resolveReply(String(d.id));
            if (info?.sender || info?.text) {
              const parts = [];
              if (info.sender) parts.push(info.sender);
              if (info.text) parts.push(info.text);
              replyText = `[引用 ${parts.join('：')}]`;
            }
          } catch {}
        }
        out.push(replyText || '[引用消息]');
        break;
      }
      case 'json': out.push(parseQqJsonCard(d).text); break;
      case 'xml': out.push(parseQqXmlCard(d).text); break;
      case 'music': out.push(parseQqMusicSegment(d).text); break;
      // markdown：OneBot 网关 1.14.9 的线上段落是 `{type:'markdown',data:{content}}`。
      // 上游 1.14.17+（commit 1934e4e7「include text alongside received markdown」）
      // 起还会带上 `data.text`。两个形状都读，这样将来升级 OneBot 网关 运行时不会退化成
      // 字面量 `[markdown]` 被喂给模型。SDK 的 KnownMessageSegment 联合里没有 markdown，
      // 所以段类型是运行时多出来的 —— 这正是 default 分支原来会命中的情况。
      case 'markdown': out.push(String(d.text ?? d.content ?? '[Markdown]')); break;
      case 'forward': {
        const fid = forwardIdFromData(d);
        out.push(fid ? `[转发消息 id=${fid}]` : '[转发消息]');
        break;
      }
      default: out.push(`[${seg?.type ?? '未知'}]`); break;
    }
  }
  return out.join('').trim();
}

/**
 * 媒体摘要（QQ 表情的 `summary`）会进入模型上下文、也会被拼进「[表情:…]」这类单行标注。
 * 压掉换行/控制字符并限长：否则一条群消息可以用摘要里的换行伪造出新的提示词段落。
 */
function sanitizeMediaSummary(value, max = 60) {
  const s = String(value ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();
  return s ? truncateText(s, max) : '';
}

// 从 OneBot 消息段中提取图片/表情元数据（不下载字节，仅记录定位信息）。
// 供一代自动内联、二代按需工具、控制台/日志使用。
//
// 字段必须尽量保留：OneBot 网关 收到的 QQ 表情包（收藏/市场表情）是 **image 段 +
// emoji_id/emoji_package_id/key/url**（实测：sub_type 可能是 0，靠 emoji_id 区分），
// 部分网关实现则用 mface 段。以前只留 file/url/subType/summary，emoji 字段被丢掉，
// 一旦 get_image 取不到（市场表情不在网关缓存里），就再也没有其它可用的兜底地址。
function extractMediaFromSegments(segments) {
  const media = [];
  for (const seg of segments ?? []) {
    if (!seg || typeof seg !== 'object') continue;
    const d = seg.data ?? {};
    const emojiFields = {
      emojiId: String(d.emoji_id ?? d.emojiId ?? ''),
      emojiPackageId: String(d.emoji_package_id ?? d.emojiPackageId ?? ''),
      emojiKey: String(d.key ?? '')
    };
    if (seg.type === 'image') {
      media.push({
        kind: 'image',
        file: String(d.file ?? ''),
        url: String(d.url ?? ''),
        // 线上段落字段是 snake_case 的 `sub_type`（OneBot 网关 运行时源码里就这么发）；
        // 而 SDK 的类型描述的是**内部元素**、拼作 `subType`。两个都读，别只认一个
        // —— 只读 camelCase 的话这里会永远是空串，而且不会有任何报错。
        subType: (d.sub_type ?? d.subType) != null ? String(d.sub_type ?? d.subType) : '',
        summary: sanitizeMediaSummary(d.summary),
        ...emojiFields
      });
    } else if (seg.type === 'mface') {
      // 市场表情（mface）：没有 image 段可用，emoji_id/url 是唯一来源。
      media.push({
        kind: 'sticker',
        file: String(d.file ?? ''),
        url: String(d.url ?? ''),
        subType: '1',
        summary: sanitizeMediaSummary(d.summary),
        ...emojiFields
      });
    } else if (seg.type === 'face') {
      media.push({
        kind: 'face',
        faceId: String(d.id ?? ''),
        url: String(d.url ?? ''),
        summary: sanitizeMediaSummary(d.summary)
      });
    } else if (seg.type === 'video') {
      media.push({
        kind: 'video',
        file: String(d.file ?? ''),
        url: String(d.url ?? ''),
        fileId: String(d.file_id ?? d.fileId ?? ''),
        summary: sanitizeMediaSummary(d.summary || d.file_name || d.name || '')
      });
    } else if (seg.type === 'record') {
      media.push({
        kind: 'audio',
        file: String(d.file ?? ''),
        url: String(d.url ?? ''),
        fileId: String(d.file_id ?? d.fileId ?? ''),
        summary: sanitizeMediaSummary(d.summary || d.text || '')
      });
    } else if (seg.type === 'file') {
      const fname = String(d.name ?? d.file ?? '').trim();
      if (/\.(?:mp4|webm|mov|mkv|avi)$/i.test(fname)) {
        media.push({
          kind: 'video',
          file: String(d.file ?? ''),
          url: String(d.url ?? ''),
          fileId: String(d.file_id ?? d.fileId ?? ''),
          summary: sanitizeMediaSummary(fname)
        });
      } else if (/\.(?:mp3|wav|ogg|flac|m4a|aac|amr)$/i.test(fname)) {
        media.push({
          kind: 'audio',
          file: String(d.file ?? ''),
          url: String(d.url ?? ''),
          fileId: String(d.file_id ?? d.fileId ?? ''),
          summary: sanitizeMediaSummary(fname)
        });
      }
    }
  }
  return media;
}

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

function allowed(kind, id, cfg, platform = '') {
  // OneBot 事件里的 id 可能是数字也可能是字符串（int64 序列化差异），统一转字符串比较。
  // 配置字段兼容单数（group/private）与复数（groups/privates），以及 `qq:`/`wechat:` 显式前缀。
  const s = String(id);
  const p = String(platform ?? '').trim().toLowerCase();
  const normPlat = SUPPORTED_PLATFORMS.includes(p) ? p : '';
  const denyList = cfg.deny[kind] ?? cfg.deny[kind + 's'] ?? [];
  if (matchesPlatformScopedList(denyList, kind, s, normPlat)) return false;
  // 管理员（ownerQQ）仅限 QQ 私聊，禁止同数字 ID 的微信账号越权冒充管理员
  if (kind === 'private' && (!normPlat || normPlat === 'qq') && cfg.ownerQQ != null && String(cfg.ownerQQ).trim() !== '' && s === String(cfg.ownerQQ).trim()) {
    return true;
  }
  const allowList = cfg.allow[kind] ?? cfg.allow[kind + 's'] ?? [];
  if (allowList.length > 0) return matchesPlatformScopedList(allowList, kind, s, normPlat);
  return cfg.allowAllWhenEmpty;
}

// 二代会话 key 规范化：接受 `qq:group:<id>` / `wechat:group:<id>` / `qq:private:<id>` / `wechat:private:<id>` 与旧版裸 key，并去掉前导零。
function canonicalV2Key(key) {
  return canonicalPlatformSessionKey(key);
}

// ── 执行期会话绑定（SELF_KEY）──────────────────────────────────────────────
//
// 问题：DSH 的 MCP 桥只传 name + arguments，协议里没有「这次调用来自哪个会话」的字段。
// 于是「带 key 的 QQ 工具」只能按**模型给的 key** 去解析会话令牌 —— 模型（或被注入的
// 群友文本）把 key 换成别的群号，就能读到那个群的会话状态。而 qq-tool-restrict 的
// 执行期守卫只看工具名、不看参数，拦不住。
//
// 修法：桥接在建 DSH 会话时**预分配**一个把 QQ 会话 key 编码进去的 sessionId
// （`qqb-<g|p>-<id>`）。DSH 的 Agent.id 就是 SessionId（dsh-agent-loop：
// `create(id, …)` 的注释写明 "shared agent/session identity"），因此 preset 里的
// `qq-tool-restrict` 守卫可以从 `exec.agent.id` 解回可信的「我是谁」，再与模型给的
// key 比对。这个值模型看不到也改不了（host-apiproxy：`payload.sessionId ?? session-<uuid>`）。
//
// 为什么带随机后缀：host-apiproxy 的 `session/create` 在**显式**传 sessionId 时会优先
// resume 已持久化的同 id 会话。固定 id 会带来两个真实故障：
//   · `/reset` 之后重建 → resume 旧会话，等于没重置；
//   · 换模式/换 preset 之后重建 → `assertPresetUnchanged` 抛 agent-preset-conflict。
// 每次重建都换一个后缀，语义就与原来的随机 id 完全一致，只是多了可解码的会话身份。
const BOUND_SESSION_ID_RE = /^qqb-[gp]-\d+(?:-[a-f0-9]{32})?$/;

/** 把 QQ 会话 key 编码成桥接预分配的 DSH sessionId；key 不合法时返回 ''。 */
function encodeSelfKey(key) {
  const canonical = canonicalV2Key(key);
  if (!canonical) return '';
  const parsed = parsePlatformKey(canonical);
  if (!parsed) return '';
  return `qqb-${parsed.kind === 'group' ? 'g' : 'p'}-${parsed.id}-${crypto.randomBytes(16).toString('hex')}`;
}

const APPROVE_WORDS = new Set(['通过', '同意', '允许', '批准', 'yes', 'y', 'approve', 'ok']);
const REJECT_WORDS = new Set(['拒绝', '不同意', '不允许', '驳回', 'no', 'n', 'reject', 'deny']);

// state/ 的 ACL 是否已收紧（hardenStateDirAcl 的结果；控制台「访问与安全」页会显示，
// 未收紧时给出可复制的提权命令）。null = 还没跑/平台不适用。
let stateDirHardened = null;

// ── 主流程 ──────────────────────────────────────────────────────────────────
async function main() {
  const proxyBoot = applySystemProxyToEnv(process.env, { includeNodeUseEnvProxy: true });
  const cfg = loadConfig();
  fs.mkdirSync(STATE_DIR, { recursive: true });
  hardenStateDirAcl();
  acquireLock();
  if (proxyBoot?.applied && proxyBoot.proxyUrl) {
    log(`[proxy] 已自动继承系统代理 ${proxyBoot.proxyUrl}（来源=${proxyBoot.source}，本地回环与内网直连）`);
  }
  loadState();

  // ── 群聊黑话/网络用语学习（slang） ──────────────────────────────────────
  let slangEntries = [];
  // 读失败时（被占用 / 权限 / JSON 损坏）必须**暂停写入**：否则内存里的空数组
  // 会在下一次 saveSlangStore() 时覆盖掉磁盘上那份数据，学到的词条全丢。
  let slangStoreWritable = true;
  try {
    slangEntries = loadSlang(SLANG_FILE, { onCorrupt: (message) => log(`⚠️ ${message}`) });
  } catch (error) {
    slangStoreWritable = false;
    log(`⚠️ 黑话库加载失败，已暂停写入以免覆盖磁盘数据（修好后重启即可恢复）：${error?.message ?? error}`);
  }
  const slangWindows = new Map();       // key -> [{sender,text,time}]：待学习消息窗口
  const slangExtractionCooldowns = new Map(); // key -> timestamp
  const slangSubmitTimes = new Map();   // key -> [timestamp]：AI 提交黑话候选限频（内存态）
  const feedbackTimes = new Map();      // key -> [timestamp]：AI 反馈限频（内存态）
  const turnNoticeTimes = new Map();    // key -> 最近一次固定失败通知，防止上游连续报错刷屏
  const slangResearchingIds = new Set(); // 正在研究中的候选 id，防止重复排队
  const learnerSessions = new Set();    // sessionId -> 学习会话（不映射 QQ，不发送）
  const learnerCollectors = new Map();  // sessionId -> turn collector
  const learnerWaiters = new Map();     // sessionId -> [{resolve,reject,timer}]
  let slangLearnerSessionId = null;
  let slangTaskChain = Promise.resolve();
  let slangResearchCooldownAt = 0;
  const SLANG_RESEARCH_COOLDOWN_MS = 10 * 60 * 1000;

  function maybeQueueSlangResearch(candidates) {
    if (!Array.isArray(candidates) || candidates.length === 0) return;
    if (cfg.slang?.enabled !== true || cfg.slang?.autoResearch !== true) return;
    const now = Date.now();
    if (now - slangResearchCooldownAt < SLANG_RESEARCH_COOLDOWN_MS) return;
    slangResearchCooldownAt = now;
    queueSlangTask(() => runSlangResearch(candidates));
  }

  // ── 表情包体系（二代仿真）本地知识库 ────────────────────────────────────
  // 库文件损坏/读不动时**不能当成空库继续**：下面任何一次 saveStickerStoreSafe 都会把
  // 「空库」写回去，把 AI 学到的 localNote/tags/usage 永久清零。读失败就显式降级为
  // 「只读不写」，并留下醒目日志（与 loadSlang 的 slangStoreWritable 同一套路）。
  let stickerEntries = [];
  let stickerStoreWritable = true;
  try {
    stickerEntries = loadStickerStore(STICKER_FILE);
  } catch (error) {
    stickerStoreWritable = false;
    log(`⚠️ 表情库读取失败，已降级为「只读不写」（不会覆盖原文件）：${error?.message ?? error}`);
  }
  const BUILTIN_STICKERS_DIR = path.join(CODE_ROOT, 'assets', 'stickers');
  const USER_STICKERS_DIR = path.join(ROOT, 'assets', 'stickers');
  const refImageStore = createRefImageStore({ rootDir: ROOT, atomicWriteJson, log });
  const LOCAL_STICKER_EXT_RE = /\.(png|jpe?g|gif|webp)$/i;
  const LOCAL_STICKERS_MAX = 500;

  function parseLocalStickerMeta(relPosix, packMeta = null) {
    const parts = relPosix.split('/');
    const fileName = parts[parts.length - 1] || relPosix;
    const packDir = parts.length > 1 ? parts[0] : '';
    const rich = packMeta?.items?.[fileName];
    if (rich && typeof rich === 'object') {
      const packLabel = String(packMeta?.name || packDir || '').trim();
      const rawDesc = String(rich.desc || '').trim();
      const desc = packLabel && rawDesc && !rawDesc.startsWith(packLabel)
        ? `${packLabel}：${rawDesc}`
        : (rawDesc || fileName);
      const tags = Array.isArray(rich.tags)
        ? rich.tags.map((t) => String(t || '').trim()).filter((t) => t && t.length <= 24).slice(0, 20)
        : [];
      const usage = String(rich.usage || '').trim().slice(0, 200);
      return { desc, tags, usage };
    }

    const baseName = fileName.replace(/\.[^.]+$/, '').replace(/^\d+[_-]+/, '');
    const tokens = baseName.split(/[_-]+/).map((s) => s.trim()).filter(Boolean);
    const desc = tokens.join(' ') || baseName || fileName;
    const tags = new Set();
    if (packDir) {
      tags.add(packDir);
      if (/^hakimi$/i.test(packDir)) {
        tags.add('哈基米');
        tags.add('猫猫');
      } else if (/^gemini-neko$/i.test(packDir)) {
        tags.add('Gemini猫娘');
        tags.add('猫娘');
      } else if (/^gemini-flash$/i.test(packDir)) {
        tags.add('GeminiFlash');
        tags.add('配字表情');
      }
    }
    for (const t of tokens) {
      if (t.length <= 24) tags.add(t);
    }
    return { desc, tags: [...tags].slice(0, 20), usage: '' };
  }

  function scanLocalStickerEntries({ forceIncludeBuiltin = false } = {}) {
    const includeBuiltin = forceIncludeBuiltin || cfg.socialV2?.sticker?.includeBuiltinStickers !== false;
    const rawDirs = includeBuiltin ? [USER_STICKERS_DIR, BUILTIN_STICKERS_DIR] : [USER_STICKERS_DIR];
    const userRoot = path.resolve(USER_STICKERS_DIR);
    const builtinRoot = path.resolve(BUILTIN_STICKERS_DIR);
    const roots = [...new Set(rawDirs.map((d) => path.resolve(d)))].filter((d) => fs.existsSync(d));
    if (roots.length === 0) return [];
    const results = [];
    const seenIds = new Set();
    for (const baseDir of roots) {
      const isBuiltinDir = baseDir === builtinRoot && baseDir !== userRoot;
      const packMetaCache = new Map();
      const getPackMeta = (packDir) => {
        if (!packDir) return null;
        if (packMetaCache.has(packDir)) return packMetaCache.get(packDir);
        let parsed = null;
        const metaPath = path.join(baseDir, packDir, 'pack-meta.json');
        try {
          if (fs.existsSync(metaPath)) {
            parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
          }
        } catch {}
        packMetaCache.set(packDir, parsed);
        return parsed;
      };

      const walk = (dir) => {
        if (results.length >= LOCAL_STICKERS_MAX) return;
        let dirents = [];
        try {
          dirents = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
        } catch {
          return;
        }
        for (const d of dirents) {
          if (results.length >= LOCAL_STICKERS_MAX) break;
          const full = path.join(dir, d.name);
          if (d.isDirectory()) {
            walk(full);
            continue;
          }
          if (!d.isFile() || !LOCAL_STICKER_EXT_RE.test(d.name)) continue;
          const rel = path.relative(baseDir, full).split(path.sep).join('/');
          if (!rel || rel.startsWith('..')) continue;
          const id = `local:${rel}`;
          if (seenIds.has(id)) continue;
          seenIds.add(id);
          const packDir = rel.includes('/') ? rel.split('/')[0] : '';
          const meta = parseLocalStickerMeta(rel, getPackMeta(packDir));
          const entry = normalizeStickerEntry({
            id,
            resId: id,
            url: `local://${rel}`,
            desc: meta.desc,
            tags: meta.tags,
            usage: meta.usage || '',
            source: 'manual',
            builtin: isBuiltinDir,
            noteScope: 'global'
          });
          if (entry) results.push(entry);
        }
      };
      walk(baseDir);
    }
    return results;
  }

  function mergeLocalStickersIntoLibrary(entries) {
    const localEntries = scanLocalStickerEntries();
    const localById = new Map(localEntries.map((e) => [e.id, e]));
    const existingList = Array.isArray(entries) ? entries : [];
    const out = [];
    const seen = new Set();
    for (const item of existingList) {
      if (!item) continue;
      if (String(item.id || '').startsWith('local:')) {
        const fresh = localById.get(item.id);
        if (!fresh) {
          // 关闭内置表情包开关时保留原始条目在 stickers.json 中，不丢弃用户累计备注与使用记录
          if (cfg.socialV2?.sticker?.includeBuiltinStickers === false && item.builtin !== false) {
            out.push(item);
            seen.add(item.id);
          }
          continue; // 本地文件已删除时清理对应 local: 条目
        }
        const merged = normalizeStickerEntry({
          ...fresh,
          desc: item.descCustomized ? item.desc : fresh.desc,
          localNote: item.localNote || fresh.localNote || '',
          usage: item.usage || fresh.usage || '',
          pack: item.pack || fresh.pack,
          disabled: item.disabled === true,
          ...(item.descCustomized === true ? { descCustomized: true } : {}),
          ...(item.tagsCustomized === true ? { tagsCustomized: true } : {}),
          ...(item.collectedScope ? { collectedScope: item.collectedScope } : {}),
          tags: item.tagsCustomized
            ? (Array.isArray(item.tags) ? item.tags : [])
            : (item.tags?.length ? [...new Set([...fresh.tags, ...item.tags])].slice(0, 20) : fresh.tags),
          useCount: item.useCount || 0,
          lastUsedAt: item.lastUsedAt || 0,
          lastContext: item.lastContext || '',
          noteScope: item.noteScope || 'global',
          createdAt: item.createdAt || fresh.createdAt
        });
        if (merged) {
          out.push(merged);
          seen.add(merged.id);
        }
      } else {
        out.push(item);
        seen.add(item.id);
      }
    }
    for (const fresh of localEntries) {
      if (!seen.has(fresh.id)) {
        out.push(fresh);
        seen.add(fresh.id);
      }
    }
    return out;
  }

  async function readStickerImageBuffer(entry) {
    const url = String(entry?.url || '').trim();
    if (!url) throw new Error(`表情 ${entry?.id || ''} 没有可发送的图片地址`);
    if (url.startsWith('local://')) {
      const rel = url.slice('local://'.length).replace(/^\/+/, '');
      if (!rel || rel.includes('\0')) throw new Error('无效的本地表情路径');
      const candidateRoots = [...new Set([USER_STICKERS_DIR, BUILTIN_STICKERS_DIR].map((d) => path.resolve(d)))];
      let resolved = '';
      for (const rootDir of candidateRoots) {
        const cand = path.resolve(rootDir, rel);
        if (!cand.startsWith(rootDir + path.sep)) {
          throw new Error('拒绝访问本地表情目录之外的路径');
        }
        if (fs.existsSync(cand)) {
          resolved = cand;
          break;
        }
      }
      if (!resolved) {
        throw new Error(`本地表情文件不存在：${rel}`);
      }
      const stat = fs.statSync(resolved);
      if (!stat.isFile()) throw new Error(`无效的本地表情文件：${rel}`);
      if (stat.size > MAX_MEDIA_BYTES) throw new Error(`本地表情过大（超过 ${Math.round(MAX_MEDIA_BYTES / 1024 / 1024)}MB）`);
      return { buffer: fs.readFileSync(resolved) };
    }
    return safeFetchBuffer(url, MAX_MEDIA_BYTES, { allowPorts: MEDIA_FETCH_ALLOW_PORTS });
  }

  stickerEntries = mergeLocalStickersIntoLibrary(stickerEntries);
  if (stickerEntries.length > 0 && stickerStoreWritable) {
    try { saveStickerStore(STICKER_FILE, stickerEntries); } catch {}
  }

  let stickerSyncedAt = 0; // 上次从 OneBot 网关 拉取收藏表情的时间戳（毫秒）

  function stickerEnabled() {
    return cfg.socialV2?.sticker?.enabled !== false;
  }

  function saveStickerStoreSafe() {
    if (!stickerStoreWritable) return; // 读失败时绝不回写，避免把「损坏」当成「空库」落盘
    try { saveStickerStore(STICKER_FILE, stickerEntries); } catch (error) { log('保存表情库失败:', error?.message ?? error); }
  }

  function commitStickerEntries(nextEntries) {
    if (!stickerStoreWritable) {
      const err = new Error('表情库处于只读降级状态（启动时加载失败，未覆盖原文件），本次修改不会落盘');
      err.statusCode = 503;
      throw err;
    }
    saveStickerStore(STICKER_FILE, nextEntries);
    stickerEntries = nextEntries;
  }

  // 从 OneBot 网关 OneBot 拉取 QQ 账号收藏表情（fetch_custom_face_detail），并合并进本地库。
  // ── 读接口的 HTTP 兜底：WS 挂了不等于网关挂了 ──────────────────────────────
  //
  // 为什么要有：`fetch_custom_face_detail` 原来只走 OneBot 网关 的 WS action，于是
  // 「WS 正在重连」这段时间里表情库同步必然失败。日志实测 33 次同步里 16 次失败（≈48%），
  // 全是 `OneBot 网关 WebSocket closed before opening`；表现就是操作者说的
  // 「有时读群友的表情包会失败」——库里没有新收藏 ⇒ qq_get_sticker_image 直接报「找不到表情」。
  //
  // 而**同一个网关的 HTTP 口一直是可用的**（onebotSend 发消息、fetch_ptt_text 转写都直接用它）。
  // 读接口没有理由单点依赖 WS。这里只在 WS 失败时兜底，不改变正常路径的延迟。
  async function syncStickerLibrary(force = false) {
    if (cfg.socialV2?.sticker?.enabled === false) return null;
    const rawTtl = Number(cfg.socialV2?.sticker?.syncTtlMs);
    const ttl = Number.isFinite(rawTtl) ? Math.max(0, rawTtl) : 60000;
    const now = Date.now();
    if (!force && stickerSyncedAt && now - stickerSyncedAt < ttl) {
      return { entries: stickerEntries, syncedAt: stickerSyncedAt, fromCache: true };
    }
    stickerEntries = mergeLocalStickersIntoLibrary(stickerEntries);
    if (!bot?.isConnected && !cfg.onebot?.httpUrl) {
      stickerSyncedAt = now;
      return { entries: stickerEntries, syncedAt: stickerSyncedAt, fromCache: true, via: 'local-only' };
    }
    try {
      const count = Math.min(500, Math.max(1, Number(cfg.socialV2?.sticker?.maxListCount) || 100));
      let fetchedRaw = null;
      let via = 'onebot';
      try {
        const detailData = await bot.call('fetch_custom_face_detail', { count }, { timeoutMs: 10000 });
        if (Array.isArray(detailData)) fetchedRaw = detailData;
      } catch {
        try {
          const listData = await bot.call('fetch_custom_face', { count }, { timeoutMs: 10000 });
          if (Array.isArray(listData)) {
            fetchedRaw = listData.map((item, idx) => {
              if (typeof item === 'string') {
                const hash = crypto.createHash('sha1').update(item).digest('hex').slice(0, 12);
                return { id: `qqface-${hash}`, url: item };
              }
              return item || { id: `qqface-${idx}` };
            });
            via = 'fetch_custom_face';
          }
        } catch {}
      }
      if (Array.isArray(fetchedRaw)) {
        stickerEntries = mergeLocalStickersIntoLibrary(
          mergeStickerLibrary(stickerEntries, fetchedRaw, { complete: fetchedRaw.length < count })
        );
        saveStickerStoreSafe();
        log(`[sticker] 已同步 QQ 收藏表情 ${fetchedRaw.length} 个（总表情库 ${stickerEntries.length} 条，via ${via}）`);
      }
      stickerSyncedAt = Date.now();
      return { entries: stickerEntries, syncedAt: stickerSyncedAt, fromCache: false, via };
    } catch (error) {
      stickerEntries = mergeLocalStickersIntoLibrary(stickerEntries);
      return { entries: stickerEntries, syncedAt: Date.now(), fromCache: true };
    }
  }

  function getVisibleStickerEntries(entries = stickerEntries, currentKey = '') {
    return filterStickerEntries(entries, {
      includeBuiltin: cfg.socialV2?.sticker?.includeBuiltinStickers !== false,
      includeDisabled: false,
      disabledPacks: cfg.socialV2?.sticker?.disabledPacks ?? [],
      currentKey,
    });
  }

  // 返回给 AI 的表情列表（带本地认知）。
  async function listStickersForV2(query = '', count = 48, force = false, currentKey = '') {
    const synced = await syncStickerLibrary(force);
    const entries = getVisibleStickerEntries(synced?.entries ?? stickerEntries, currentKey);
    return formatStickerList(entries, query, count, currentKey);
  }

  // 取单个表情的图片字节（多模态用）。
  async function getStickerImageData(stickerId, currentKey = '') {
    const synced = await syncStickerLibrary(false);
    const entry = findSticker(getVisibleStickerEntries(synced?.entries ?? stickerEntries, currentKey), stickerId);
    if (!entry) {
      // 本地没有时，尝试强制刷新一次再找（收藏可能在会话过程中新增）
      const forced = await syncStickerLibrary(true);
      const entry2 = findSticker(getVisibleStickerEntries(forced?.entries ?? stickerEntries, currentKey), stickerId);
      if (!entry2) throw new Error(`找不到表情 ${stickerId}，请先用 qq_list_stickers 获取有效 id`);
      return entry2;
    }
    return entry;
  }

  // ── 语音发送（把准备好的音频当 QQ 语音条发出） ──────────────────────────────
  //
  // 链路：本地音频文件 → OneBot 网关 的 record 段 → 网关自带 SILK 编码 → QQ 语音条。
  // 网关侧事实（v1.14.9 源码确认）：record 段的 file 接受本地路径 / file:// / http(s):// / base64://，
  // 非 SILK 的音频由网关的 native ffmpeg addon 自动转成 NT SILK，所以这里不做预转码。
  //
  // 两条通道，闸门不同（与 /api/send/* 的既有分层一致）：
  //   - agent=true ：QQ 群里的 AI 调用。必须带有效 agent token，且只能发它自己那个会话。
  //   - agent=false：操作者（CLI / 控制台，凭 consoleToken）。跳过会话/模式闸门，
  //                  但仍强制白名单 + 语音限流 + 敏感词审计。
  // 语音发送时间戳（scopeKey → number[]）：与文本发送分开计数，语音额度独立。
  const voiceSendTimes = new Map();

  /**
   * 出站语音的内容审计：与文本一致，凡是「疑似敏感信息 / 含会话令牌」的**文件名**
   * 都不允许外发（语音的音频内容本身无法审计，但文件名同样会泄露路径与项目信息）。
   */
  function assertOutboundAuditOk(key, subject) {
    const text = String(subject ?? '');
    const hasKnownToken = hasKnownTokenFragment(text);
    if (shouldAuditKey(key) && (SENSITIVE_RE.test(text) || hasKnownToken)) {
      log(`⚠️ 语音发送被安全策略拦截 (${key})：${hasKnownToken ? '文件名含会话令牌' : '文件名疑似含敏感信息'}`);
      appendActivity(`${key} [voice] 发送被拦截（文件名疑似敏感信息${hasKnownToken ? '/会话令牌' : ''}）`);
      throw new Error('音频文件名疑似包含敏感信息（路径/凭据/会话令牌），已阻止发送；请重命名后再发');
    }
  }

  function voiceCfg() {
    const v = cfg.socialV2?.voice ?? {};
    return {
      enabled: v.enabled !== false,
      dir: path.resolve(ROOT, String(v.dir ?? 'audio')),
      maxSeconds: Number(v.maxSeconds) > 0 ? Number(v.maxSeconds) : 300,
      maxBytes: Number(v.maxBytes) > 0 ? Number(v.maxBytes) : 20 * 1024 * 1024,
      maxPerMinute: Number(v.maxPerMinute) >= 0 ? Number(v.maxPerMinute) : 2,
      maxPerHour: Number(v.maxPerHour) >= 0 ? Number(v.maxPerHour) : 10,
      allowAbsolutePath: v.allowAbsolutePath === true,
      defaultVolume: Number(v.defaultVolume) > 0 ? Number(v.defaultVolume) : 1,
      loudness: v.loudness || 'normal',
      ffmpegPath: process.env.FFMPEG_PATH || v.ffmpegPath || null,
      autoReadback: v.autoReadback !== false
    };
  }

  function voiceLibrary() {
    const dir = voiceCfg().dir;
    const files = listAudioFiles(dir);
    return files.map((f) => {
      let stat = null;
      try { stat = fs.statSync(f); } catch {}
      return { name: path.relative(dir, f).split(path.sep).join('/'), bytes: stat?.size ?? 0, mtimeMs: stat?.mtimeMs ?? 0 };
    });
  }

  /**
   * 把「AI 给的语音引用」解析成可发送的本地绝对路径。
   *
   * 安全边界：**AI 只能从语音库目录里取文件**（防 prompt injection 拿任意本地文件当语音外发）。
   *
   * 历史坑（已修）：这里曾经在 `socialV2.voice.allowAbsolutePath: true` 时直接把 AI 给的
   * 绝对路径交给 resolveAudioSource 解析，于是「AI 传 C:\Users\x\Music\任意.mp3」
   * 就能把本机任意音频（< 20 MB）发到群里 —— 而 inspectAudio 对「没有音频流」或
   * ffprobe 不可用的情况是放行的，等于把开关变成了任意文件外发通道。
   * 现在即使开了这个开关，也要求绝对路径**必须落在语音库目录之内**；
   * 真要从库外发文件请走操作者通道（resolveVoicePathForOperator / CLI）。
   */
  function voicePathInsideLibrary(vc, absPath) {
    const rel = path.relative(vc.dir, absPath);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return null;
    return safeJoinLibrary(vc.dir, rel);
  }

  function resolveVoicePathForV2(input) {
    const vc = voiceCfg();
    const raw = String(input ?? '').trim();
    if (!raw) throw new Error('缺少音频：给语音库里的文件名（可用 qq_list_voices 查看）');
    if (/^(base64:\/\/|data:|https?:\/\/)/i.test(raw)) {
      throw new Error('语音只接受语音库里的本地文件；不接受 base64://、data: 或 http(s):// 来源');
    }
    const isAbs = path.isAbsolute(raw) || /^file:\/\//i.test(raw) || raw.startsWith('~');

    let resolved = null;
    if (isAbs) {
      const r = resolveAudioSource(raw, {});
      const confined = r.path ? voicePathInsideLibrary(vc, r.path) : null;
      if (confined) {
        resolved = { path: confined, via: `${r.via}+library-confined` };
      } else {
        // 只报目录名，不报绝对路径：这条消息会经 MCP 工具错误回给模型，
        // 而模型面对的是不可信的群聊内容（prompt injection 可能诱导它复述本机路径）。
        throw new Error(`语音只能从语音库取文件（语音库目录：${path.basename(vc.dir)}）；即使是绝对路径也必须位于语音库之内（socialV2.voice.allowAbsolutePath 已不再放宽 AI 通道）。请把音频放进语音库，或用操作者通道（CLI / 控制台）发送库外文件。`);
      }
    } else {
      // ⚠️ 安全关键：相对路径**只能**在语音库内解析。
      //
      // 不能直接丢给 resolveAudioSource —— 它会**先用 process.cwd() 解析相对路径**
      // （voice-core.js 的 cwd 分支），于是 AI 传 `..\..\某个\本机文件.mp3` 就能读库外文件，
      // 把 allowAbsolutePath=false 这个闸门整个绕过去（实测可复现）。
      // 相对路径一律先过 safeJoinLibrary（含 realpath 复核，挡 symlink 逃逸）。
      const joined = safeJoinLibrary(vc.dir, raw);
      if (joined && fs.existsSync(joined) && fs.statSync(joined).isFile()) {
        resolved = { path: joined, via: 'voice-dir-safe' };
      } else {
        // 允许省略扩展名：逐个补常见扩展名再在库内试一次（仍然不越出语音库）
        if (!path.extname(raw)) {
          for (const ext of AUDIO_EXTS) {
            const cand = safeJoinLibrary(vc.dir, `${raw}${ext}`);
            if (cand && fs.existsSync(cand) && fs.statSync(cand).isFile()) {
              resolved = { path: cand, via: 'voice-dir-safe+ext' };
              break;
            }
          }
        }
        if (!resolved) {
          // 库内没找到：检查是不是"想读库外文件"（这条错误要说清楚，避免误以为是名字写错）
          const looksLikeEscape = /(^|[\\/])\.\.([\\/]|$)/.test(raw) || path.isAbsolute(raw);
          if (looksLikeEscape) {
            throw new Error('语音只能从语音库取文件：路径里出现了「..」或绝对路径，已拒绝（防止读到库外的本机文件）');
          }
        }
      }
    }

    if (resolved) return { path: resolved.path, via: resolved.via, resolvedFrom: raw };

    // 模糊提示：只列库内文件（绝不回显库外路径）
    const library = voiceLibrary();
    const hint = library.length
      ? `语音库里现有：${library.slice(0, 12).map((x) => x.name).join('、')}${library.length > 12 ? ` 等 ${library.length} 个` : ''}`
      : `语音库（${path.basename(vc.dir)}）目前是空的，先把音频文件放进去`;
    // 按 basename 去扩展名做近似匹配（只用于提示）
    const want = path.basename(raw).toLowerCase();
    const wantNoExt = want.replace(/\.[^.]+$/, '');
    const fuzzyHits = library
      .filter((x) => {
        const base = path.basename(x.name).toLowerCase();
        return base === want || base.replace(/\.[^.]+$/, '') === wantNoExt;
      })
      .map((x) => x.name);
    const fuzzy = fuzzyHits.length ? `；近似匹配：${fuzzyHits.join('、')}` : '';
    throw new Error(`语音库里找不到「${raw}」${fuzzy}。${hint}`);
  }

  /**
   * 操作者通道（CLI）的路径解析：允许绝对路径（操作者本来就能读本机文件），
   * 相对路径先按「语音库」解析，再按当前工作目录解析 —— 这样两种直觉写法都成立。
   * base64/http 来源仍然禁止：语音应来自本地文件，别让 CLI 变成任意 URL 的外发口子。
   */
  function resolveVoicePathForOperator(input) {
    const vc = voiceCfg();
    const raw = String(input ?? '').trim();
    if (!raw) throw new Error('缺少音频路径');
    if (/^(base64:\/\/|data:|https?:\/\/)/i.test(raw)) {
      throw new Error('语音只接受本地文件；不接受 base64://、data: 或 http(s):// 来源');
    }
    const r = resolveAudioSource(raw, { voiceDir: vc.dir });
    if (r.path) return { path: r.path, via: r.via, resolvedFrom: raw };
    const fuzzy = r.candidates?.length ? `；语音库近似匹配：${r.candidates.map((c) => path.basename(c.path)).join('、')}` : '';
    throw new Error(`找不到音频「${raw}」${fuzzy}`);
  }

  /**
   * 语音发送限流：与文本发送分开计数，避免语音吃掉聊天额度（也避免聊天把语音额度耗光）。
   *
   * 只**检查**不占额度：额度在真正发出去之后才由 voiceBudgetCommit 记账 ——
   * 这样参数错、被审计拦截、网关失败都不会白白吃掉配额（否则连失败几次就被假 429 卡住）。
   */
  class VoiceRateLimitError extends Error {
    constructor(message) {
      super(message);
      this.statusCode = 429;
    }
  }

  function voiceBudgetCheck(scopeKey, cfgV) {
    const now = Date.now();
    const bucket = voiceSendTimes.get(scopeKey) ?? [];
    const inMinute = bucket.filter((t) => now - t < 60000);
    const inHour = bucket.filter((t) => now - t < 3600000);
    if (cfgV.maxPerMinute > 0 && inMinute.length + 1 > cfgV.maxPerMinute) {
      throw new VoiceRateLimitError(`语音发送频率超限（每分钟最多 ${cfgV.maxPerMinute} 条），请稍后再试`);
    }
    if (cfgV.maxPerHour > 0 && inHour.length + 1 > cfgV.maxPerHour) {
      throw new VoiceRateLimitError(`语音发送频率超限（每小时最多 ${cfgV.maxPerHour} 条），请稍后再试`);
    }
  }

  /** 语音真正发出后记账（顺带裁掉超过 1 小时的旧时间戳，避免数组无界增长）。 */
  function voiceBudgetCommit(scopeKey, at = Date.now()) {
    const bucket = (voiceSendTimes.get(scopeKey) ?? []).filter((t) => at - t < 3600000);
    bucket.push(at);
    voiceSendTimes.set(scopeKey, bucket);
  }

  /**
   * 底层发送：把音频作为 record 段交给 OneBot 网关。
   * guard=true（agent 通道）时，发送前必须通过 captureSendGuard —— 会话/模式/白名单任一变
   * 就放弃发送；guard=false（操作者通道）时不套会话闸门（操作者可能不在任何会话里）。
   *
   * audio 可传音量设置 { volume, normalize, loudness }：OneBot 网关 的 record 段没有增益字段，
   * 所以音量必须在本地用 ffmpeg 调好再发（临时文件发完即删）。
   */
  async function sendVoiceV2(key, filePath, { guard = false, audit = true, audio = null } = {}) {
    const assertSendAllowed = guard ? captureSendGuard(key, { ai: true }) : null;
    const vc = voiceCfg();
    // 注意：这里**不检查** vc.enabled —— 那是「AI 能不能发语音」的开关，判定放在
    // AI 路由（/api/socialV2/send-voice）与 sendVoiceForV2 里。底层只管发，
    // 否则"默认不启用"会连操作者通道（CLI / 控制台面板 / 图形界面）一起封死。
    if (audit) assertOutboundAuditOk(key, `[语音:${path.basename(filePath)}]`);
    let info;
    try {
      info = await inspectAudio(filePath, { maxBytes: vc.maxBytes, maxSeconds: vc.maxSeconds });
    } catch (error) {
      throw new Error(`音频检查失败：${error?.message ?? error}`);
    }
    if (!info.ok) throw new Error(`音频不可发送：${info.error}`);

    // 音量处理（默认原样 → 不产生临时文件）
    let processed;
    try {
      processed = await processAudioVolume(filePath, {
        volume: audio?.volume ?? vc.defaultVolume,
        normalize: audio?.normalize === true,
        loudness: audio?.loudness ?? vc.loudness,
        ffmpegPath: vc.ffmpegPath
      });
    } catch (error) {
      throw new Error(`音量处理失败：${error?.message ?? error}`);
    }
    const sendPath = processed.path;

    const partsVoice = parsePlatformKey(key);
    if (!partsVoice) throw new Error(`无效会话 key: ${key}`);
    const { kind, id } = partsVoice;
    const recordSegment = { type: 'record', data: { file: sendPath } };
    let resolveSend;
    let rejectSend;
    const sendPromise = new Promise((resolve, reject) => { resolveSend = resolve; rejectSend = reject; });
    // 必须是**局部**声明：模块级 `sendChain` 已由 #83 换成按会话 Map，漏写 let 会在
    // ESM 严格模式下直接 ReferenceError（测试 VM 之前是非严格模式，隐式全局把这个问题盖住了）。
    let sendChain = sendChainFor(key).then(async () => {
      try {
        if (assertSendAllowed) assertSendAllowed();
        // 语音条比图片大、要过一次 SILK 转码，给 60s 预算（与文本/图片共用**同一会话**的
        // 发送链，所以这条语音发完之前，本会话后面的文本会自然排队，不会插队到语音前面）。
        const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
        const params = kind === 'private'
          ? { user_id: Number(id), message: [recordSegment] }
          : { group_id: Number(id), message: [recordSegment] };
        const data = await getBotForKey(key).call(action, params, { timeoutMs: 60000 });
        resolveSend(data);
      } catch (error) {
        rejectSend(error);
      }
    });
    // 立刻登记链尾（而不是等发送完成）：否则这条语音在飞的时候，同会话的文本会以为没有在跑的链、
    // 插到语音前面去 —— 「先文字后语音/表情」的顺序就是这样丢的。
    rememberSendChain(key, sendChain);
    try {
      const data = await sendPromise;
      return {
        messageId: data?.message_id ?? null,
        bytes: info.size,
        duration: info.duration ?? null,
        codec: info.codec ?? '',
        warnings: info.warnings ?? [],
        detail: describeAudio(info),
        // 音量处理信息：mode='original' 表示没动过（没产生临时文件）
        audioProcessing: processed.detail,
        volume: processed.volume,
        loudness: processed.loudness,
        audioMode: processed.mode
      };
    } finally {
      // 音量处理产物是一次性的：发完（或失败）就删，别把 temp 撑大
      cleanupTemp(sendPath, processed.converted);
    }
  }

  /** 把「我发了条语音」写进二代会话的 recentMessages，让 AI 自己知道刚发过什么。 */
  function recordVoiceSentV2(key, sent, label) {
    const st = getSocialV2State(key);
    const display = label || `[语音 ${sent.detail}]`;
    const entry = {
      messageId: sent.messageId ? String(sent.messageId) : null,
      sender: '我',
      text: truncateText(display, 200),
      plain: truncateText(display, 200),
      quoteTargetIsSelf: false,
      isOwner: false,
      ownerLabel: '',
      isSelf: true,
      at: Date.now()
    };
    st.recentMessages.push(entry);
    if (st.recentMessages.length > 200) st.recentMessages = st.recentMessages.slice(-200);
    st.lastAiReplyAt = entry.at;
    st.lastActionAt = entry.at;
    st.wakeConfig.noActionCount = 0;
    if (isGroupSessionKey(key)) {
      recordSmartChimeReply(st, { count: 1, now: entry.at });
    }
    if (isOwnerQqSessionKey(key)) {
      onOwnerPrivateSentV2(key, st, [display]);
    }
    saveSocialV2State();
    if (cfg.socialV2?.memoryV2?.enabled !== false) {
      sqliteMemory.recordEvent({
        scope: key,
        groupId: isGroupSessionKey(key) ? (parsePlatformKey(key)?.id || '') : '',
        userId: '',
        nickname: '我',
        text: entry.text,
        isSelf: true,
        isDirectToBot: false,
        ts: entry.at,
      });
    }
  }

  /**
   * 发完语音后的**落地验证**：把这条消息从网关读回来，确认它真的带着 record 段。
   *
   * 为什么不用 fetch_ptt_text 做这件事：那个动作依赖 QQ 侧的语音转写结果，
   * 而**自己发出去的**语音根本不会产生转写（实测 retcode=100「消息中不包含语音」）。
   * 想让 AI 确认「语音真的发出去了」，唯一可靠的证据是 get_msg 回读到的 record 段。
   * 返回 { confirmed, file, duration } 或 null（读不回来不影响"已发送"这个事实）。
   */
  async function verifyVoiceMessageSent(messageId, key = '') {
    if (!messageId) return null;
    try {
      const targetBot = key ? getBotForKey(key) : bot;
      const msgData = await targetBot.call('get_msg', { message_id: Number(messageId) }, { timeoutMs: 30000 });
      const segments = Array.isArray(msgData?.message) ? msgData.message : [];
      const record = segments.find((s) => s?.type === 'record');
      if (!record) return null;
      // 注意：只回报「确认成功 + 时长」，**不回传 file/url**。
      // 私聊消息里 get_msg 会把源文件路径塞进 url（如 D:\...\audio\xxx.mp3），
      // 回给 AI 就等于把本机路径写进模型上下文（也会被敏感信息审计拦）。
      return {
        confirmed: true,
        duration: record.data?.duration != null ? Number(record.data.duration) : null
      };
    } catch (error) {
      log(`[voice] 发送后回读校验失败（不影响已发送）：${error?.message ?? error}`);
      return null;
    }
  }

  /**
   * AI 通道入口：解析引用 → 限流 → 发送 → 记账 → 回读校验。
   * 返回 { messageId, detail, verified, readback }。
   */
  async function sendVoiceForV2(key, voiceRef, { label = '', verify = null, readback = false, audio = null } = {}) {
    const vc = voiceCfg();
    if (!vc.enabled) throw new Error('语音功能已关闭（socialV2.voice.enabled=false）');
    const resolved = resolveVoicePathForV2(voiceRef);
    // 音量参数校验前置（AI 传错时给出可读错误，而不是让 ffmpeg 报奇怪的错）
    if (audio) resolveAudioProcessing({ volume: audio.volume ?? vc.defaultVolume, normalize: audio.normalize === true, loudness: audio.loudness ?? vc.loudness });
    voiceBudgetCheck(key, vc);
    const sent = await sendVoiceV2(key, resolved.path, { guard: true, audit: true, audio });
    voiceBudgetCommit(key);
    recordVoiceSentV2(key, sent, label);
    log(`[voice] ${key} 已发送语音 ${path.basename(resolved.path)} (${sent.detail}, messageId=${sent.messageId ?? '?'})`);
    appendActivity(`${key} [voice] 发送语音 ${path.basename(resolved.path)} (${sent.detail})`);
    let readbackText = null;
    const wantReadback = readback === true;
    if (wantReadback && sent.messageId) {
      try {
        const pttData = await getBotForKey(key).call('fetch_ptt_text', { message_id: String(sent.messageId) }, { timeoutMs: 30000 });
        readbackText = pttData?.text ?? '';
      } catch (error) {
        log(`[voice] 语音转写回读失败（不影响已发送）：${error?.message ?? error}`);
      }
    }
    // 默认做「回读到 record 段」的落地校验；转写按需（自己发的语音通常没有转写）。
    const wantVerify = verify === true || (verify !== false && vc.autoReadback);
    const verification = wantVerify ? await verifyVoiceMessageSent(sent.messageId, key) : null;
    return { ...sent, key, file: resolved.path, via: resolved.via, verification, readback: readbackText };
  }

  const recentSpeakDedup = new Map(); // key -> { normText, at, result }
  const SPEAK_DEDUP_WINDOW_MS = 30_000;

  /**
   * AI 文本转语音条入口：清洗口语文本 → 调用配置 TTS 引擎合成 → 走 sendVoiceV2 发 QQ 语音条。
   * 支持传 throughSeq 一步发语音并按标准流程标已读收尾；带 30 秒同文案去重；若合成/发送失败且开启 fallbackToText，自动降级发文字。
   */
  async function speakVoiceV2(key, text, { throughSeq = null, instructions = '' } = {}) {
    const ttsCfg = normalizeTtsConfig(cfg.socialV2?.voice?.tts ?? {});
    if (!ttsCfg.enabled) {
      throw new Error('AI 语音合成（TTS）尚未启用，请先在控制台打开「AI 语音条合成」开关');
    }
    const vc = voiceCfg();
    const origVoiceText = String(text ?? '').trim();
    if (/\[sleep\]/i.test(origVoiceText)) {
      onOwnerRawSleepTagV2(key);
    }
    const rawText = stripHiddenProactiveTags(origVoiceText);
    if (!rawText) throw new Error('语音内容不能为空（请勿仅传入 [SKIP]/[SLEEP] 隐藏标记）');
    const safeText = redactKnownTokensOnly(rawText);
    if (shouldAuditKey(key) && (SENSITIVE_RE.test(safeText) || hasKnownTokenFragment(safeText))) {
      throw new Error('语音内容疑似包含敏感信息，已拒绝合成发送');
    }
    const rawInst = typeof instructions === 'string' ? instructions.trim().slice(0, 300) : '';
    const safeInst = rawInst ? redactKnownTokensOnly(rawInst) : '';
    if (safeInst && shouldAuditKey(key) && (SENSITIVE_RE.test(safeInst) || hasKnownTokenFragment(safeInst))) {
      throw new Error('语音表演指令疑似包含敏感信息，已拒绝合成发送');
    }

    const normText = safeText.replace(/\s+/g, ' ').trim();
    const dedupSig = safeInst ? `${normText}\n__inst__:${safeInst}` : normText;
    const nowMs = Date.now();
    const prevSpeak = recentSpeakDedup.get(key);
    if (prevSpeak && (nowMs - prevSpeak.at) <= SPEAK_DEDUP_WINDOW_MS && prevSpeak.normText === dedupSig) {
      log(`[tts] ${key} 30 秒内重复请求相同语音（已拦截防重发）: ${normText.slice(0, 40)}`);
      return {
        ...prevSpeak.result,
        ok: true,
        key,
        deduplicated: true,
      };
    }

    const advanceSeqIfNeeded = () => {
      const seqNum = Number(throughSeq);
      if (!(Number.isSafeInteger(seqNum) && seqNum > 0)) {
        return { markedRead: false, markedCount: 0 };
      }
      try {
        const st = getSocialV2State(key);
        const canAutoFinish = !(isSleepingConfigV2(st.wakeConfig) && preSleepWaitBlockedV2(st, key));
        const markedCount = acknowledgeMessagesV2(st, seqNum);
        if (!canAutoFinish) {
          saveSocialV2State();
          return { markedRead: false, markedCount };
        }
        if (!st.wakeConfig.infinite && !st.wakeConfig.sleepUntil) st.wakeConfig.infinite = true;
        ensureWakeableV2(st, { key });
        st.wakeConfig.confirmedAt = Date.now();
        st.wakeConfig.confirmedBy = 'speak_through_seq';
        cancelReplyCheckV2(key);
        markReadCalledKeys.add(key);
        saveSocialV2State();
        return { markedRead: true, markedCount };
      } catch {
        return { markedRead: false, markedCount: 0 };
      }
    };

    try {
      voiceBudgetCheck(key, vc);
      const cacheDir = path.join(STATE_DIR, 'voice-cache');
      const effectiveTtsCfg = safeInst ? { ...ttsCfg, breezeInstructions: safeInst } : ttsCfg;
      const synth = await synthesizeSpeech({
        text: safeText,
        config: effectiveTtsCfg,
        cacheDir,
        log,
      });
      const sent = await sendVoiceV2(key, synth.filePath, { guard: true, audit: false });
      voiceBudgetCommit(key);
      rememberSelfSentMessageId(key, sent.messageId);
      if (state.sessions?.[key]) {
        sendToolSucceededSessions.add(state.sessions[key]);
      }
      recordVoiceSentV2(key, sent, `[语音] ${synth.cleanText}`);
      const readRes = advanceSeqIfNeeded();
      log(`[tts] ${key} 已发送 ${synth.engineUsed} 语音条 (${sent.detail}, messageId=${sent.messageId ?? '?'})`);
      appendActivity(`${key} [tts:${synth.engineUsed}] ${synth.cleanText.slice(0, 60)}`);
      const result = {
        ok: true,
        key,
        messageId: sent.messageId ?? null,
        engineUsed: synth.engineUsed,
        cleanText: synth.cleanText,
        detail: sent.detail,
        duration: sent.duration,
        fallbackText: false,
        markedRead: readRes.markedRead,
        markedCount: readRes.markedCount,
      };
      recentSpeakDedup.set(key, { normText: dedupSig, at: Date.now(), result });
      if (recentSpeakDedup.size > 100) {
        const oldest = recentSpeakDedup.keys().next().value;
        if (oldest) recentSpeakDedup.delete(oldest);
      }
      return result;
    } catch (err) {
      const reason = err?.message ?? String(err);
      if (!ttsCfg.fallbackToText) throw err;
      log(`[tts] ${key} 语音合成/发送失败（${reason}），按兜底策略降级改发文字`);
      const fallbackMsg = cleanTextForTtsFallback(safeText);
      if (!fallbackMsg) throw err;
      await sendMessagesV2(key, [fallbackMsg], []);
      recordSentMessagesV2(key, [fallbackMsg]);
      const readRes = advanceSeqIfNeeded();
      return {
        ok: true,
        key,
        fallbackText: true,
        fallbackReason: reason,
        text: fallbackMsg,
        markedRead: readRes.markedRead,
        markedCount: readRes.markedCount,
      };
    }
  }

  function cleanTextForTtsFallback(raw) {
    return String(raw ?? '').replace(/[（(][^）()\r\n]{1,30}[）)]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220);
  }

  // 发送一个收藏表情（按 emoji_id/url/md5 解析，发图片段）。
  const selfSentMessageIds = new Map(); // key -> string[] (保留最近 200 条自发 message_id)
  function rememberSelfSentMessageId(key, messageId) {
    const idStr = messageId != null ? String(messageId).trim() : '';
    if (!key || !idStr) return;
    let list = selfSentMessageIds.get(key);
    if (!list) {
      list = [];
      selfSentMessageIds.set(key, list);
    }
    if (!list.includes(idStr)) {
      list.push(idStr);
      if (list.length > 200) list.splice(0, list.length - 200);
    }
  }
  function isSelfSentMessageId(key, messageId) {
    const idStr = messageId != null ? String(messageId).trim() : '';
    if (!key || !idStr) return false;
    const list = selfSentMessageIds.get(key);
    return Array.isArray(list) && list.includes(idStr);
  }

  async function sendStickerV2(key, stickerRef, options = {}) {
    const assertSendAllowed = captureSendGuard(key, { ai: true, explicitAllow: true });
    // 发送前强制同步一次，并严格经 getVisibleStickerEntries 过滤禁用/禁用组/已关内置/跨群私有收藏表情。
    const synced = await syncStickerLibrary(true);
    const entry = findSticker(getVisibleStickerEntries(synced?.entries ?? stickerEntries, key), stickerRef);
    if (!entry) throw new Error(`找不到表情 ${stickerRef}，请先用 qq_list_stickers 获取有效 id`);
    const url = entry.url;
    if (!url) throw new Error(`表情 ${entry.id} 没有可发送的图片地址`);
    const partsSticker = parsePlatformKey(key);
    if (!partsSticker) throw new Error(`无效会话 key: ${key}`);
    const { kind, id } = partsSticker;
    if (kind === 'group') {
      const perm = botPermissions.evaluate({ action: 'sendSticker', actorRole: 'autonomous', groupId: id, sessionKey: key, commit: true });
      if (!perm.allowed) throw new Error(perm.reason || '权限矩阵禁止发送表情');
    }
    const segments = [];
    const replyToMessageId = options.replyToMessageId;
    const atUserId = options.atUserId;
    // 仿真常识：一条消息只能是一张表情，不能在同一气泡里附带文字说明。
    // 想说的话请用 qq_send_message / qq_reply 作为单独气泡发送。
    if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '') {
      const rid = String(replyToMessageId).trim();
      if (!/^-?[1-9]\d*$/.test(rid)) throw new Error('replyToMessageId 必须是非零整数（消息 id 可能为负数）');
      segments.push({ type: 'reply', data: { id: rid } });
    }
    if (atUserId !== undefined && atUserId !== null && String(atUserId).trim() !== '') {
      const at = String(atUserId).trim();
      if (!/^\d+$/.test(at)) throw new Error('atUserId 必须是正整数 QQ 号，且不能为 all');
      segments.push({ type: 'at', data: { qq: at } });
    }
    // 本地表情包从受限目录读取并做路径穿越校验；远程 URL 走带 DNS 固定和大小限制的下载。
    let image;
    try {
      image = await readStickerImageBuffer(entry);
    } catch (error) {
      throw new Error(`表情 ${entry.id} 的图片读取失败：${error?.message ?? error}`);
    }
    segments.push({
      type: 'image',
      data: {
        file: 'base64://' + image.buffer.toString('base64'),
        sub_type: 1,
        subType: 1,
        summary: '[动画表情]',
      },
    });
    const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
    const params = kind === 'private' ? { user_id: Number(id), message: segments } : { group_id: Number(id), message: segments };
    const isInlineChain = options?.inlineOnCurrentChain === true
      || activeSendChainStore.getStore() === sendChainKey(key);
    const delayBeforeSendMs = Number.isFinite(Number(options?.customDelayMs))
      ? Math.max(0, Math.round(Number(options.customDelayMs)))
      : (isInlineChain ? 0 : randInt(800, 2000));
    let data;
    if (isInlineChain) {
      if (delayBeforeSendMs > 0) await sleep(delayBeforeSendMs);
      assertSendAllowed();
      data = await getBotForKey(key).call(action, params, { timeoutMs: 20000 });
    } else {
      let sendResolve;
      let sendReject;
      const sendResult = new Promise((resolve, reject) => {
        sendResolve = resolve;
        sendReject = reject;
      });
      let sendChain = sendChainFor(key).then(async () => {
        try {
          if (delayBeforeSendMs > 0) await sleep(delayBeforeSendMs);
          assertSendAllowed();
          const resp = await getBotForKey(key).call(action, params, { timeoutMs: 20000 });
          sendResolve(resp);
        } catch (error) {
          sendReject(error);
        }
      });
      rememberSendChain(key, sendChain);
      data = await sendResult;
    }
    // 更新本地使用统计
    const updated = markStickerUsed(stickerEntries, entry.id, 'sticker');
    stickerEntries = updated.entries;
    saveStickerStoreSafe();
    rememberSelfSentMessageId(key, data?.message_id);
    return { entry: stickerForScope(updated.entry, key), messageId: data?.message_id ?? null };
  }

  async function shareMusicCardV2(key, targetInput, { platform = 'auto', comment = '', throughSeq = null, hasAgentToken = false } = {}) {
    const assertSendAllowed = captureSendGuard(key, { ai: true, explicitAllow: true });
    const parsedKey = parsePlatformKey(key);
    if (!parsedKey) throw new Error(`无效会话 key: ${key}`);
    const { kind, id, platform: chatPlat } = parsedKey;
    const st = getSocialV2State(key);
    const sendCfg = cfg.socialV2?.send ?? {};
    const now = Date.now();
    const neededSlots = comment ? 2 : 1;
    const maxPerMinute = Number(sendCfg.maxSendPerMinute) || 0;
    const maxPerHour = Number(sendCfg.maxSendPerHour) || 0;
    const recentMinute = (st.sendTimes || []).filter((t) => now - t < 60000).length;
    const recentHour = (st.sendTimes || []).filter((t) => now - t < 3600000).length;
    if ((maxPerMinute > 0 && recentMinute + neededSlots > maxPerMinute) || (maxPerHour > 0 && recentHour + neededSlots > maxPerHour)) {
      const rateErr = new Error('发送频率超限，请稍后再试');
      rateErr.statusCode = 429;
      throw rateErr;
    }

    const song = await musicClient.resolveSongForShare(targetInput, { platform });
    for (let i = 0; i < neededSlots; i++) st.sendTimes.push(now);
    if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);

    let deliveryMode = 'card';
    let messageId = null;
    try {
      if (chatPlat === 'qq') {
        const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
        const baseParam = kind === 'private' ? { user_id: Number(id) } : { group_id: Number(id) };
        let cardData = null;
        const runCardAttempt = async (segData) => {
          let resResolve;
          let resReject;
          const p = new Promise((resolve, reject) => { resResolve = resolve; resReject = reject; });
          const chain = sendChainFor(key).then(async () => {
            try {
              await sleep(randInt(450, 1100));
              assertSendAllowed();
              const resp = await getBotForKey(key).call(action, { ...baseParam, message: [{ type: 'music', data: segData }] }, { timeoutMs: 18000 });
              resResolve(resp);
            } catch (err) {
              resReject(err);
            }
          });
          rememberSendChain(key, chain);
          return p;
        };

        if (song.songId && /^\d+$/.test(String(song.songId))) {
          try {
            cardData = await runCardAttempt({
              type: song.platform === 'qq' ? 'qq' : '163',
              id: String(song.songId),
            });
            deliveryMode = `native_${song.platform}_card`;
          } catch (nativeErr) {
            log(`[music] ${key} 原生 ${song.platform} 音乐卡片签名未就绪，尝试自定义音乐卡: ${nativeErr?.message ?? nativeErr}`);
          }
        }
        if (!cardData) {
          try {
            cardData = await runCardAttempt({
              type: 'custom',
              url: song.shareUrl,
              audio: song.audioStreamUrl || song.shareUrl,
              title: song.title,
              content: song.artists,
              ...(song.coverUrl ? { image: song.coverUrl } : {}),
            });
            deliveryMode = 'custom_music_card';
          } catch (customErr) {
            log(`[music] ${key} 自定义音乐卡发送受限，自动降级为链接图文消息: ${customErr?.message ?? customErr}`);
          }
        }
        if (cardData) {
          messageId = cardData?.message_id ?? null;
          rememberSelfSentMessageId(key, messageId);
          const cardRecord = [`[音乐卡片:${song.platformName}] 《${song.title}》 - ${song.artists}`];
          if (messageId != null) cardRecord.messageIds = [messageId];
          recordSentMessagesV2(key, cardRecord);
        }
      }

      if (messageId === null && deliveryMode === 'card' || chatPlat !== 'qq' || (deliveryMode !== 'custom_music_card' && !deliveryMode.startsWith('native_'))) {
        deliveryMode = 'link_fallback';
        const fallbackText = `🎵 《${song.title}》 - ${song.artists}${song.album ? `（${song.album}）` : ''}\n${song.shareUrl}`;
        const sentFallback = await sendMessagesV2(key, [fallbackText], [400]);
        recordSentMessagesV2(key, sentFallback);
        messageId = sentFallback?.messageIds?.[0] ?? null;
      }

      let commentSent = false;
      if (comment) {
        const sentComment = await sendMessagesV2(key, [comment], [650]);
        recordSentMessagesV2(key, sentComment);
        commentSent = sentComment.length > 0;
      }

      const doneTs = Date.now();
      st.lastAiReplyAt = doneTs;
      st.lastActionAt = doneTs;
      st.wakeConfig.noActionCount = 0;
      if (state.sessions?.[key]) {
        sendToolSucceededSessions.add(state.sessions[key]);
      }

      let markedRead = false;
      let markedCount = 0;
      if (throughSeq !== undefined && throughSeq !== null) {
        try {
          const reqSeq = requestedReadThroughSeqV2(st, { throughSeq }, hasAgentToken);
          markedCount = acknowledgeMessagesV2(st, reqSeq);
          const canAutoFinish = !(isSleepingConfigV2(st.wakeConfig) && preSleepWaitBlockedV2(st, key));
          if (canAutoFinish) {
            if (!st.wakeConfig.infinite && !st.wakeConfig.sleepUntil) st.wakeConfig.infinite = true;
            ensureWakeableV2(st, { key });
            st.wakeConfig.confirmedAt = doneTs;
            st.wakeConfig.confirmedBy = 'share_music_through_seq';
            cancelReplyCheckV2(key);
            markReadCalledKeys.add(key);
            markedRead = true;
          }
        } catch (markErr) {
          log(`[music] qq_share_music 已发出，但顺带 throughSeq 校验未通过: ${markErr?.message ?? markErr}`);
        }
      }
      if (!markedRead) scheduleReplyCheckV2(key);
      saveSocialV2State();
      log(`[music] ${key} 已分享音乐 [${song.platformName}] 《${song.title}》 - ${song.artists} (${deliveryMode})`);
      appendActivity(`${key} [点歌:${song.platformName}] 《${song.title}》 - ${song.artists}`);
      return {
        ok: true,
        key,
        deliveryMode,
        messageId,
        song: {
          platform: song.platform,
          platformName: song.platformName,
          id: song.id,
          title: song.title,
          artists: song.artists,
          album: song.album,
          shareUrl: song.shareUrl,
        },
        commentSent,
        markedRead,
        markedCount,
      };
    } catch (error) {
      for (let i = 0; i < neededSlots; i++) {
        const idx = st.sendTimes.indexOf(now);
        if (idx >= 0) st.sendTimes.splice(idx, 1);
      }
      saveSocialV2State();
      throw error;
    }
  }

  // 发送「她自己」的形象图（被要自拍时用）。优先使用 AGY 生图工作室中指定的「猫猫本人主设图」，
  // 未指定时回退本地 assets/cat-avatar.png，不接受任意路径/URL/base64（避免变成任意文件外发口）。
  const selfRefShownSessions = new Set();

  function resolveSelfAvatarPath() {
    const customSelf = refImageStore.getSelfEntry();
    if (customSelf?.filePath && fs.existsSync(customSelf.filePath)) {
      return customSelf.filePath;
    }
    const candidates = [
      path.join(ROOT, 'assets', 'cat-avatar.png'),
      path.join(ROOT, 'assets', 'cat-avatar.jpg'),
      path.join(CODE_ROOT, 'assets', 'cat-avatar.png'),
    ];
    return candidates.find((p) => fs.existsSync(p)) || candidates[candidates.length - 1];
  }

  async function getSelfAvatarThumbForSession(sessionKey, images = [], contextText = '') {
    const studioCfg = refImageStore.getStudioConfig({ maskSecret: false });
    if (studioCfg.autoSelfRefInImages === false) return null;
    const roleName = sessionKey ? resolveSessionRole(sessionKey) : '';
    const roleNames = [roleName, selfDisplayName, cfg.workspaceTitle].filter(Boolean);
    const shouldAttach = shouldAttachSelfRefForMessage({
      images,
      contextText,
      roleNames,
      alreadySentInSession: selfRefShownSessions.has(sessionKey),
    });
    if (!shouldAttach) return null;
    const ffmpegPath = process.env.FFMPEG_PATH || cfg.socialV2?.voice?.ffmpegPath || null;
    const thumb = await refImageStore.getSelfThumbCache({
      fallbackFilePath: resolveSelfAvatarPath(),
      compressFn: (buf, opts) => compressImageForSticker(buf, { ...opts, ffmpegPath }),
    });
    if (!thumb) return null;
    selfRefShownSessions.add(sessionKey);
    return thumb;
  }

  async function sendSelfImageV2(key) {
    const assertSendAllowed = captureSendGuard(key, { ai: true, explicitAllow: true });
    const selfPath = resolveSelfAvatarPath();
    if (!fs.existsSync(selfPath)) throw new Error('未找到猫猫形象图片 assets/cat-avatar.png');
    const stat = fs.statSync(selfPath);
    if (stat.size > 8 * 1024 * 1024) throw new Error('形象图片过大（超过 8MB）');
    const buf = fs.readFileSync(selfPath);
    const partsSelfImg = parsePlatformKey(key);
    if (!partsSelfImg) throw new Error(`无效会话 key: ${key}`);
    const { kind, id } = partsSelfImg;
    const segments = [{ type: 'image', data: { file: 'base64://' + buf.toString('base64') } }];
    const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
    const params = kind === 'private' ? { user_id: Number(id), message: segments } : { group_id: Number(id), message: segments };
    let sendResolve;
    let sendReject;
    const sendResult = new Promise((resolve, reject) => { sendResolve = resolve; sendReject = reject; });
    let sendChain = sendChainFor(key).then(async () => {
      try {
        await sleep(randInt(1200, 2600));
        assertSendAllowed();
        const data = await getBotForKey(key).call(action, params, { timeoutMs: 20000 });
        sendResolve(data);
      } catch (error) {
        sendReject(error);
      }
    });
    rememberSendChain(key, sendChain);
    const data = await sendResult;
    rememberSelfSentMessageId(key, data?.message_id);
    return { messageId: data?.message_id ?? null };
  }

  const genImageSendTimes = new Map();

  // 发送谷歌内置生图生成的本地图片：仅放行 ~/.gemini/antigravity-cli/brain 或 cat-workspace 内的真实图片文件，
  // 严格校验路径边界、扩展名、文件魔数与发送频率，彻底防止任意本地文件外发。
  async function sendGeneratedImageV2(key, imagePath, options = {}) {
    const assertSendAllowed = captureSendGuard(key, { ai: true, explicitAllow: true });
    let rawPath = String(imagePath ?? '').trim();
    if (!rawPath || rawPath.includes('\0')) throw new Error('imagePath 不能为空');
    if (/^file:\/\//i.test(rawPath)) {
      try {
        const u = new URL(rawPath);
        let p = decodeURIComponent(u.pathname || '');
        if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(p)) p = p.slice(1);
        rawPath = p;
      } catch {
        throw new Error('无效的 file:// 图片地址');
      }
    }
    const candidateHomes = [os.homedir()];
    const activeBotHome = String(cfg.agy?.botAgyHome || process.env.BOT_AGY_HOME || '').trim();
    if (activeBotHome) candidateHomes.push(path.resolve(ROOT, activeBotHome));
    const brainRoots = [...new Set(candidateHomes)].flatMap((hDir) =>
      ['antigravity', 'antigravity-cli', 'antigravity-ide'].map((d) =>
        path.resolve(hDir, '.gemini', d, 'brain')
      )
    );
    const catWsRoot = path.resolve(ROOT, 'cat-workspace');
    const isInside = (base, target) => {
      const rel = path.relative(base, target);
      return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
    };
    const isAllowedPath = (target) => (
      (brainRoots.some((root) => isInside(root, target)) && !target.split(/[\\/]+/).includes('.system_generated'))
      || isInside(catWsRoot, target)
    );

    // 解析当前 QQ 会话绑定的真实主对话 conversationId：
    // 客户端 image-generator 子代理汇报的路径常带有子代理自身 UUID，但宿主实际将产物保存在父会话 brain/<ownerConvId>/ 下。
    const normKey = canonicalV2Key(key) || key;
    const ownerSession = isAgyBackend
      ? (api.getLiveStatus?.()?.sessions ?? []).find((s) => (canonicalV2Key(s?.key) || s?.key) === normKey)
      : null;
    const ownerConvId = String(ownerSession?.conversationId || '').trim();
    const baseFileName = path.basename(rawPath);

    let resolved = path.resolve(rawPath);
    if ((!isAllowedPath(resolved) || !fs.existsSync(resolved)) && ownerConvId && /^[A-Za-z0-9_.-]+\.(png|jpe?g|webp|gif)$/i.test(baseFileName)) {
      for (const bRoot of brainRoots) {
        const candidate = path.join(bRoot, ownerConvId, baseFileName);
        if (isAllowedPath(candidate) && fs.existsSync(candidate)) {
          resolved = candidate;
          break;
        }
      }
    }

    if (!/\.(png|jpe?g|webp|gif)$/i.test(resolved)) {
      throw new Error('仅支持发送 png/jpg/jpeg/webp/gif 图片文件');
    }
    if (!isAllowedPath(resolved)) {
      throw new Error('拒绝发送：图片路径不在允许的生图目录内');
    }
    if (!fs.existsSync(resolved)) {
      throw new Error(`生成的图片不存在：${path.basename(resolved)}`);
    }
    const realPath = fs.realpathSync(resolved);
    if (!isAllowedPath(realPath)) {
      throw new Error('拒绝发送：图片真实路径超出允许目录');
    }
    const stat = fs.statSync(realPath);
    if (!stat.isFile()) throw new Error('目标不是普通图片文件');
    if (stat.size > MAX_MEDIA_BYTES) throw new Error(`生成图片过大（超过 ${Math.round(MAX_MEDIA_BYTES / 1024 / 1024)}MB）`);
    const buf = fs.readFileSync(realPath);
    const mimeType = mimeFromBuffer(buf);
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mimeType)) {
      throw new Error('文件内容不是受支持的图片格式');
    }

    const now = Date.now();
    const recent = (genImageSendTimes.get(key) ?? []).filter((t) => now - t < 3600_000);
    const recentMin = recent.filter((t) => now - t < 60_000);
    if (recentMin.length >= 2) throw new Error('生图发送过于频繁（每分钟最多 2 张）');
    if (recent.length >= 10) throw new Error('生图发送已达每小时上限（最多 10 张）');

    const partsGenImg = parsePlatformKey(key);
    if (!partsGenImg) throw new Error(`无效会话 key: ${key}`);
    const { kind, id } = partsGenImg;
    const segments = [];
    const replyToMessageId = options.replyToMessageId;
    const atUserId = options.atUserId;
    if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '') {
      const rid = String(replyToMessageId).trim();
      if (!/^-?[1-9]\d*$/.test(rid)) throw new Error('replyToMessageId 必须是非零整数（消息 id 可能为负数）');
      segments.push({ type: 'reply', data: { id: rid } });
    }
    if (atUserId !== undefined && atUserId !== null && String(atUserId).trim() !== '') {
      const at = String(atUserId).trim();
      if (!/^\d+$/.test(at)) throw new Error('atUserId 必须是正整数 QQ 号，且不能为 all');
      segments.push({ type: 'at', data: { qq: at } });
    }
    segments.push({ type: 'image', data: { file: 'base64://' + buf.toString('base64') } });

    const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
    const params = kind === 'private' ? { user_id: Number(id), message: segments } : { group_id: Number(id), message: segments };
    let sendResolve;
    let sendReject;
    const sendResult = new Promise((resolve, reject) => { sendResolve = resolve; sendReject = reject; });
    let sendChain = sendChainFor(key).then(async () => {
      try {
        await sleep(randInt(800, 1800));
        assertSendAllowed();
        const data = await getBotForKey(key).call(action, params, { timeoutMs: 45000 });
        sendResolve(data);
      } catch (error) {
        sendReject(error);
      }
    });
    rememberSendChain(key, sendChain);
    const data = await sendResult;
    rememberSelfSentMessageId(key, data?.message_id);
    genImageSendTimes.set(key, [...recent, Date.now()]);
    return { messageId: data?.message_id ?? null };
  }

  // 安全抓取公网图片链接并发送到当前 QQ 会话（内置 SSRF 防护、端口白名单、魔数/像素校验与防盗链兜底）。
  async function sendWebImageV2(key, { imageUrl, fallbackUrl = '', replyToMessageId = null, atUserId = null, caption = '' } = {}) {
    const assertSendAllowed = captureSendGuard(key, { ai: true, explicitAllow: true });
    const primaryUrl = String(imageUrl ?? '').trim();
    const altUrl = String(fallbackUrl ?? '').trim();
    if (!/^https?:\/\//i.test(primaryUrl)) {
      throw new Error('imageUrl 必须为 http(s):// 公网图片链接');
    }
    if (altUrl && !/^https?:\/\//i.test(altUrl)) {
      throw new Error('fallbackUrl 必须为 http(s):// 公网图片链接');
    }
    const safeCaption = String(caption ?? '').trim().slice(0, 300);
    if (safeCaption && hasKnownTokenFragment(safeCaption)) {
      throw new Error('配文包含会话令牌，已阻止发送');
    }

    const now = Date.now();
    const recent = (genImageSendTimes.get(key) ?? []).filter((t) => now - t < 3600_000);
    const recentMin = recent.filter((t) => now - t < 60_000);
    if (recentMin.length >= 2) throw new Error('图片发送过于频繁（每分钟最多 2 张）');
    if (recent.length >= 10) throw new Error('图片发送已达每小时上限（最多 10 张）');

    let fetched = null;
    let usedUrl = primaryUrl;
    let usedFallback = false;
    try {
      fetched = await safeFetchBuffer(primaryUrl, MAX_MEDIA_BYTES, { allowPorts: MEDIA_FETCH_ALLOW_PORTS });
    } catch (primaryErr) {
      if (altUrl && altUrl !== primaryUrl) {
        try {
          fetched = await safeFetchBuffer(altUrl, MAX_MEDIA_BYTES, { allowPorts: MEDIA_FETCH_ALLOW_PORTS });
          usedUrl = altUrl;
          usedFallback = true;
        } catch (altErr) {
          throw new Error(`主图与兜底图均抓取失败（主图：${primaryErr?.message ?? primaryErr}；兜底：${altErr?.message ?? altErr}）`);
        }
      } else {
        throw primaryErr;
      }
    }

    const buf = fetched.buffer;
    const dims = getImageDimensions(buf);
    if (dims && dims.width * dims.height > MAX_MEDIA_PIXELS) {
      throw new Error(`图片像素超限（${dims.width}x${dims.height}），已拒绝发送`);
    }
    const mimeType = mimeFromBuffer(buf);
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mimeType)) {
      throw new Error('抓取内容不是受支持的图片格式（PNG/JPEG/GIF/WebP）');
    }

    const partsWebImg = parsePlatformKey(key);
    if (!partsWebImg) throw new Error(`无效会话 key: ${key}`);
    const { kind, id } = partsWebImg;
    const segments = [];
    if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '') {
      const rid = String(replyToMessageId).trim();
      if (!/^-?[1-9]\d*$/.test(rid)) throw new Error('replyToMessageId 必须是非零整数（消息 id 可能为负数）');
      segments.push({ type: 'reply', data: { id: rid } });
    }
    if (atUserId !== undefined && atUserId !== null && String(atUserId).trim() !== '') {
      const at = String(atUserId).trim();
      if (!/^\d+$/.test(at)) throw new Error('atUserId 必须是正整数 QQ 号，且不能为 all');
      segments.push({ type: 'at', data: { qq: at } });
    }
    segments.push({ type: 'image', data: { file: 'base64://' + buf.toString('base64') } });
    if (safeCaption) {
      segments.push({ type: 'text', data: { text: '\n' + escapeCqText(redactKnownTokensOnly(safeCaption)) } });
    }

    const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
    const params = kind === 'private' ? { user_id: Number(id), message: segments } : { group_id: Number(id), message: segments };
    let sendResolve;
    let sendReject;
    const sendResult = new Promise((resolve, reject) => { sendResolve = resolve; sendReject = reject; });
    let sendChain = sendChainFor(key).then(async () => {
      try {
        await sleep(randInt(700, 1500));
        assertSendAllowed();
        const data = await getBotForKey(key).call(action, params, { timeoutMs: 45000 });
        sendResolve(data);
      } catch (error) {
        sendReject(error);
      }
    });
    rememberSendChain(key, sendChain);
    const data = await sendResult;
    rememberSelfSentMessageId(key, data?.message_id);
    genImageSendTimes.set(key, [...recent, Date.now()]);
    return {
      messageId: data?.message_id ?? null,
      usedUrl,
      usedFallback,
      bytes: buf.length,
    };
  }

  // 更新本地 AI 认知（含义/标签/用法）。
  function applyStickerNoteV2(stickerId, note, tags, usage, currentKey = '') {
    if (currentKey && !findSticker(getVisibleStickerEntries(stickerEntries, currentKey), stickerId)) {
      return null;
    }
    const patch = {};
    if (note !== undefined && note !== null) patch.note = String(note);
    if (tags !== undefined && tags !== null) patch.tags = Array.isArray(tags) ? tags.map(String) : String(tags).split(/[,，\s]+/);
    if (usage !== undefined && usage !== null) patch.usage = String(usage);
    // 备注归属到写它的那个会话：备注内容常带群号/人名/话题，不该出现在别的会话的提示词里。
    // 控制台（无会话上下文）写下的备注保持全局。
    if (currentKey) {
      const scope = canonicalV2Key(currentKey);
      // key 不合法时保持原归属；退回 'global' 等于把私有备注广播给所有会话（fail-open）。
      if (scope) patch.noteScope = scope;
    }
    const updated = applyStickerNote(stickerEntries, stickerId, patch);
    if (!updated.entry) return null;
    stickerEntries = updated.entries;
    saveStickerStoreSafe();
    return updated.entry;
  }

  // 修改 QQ 账号里的收藏表情备注（modify_custom_face），并同步本地 desc。
  async function setStickerRemarkV2(stickerId, remark, currentKey = '') {
    const synced = await syncStickerLibrary(false);
    const pool = currentKey
      ? getVisibleStickerEntries(synced?.entries ?? stickerEntries, currentKey)
      : (synced?.entries ?? stickerEntries);
    const entry = findSticker(pool, stickerId);
    if (!entry) throw new Error(`找不到表情 ${stickerId}，请先用 qq_list_stickers 获取有效 id`);
    const cleanRemark = String(remark ?? '').trim().slice(0, 50);
    const response = await bot.request('modify_custom_face', { emoji_id: entry.id, desc: cleanRemark });
    if (!response || response.status !== 'ok' || response.retcode !== 0) {
      throw new Error(`modify_custom_face 失败: ${response?.wording || response?.retcode || 'unknown'}`);
    }
    const updated = applyStickerNote(stickerEntries, entry.id, {});
    // 直接改 desc（保留本地认知）
    const idx = (updated.entries || []).findIndex((e) => e.id === entry.id);
    if (idx >= 0) {
      updated.entries[idx] = { ...updated.entries[idx], desc: cleanRemark, updatedAt: new Date().toISOString() };
    }
    stickerEntries = updated.entries;
    saveStickerStoreSafe();
    return stickerEntries.find((e) => e.id === entry.id) || null;
  }

  // 收藏聊天里的一张表情（add_custom_face），并按 AI 看到的含义写简短备注（modify_custom_face）。
  async function collectStickerV2(key, input, maybeRemark = '') {
    const opts = (input && typeof input === 'object' && !Array.isArray(input))
      ? input
      : { messageId: input, remark: maybeRemark };
    const messageRef = String(opts.messageId ?? opts.seq ?? '').trim();
    const primaryUrl = String(opts.imageUrl ?? '').trim();
    const altUrl = String(opts.fallbackUrl ?? '').trim();
    const imageIndex = Number.isFinite(Number(opts.imageIndex)) ? Math.max(0, Math.round(Number(opts.imageIndex))) : 0;
    const compress = opts.compress === true;
    const customEdge = Number(opts.maxEdge) > 0 ? Math.round(Number(opts.maxEdge)) : 0;
    const rawTags = Array.isArray(opts.tags) ? opts.tags : [];
    const cleanTags = rawTags.map((t) => String(t ?? '').trim().slice(0, 20)).filter(Boolean).slice(0, 12);
    const maxRemarkChars = Math.max(1, Number(cfg.socialV2?.sticker?.collect?.maxRemarkChars) || 20);
    const cleanRemark = String(opts.remark ?? '').trim().slice(0, maxRemarkChars);

    const assertSendAllowed = captureSendGuard(key, { ai: true, explicitAllow: Boolean(primaryUrl) });
    const st = getSocialV2State(key);
    const MAX_COLLECT_FETCH_BYTES = 25 * 1024 * 1024;
    let rawBuf = null;

    if (primaryUrl) {
      if (!/^https?:\/\//i.test(primaryUrl)) {
        throw new Error('imageUrl 必须为 http(s):// 公网图片链接');
      }
      if (altUrl && !/^https?:\/\//i.test(altUrl)) {
        throw new Error('fallbackUrl 必须为 http(s):// 公网图片链接');
      }
      let fetched = null;
      try {
        fetched = await safeFetchBuffer(primaryUrl, MAX_COLLECT_FETCH_BYTES, { allowPorts: MEDIA_FETCH_ALLOW_PORTS });
      } catch (primaryErr) {
        if (altUrl && altUrl !== primaryUrl) {
          try {
            fetched = await safeFetchBuffer(altUrl, MAX_COLLECT_FETCH_BYTES, { allowPorts: MEDIA_FETCH_ALLOW_PORTS });
          } catch (altErr) {
            throw new Error(`主图与兜底图均抓取失败（主图：${primaryErr?.message ?? primaryErr}；兜底：${altErr?.message ?? altErr}）`);
          }
        } else {
          throw primaryErr;
        }
      }
      rawBuf = fetched?.buffer || null;
      const mimeType = rawBuf ? mimeFromBuffer(rawBuf) : '';
      if (!rawBuf || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mimeType)) {
        throw new Error('抓取内容不是受支持的图片格式（PNG/JPEG/GIF/WebP）');
      }
      const dims = getImageDimensions(rawBuf);
      if (dims && dims.width * dims.height > MAX_MEDIA_PIXELS) {
        throw new Error(`图片像素超限（${dims.width}x${dims.height}），已拒绝收藏`);
      }
    } else {
      if (!messageRef) throw new Error('必须提供 messageId 或 imageUrl 之一');
      const found = (st.recentMessages || []).find((m) => m && (String(m.seq) === messageRef || (m.messageId && String(m.messageId) === messageRef)));
      if (!found) throw new Error('找不到这条消息，请确认 messageId/seq 有效且属于当前会话');
      if (found.isSelf) throw new Error('不能收藏自己发的表情，只能收藏群友发的');
      const mediaList = Array.isArray(found.media) ? found.media : [];
      if (!mediaList.length) throw new Error('这条消息没有可收藏的图片/表情');
      if (imageIndex >= mediaList.length) {
        throw new Error(`imageIndex=${imageIndex} 超出范围，这条消息共 ${mediaList.length} 张图片/表情`);
      }
      const media = mediaList[imageIndex];
      if (media?.kind === 'image' || media?.kind === 'sticker') {
        const img = await fetchOneBotImage(media, { maxBytes: MAX_COLLECT_FETCH_BYTES });
        if (img?.buffer) {
          rawBuf = img.buffer;
        } else {
          throw new Error('无法安全获取该图片字节，已拒绝收藏');
        }
      } else if (media?.kind === 'face') {
        const face = await fetchFaceMedia(media);
        if (face?.buffer) rawBuf = face.buffer;
      }
      if (!rawBuf) throw new Error('无法获取该表情的图片源');
    }

    const ffmpegPath = process.env.FFMPEG_PATH || cfg.socialV2?.voice?.ffmpegPath || null;
    const comp = await compressImageForSticker(rawBuf, {
      maxBytes: 900 * 1024,
      maxEdge: customEdge || 512,
      gifMaxEdge: customEdge ? Math.min(customEdge, 480) : 360,
      force: compress,
      ffmpegPath,
    });
    if (!comp.ok || !comp.buffer) {
      throw new Error(comp.error || '图片压缩失败，无法收藏');
    }

    assertSendAllowed();
    let emojiId = '';
    let storedVia = 'qq_official';
    let officialErrMsg = '';
    const canTryOfficial = Boolean(bot?.isConnected || cfg.onebot?.httpUrl);
    if (canTryOfficial) {
      try {
        const file = 'base64://' + comp.buffer.toString('base64');
        const addRes = await bot.request('add_custom_face', { file });
        if (addRes && addRes.status === 'ok' && addRes.retcode === 0 && addRes.data?.emoji_id) {
          emojiId = String(addRes.data.emoji_id);
        } else {
          officialErrMsg = String(addRes?.wording || addRes?.retcode || 'empty emoji_id');
        }
      } catch (err) {
        officialErrMsg = String(err?.message ?? err);
      }
    }

    const stampCollectedScope = (targetId) => {
      if (!key || !targetId) return;
      const scope = normalizeNoteScope(key);
      if (!scope || scope === 'global') return;
      const hit = findSticker(stickerEntries, targetId);
      if (hit && !hit.collectedScope) {
        stickerEntries = stickerEntries.map((e) => (e && e.id === hit.id ? { ...e, collectedScope: scope } : e));
        saveStickerStoreSafe();
      }
    };

    const collectionScope = key ? normalizeNoteScope(key) : 'global';

    // 若官方接口返回了一个已归属其他私有会话、或已是共享全局收藏的 emojiId：
    // - 属于其他私有会话：不能窃取或覆写原条目；
    // - 属于全局共享条目：不能把它改写成某个群私有（那会剥夺其他群对原全局图的可见性）；
    // 两者均转为保存本会话独立的本地收藏条目与私有备注，原全局或他群条目保持原样可见。
    if (emojiId && collectionScope !== 'global') {
      const existingSameId = findSticker(stickerEntries, emojiId);
      if (existingSameId) {
        const existingScope = getStickerPrivacyScope(existingSameId);
        if (existingScope === 'global' || !noteScopeVisible(existingScope, key)) {
          officialErrMsg = existingScope === 'global'
            ? `emoji_id ${emojiId} 为既有全局收藏，本会话改为独立保存私有副本`
            : `emoji_id ${emojiId} 已属于其他会话`;
          emojiId = '';
        }
      }
    }

    if (emojiId) {
      assertSendAllowed();
      const imgMd5 = crypto.createHash('md5').update(comp.buffer).digest('hex').toUpperCase();
      let imgDhash = '';
      try {
        imgDhash = computeImageDHash(comp.buffer, { ffmpegPath: ffmpegPath || '' }) || '';
      } catch {}
      // 在调用 syncStickerLibrary 之前先持久化占位条目及来源会话归属，防止同期或延迟同步丢弃/共享私有收藏
      const existingEntry = findSticker(stickerEntries, emojiId);
      if (!existingEntry) {
        const seeded = normalizeStickerEntry({
          id: emojiId,
          resId: emojiId,
          md5: imgMd5,
          ...(imgDhash ? { dhash: imgDhash } : {}),
          source: 'qq',
          pack: 'qq',
          pendingSync: true,
          noteScope: collectionScope !== 'global' ? collectionScope : 'global',
          ...(collectionScope !== 'global' ? { collectedScope: collectionScope } : {}),
        });
        if (seeded) {
          stickerEntries = [...stickerEntries, seeded];
          saveStickerStoreSafe();
        }
      } else {
        stickerEntries = stickerEntries.map((e) => (
          e && e.id === existingEntry.id
            ? {
                ...e,
                md5: e.md5 || imgMd5,
                ...(imgDhash && !e.dhash ? { dhash: imgDhash } : {}),
                pendingSync: true,
                ...(collectionScope !== 'global' && !e.collectedScope ? { collectedScope: collectionScope } : {}),
                ...(collectionScope !== 'global' && (!e.noteScope || e.noteScope === 'global') ? { noteScope: collectionScope } : {}),
              }
            : e
        ));
        saveStickerStoreSafe();
      }
      stampCollectedScope(emojiId);
      const synced = await syncStickerLibrary(true);
      stampCollectedScope(emojiId);
      if (cleanRemark || cleanTags.length) {
        applyStickerNoteV2(emojiId, cleanRemark || undefined, cleanTags.length ? cleanTags : undefined, undefined, key);
      }
      const entry = findSticker(synced?.entries ?? stickerEntries, emojiId) || findSticker(stickerEntries, emojiId);
      return {
        emojiId,
        entry: stickerForScope(entry, key),
        remark: cleanRemark,
        compressed: Boolean(comp.compressed),
        compressNote: comp.note || '',
        via: storedVia,
      };
    }

    // 保底方案：当网关不支持 add_custom_face、QQ 收藏满额或仍拒绝大文件时，自动导入本地表情库（立即可被 qq_list_stickers / qq_send_sticker 使用）。
    storedVia = 'local_pack';
    if (officialErrMsg) {
      log(`[sticker] add_custom_face 未入库（${officialErrMsg}），自动降级保存到本地 collected 表情包`);
    }
    const imgSha1 = crypto.createHash('sha1').update(comp.buffer).digest('hex').slice(0, 12);
    const scopeTag = collectionScope !== 'global'
      ? `${crypto.createHash('sha1').update(collectionScope).digest('hex').slice(0, 8)}_`
      : '';
    const neutralStem = `collected_${scopeTag}${imgSha1}`;
    // 仅在当前会话归属域内去重：绝不复用其他会话的私有收藏，也不把共享全局条目悄悄变成某群私有
    const dedupPool = collectionScope !== 'global'
      ? stickerEntries.filter((e) => e && getStickerPrivacyScope(e) === collectionScope)
      : stickerEntries.filter((e) => e && getStickerPrivacyScope(e) === 'global');
    const batchRes = importStickerBatch({
      files: [{ name: `${neutralStem}${comp.ext || '.png'}`, buffer: comp.buffer }],
      pack: 'collected',
      userStickersDir: USER_STICKERS_DIR,
      existingEntries: dedupPool,
      ffmpegPath: ffmpegPath || '',
    });
    let localId = batchRes.imported?.[0]?.id || '';
    if (!localId && batchRes.skipped?.[0]?.reason === 'duplicate' && batchRes.skipped?.[0]?.duplicateOf) {
      const dupEntry = findSticker(dedupPool, String(batchRes.skipped[0].duplicateOf));
      if (dupEntry) localId = dupEntry.id;
    }
    if (!localId) {
      const reason = batchRes.skipped?.[0]?.reason || 'unknown';
      throw new Error(`收藏到本地表情库失败（reason=${reason}${officialErrMsg ? `；QQ端=${officialErrMsg}` : ''}）`);
    }
    stickerEntries = mergeLocalStickersIntoLibrary(stickerEntries);
    stampCollectedScope(localId);
    saveStickerStoreSafe();
    if (cleanRemark || cleanTags.length) {
      applyStickerNoteV2(localId, cleanRemark || undefined, cleanTags.length ? cleanTags : undefined, undefined, key);
    }
    const localEntry = findSticker(stickerEntries, localId);
    return {
      emojiId: localId,
      entry: stickerForScope(localEntry, key),
      remark: cleanRemark,
      compressed: Boolean(comp.compressed),
      compressNote: comp.note || '',
      via: storedVia,
    };
  }

  function saveSlangStore() {
    if (!slangStoreWritable) {
      log('⚠️ 黑话库处于只读降级状态（启动时加载失败），本次改动不落盘');
      return;
    }
    try {
      const result = saveSlang(SLANG_FILE, slangEntries);
      if (result?.dropped > 0) {
        slangEntries = result.entries;
        log(`黑话库超过 ${SLANG_MAX_ENTRIES} 条上限，已按「已确认优先」丢弃 ${result.dropped} 条最不活跃的词条`);
      }
    } catch (error) { log('保存黑话库失败:', error?.message ?? error); }
  }

  function queueSlangTask(fn) {
    slangTaskChain = slangTaskChain.then(fn).catch((error) => log('黑话学习任务异常:', error?.message ?? error));
    return slangTaskChain;
  }

  async function ensureSlangLearnerSession(scope = 'global') {
    const learnerScope = normalizeSlangScope(scope);
    const preset = resolvePresetName(cfg.slang?.learnerPreset || cfg.agentPreset, { strict: true });
    if (!preset) throw new Error('黑话学习缺少已验证的安全 preset，拒绝创建或复用会话');
    const saved = readJsonSafe(SLANG_SESSION_FILE, null);
    // 旧记录没有 preset 元数据，无法证明其权限，必须重新创建。
    if (saved?.preset !== preset || saved?.scope !== learnerScope) {
      const oldId = slangLearnerSessionId || saved?.sessionId;
      invalidateSlangLearnerSession();
      if (oldId) {
        if (!learnerWaiters.has(oldId) && !learnerCollectors.has(oldId)) api.events.forget?.(String(oldId));
        stopRetiredSessionWork(String(oldId), 'slang');
      }
    }
    if (slangLearnerSessionId) {
      learnerSessions.add(slangLearnerSessionId);
      api.events.follow(slangLearnerSessionId);
      if (isAgyBackend) {
        try { api.rotateSessionConversation?.(slangLearnerSessionId, 'slang_stateless_reset'); } catch {}
      }
      return slangLearnerSessionId;
    }
    if (saved?.sessionId && saved.preset === preset && saved.scope === learnerScope) {
      slangLearnerSessionId = String(saved.sessionId);
      learnerSessions.add(slangLearnerSessionId);
      api.events.follow(slangLearnerSessionId);
      if (isAgyBackend) {
        try { api.rotateSessionConversation?.(slangLearnerSessionId, 'slang_stateless_reset'); } catch {}
      }
      await ensureChatModel(slangLearnerSessionId);
      return slangLearnerSessionId;
    }
    const dir = path.join(STATE_DIR, 'slang-agent');
    fs.mkdirSync(dir, { recursive: true });
    const wsValue = unwrap(await api.workspace.create({ path: dir }), 'slang workspace.create');
    const workspaceTitle = cfg.slang?.workspaceTitle || 'QQ 黑话学习';
    if (wsValue.created && workspaceTitle) {
      try { await api.workspace.rename({ workspaceId: wsValue.workspace.workspaceId, title: workspaceTitle }); } catch {}
    }
    const params = { workspaceId: wsValue.workspace.workspaceId };
    params.agentPreset = preset;
    const value = unwrap(await api.sessions.create(params), 'slang session.create');
    slangLearnerSessionId = value.sessionId;
    learnerSessions.add(slangLearnerSessionId);
    api.events.follow(slangLearnerSessionId);
    await ensureChatModel(slangLearnerSessionId);
    fs.mkdirSync(STATE_DIR, { recursive: true });
    atomicWriteJson(SLANG_SESSION_FILE, { sessionId: slangLearnerSessionId, preset, scope: learnerScope });
    log(`黑话学习会话已创建：${slangLearnerSessionId}`);
    return slangLearnerSessionId;
  }

  function invalidateSlangLearnerSession() {
    // 如果在途任务仍在使用旧会话，先保留 learnerSessions 以便事件继续被消费；
    // 没有等待/收集中的旧会话才从集合移除。
    const oldId = slangLearnerSessionId;
    slangLearnerSessionId = null;
    if (oldId && !learnerWaiters.has(oldId) && !learnerCollectors.has(oldId)) {
      learnerSessions.delete(oldId);
      api.events.forget?.(oldId);
      modelAppliedSessions.delete(oldId);
    }
    try { fs.unlinkSync(SLANG_SESSION_FILE); } catch {}
  }

  let nextLearnerWaiterId = 0;

  function waitLearnerTurn(sessionId, timeoutMs = 120000) {
    let cancelFn = () => {};
    const waiterId = ++nextLearnerWaiterId;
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
      const waiter = { waiterId, resolve, reject, timer };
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

  async function runSlangExtraction(key) {
    if (cfg.slang?.enabled === false) return;
    if (!dshReady) return;
    const messages = slangWindows.get(key) ?? [];
    const min = Math.max(1, Number(cfg.slang?.extractMinMessages ?? 10));
    if (messages.length < min) return;

    let sessionId;
    try {
      sessionId = await ensureSlangLearnerSession(key);
    } catch (error) {
      log(`黑话学习会话创建失败 (${key}):`, error?.message ?? error);
      return;
    }

    const promptText = buildExtractionPrompt(messages);
    try {
      const accepted = await api.sessions.prompt({ sessionId, mode: 'queue', content: [{ type: 'text', text: promptText }] });
      if (!accepted.result.ok) {
        log(`黑话提取被拒 (${key}): ${accepted.result.error.code}: ${accepted.result.error.message}`);
        return;
      }
      const output = await waitLearnerTurn(sessionId);
      const items = parseExtractionJson(output);
      if (!items.length) {
        log(`黑话提取：${key} 未发现候选`);
        const win = slangWindows.get(key) ?? [];
        slangWindows.set(key, win.slice(messages.length));
        return;
      }
      let added = 0;
      let updated = 0;
      const researchCandidates = [];
      const thresholds = Array.isArray(cfg.slang?.inferenceThresholds) ? cfg.slang.inferenceThresholds.map(Number).filter(Boolean) : [2, 4, 8];
      const minThreshold = thresholds.length ? Math.min(...thresholds) : 2;
      const seenContents = new Set();
      for (const item of items) {
        if (seenContents.has(item.content)) continue;
        seenContents.add(item.content);
        const idx = Number(item.source_id) - 1;
        const src = Number.isInteger(idx) && idx >= 0 && idx < messages.length ? messages[idx] : null;
        const evidence = src ? [{ key, sender: src.sender, text: src.text, time: src.time }] : [];
        const result = upsertSlangEntry(slangEntries, item.content, { evidence, countIncrement: 1, scope: canonicalV2Key(key) || 'global' });
        if (result.created) added += 1; else updated += 1;
        const noMeaningYet = !String(result.entry?.meaning || '').trim();
        if (
          result.entry
          && result.entry.status === SLANG_STATUS.CANDIDATE
          && noMeaningYet
          && result.entry.count >= minThreshold
          && result.entry.count > result.entry.lastInferenceCount
        ) {
          researchCandidates.push(result.entry);
        }
      }
      const win = slangWindows.get(key) ?? [];
      slangWindows.set(key, win.slice(messages.length));
      saveSlangStore();
      log(`黑话提取：${key} 新增 ${added} 条，更新 ${updated} 条`);
      if (researchCandidates.length) {
        maybeQueueSlangResearch(researchCandidates);
      }
    } catch (error) {
      const errMsg = String(error?.message ?? error);
      if (/turn 超时|timeout/i.test(errMsg)) {
        try { await api.stopSessionWork?.(sessionId); } catch {}
      } else if (/会话不存在|session.*not found|unknown session|404/i.test(errMsg)) {
        invalidateSlangLearnerSession();
      }
      log(`黑话提取失败 (${key}):`, errMsg);
    } finally {
      // 无状态提取：每次跑完立即归档重置底层会话，防止黑话学习会话累积 20 万+ 历史上下文白烧额度
      if (isAgyBackend && sessionId) {
        try { api.rotateSessionConversation?.(sessionId, 'slang_stateless_reset'); } catch {}
      }
    }
  }

  async function runSlangResearch(candidates) {
    if (!candidates || !candidates.length) return;
    if (cfg.slang?.enabled === false) return;
    if (!dshReady) return;
    // Keep evidence and model history inside one conversation boundary, even when
    // the console requests research for candidates from several conversations.
    const batches = new Map();
    for (const entry of candidates) {
      if (!entry) continue;
      const scope = normalizeSlangScope(entry.scope);
      if (!batches.has(scope)) batches.set(scope, []);
      batches.get(scope).push(entry);
    }
    if (batches.size > 1) {
      for (const batch of batches.values()) await runSlangResearch(batch);
      return;
    }
    // 过滤掉已经在研究队列里的候选，避免同一批被重复排队研究。
    const targets = candidates.filter((e) => e && !slangResearchingIds.has(e.id));
    if (!targets.length) return;
    const MAX_RESEARCH_BATCH = 3;
    if (targets.length > MAX_RESEARCH_BATCH) {
      for (let i = 0; i < targets.length; i += MAX_RESEARCH_BATCH) {
        await runSlangResearch(targets.slice(i, i + MAX_RESEARCH_BATCH));
      }
      return;
    }
    for (const e of targets) slangResearchingIds.add(e.id);
    let sessionId;
    try {
      sessionId = await ensureSlangLearnerSession(targets[0].scope);
    } catch (error) {
      for (const e of targets) slangResearchingIds.delete(e.id);
      log('黑话研究会话创建失败:', error?.message ?? error);
      return;
    }
    const normMatchKey = (s) => String(s ?? '').trim().replace(/^["'「『【]+|["'」』】]+$/g, '').toLowerCase();
    const promptText = buildResearchPrompt(targets);
    try {
      const accepted = await api.sessions.prompt({ sessionId, mode: 'queue', content: [{ type: 'text', text: promptText }] });
      if (!accepted.result.ok) {
        log(`黑话研究被拒: ${accepted.result.error.code}: ${accepted.result.error.message}`);
        return;
      }
      const output = await waitLearnerTurn(sessionId, 180000);
      const results = parseResearchJson(output);
      let updatedCount = 0;
      for (const r of results) {
        const target = targets.find((e) => e.content === r.content)
          || targets.find((e) => normMatchKey(e.content) === normMatchKey(r.content));
        const entry = target && slangEntries.find((e) => e.id === target.id
          && normalizeSlangScope(e.scope) === normalizeSlangScope(target.scope));
        if (!entry) continue;
        // 只有明确确认（confirmed: true）的结果才写入解释字段；
        // 未确认词条推进 lastInferenceCount 避免同一轮次反复死磕浪费额度。
        if (r.confirmed !== true) {
          entry.lastInferenceCount = entry.count;
          entry.updatedAt = new Date().toISOString();
          log(`黑话研究：${entry.content} 未确认，保留候选待后续积累`);
          continue;
        }
        if (r.meaning) entry.meaning = r.meaning;
        if (r.usage) entry.usage = r.usage;
        if (r.example) entry.example = r.example;
        if (r.risk) entry.risk = r.risk;
        if (Array.isArray(r.sources) && r.sources.length) entry.sources = r.sources.map((s) => String(s ?? '').trim()).filter(Boolean).slice(0, 10);
        entry.lastInferenceCount = entry.count;
        entry.updatedAt = new Date().toISOString();
        updatedCount += 1;
        if (
          cfg.slang?.autoConfirm === true
          && entry.meaning
          && !/(?:高风险|严重敏感|涉政|色情|暴力|攻击|辱骂)/i.test(String(entry.risk || ''))
          && entry.status !== SLANG_STATUS.CONFIRMED
        ) {
          entry.status = SLANG_STATUS.CONFIRMED;
          log(`黑话研究：${entry.content} 已自动确认生效`);
        }
      }
      saveSlangStore();
      if (results.length > 0 && updatedCount === 0) {
        log(`黑话研究：解析到 ${results.length} 条结果但均未填写有效解释或未匹配到候选词`);
      } else {
        log(`黑话研究：已更新 ${updatedCount} 条候选解释`);
      }
    } catch (error) {
      const errMsg = String(error?.message ?? error);
      if (/turn 超时|timeout/i.test(errMsg)) {
        try { await api.stopSessionWork?.(sessionId); } catch {}
      } else if (/会话不存在|session.*not found|unknown session|404/i.test(errMsg)) {
        invalidateSlangLearnerSession();
      }
      log('黑话研究失败:', errMsg);
    } finally {
      for (const e of targets) slangResearchingIds.delete(e.id);
      if (isAgyBackend && sessionId) {
        try { api.rotateSessionConversation?.(sessionId, 'slang_stateless_reset'); } catch {}
      }
    }
  }

  function maybeQueueSlangExtraction(key) {
    if (cfg.slang?.enabled !== true || cfg.slang?.autoExtract !== true) return;
    if (!dshReady) return;
    const cooldown = Number(cfg.slang?.extractCooldownMs ?? 1_800_000);
    const last = slangExtractionCooldowns.get(key) ?? 0;
    if (Date.now() - last < cooldown) return;
    const messages = slangWindows.get(key) ?? [];
    const min = Math.max(1, Number(cfg.slang?.extractMinMessages ?? 30));
    if (messages.length < min) return;
    slangExtractionCooldowns.set(key, Date.now());
    queueSlangTask(() => runSlangExtraction(key));
  }

  // 黑话学习素材入口：群聊普通消息进入滚动窗口（命令/角色控制语不学；
  // 只学当前消息自己的文字，不学引用原文）。一代/二代共用。
  function feedSlangWindow(key, sender, plainContent) {
    if (cfg.slang?.enabled === false) return;
    if (!key || !plainContent || typeof plainContent !== 'string') return;
    const text = plainContent.trim();
    if (!text || text.startsWith('/')) return;
    if (/进入角色扮演|退出角色扮演|切换角色|设置角色|改角色|换角色|关闭角色扮演|开启角色扮演/.test(text)) return;
    if (!slangWindows.has(key)) slangWindows.set(key, []);
    const win = slangWindows.get(key);
    win.push({ sender: String(sender || '未知'), text: truncateText(text, 200), time: Date.now() });
    if (win.length > 80) win.splice(0, win.length - 80);
    maybeQueueSlangExtraction(key);
  }

  // AI 提交黑话候选的限频：防止单个会话在短时间内刷大量候选。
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

  // 返回给 AI 的“公开黑话条目”（只含安全展示字段，不泄露内部字段）。
  //
  // 刻意**不含 evidence**：证据行的形状是 `{ key, sender, text, time }`，
  // 其中 text 是提交该词条的那个会话里的消息片段、key 是那个会话的名字。
  // 黑话库是全群共享的，带上 evidence 就等于让 A 群的 AI 读到 B 群的会话名和原话。
  // 控制台要证据走 `GET /api/slang`（原始条目，含 evidence，仅控制台可达）。
  function publicSlangEntry(e) {
    return {
      id: e?.id ?? '',
      content: e?.content ?? '',
      meaning: e?.meaning ?? '',
      usage: e?.usage ?? '',
      example: e?.example ?? '',
      risk: e?.risk ?? '',
      status: e?.status ?? SLANG_STATUS.CANDIDATE,
      source: e?.source ?? 'ai',
      count: Number(e?.count) || 0,
      updatedAt: e?.updatedAt ?? ''
    };
  }

  // 已确认黑话的公开列表（按出现次数排序，最多 injectMax 条）。
  function confirmedSlangListV2(currentKey) {
    const max = Math.max(1, Math.min(30, Number(cfg.slang?.injectMax) || 8));
    return slangEntries
      .filter((e) => e.status === SLANG_STATUS.CONFIRMED && e.content && e.meaning && slangScopeVisible(e.scope, currentKey))
      .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0))
      .slice(0, max)
      .map(publicSlangEntry);
  }

  function withSlangContext(promptText, currentKey = '') {
    const now = new Date();
    const timeLine = `【当前时间】${now.toLocaleString('zh-CN', { hour12: false })}（${Intl.DateTimeFormat().resolvedOptions().timeZone}）`;
    const parts = [timeLine];
    if (currentMode === 'closed-agent' && currentKey === `private:${String(cfg.ownerQQ ?? '')}`) {
      const st = getSocialV2State(currentKey);
      parts.push(`【私聊媒体工具】key="${currentKey}"；【会话令牌】${st.agentToken}。查看或发送收藏表情时必须带上此 key 和 token；仅限当前管理员私聊。`);
    }
    if (cfg.slang?.enabled !== false) {
      const block = buildSlangContext(slangEntries, cfg.slang?.injectMax ?? 8, currentKey);
      if (block) parts.push(block);
    }
    return parts.join('\n\n') + '\n\n' + promptText;
  }

  if (!cfg.allow.private.length && !cfg.allow.groups.length && cfg.allowAllWhenEmpty) {
    log('⚠️  白名单为空且 allowAllWhenEmpty=true：将转发所有私聊/群聊消息给 agent');
  } else if (!cfg.allow.private.length && !cfg.allow.groups.length) {
    // 否则这是一个「静默无响应」陷阱：消息全被丢弃，用户只看到 QQ 上毫无反应。
    log(`⚠️  白名单为空且 allowAllWhenEmpty=false：不会响应任何 QQ 消息。请在 config.json 填 allow.private / allow.groups，或在控制台 http://127.0.0.1:${cfg.consolePort} 填写白名单`);
  }
  // 未配置管理员 QQ 时，一串功能会「静默失灵」：审批永远无法被回答（agent 一直等到超时）、
  // 管理命令全部被拒、封闭 agent 模式实际不可达。这里在启动日志里说清楚，避免排查时误判。
  if (!cfg.ownerQQ) {
    log('⚠️  未配置 ownerQQ：审批/管理命令/封闭 agent 模式将全部不可用。请在 config.json 或控制台「访问与安全」页填写管理员 QQ');
  }
  if (cfg.socialV2?.voice?.allowAbsolutePath === true) {
    // 该开关曾经允许 AI 发送语音库之外的任意本机音频文件（prompt injection 可用来外发文件）。
    // 现在无论开关如何，AI 通道都只接受语音库内的文件；这里提示它已经不再放宽边界。
    log('ℹ️  socialV2.voice.allowAbsolutePath=true 已不再放宽 AI 通道：AI 发的语音始终只允许来自语音库（库外文件请用语音工具/CLI 发送）');
  }

  // 模型后端：支持 Antigravity 双模引擎（客户端内置 Language Server + agy CLI）
  const isAgyBackend = cfg.backend !== 'dsh';
  const reverse = new Map(); // sessionId -> conv key
  for (const [key, sessionId] of Object.entries(state.sessions)) reverse.set(sessionId, key);
  if (isAgyBackend) {
    cfg.dsh.provider = 'antigravity';
    cfg.dsh.model = cfg.agy.model;
    cfg.dsh.reasoningEffort = cfg.agy.effort;
  }
  cfg.agy.contextGuard = normalizeContextGuardConfig(cfg.agy?.contextGuard);
  const pendingCarryoverReasons = new Map();
  const startupBotAgyHome = String(cfg.agy?.botAgyHome || process.env.BOT_AGY_HOME || '').trim();
  if (startupBotAgyHome) {
    try {
      const preCreds = inspectBotAgyHomeCredentials(startupBotAgyHome);
      if (!preCreds.hasCredentials) {
        const bootSync = syncBotAgyHomeCredentials({
          targetHomeDir: startupBotAgyHome,
          dataDir: ROOT,
          workspaceDir: cfg.agy.workspaceDir,
        });
        if (bootSync.ok && bootSync.syncedCount > 0) {
          log(`[botAgyHome] 已自动为独立隔离目录同步桌面端登录凭据 (files=${bootSync.syncedCount}, hasCreds=${bootSync.hasCredentials})`);
        }
      }
    } catch {}
  }
  const api = new AgyApiClient({
    backendMode: cfg.agy?.backendMode || 'auto',
    binaryPath: cfg.agy.binaryPath,
    dataDir: ROOT,
    botAgyHome: startupBotAgyHome,
    workspaceDir: cfg.agy.workspaceDir,
    stateFile: path.join(STATE_DIR, 'agy-sessions.json'),
    defaultModel: cfg.agy.model,
    defaultEffort: cfg.agy.effort,
    turnTimeoutMs: cfg.agy.turnTimeoutMs,
    maxThinkingMs: cfg.agy.maxThinkingMs,
    maxThinkingChars: cfg.agy.maxThinkingChars,
    warmIdleTtlMs: cfg.agy.warmIdleTtlMs,
    maxConcurrentTurns: cfg.agy?.maxConcurrentTurns ?? 2,
    contextGuard: cfg.agy.contextGuard,
    log,
    resolveKey: (sid) => reverse.get(sid)
      || (String(sid || '').startsWith('bili-') ? String(sid) : '')
      || (learnerSessions.has(sid) || (slangLearnerSessionId && sid === slangLearnerSessionId) ? 'slang:learner' : ''),
    resolveSessionToken: (sid) => {
      const k = reverse.get(sid)
        || (String(sid || '').startsWith('bili-') ? String(sid) : '')
        || (learnerSessions.has(sid) || (slangLearnerSessionId && sid === slangLearnerSessionId) ? 'slang:learner' : '');
      if (!k) return '';
      const v2st = socialV2.conversations.get(k);
      if (v2st?.agentToken) return String(v2st.agentToken);
      if (biliRuntime.sessionTokens.has(k)) return String(biliRuntime.sessionTokens.get(k) || '');
      if (/^(?:bili-dm:\d{1,20}|bili-inbox:\d{1,20}|bili-roam(?:-comment)?)$/.test(k)) {
        return getBiliSessionToken(k);
      }
      return '';
    },
  });
  const extensionManager = createExtensionManager({
    extensionsDir: path.join(ROOT, 'extensions'),
    stateDir: STATE_DIR,
    log,
  });
  await extensionManager.init();
  extensionManager.startWatch();
  globalThis.__qqCatStopExtensions = () => extensionManager.stopWatch();

  void api.refreshClientLsStatus({ force: true }).catch(() => {});
  // DSH 的模型目录 RPC：0.1.5 是 `session/modelCatalog`。**不能走基类门面**
  // `api.sessions.modelCatalog` —— 桥接钉住的 `@deepseek-ai/dsh-host-apiproxy@0.1.1-rc.2`
  // 的 sessions 门面里根本没有这个方法（只有 `models` → 已下线的 `session/models`），
  // 调用会抛 “api.sessions.modelCatalog is not a function”，让思考强度档位静默退回内置清单。
  // 这里直接用桥接自己覆写的 callUnary（它本来就是为「不依赖旧版客户端域方法」而存在的），
  // 并保留一次 `session/models` 回落以兼容更老的 DSH。
  const modelCatalogErrorLogged = new Set();
  async function fetchModelCatalog() {
    try {
      return await api.callUnary('session.modelCatalog', {});
    } catch (error) {
      const message = String(error?.message ?? error);
      if (!/not.?found|unknown|unsupported|404|invalid server-response/i.test(message)) throw error;
      return api.callUnary('session.models', {});
    }
  }
  const collectors = new Map(); // sessionId -> turn collector
  const sendToolSucceededSessions = new Set(); // sessionId：当前 turn 内 MCP 发送类工具至少成功一次
  const v2TurnStartAt = new Map(); // sessionId -> timestamp：reserved2 turn 开始时间，用于判断是否“无行动”
  const toolCallNames = new Map(); // sessionId -> Map<callId, toolName>：用于结果日志关联工具名
  const pendingSendToolCalls = new Map(); // sessionId -> Set<callId>：等待 tool/result 的发送类调用
  // reserved2 防“忘记设置唤醒条件”：key -> 当前是否等待 AI 处理唤醒回合 / 本回合已更新唤醒配置 / 连续未设置次数
  const pendingWakeKeys = new Set();
  // key -> 开始等待的时间戳（带租约）：正在执行 qq_wait_for_messages 长轮询的会话，防止同一会话并发挂起。
  // 存时间戳而不是单纯放进 Set，是因为 handler 中间任何异常都会跳过 finishWait ——
  // 那样这个 key 会被永远 429 掉（DSH 的 fetch 不会主动断开连接，req 'close' 也不会触发）。
  const activeWaits = new Map();
  /**
   * 单次等待的租约上限：正常等待最长 = timeout 预算 + 静默窗口 + 5s 余量，
   * 这里给足余量；超过就认为上一次是异常退出留下的残留，允许新的等待接管。
   */
  const ACTIVE_WAIT_LEASE_MS = 15 * 60 * 1000;
  /**
   * 回合判忙租约：只要 `turn/start` 的结束信号（turn/end）丢了，会话就会**永久**判忙，
   * 之后所有唤醒只进 pendingWakeReasons、QQ 上表现为「它不理我了」，只能重启（issue #11/#23/#26/#19）。
   * 正常回合 1~3 分钟，最长工具调用（DSH 的 toolCallTimeoutMs）≈12 分钟，15 分钟足以覆盖任何
   * **还活着**的回合。过期只是不再判忙：collector 本身保留，真回复照常 flush，只是允许新唤醒排队。
   */
  const TURN_BUSY_LEASE_MS = 15 * 60 * 1000;
  // 快照里恢复出来的「断线时仍在跑」的回合只保留一小段宽限：它的 turn/end 若真会到，
  // 几十秒内就到；等不到说明那回合已经死了（DSH 重启/工具长挂）。继续按满租约判忙会让
  // 会话在每次桥接重启后卡 15 分钟，所有 @ 只能排队 —— 那才是真正的延迟来源（#93）。
  const RESTORED_TURN_GRACE_MS = 45 * 1000;
  const turnLeaseNoted = new Set(); // 租约过期的日志去重（每个 session 只记一次）
  const pendingWakeLeaseTimers = new Map(); // key -> timeout：防止 accepted 但无 turn/end 的唤醒把 key 永久标记为 busy
  const wakeConfigUpdatedKeys = new Set();
  const markReadCalledKeys = new Set();
  const wakeConfigMissCount = new Map();
  // 持久化会话要等当前模式/preset 校验后才 follow；activate 会恢复其待办任务。
  const sessionPromises = new Map(); // key -> create promise（防并发重复创建）
  const promptQueues = new Map(); // key -> { queue: [], running: false }：每个 QQ 会话串行投递 DSH prompt，保证 turn 顺序

  // ── 断线窗口内完成回合的补发游标 ────────────────────────────────────────────
  //
  // 事件流断开时 pumpMux 的 finally 会清空 collectors；重连快照只恢复「有 turn/start、
  // 没有 turn/end」的回合（rebuildInFlightCollector）。如果一个回合在断线窗口内已经跑完，
  // 快照里虽然有完整回复，但不会再有一条 live `turn/end` 来触发发送 —— 这条回复会永久
  // 静默丢失（chat / closed-agent 下表现为「DSH 明明答了，QQ 没收到」）。
  //
  // 这里把「最近一次已交付的事件序号」和「已开始但未结束的 turn」持久化到 state/：
  //   · DSH 的 SessionEvent 自带单调递增的 `seq`，用它当水位比 turn id 可靠 ——
  //     快照窗口截断后仍能判断「窗口里的回合是不是在游标之后」；
  //   · live turn/end 在任何发送分支之前推进 deliveredSeq —— 已投递的回合不会被重放；
  //   · 旧版游标/无 seq 事件退回 turn id 锚点，保证升级与测试夹具仍可用。
  // 游标按 sessionId 存；会话退役/重置时清理，文件只保留当前仍有映射的会话。
  const DELIVERY_CURSOR_FILE = path.join(STATE_DIR, 'delivery-cursors.json');
  const deliveryCursors = new Map(); // sessionId -> { deliveredTurn, deliveredSeq, inflightTurn, inflightSeq }
  // 启动早期 mux 快照可能先于 refreshMode 到达；此时 currentMode 还是初始值 'chat'，
  // 不能拿它判断是否补发（实际可能是 reserved2，补发会把内部文本当普通回复发出去）。
  const pendingDeliveryReplays = new Map(); // sessionId -> records[]
  const deliveryLocks = new Map(); // sessionId -> Promise：同一会话的快照补发串行，避免并发重复

  const eventSeq = (value) => {
    if (value === null || value === undefined || value === '') return -1;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : -1;
  };

  /** 同一会话的补发任务排成一条链：后到的快照等前一个补发结束，读到的是已推进的游标。 */
  function runWithDeliveryLock(sessionId, task) {
    const previous = deliveryLocks.get(sessionId) ?? Promise.resolve();
    const run = previous.catch(() => {}).then(task);
    let tail;
    tail = run.catch(() => {}).finally(() => {
      if (deliveryLocks.get(sessionId) === tail) deliveryLocks.delete(sessionId);
    });
    deliveryLocks.set(sessionId, tail);
    return run;
  }

  function loadDeliveryCursors() {
    const raw = readJsonSafe(DELIVERY_CURSOR_FILE, null);
    const sessions = raw?.sessions;
    if (!sessions || typeof sessions !== 'object' || Array.isArray(sessions)) return;
    for (const [sessionId, value] of Object.entries(sessions)) {
      if (!sessionId || !value || typeof value !== 'object') continue;
      const deliveredTurn = typeof value.deliveredTurn === 'string' ? value.deliveredTurn : '';
      const inflightTurn = typeof value.inflightTurn === 'string' ? value.inflightTurn : '';
      const deliveredSeq = eventSeq(value.deliveredSeq);
      const inflightSeq = eventSeq(value.inflightSeq);
      if (deliveredTurn || inflightTurn || deliveredSeq >= 0 || inflightSeq >= 0) {
        deliveryCursors.set(sessionId, { deliveredTurn, deliveredSeq, inflightTurn, inflightSeq });
      }
    }
  }

  function saveDeliveryCursors() {
    const sessions = {};
    for (const [sessionId, value] of deliveryCursors) {
      if (!reverse.has(sessionId)) continue;
      if (!value?.deliveredTurn && !value?.inflightTurn && !(value?.deliveredSeq >= 0) && !(value?.inflightSeq >= 0)) continue;
      sessions[sessionId] = {
        ...(value.deliveredTurn ? { deliveredTurn: value.deliveredTurn } : {}),
        ...(value.deliveredSeq >= 0 ? { deliveredSeq: value.deliveredSeq } : {}),
        ...(value.inflightTurn ? { inflightTurn: value.inflightTurn } : {}),
        ...(value.inflightSeq >= 0 ? { inflightSeq: value.inflightSeq } : {})
      };
    }
    try {
      atomicWriteJson(DELIVERY_CURSOR_FILE, { version: 1, sessions });
    } catch (error) {
      // 写不进去只影响「极端时可能重复补发一次」，不能影响主链路。
      log(`交付游标写入失败（重连补发可能重复一次）：${error?.message ?? error}`);
    }
  }

  function markTurnStarted(sessionId, turn, seq) {
    if (!sessionId || !turn) return;
    const value = String(turn);
    const seqValue = eventSeq(seq);
    const current = deliveryCursors.get(sessionId) ?? { deliveredTurn: '', deliveredSeq: -1, inflightTurn: '', inflightSeq: -1 };
    if (current.inflightTurn === value && current.inflightSeq === seqValue) return;
    current.inflightTurn = value;
    if (seqValue >= 0) current.inflightSeq = seqValue;
    deliveryCursors.set(sessionId, current);
    saveDeliveryCursors();
  }

  function markTurnDelivered(sessionId, turn, seq) {
    if (!sessionId || !turn) return;
    const value = String(turn);
    const seqValue = eventSeq(seq);
    const current = deliveryCursors.get(sessionId) ?? { deliveredTurn: '', deliveredSeq: -1, inflightTurn: '', inflightSeq: -1 };
    const currentSeq = eventSeq(current.deliveredSeq);
    const nextSeq = Math.max(currentSeq, seqValue);
    // 迟到补发（seq 更小）不能把 deliveredTurn 改回更旧的回合；水位只取 max。
    const advanceTurn = currentSeq < 0 || seqValue >= currentSeq;
    const changed = (advanceTurn && current.deliveredTurn !== value)
      || nextSeq !== currentSeq
      || (current.inflightTurn === value);
    if (!changed) return;
    if (advanceTurn) current.deliveredTurn = value;
    current.deliveredSeq = nextSeq;
    if (current.inflightTurn === value) current.inflightTurn = '';
    deliveryCursors.set(sessionId, current);
    saveDeliveryCursors();
  }

  function forgetDeliveryCursor(sessionId) {
    if (!sessionId || !deliveryCursors.delete(sessionId)) return;
    saveDeliveryCursors();
  }

  loadDeliveryCursors();

  /**
   * 从快照 records 重建「已完成回合」：按 turn/start → assistant/message → turn/end 折叠，
   * 并记录该回合里是否成功调用过 QQ 发送类 MCP 工具（那种回合已由工具发出，不能再补发）。
   * 只认有 turn/end 的回合；开放回合交给 rebuildInFlightCollector。
   */
  function completedTurnsFromRecords(records) {
    if (!Array.isArray(records) || records.length === 0) return [];
    const turns = [];
    const callNames = new Map();
    let current = null;
    for (const entry of records) {
      const event = entry?.type === 'event' ? entry.event : entry;
      if (!event || typeof event !== 'object') continue;
      const seq = eventSeq(entry?.seq ?? event.seq);
      if (event.type === 'turn/start') {
        const turn = String(event.data?.turn ?? '');
        current = turn
          ? { turn, text: '', reasonKind: '', sendToolSucceeded: false, maxSeq: seq, endSeq: -1 }
          : null;
        if (current) turns.push(current);
        callNames.clear();
        continue;
      }
      if (!current) continue;
      if (seq >= 0) current.maxSeq = Math.max(current.maxSeq, seq);
      if (event.type === 'assistant/message') {
        if (String(event.data?.turn ?? '') !== current.turn) continue;
        for (const block of event.data?.message?.content ?? []) {
          if (block?.type === 'text' && typeof block.text === 'string') current.text += block.text;
        }
      } else if (event.type === 'tool/call') {
        const callId = event.data?.callId;
        if (callId != null) callNames.set(String(callId), String(event.data?.name ?? ''));
      } else if (event.type === 'tool/result') {
        const callId = event.data?.message?.source?.callId;
        const toolName = callId != null ? callNames.get(String(callId)) ?? '' : '';
        const resultBlock = event.data?.message?.content?.[0];
        const isError = event.data?.message?.isError === true || resultBlock?.isError === true;
        if (!isError && isSendToolName(toolName)) current.sendToolSucceeded = true;
        if (callId != null) callNames.delete(String(callId));
      } else if (event.type === 'turn/end') {
        if (String(event.data?.turn ?? '') !== current.turn) continue;
        current.reasonKind = String(event.data?.reason?.kind ?? '');
        current.endSeq = Math.max(current.maxSeq, seq);
        current = null;
        callNames.clear();
      }
    }
    return turns.filter((turn) => turn.reasonKind);
  }

  /**
   * 补发重连快照里「断线期间已经完成、但没有走到 live turn/end」的回复。
   * 只在 chat / closed-agent 启用：reserved2 的文本由 AI 自己用工具发送，
   * reserved 代仿真有独立的静默/退场语义，不能把内部输出当普通回复补发。
   */
  async function replayCompletedTurns(sessionId, records) {
    if (currentMode !== 'chat' && currentMode !== 'closed-agent') return;
    const key = reverse.get(sessionId);
    if (!key || !isCurrentSession(key, sessionId)) return;
    const completed = completedTurnsFromRecords(records);
    if (completed.length === 0) return;

    const cursor = deliveryCursors.get(sessionId);
    const watermark = cursor && cursor.deliveredSeq >= 0 ? cursor.deliveredSeq : null;
    const hasAllSeqs = completed.every((turn) => turn.endSeq >= 0);
    let missed = null;
    if (watermark != null && hasAllSeqs) {
      // 首选 seq 水位：即使旧游标已经掉出快照窗口，窗口内 endSeq > 水位的回合仍然是新的。
      missed = completed.filter((turn) => turn.endSeq > watermark);
    } else {
      // 旧版游标（或事件没有 seq）：退回 turn id 锚点。
      if (cursor?.deliveredTurn) {
        const index = completed.findIndex((turn) => turn.turn === cursor.deliveredTurn);
        if (index >= 0) missed = completed.slice(index + 1);
      }
      // 已交付锚点不在窗口内时，仍可用「已开始但未结束」的回合兜底（首轮崩溃/窗口截断）。
      if (missed == null && (cursor?.inflightTurn || cursor?.inflightSeq >= 0)) {
        if (cursor.inflightTurn) {
          const index = completed.findIndex((turn) => turn.turn === cursor.inflightTurn);
          if (index >= 0) missed = completed.slice(index);
        }
        if (!missed && cursor.inflightSeq >= 0 && hasAllSeqs) {
          missed = completed.filter((turn) => turn.endSeq >= cursor.inflightSeq);
        }
      }
    }
    if (missed == null) {
      // 没有任何锚点 = 升级前就存在、无法证明哪条还没交付的历史。绝不整窗重发；
      // 把游标推进到窗口里最后一个已完成回合，后续快照就不会反复扫描这段历史。
      if (!cursor?.deliveredTurn && watermark == null) {
        const last = completed[completed.length - 1];
        markTurnDelivered(sessionId, last.turn, last.endSeq);
        log(`重连快照：初始化 ${key} 的交付游标（跳过窗口内 ${completed.length} 个历史回合）`);
      }
      return;
    }

    for (const turn of missed) {
      if (turn.reasonKind !== 'completed' || !turn.text.trim()) {
        markTurnDelivered(sessionId, turn.turn, turn.endSeq);
        continue;
      }
      const plain = mdToPlain(turn.text);
      if (!plain.trim() || isSilentMarker(plain)) {
        if (isSilentMarker(plain)) log(`重连补发跳过 ${key} turn ${turn.turn}：模型选择了静默标记`);
        markTurnDelivered(sessionId, turn.turn, turn.endSeq);
        continue;
      }
      if (turn.sendToolSucceeded) {
        log(`重连补发跳过 ${key} turn ${turn.turn}：该回合已通过 MCP 发送工具发出`);
        markTurnDelivered(sessionId, turn.turn, turn.endSeq);
        continue;
      }
      if (shouldBlockSilentReply(key)) {
        log(`静默模式，重连补发跳过在途回复 (${key})`);
        markTurnDelivered(sessionId, turn.turn, turn.endSeq);
        continue;
      }
      if (shouldAuditKey(key) && (SENSITIVE_RE.test(plain) || hasKnownTokenFragment(plain))) {
        log(`⚠️ 断线期间的回复被安全策略拦截 (${key})，未补发`);
        appendActivity(`${key} 断线期间 agent 回复被拦截（疑似敏感信息/会话令牌）`);
        markTurnDelivered(sessionId, turn.turn, turn.endSeq);
        continue;
      }
      log(`重连补发断线期间完成的回复 (${key}, turn ${turn.turn}, seq ${turn.endSeq}, ${plain.length} 字)`);
      await sendToQQ(key, plain, { ai: true });
      if (!lastSendSucceeded(key)) {
        log(`重连补发发送失败，保留游标以便下次重连重试 (${key}, turn ${turn.turn})`);
        return;
      }
      appendActivity(`${key} 重连补发 agent 回复：${plain.slice(0, 80)}${plain.length > 80 ? '…' : ''}`);
      markTurnDelivered(sessionId, turn.turn, turn.endSeq);
    }
  }

  async function handleSessionSnapshot(sessionId, snapshot) {
    recordSessionSnapshot(sessionId, snapshot);
    const records = snapshot?.records;
    if (!modeKnown) {
      // 模式尚未确定：先暂存，等 refreshMode() 给出真实模式后再判断（见 replayDeferredDeliveries）。
      if (Array.isArray(records) && records.length > 0) pendingDeliveryReplays.set(sessionId, records);
      return;
    }
    try {
      await runWithDeliveryLock(sessionId, () => replayCompletedTurns(sessionId, records));
    } catch (error) {
      // 补发失败不能把 DSH 事件流打断（否则重连风暴会放大成持续掉线）。
      log(`重连补发快照失败 ${sessionId}: ${error?.message ?? error}`);
    }
  }

  async function replayDeferredDeliveries() {
    if (!modeKnown || pendingDeliveryReplays.size === 0) return;
    const pending = [...pendingDeliveryReplays.entries()];
    pendingDeliveryReplays.clear();
    for (const [sessionId, records] of pending) {
      try {
        await runWithDeliveryLock(sessionId, () => replayCompletedTurns(sessionId, records));
      } catch (error) {
        log(`暂存快照补发失败 ${sessionId}: ${error?.message ?? error}`);
      }
    }
  }

  // ── 跨端共享记忆账本（桌面客户端 ↔ 主人私聊 ↔ 公开群聊 双层隔离） ─────────
  cfg.sharedMemory = normalizeSharedMemoryConfig(cfg.sharedMemory);
  const sharedMemory = createSharedMemoryStore({
    filePath: SHARED_MEMORY_FILE,
    getConfig: () => cfg.sharedMemory,
  });

  function isOwnerQqSessionKey(key) {
    const owner = cfg.ownerQQ != null && String(cfg.ownerQQ).trim() !== '' ? String(cfg.ownerQQ).trim() : '';
    if (!owner) return false;
    const parsed = parsePlatformKey(key);
    if (!parsed || parsed.kind !== 'private' || parsed.id !== owner) return false;
    if (parsed.explicit) return parsed.platform === 'qq';
    // 裸 key 若同时存在于微信或无法区分，fail-closed 拒绝当作主人 QQ
    if (typeof wechatEntityIds === 'object' && wechatEntityIds.friends?.has?.(owner)) return false;
    return true;
  }

  function isOwnerBiliSessionKey(sessionKey) {
    const ownerMid = String(cfg.bilibili?.ownerMid || '').trim();
    return Boolean(ownerMid && sessionKey === `bili-dm:${ownerMid}`);
  }

  // ── 通用中立标准 Webhook / WebSocket 桥接通道（独立 Bearer Token，零平台私有协议） ──
  cfg.genericChannel = normalizeGenericChannelConfig(cfg.genericChannel);
  const genericWakeCounter = new Map();
  const genericChannelLocks = new Map();

  async function handleGenericChannelMessage(payload, gCfg) {
    if (!dshReady) {
      return { ok: false, status: 503, error: 'AI 推理引擎尚未就绪，请先确认 Antigravity 客户端已打开' };
    }
    const sessionId = payload.sessionKey;
    const prevChain = genericChannelLocks.get(sessionId) || Promise.resolve();
    let releaseLock;
    const nextChain = new Promise((r) => { releaseLock = r; });
    const chainEntry = prevChain.then(() => nextChain);
    genericChannelLocks.set(sessionId, chainEntry);
    await prevChain;

    try {
      learnerSessions.add(sessionId);
      await api.sessions.create({ sessionId, agentPreset: cfg.slang?.learnerPreset || 'qq-chat' });
      api.events.follow?.(sessionId);
      await ensureChatModel(sessionId);

      const rot = (isAgyBackend && typeof api.checkAndRotateIfNeeded === 'function')
        ? api.checkAndRotateIfNeeded(sessionId)
        : { rotated: false };
      const ctxStatsNow = (isAgyBackend && typeof api.getSessionContextStats === 'function')
        ? api.getSessionContextStats(sessionId)
        : null;
      const isFreshConv = Boolean(ctxStatsNow && !ctxStatsNow.conversationId);
      const count = (genericWakeCounter.get(sessionId) || 0) + 1;
      genericWakeCounter.set(sessionId, count);

      const injectEvery = Math.max(1, Number(cfg.role?.injectEveryNWakes ?? 12) || 12);
      const needRole = isFreshConv || rot.rotated || count === 1 || (count - 1) % injectEvery === 0;
      const roleHint = needRole ? currentRoleHintV2() : '';
      const sharedMemBlock = gCfg.injectSharedMemoryPublic !== false
        ? sharedMemory.buildPromptInjection({
          isOwnerSession: false,
          isGroupSession: true,
          contextQuery: payload.text,
        })
        : '';

      const safeSender = sanitizeUntrustedText(payload.senderName || '外部用户');
      const safeText = sanitizeUntrustedText(payload.text);
      const promptBody = [
        `【外部通用桥接通道消息】频道=${payload.channelId}${payload.threadId ? ` 话题=${payload.threadId}` : ''} (${payload.isGroup ? '群聊/公共场景' : '私聊场景'})`,
        `${safeSender}：${safeText}`,
        '请直接输出你想回复的纯文本内容（自然简短，禁止使用 Markdown 代码块或列表格式，不要调用任何 QQ 发送工具；如果认为不需要回复请只输出 [SILENT]）。',
      ].join('\n');

      const fullPrompt = [
        roleHint ? `【当前角色设定】\n${roleHint}` : '',
        sharedMemBlock ? sharedMemBlock.trim() : '',
        promptBody,
      ].filter(Boolean).join('\n\n');

      const timeoutMs = payload.timeoutMs || gCfg.replyTimeoutMs || 120000;
      learnerCollectors.delete(sessionId);
      const waitP = waitLearnerTurn(sessionId, timeoutMs);
      let needStopTurn = true;
      let accepted;
      try {
        accepted = await api.sessions.prompt({
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: fullPrompt }],
          promptPreview: `[外部通道] ${safeSender}：${safeText}`,
        });
      } catch (promptErr) {
        waitP.cancel?.('prompt failed');
        waitP.catch(() => {});
        throw promptErr;
      }
      if (!accepted?.result?.ok) {
        waitP.cancel?.('prompt rejected');
        waitP.catch(() => {});
        needStopTurn = false;
        return { ok: false, status: 500, error: accepted?.result?.error?.message || '提交外部消息失败' };
      }

      let rawReply;
      try {
        rawReply = await waitP;
        needStopTurn = false;
      } catch (waitErr) {
        waitP.cancel?.('wait aborted');
        if (needStopTurn) {
          try { await api.stopSessionWork?.(sessionId); } catch {}
        }
        throw waitErr;
      }
      const plain = mdToPlain(String(rawReply || '')).trim();
      if (!plain || isSilentMarker(plain)) {
        return { ok: true, replyText: '', segments: [], silent: true };
      }
      const hasGenericTokLeak = Boolean(gCfg.token && gCfg.token.length >= 12 && plain.includes(gCfg.token.slice(0, 12)));
      if (SENSITIVE_RE.test(plain) || hasKnownTokenFragment(plain) || hasGenericTokLeak) {
        log(`[generic-channel] ⚠️ 外部通道 (${sessionId}) 回复命中敏感信息安全拦截`);
        return { ok: false, status: 403, error: '回复因包含疑似敏感信息已被安全策略拦截' };
      }
      const segments = splitForQQ(redactKnownTokensOnly(plain));
      appendActivity(`通用接口 [${payload.channelId}] ${safeSender} → 回复 ${plain.slice(0, 50)}`);
      return { ok: true, replyText: plain, segments, silent: false };
    } catch (err) {
      return { ok: false, status: 500, error: err?.message ?? String(err) };
    } finally {
      releaseLock();
      if (genericChannelLocks.get(sessionId) === chainEntry) {
        genericChannelLocks.delete(sessionId);
      }
    }
  }

  const genericAdapter = createGenericChannelAdapter({
    getConfig: () => cfg.genericChannel,
    onMessage: handleGenericChannelMessage,
    log,
  });

  // ── Bilibili 连接与增量监听运行时状态 ────────────────────────────────────
  cfg.bilibili = normalizeBiliConfig(cfg.bilibili);
  const biliClient = createBiliClient({ dataDir: ROOT });
  const musicClient = createMusicClient({ dataDir: ROOT, log });
  cfg.ncm = normalizeNcmConfig(cfg.ncm ?? DEFAULT_NCM_CONFIG);
  const pendingNcmEventByKey = new Map();
  const ncmTogether = createNcmTogetherManager({
    stateFile: path.join(STATE_DIR, 'ncm-together.json'),
    cacheDir: path.join(STATE_DIR, 'media-cache'),
    getConfig: () => cfg.ncm,
    fetchImpl: proxyAwareFetch,
    log,
    onSoloClientOpened: async ({ openedAt, track }) => {
      if (!dshReady || currentMode !== 'reserved2' || socialV2.paused) return;
      const targetKey = cfg.ownerQQ ? convKey('private', cfg.ownerQQ, 'qq') : '';
      if (!targetKey || !isSessionAllowedInCurrentMode(targetKey)) return;
      pendingNcmEventByKey.set(targetKey, { kind: 'solo_open', openedAt, track });
      ensureWakeableV2(getSocialV2State(targetKey), { key: targetKey });
      void sendWakePromptV2(targetKey, 'ncmSoloOpen').catch(() => {});
    },
    onTrackChanged: async ({ songId, room, cachedCard }) => {
      if (!dshReady || currentMode !== 'reserved2' || socialV2.paused) return;
      const targetKey = cfg.ownerQQ ? convKey('private', cfg.ownerQQ, 'qq') : '';
      if (!targetKey || !isSessionAllowedInCurrentMode(targetKey)) return;
      pendingNcmEventByKey.set(targetKey, { kind: 'track_change', songId, room, cachedCard });
      ensureWakeableV2(getSocialV2State(targetKey), { key: targetKey });
      void sendWakePromptV2(targetKey, 'ncmTrackChange').catch(() => {});
    },
  });
  ncmTogether.syncProcessHook();
  globalThis.__qqCatStopNcm = () => ncmTogether.stopProcessHook?.();
  const repeatChain = createRepeatChainTracker();
  const groupWelcomeTracker = createGroupWelcomeTracker();
  const trpgStore = createTrpgStore(STATE_DIR);
  const factCheckStore = createFactCheckStore(STATE_DIR);
  const reminderStore = createReminderStore({ filePath: path.join(STATE_DIR, 'reminders.json'), log });
  const factCheckAutoCooldown = new Map();
  const pendingFactCheckPrevCooldown = new Map();
  const pendingFactCheckByKey = new Map();
  function rollbackFactCheckAutoCooldown(key, reason) {
    if (String(reason ?? '').split(':')[0] !== 'fact_check_auto') return;
    if (!pendingFactCheckPrevCooldown.has(key)) return;
    const prev = pendingFactCheckPrevCooldown.get(key);
    pendingFactCheckPrevCooldown.delete(key);
    if (Number.isFinite(prev) && prev > 0) {
      factCheckAutoCooldown.set(key, prev);
    } else {
      factCheckAutoCooldown.delete(key);
    }
  }
  function clearPendingFactCheckCooldown(key, reason) {
    if (String(reason ?? '').split(':')[0] === 'fact_check_auto') {
      pendingFactCheckPrevCooldown.delete(key);
    }
  }
  const botPermissions = createBotPermissionsManager({ stateDir: STATE_DIR, atomicWriteJson });
  const silenceJudge = createSilenceJudge(cfg.socialV2?.silenceJudge);
  const runtimeMetrics = createRuntimeMetrics();
  const promptAudit = createPromptAuditStore({ maxEntries: 40 });
  const ROLE_SNAPSHOTS_DIR = path.join(STATE_DIR, 'role-snapshots');
  const sqliteMemory = createSqliteMemoryEngine({
    stateDir: STATE_DIR,
    affectionConfig: cfg.socialV2?.affection,
    getOwnerQq: () => cfg.ownerQQ,
    getMoodState: () => (typeof companionState !== 'undefined' ? companionState?.getState?.() : null),
    log,
  });
  globalThis.__sqliteMemoryClose = () => sqliteMemory.close();

  cfg.companion = normalizeCompanionConfig(cfg.companion);
  const companionState = createCompanionStateManager({
    stateDir: STATE_DIR,
    getConfig: () => cfg.companion,
    getRoleName: () => {
      const r = readRoleState();
      return String(r?.role || '哈基米').trim() || '哈基米';
    },
    log,
  });

  const agyDailySchedule = createAgyDailySchedule({
    rootDir: ROOT,
    getRoleText: () => {
      const r = readRoleState();
      return r?.role ? readRoleContent(r.role) : '';
    },
    getRoleName: () => {
      const r = readRoleState();
      return String(r?.role || selfDisplayName || '猫猫').trim() || '猫猫';
    },
    getStudioItems: () => refImageStore.list(),
    chatJsonFn: ({ systemPrompt, userPrompt, timeoutMs }) => {
      const sc = cfg.semanticAux || {};
      if (sc.backend === 'openai-compatible' && !String(sc.openaiBaseUrl || '').trim()) {
        return Promise.resolve(null);
      }
      if (!semanticAux || sc.enabled === false) {
        return Promise.resolve(null);
      }
      return semanticAux.chatJson({ systemPrompt, userPrompt, timeoutMs });
    },
    atomicWriteJson,
    log,
  });

  cfg.groupStyle = normalizeGroupStyleConfig(cfg.groupStyle);
  const groupStyleManager = createGroupStyleManager({
    stateDir: STATE_DIR,
    getConfig: () => cfg.groupStyle,
    log,
  });

  function getGroupRecentMessagesForStyle(groupKey) {
    const key = String(groupKey || '').trim();
    const parsed = parsePlatformKey(key);
    if (!parsed || parsed.kind !== 'group') return [];
    const scopedKey = makePlatformKey(parsed.platform, 'group', parsed.id);
    const st = socialV2.conversations.get(scopedKey)
      || socialV2.conversations.get(key)
      || (parsed.platform === 'qq' ? socialV2.conversations.get(`group:${parsed.id}`) : null);
    const liveMsgs = Array.isArray(st?.recentMessages) ? st.recentMessages.slice(-40) : [];
    if (liveMsgs.length >= 6) return liveMsgs;
    try {
      const l0 = sqliteMemory.listMemberEvents({ groupId: parsed.id, limit: 40 });
      const filteredL0 = (Array.isArray(l0) ? l0 : []).filter((ev) => {
        const evScope = String(ev?.scope || '').trim().toLowerCase();
        if (parsed.platform === 'wechat') {
          return evScope === `wechat:group:${parsed.id}`;
        }
        return !evScope || evScope === `qq:group:${parsed.id}` || evScope === `group:${parsed.id}`;
      });
      const mapped = filteredL0.reverse().map((ev) => ({
        isSelf: Boolean(ev.is_self),
        sender: ev.nickname || String(ev.user_id || ''),
        text: ev.text || '',
      }));
      return [...mapped, ...liveMsgs].slice(-40);
    } catch {
      return liveMsgs;
    }
  }

  const SEMANTIC_AUX_WS_DIR = path.join(STATE_DIR, 'semantic-aux-workspace');
  try { fs.mkdirSync(SEMANTIC_AUX_WS_DIR, { recursive: true }); } catch {}
  let activeSemanticAuxTurns = 0;

  const semanticAux = createSemanticAuxClient({
    getConfig: () => cfg.semanticAux,
    antigravityChatFn: async ({ model, prompt, timeoutMs }) => {
      activeSemanticAuxTurns += 1;
      try {
        const targetModel = model || cfg.agy?.model || DEFAULT_AGY_MODEL;
        const backendMode = String(cfg.agy?.backendMode || 'auto').toLowerCase();
        const cliBin = resolveAgyBinary(cfg.agy?.binaryPath || '', { dataDir: ROOT });
        const runCliFallback = () => executeAgyCliPrintTurn({
          binaryPath: cliBin,
          dataDir: ROOT,
          workspaceDir: SEMANTIC_AUX_WS_DIR,
          botAgyHome: cfg.agy?.botAgyHome || process.env.BOT_AGY_HOME || '',
          model: targetModel,
          effort: cfg.agy?.effort || 'low',
          promptText: prompt,
          timeoutMs: timeoutMs || 45_000,
        });
        const runClientLs = async () => {
          let convId = '';
          try {
            try { fs.mkdirSync(SEMANTIC_AUX_WS_DIR, { recursive: true }); } catch {}
            const res = await executeClientLsTurn({
              workspaceDir: SEMANTIC_AUX_WS_DIR,
              stateDir: STATE_DIR,
              sessionKey: 'semantic-aux',
              model: targetModel,
              promptText: prompt,
              timeoutMs: timeoutMs || 45_000,
              log: () => {},
              onConversationId: (id) => { convId = id; },
            });
            convId = res?.conversationId || convId;
            return res?.response || '';
          } finally {
            if (convId) {
              void archiveClientConversationQuietly(convId, { tags: ['qq-cat', 'semantic-aux'] }).catch(() => {});
            }
          }
        };

        try { fs.mkdirSync(SEMANTIC_AUX_WS_DIR, { recursive: true }); } catch {}
        if (backendMode === 'agy-cli') {
          const cliRes = await runCliFallback();
          return cliRes?.response || '';
        }
        if (backendMode === 'client-ls') {
          return await runClientLs();
        }
        try {
          return await runClientLs();
        } catch (lsErr) {
          if (cliBin) {
            log(`[semantic-aux] 客户端 LS 不可用 (${lsErr?.message ?? lsErr})，自动回退 agy --print 单轮执行`);
            const cliRes = await runCliFallback();
            return cliRes?.response || '';
          }
          throw lsErr;
        }
      } finally {
        activeSemanticAuxTurns = Math.max(0, activeSemanticAuxTurns - 1);
      }
    },
    log,
  });
  agyDailySchedule.startAutoScheduler();
  globalThis.__qqCatStopAgySchedule = () => agyDailySchedule.stopAutoScheduler();

  function currentEmbeddingModelLabel() {
    const sc = cfg.semanticAux || {};
    return sc.embeddingBackend === 'local-hash' ? 'local-hash-256d' : (sc.embeddingModel || 'text-embedding-3-small');
  }

  async function embedSingleFactQuietly(factId, content) {
    if (!factId || !content) return;
    if (!cfg.semanticAux?.enabled || !cfg.semanticAux?.embeddingEnabled) return;
    try {
      const vec = await semanticAux.embedText(content);
      if (Array.isArray(vec) && vec.length > 0) {
        sqliteMemory.upsertFactEmbedding({ factId, model: currentEmbeddingModelLabel(), vector: vec });
      }
    } catch {}
  }

  async function runSleepWithSemantic() {
    const sc = cfg.semanticAux || {};
    if (!sc.enabled) {
      return sqliteMemory.runSleepConsolidation();
    }
    return sqliteMemory.runSleepConsolidationAsync({
      llmConsolidate: sc.sleepLlmEnabled
        ? ({ scope, events }) => semanticAux.consolidateEventsWithLlm({ scope, events })
        : null,
      embedFn: sc.embeddingEnabled
        ? (txt) => semanticAux.embedText(txt)
        : null,
      embedModel: currentEmbeddingModelLabel(),
    });
  }

  // 凌晨离线 Sleep 记忆整理调度（每 30 分钟检查一次，到点每天最多执行一次）
  let lastAutoSleepDay = '';
  const sleepTimer = setInterval(() => {
    try {
      const memCfg = cfg.socialV2?.memoryV2 ?? {};
      if (memCfg.enabled === false) return;
      const d = new Date();
      const targetHour = Number.isFinite(Number(memCfg.sleepHour)) ? Number(memCfg.sleepHour) : 3;
      const dayKey = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
      if (d.getHours() === targetHour && lastAutoSleepDay !== dayKey) {
        lastAutoSleepDay = dayKey;
        void runSleepWithSemantic().catch((err) => log(`[memory-sqlite] 夜间 Sleep 异常: ${err?.message ?? err}`));
      }
    } catch {}
  }, 30 * 60 * 1000);
  sleepTimer.unref?.();

  // ── 后台定期检查 GitHub 新版本并可选 QQ 私聊提醒主人（每正式版本号仅提醒一次） ──
  const updateNotifyStateFile = path.join(STATE_DIR, 'update-notify-state.json');
  async function checkAndNotifyOwnerUpdate() {
    try {
      if (cfg.updater?.notifyOwnerQQ !== true) return;
      const ownerId = Number(cfg.ownerQQ);
      if (!Number.isSafeInteger(ownerId) || ownerId <= 0 || !bot?.isConnected) return;
      const targetRoot = fs.existsSync(getInstalledPluginDir()) ? getInstalledPluginDir() : CODE_ROOT;
      const res = await checkPluginUpdate({
        codeRoot: targetRoot,
        repo: String(cfg.updater?.repo || ''),
        branch: String(cfg.updater?.branch || 'main'),
      });
      if (!res?.ok || !res.hasUpdate || !res.versionBump || !res.remote?.version) return;
      const remoteVer = String(res.remote.version).trim();
      const prev = readJsonSafe(updateNotifyStateFile, {});
      if (prev?.lastNotifiedVersion === remoteVer) return;
      const localVer = String(res.local?.version || '').trim();
      const summary = String(res.remote?.commitMessage || '').trim().slice(0, 120);
      const msg = [
        `🚀 AGY哈基米控制台发现新版本：v${localVer} → v${remoteVer}`,
        summary ? `更新摘要：${summary}` : '',
        '打开 Antigravity 右侧控制台点击顶部更新横幅即可一键无损热更新（白名单、角色卡与猫猫记忆不会丢失）。',
      ].filter(Boolean).join('\n');
      await bot.call('send_private_msg', { user_id: ownerId, message: msg }, { timeoutMs: 15000 });
      atomicWriteJson(updateNotifyStateFile, {
        lastNotifiedVersion: remoteVer,
        remoteShortSha: res.remote?.shortSha || '',
        notifiedAt: Date.now(),
      });
      log(`[updater] 已向主人 QQ 发送新版本提醒 (v${localVer} -> v${remoteVer})`);
    } catch {}
  }
  const updateNotifyBootTimer = setTimeout(() => { void checkAndNotifyOwnerUpdate(); }, 35_000);
  updateNotifyBootTimer.unref?.();
  const updateNotifyInterval = setInterval(() => { void checkAndNotifyOwnerUpdate(); }, 4 * 60 * 60 * 1000);
  updateNotifyInterval.unref?.();

  // ── 抖音专用浏览器 CDP 控制与有限自主观看 ──────────────────────────────────
  cfg.douyin = normalizeDouyinConfig(cfg.douyin ?? DEFAULT_DOUYIN_CONFIG);
  const douyinCdp = createDouyinCdpController({
    stateDir: STATE_DIR,
    getConfig: () => cfg.douyin,
    log,
  });
  const douyinWatch = createDouyinWatchManager({
    stateDir: STATE_DIR,
    cdp: douyinCdp,
    getConfig: () => cfg.douyin,
    getRoleName: () => {
      const r = readRoleState();
      return String(r?.role || '哈基米').trim() || '哈基米';
    },
    decideFn: async ({ roleName, topTopics, state: dyState }) => {
      const sc = cfg.semanticAux || {};
      if (sc.backend === 'openai-compatible' && !String(sc.openaiBaseUrl || '').trim()) {
        return null;
      }
      const sys = [
        `你是「${roleName}」，正在专用浏览器里自己刷抖音（仅输出严格 JSON，绝不调用任何工具）。`,
        '请根据当前视频标题、作者与可见弹幕判断下一步动作与感受：',
        '- action: "next"（切下一条）| "continue"（再看一会）| "search"（按兴趣搜关键词）| "stop"（看够了停下）',
        '- topic: 1~8字兴趣主题标签；signal: "like"|"dislike"|"neutral"',
        '- comment: 一句符合人设的自然点评（<=40字）；worthSharing: 特别有趣值得写入跨端共享记忆时为 true，否则 false',
        '严格返回 JSON：{"action":"next","query":"","topic":"","signal":"neutral","comment":"","worthSharing":false}',
      ].join('\n');
      const usr = `已有兴趣=${topTopics}\n标题=${dyState.title || ''}\n作者=${dyState.author || ''}\n弹幕=${(dyState.danmaku || []).join(' / ') || '无'}`;
      return semanticAux.chatJson({ systemPrompt: sys, userPrompt: usr, timeoutMs: 25000 });
    },
    onShareToMemory: async (summary) => {
      try {
        companionState.recordRealActivity({ activity: `刷抖音看了：${String(summary || '').slice(0, 40)}`, source: 'douyin' });
        companionState.nudgeMood({ dValence: 6, dArousal: 4, reason: '刷到有意思的抖音视频', source: 'douyin' });
      } catch {}
      if (!cfg.douyin?.syncToSharedMemory) return;
      try {
        sharedMemory.upsert({
          content: summary,
          visibility: 'public',
          category: 'group_fun',
          source: 'douyin',
          canWriteOwner: true,
        });
      } catch {}
    },
    onIncomingChat: async (item, { cfg: dyCfg, roleName } = {}) => {
      if (!item?.recipientName || !item?.latestMessage) return;
      if (!dyCfg?.allowAutoReply || socialV2.paused) return;
      try {
        const sc = cfg.semanticAux || {};
        if (sc.backend === 'openai-compatible' && !String(sc.openaiBaseUrl || '').trim()) {
          return;
        }
        const roleCard = String(currentRoleHintV2() || '').slice(0, 1200);
        const historyText = Array.isArray(item.recentMessages)
          ? item.recentMessages.map((m) => `${m.fromMe ? roleName : item.recipientName}：${m.text}`).join('\n')
          : `${item.recipientName}：${item.latestMessage}`;
        const sys = [
          `你是「${roleName || '哈基米'}」，正在抖音网页版私信/群聊里和好友自然聊天（仅返回严格 JSON，绝不调用任何工具）。`,
          roleCard ? `人设参考：\n${roleCard}` : '',
          '请基于对话上下文写一句简短自然、口语化的中文回复（1~2句话，<=100字，不要用敬语或客服套话，不值得回或无法判断就返回空字符串）。',
          '严格返回 JSON：{"reply":"..."}',
        ].filter(Boolean).join('\n');
        const usr = `对方昵称：${item.recipientName}\n最近消息：\n${historyText}`;
        const parsed = await semanticAux.chatJson({ systemPrompt: sys, userPrompt: usr, timeoutMs: 25000 }).catch(() => null);
        const rawReply = String(parsed?.reply || '').replace(/\s+/g, ' ').trim().slice(0, 120);
        if (!rawReply || /\[SILENT\]/i.test(rawReply) || SENSITIVE_RE.test(rawReply) || hasKnownTokenFragment(rawReply)) {
          return;
        }
        const sent = await douyinWatch.replyDirectMessage({
          recipientName: item.recipientName,
          text: rawReply,
        });
        if (sent?.ok) {
          log(`[douyin-chat] 已自动回复「${item.recipientName}」：${rawReply}`);
          appendActivity(`抖音聊天 回复「${item.recipientName}」：${rawReply.slice(0, 30)}`);
        } else if (sent?.error) {
          log(`[douyin-chat] 跳过回复「${item.recipientName}」：${sent.error}`);
        }
      } catch (err) {
        log(`[douyin-chat] 生成抖音私信回复失败：${err?.message ?? err}`);
      }
    },
    log,
  });
  douyinWatch.syncChatPoller();
  globalThis.__qqCatStopDouyin = () => {
    douyinWatch.stopChatPoller?.();
    return douyinWatch.stopAutonomousWatch('桥接退出', { pauseBrowser: true });
  };

  const biliRuntime = {
    running: false,
    busy: false,
    roamBusy: false,
    lastPollAt: '',
    lastRoamCheckAt: 0,
    lastError: '',
    timer: null,
    wakeCounter: new Map(),
    sessionTokens: new Map(),
    activeTurns: new Map(), // sessionId -> queued/started timestamp (直到 turn/end 事件到达才移除)
    commentTargets: new Map(), // sessionId -> Array<{ bvid, oid, type, root, parent, allowTopLevel, createdAt }>
  };

  function recordBiliCommentTarget(sessionKey, target) {
    const key = String(sessionKey || '').trim();
    if (!key || !target) return;
    const now = Date.now();
    const prev = (biliRuntime.commentTargets.get(key) || []).filter((t) => now - t.createdAt < 2 * 3600_000);
    const entry = {
      bvid: String(target.bvid || '').trim(),
      oid: String(target.oid || '').trim(),
      type: Number(target.type || 1) || 1,
      root: String(target.root || '').trim(),
      parent: String(target.parent || '').trim(),
      allowTopLevel: Boolean(target.allowTopLevel),
      createdAt: now,
    };
    const next = [...prev, entry].slice(-20);
    biliRuntime.commentTargets.set(key, next);
  }

  function isCliProcessIdentityBound() {
    if (!isAgyBackend) return false;
    if (cfg.agy?.backendMode === 'agy-cli') return true;
    try {
      return api.getLiveStatus?.()?.backend === 'agy-cli';
    } catch {
      return false;
    }
  }

  function getBiliSessionToken(sessionId) {
    const key = String(sessionId || '').trim();
    if (!key) return '';
    let tok = biliRuntime.sessionTokens.get(key);
    if (!tok) {
      tok = crypto.randomBytes(24).toString('hex');
      biliRuntime.sessionTokens.set(key, tok);
    }
    rememberAgentToken(key, tok);
    return tok;
  }

  async function triggerBiliRoamShare(bCfg, { force = false } = {}) {
    if (biliRuntime.roamBusy) return { ok: false, error: '正在执行逛 B 站选题中，请稍候' };
    if (!force && socialV2.paused) return { ok: true, triggered: false, reason: 'paused' };
    if (!dshReady) return { ok: false, error: 'AI 推理引擎尚未就绪' };

    biliRuntime.roamBusy = true;
    try {
      const pick = await biliClient.runSilentRoamPick(bCfg, { force });
      if (!pick.triggered || !pick.video) {
        return { ok: true, ...pick };
      }
      const v = pick.video;
      try {
        companionState.recordRealActivity({ activity: `刚逛B站看了《${String(v.title || v.bvid).slice(0, 32)}》`, source: 'bilibili' });
        companionState.nudgeMood({ dValence: 5, dArousal: 3, reason: '逛B站刷到新鲜视频', source: 'bilibili' });
      } catch {}
      const subPreview = v.subtitle?.lines?.length
        ? `【字幕节选 (${v.subtitle.lanDoc || v.subtitle.lan})】\n${v.subtitle.lines.slice(0, 25).join('\n')}`
        : '【字幕】（无字幕轨道；如需细看画面可调用 bili_read_video 并传 visual="grid" 查看 3×3 九宫格雪碧图）';
      const cmPreview = Array.isArray(v.comments) && v.comments.length
        ? `【热评参考】\n${v.comments.slice(0, 5).map((c, i) => `${i + 1}. [♥${c.like}] ${sanitizeUntrustedText(c.uname)}：${sanitizeUntrustedText(c.message)}`).join('\n')}`
        : '';

      const rawSource = (Array.isArray(bCfg.roamShareTargets) && bCfg.roamShareTargets.length)
        ? bCfg.roamShareTargets
        : (bCfg.roamShareTarget ?? '');
      const hasRawInput = Boolean(
        (Array.isArray(bCfg.roamShareTargets) && bCfg.roamShareTargets.length)
        || String(bCfg.roamShareTarget || '').trim()
      );
      const parsed = parseRoamShareTargets(rawSource);
      const rejectedTargets = parsed.invalid.map((x) => ({ target: x.raw, reason: x.reason }));
      const validQqTargets = [];
      const validBiliDms = [];
      const seenBiliMid = new Set();

      const wantRoamComment = Boolean(bCfg.roamCommentEnabled);
      const canRoamComment = Boolean(wantRoamComment && bCfg.allowPublicComment);
      const roamWarnings = [];
      if (wantRoamComment && !bCfg.allowPublicComment) {
        roamWarnings.push('已开启逛站主动评论，但尚未开启「允许发表公开 B 站评论/回复」总开关');
      }

      if (hasRawInput) {
        const seenQqTarget = new Set();
        for (const t of parsed.targets) {
          const pk = parsePlatformKey(t);
          if (pk) {
            if (!isSessionAllowedInCurrentMode(t)) {
              rejectedTargets.push({ target: t, reason: '不在当前模式的白名单内或会话已关闭' });
            } else {
              let canonicalKey = pk.key;
              if (!pk.explicit) {
                const resolved = resolveLegacyBareKey(t, {
                  qqGroups: qqEntityIds.groups,
                  qqFriends: qqEntityIds.friends,
                  wechatGroups: wechatEntityIds.groups,
                  wechatFriends: wechatEntityIds.friends,
                });
                canonicalKey = (resolved.ok && resolved.key) ? resolved.key : `qq:${pk.bareKey}`;
              }
              if (!seenQqTarget.has(canonicalKey)) {
                seenQqTarget.add(canonicalKey);
                validQqTargets.push(canonicalKey);
              }
            }
          } else if (t === 'bili-dm' || t.startsWith('bili-dm:')) {
            const targetMid = t.startsWith('bili-dm:') ? t.slice('bili-dm:'.length) : bCfg.ownerMid;
            if (!targetMid) {
              rejectedTargets.push({ target: t, reason: '未填主人 B 站 UID' });
            } else if (!bCfg.allowSendDm) {
              rejectedTargets.push({ target: t, reason: '未开启「允许猫猫主动发送 B 站私信」' });
            } else if (!seenBiliMid.has(targetMid)) {
              seenBiliMid.add(targetMid);
              validBiliDms.push(targetMid);
            }
          }
        }
        if (validQqTargets.length === 0 && validBiliDms.length === 0 && !canRoamComment) {
          const reasonText = rejectedTargets.map((r) => `${r.target}: ${r.reason}`).join('；') || '分享目标格式无效';
          return {
            ok: true,
            triggered: true,
            bvid: v.bvid,
            title: v.title,
            deliveredTo: '',
            deliveredTargets: [],
            rejectedTargets,
            coverSentTargets: [],
            warn: `分享目标无效或不在白名单，未投递（${reasonText}）`,
          };
        }
      } else if (bCfg.ownerMid && bCfg.allowSendDm) {
        validBiliDms.push(bCfg.ownerMid);
      } else if (!canRoamComment) {
        return {
          ok: true,
          triggered: true,
          bvid: v.bvid,
          title: v.title,
          deliveredTo: '',
          deliveredTargets: [],
          rejectedTargets,
          coverSentTargets: [],
          warn: '已成功挑出视频，但尚未配置分享目标（请在「自主逛 B 站」下拉选择或填写 QQ 群/私聊，或配置主人 B 站 UID）',
        };
      }

      const deliveredTargets = [];
      const coverSentTargets = [];
      const isV2 = currentMode === 'reserved2';
      const videoFacts = [
        `选题关键词：${pick.keyword}`,
        `标题：${sanitizeUntrustedText(v.title)}`,
        `UP主：${sanitizeUntrustedText(v.owner?.name || '')} ｜ 链接：${v.url} ｜ 时长：${v.durationText}`,
        v.desc ? `简介：${sanitizeUntrustedText(v.desc.slice(0, 300))}` : '',
        subPreview,
        cmPreview,
      ].filter(Boolean);

      for (const rawTarget of validQqTargets) {
        let coverSent = false;
        if (bCfg.roamShareCover !== false && v.coverUrl) {
          try {
            await sendWebImageV2(rawTarget, { imageUrl: v.coverUrl });
            coverSent = true;
            coverSentTargets.push(rawTarget);
          } catch (covErr) {
            log(`[bili-roam-cover] 向 ${rawTarget} 附带 B 站封面图失败（已降级纯文字投递）：${covErr?.message ?? covErr}`);
          }
        }
        let tokenLine = `【目标会话】${rawTarget}\n\n`;
        if (isV2) {
          const stV2 = getSocialV2State(rawTarget);
          tokenLine = buildV2TargetTokenHeader(rawTarget, stV2.agentToken);
        }
        const shareHint = coverSent
          ? `说明：你刚刚自己闲逛 B 站刷到了上面这条视频，**封面图已经先行发送到当前会话**。如果觉得确实有趣、有槽点值得分享，请用你自己的角色语气自然地补 1~2 句分享感受并带上链接 ${v.url}（严禁做客服式摘要，严禁尝试自动点赞）；如果觉得平平无奇不值得水群，${isV2 ? '直接结束回合保持潜水即可' : '直接输出 [SILENT]'}。`
          : `说明：你刚刚自己闲逛 B 站刷到了上面这条视频。如果觉得确实有趣、有槽点值得分享，请用你自己的角色语气自然地发到当前会话（带上视频标题或链接 ${v.url}，严禁做客服式摘要，严禁尝试自动点赞）；如果觉得平平无奇不值得水群，${isV2 ? '直接结束回合保持潜水即可' : '直接输出 [SILENT]'}。`;
        const promptText = [
          `${tokenLine}【自主逛 B 站发现的新鲜视频（本地 0-Token 静默选题）】`,
          ...videoFacts,
          shareHint,
        ].join('\n\n');
        await deliverPrompt(rawTarget, promptText, { silent: isV2 });
        deliveredTargets.push(rawTarget);
        log(`[bili-roam] 已刷到视频 ${v.bvid} (${v.title.slice(0, 30)}) 并投递至 QQ 会话 ${rawTarget}${coverSent ? '（含封面图）' : ''}`);
        appendActivity(`B站逛片 刷到 ${v.bvid} → 投递 ${rawTarget}${coverSent ? '（含封面）' : ''}`);
      }

      for (const targetMid of validBiliDms) {
        const dmKey = `bili-dm:${targetMid}`;
        const promptText = [
          `【自主逛 B 站发现的新鲜视频（本地 0-Token 静默选题）】`,
          ...videoFacts,
          `说明：你刚刚闲逛 B 站刷到了上面这条视频。如果觉得有意思，请调用 \`bili_send_dm(toMid="${targetMid}")\` 自然地分享给${bCfg.ownerName || '主人'}（带上 ${v.bvid} 或链接，也可配一张表情包）；如果觉得没意思就不发。`,
        ].join('\n\n');
        await dispatchBiliWakePrompt(dmKey, promptText, { fromAdmin: force });
        deliveredTargets.push(dmKey);
        log(`[bili-roam] 已刷到视频 ${v.bvid} (${v.title.slice(0, 30)}) 并投递至 B 站私信 UID:${targetMid}`);
        appendActivity(`B站逛片 刷到 ${v.bvid} → 私信 UID:${targetMid}`);
      }

      if (canRoamComment) {
        const alreadyCommented = biliClient.hasCommentedVideo(v.bvid);
        const quota = biliClient.getCommentQuotaStatus(bCfg.dailyCommentLimit);
        if (alreadyCommented) {
          roamWarnings.push(`视频 ${v.bvid} 之前已留过一级评论，已跳过主动评论`);
        } else if (quota.remaining <= 0) {
          roamWarnings.push(`今日 B 站评论配额已用尽（${quota.used}/${quota.limit}），已跳过主动评论`);
        } else {
          const commentPrompt = [
            `【自主逛 B 站发现的新鲜视频（评论区留评判定 · 今日剩余评论配额 ${quota.remaining}/${quota.limit}）】`,
            ...videoFacts,
            `说明：你刚刚在 B 站闲逛刷到这条视频。如果觉得确实有梗、有真情实感或值得吐个槽，请结合视频内容与热评氛围，用你自己的角色语气写 1 条 10~60 字的自然口语短评并调用 \`bili_reply_comment(bvid="${v.bvid}", message="...")\`（不要传 root/parent，可直接发一级评论，也可附带一张合适表情包的 \`stickerId\`）。严禁写“很棒的视频/感谢分享”等 AI 味客服套话，严禁刷屏或尝试自动点赞；如果觉得平平无奇没啥好说的，直接结束回合即可。`,
          ].join('\n\n');
          recordBiliCommentTarget('bili-roam', {
            bvid: v.bvid,
            oid: String(v.aid || ''),
            type: 1,
            allowTopLevel: true,
          });
          await dispatchBiliWakePrompt('bili-roam', commentPrompt, { fromAdmin: force });
          deliveredTargets.push(`bili-comment:${v.bvid}`);
          log(`[bili-roam] 已触发自主逛片评论区品鉴 ${v.bvid} (${v.title.slice(0, 30)})`);
          appendActivity(`B站逛片 评片唤醒 ${v.bvid}`);
        }
      }

      if (rejectedTargets.length) {
        roamWarnings.unshift(`部分目标未投递：${rejectedTargets.map((r) => `${r.target} (${r.reason})`).join('；')}`);
      }
      const warn = roamWarnings.join('；');

      return {
        ok: true,
        triggered: true,
        bvid: v.bvid,
        title: v.title,
        deliveredTo: deliveredTargets.join(', '),
        deliveredTargets,
        rejectedTargets,
        coverSentTargets,
        ...(warn ? { warn } : {}),
      };
    } catch (err) {
      return { ok: false, error: err?.message ?? String(err) };
    } finally {
      biliRuntime.roamBusy = false;
    }
  }

  function getAllowedBiliMids() {
    const c = normalizeBiliConfig(cfg.bilibili);
    return [...new Set([c.ownerMid, ...c.allowMids].filter(Boolean))];
  }

  function resolveBiliStickerFilePath(stickerId) {
    const id = String(stickerId || '').trim();
    if (!id) return '';
    const baseEntries = Array.isArray(stickerEntries) && stickerEntries.length > 0
      ? stickerEntries
      : loadStickerStore(STICKER_FILE);
    const merged = mergeLocalStickersIntoLibrary(baseEntries);
    const found = findSticker(getVisibleStickerEntries(merged, ''), id);
    if (!found) return '';
    if (found.filePath && fs.existsSync(found.filePath)) {
      return found.filePath;
    }
    const url = String(found.url || '').trim();
    if (url.startsWith('local://')) {
      const rel = url.slice('local://'.length).replace(/^\/+/, '');
      if (!rel || rel.includes('\0')) return '';
      const candidateRoots = [...new Set([USER_STICKERS_DIR, BUILTIN_STICKERS_DIR].map((d) => path.resolve(d)))];
      for (const rootDir of candidateRoots) {
        const cand = path.resolve(rootDir, rel);
        if (!cand.startsWith(rootDir + path.sep)) return '';
        try {
          if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
            return cand;
          }
        } catch {}
      }
    }
    return '';
  }

  async function dispatchBiliWakePrompt(sessionKey, promptBody, { fromAdmin = false, promptPreview = '' } = {}) {
    if (!dshReady) return;
    if (!fromAdmin && socialV2.paused) {
      log(`[bili] 当前全局 AI 已处于暂停状态，跳过自动唤醒 ${sessionKey}`);
      return;
    }
    const preset = resolvePresetName(cfg.socialV2?.agentPreset || cfg.agentPreset || 'qq-chat-v2') || 'qq-chat-v2';
    const sessionId = sessionKey;
    await api.sessions.create({ sessionId, agentPreset: preset });
    const rot = (isAgyBackend && typeof api.checkAndRotateIfNeeded === 'function')
      ? api.checkAndRotateIfNeeded(sessionId)
      : { rotated: false };
    const manualCarry = pendingCarryoverReasons.get(sessionId) || '';
    if (manualCarry) pendingCarryoverReasons.delete(sessionId);
    if (rot.rotated) {
      log(`[context-guard] 🧹 B站会话 ${sessionId} 自动换新归档旧上下文 (${rot.reason})`);
      appendActivity(`${sessionId} 上下文自动瘦身换新（${rot.reason}）`);
    }
    const ctxStatsNow = (isAgyBackend && typeof api.getSessionContextStats === 'function')
      ? api.getSessionContextStats(sessionId)
      : null;
    const isFreshConv = Boolean(ctxStatsNow && !ctxStatsNow.conversationId);
    const count = (biliRuntime.wakeCounter.get(sessionId) || 0) + 1;
    biliRuntime.wakeCounter.set(sessionId, count);

    const injectEvery = Math.max(1, Number(cfg.role?.injectEveryNWakes ?? 12) || 12);
    const needRole = isFreshConv || rot.rotated || Boolean(manualCarry) || count === 1 || (count - 1) % injectEvery === 0;
    const roleHint = needRole ? currentRoleHintV2() : '';
    const sharedMemBlock = sharedMemory.buildPromptInjection({
      isOwnerSession: isOwnerBiliSessionKey(sessionId),
      isGroupSession: false,
    });
    const biliSessionTokenLine = /^(?:bili-dm:\d{1,20}|bili-inbox:\d{1,20}|bili-roam(?:-comment)?)$/.test(sessionId)
      ? (() => {
          const tok = getBiliSessionToken(sessionId);
          if (isCliProcessIdentityBound()) {
            return `【会话身份】key="${sessionId}"（身份令牌已由 CLI 进程环境变量安全绑定，无需在文本中传递或复述明文 token）`;
          }
          return `【会话身份与令牌】key="${sessionId}"，token="${tok}"（调用 bili_* 工具时请传入此 token；如需调用 qq_shared_memory_add / qq_shared_memory_list 跨端记录约定或见闻，请一并传入此 key 与 token）`;
        })()
      : '';
    const fullPrompt = [
      roleHint ? `【当前角色设定】\n${roleHint}` : '',
      sharedMemBlock ? sharedMemBlock.trim() : '',
      biliSessionTokenLine,
      promptBody,
    ].filter(Boolean).join('\n\n');

    const prevActive = biliRuntime.activeTurns.get(sessionId);
    const prevCount = typeof prevActive === 'object' ? (Number(prevActive?.count) || 0) : (prevActive ? 1 : 0);
    biliRuntime.activeTurns.set(sessionId, { count: prevCount + 1, updatedAt: Date.now() });
    const releaseActiveBiliTurn = () => {
      const cur = biliRuntime.activeTurns.get(sessionId);
      if (!cur) return;
      const nextCount = (typeof cur === 'object' ? (Number(cur.count) || 0) : 1) - 1;
      if (nextCount <= 0) biliRuntime.activeTurns.delete(sessionId);
      else biliRuntime.activeTurns.set(sessionId, { count: nextCount, updatedAt: Date.now() });
    };
    try {
      api.events.follow?.(sessionId);
      await ensureChatModel(sessionId);
      const biliPreview = typeof summarizePromptForLivePreview === 'function'
        ? summarizePromptForLivePreview(promptBody, promptPreview)
        : String(promptPreview || '').trim();
      const qRes = await api.sessions.prompt({
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: fullPrompt }],
        ...(biliPreview ? { promptPreview: biliPreview } : {}),
      });
      if (qRes?.result && qRes.result.ok === false) {
        releaseActiveBiliTurn();
      }
    } catch (err) {
      releaseActiveBiliTurn();
      log(`[bili] 唤醒会话 ${sessionId} 失败:`, err?.message ?? err);
    }
  }

  async function runBiliPollTick() {
    if (biliRuntime.busy) return;
    const bCfg = normalizeBiliConfig(cfg.bilibili);
    if (!bCfg.enabled && !bCfg.roamEnabled) {
      biliRuntime.running = false;
      return;
    }
    biliRuntime.busy = true;
    biliRuntime.running = true;
    try {
      const { dms, mentions } = bCfg.enabled
        ? await biliClient.pollNewEvents(bCfg)
        : { dms: [], mentions: [] };
      biliRuntime.lastPollAt = new Date().toISOString();
      biliRuntime.lastError = '';

      // 自主逛 B 站：每 15 分钟在本地做一次 0-Token 窗口与日配额检查，命中才选片唤醒
      if (bCfg.roamEnabled && Date.now() - biliRuntime.lastRoamCheckAt >= 15 * 60_000) {
        biliRuntime.lastRoamCheckAt = Date.now();
        void triggerBiliRoamShare(bCfg, { force: false });
      }

      if (dms.length > 0) {
        const byMid = new Map();
        for (const dm of dms) {
          const list = byMid.get(dm.talkerMid) || [];
          list.push(dm);
          byMid.set(dm.talkerMid, list);
        }
        for (const [mid, list] of byMid.entries()) {
          const isOwner = Boolean(bCfg.ownerMid && mid === bCfg.ownerMid);
          const speakerLabel = isOwner ? `${bCfg.ownerName || '主人'} (UID:${mid})` : `B站白名单好友 (UID:${mid})`;
          const msgLines = list.map((m) => `[${m.timeText || '刚刚'}] ${speakerLabel}：${sanitizeUntrustedText(m.text)}${m.imageUrl ? ` (图片: ${m.imageUrl})` : ''}`).join('\n');
          log(`[bili] 收到来自 UID:${mid} 的 ${list.length} 条新 B 站私信，正在唤醒哈基米响应`);
          appendActivity(`B站私信 收到 UID:${mid} (${list.length} 条)：${list[list.length - 1].text.slice(0, 60)}`);

          const prompt = [
            `【B站私信新消息通知】`,
            `发送方：${speakerLabel}`,
            msgLines,
            `说明：这是来自 Bilibili 私信的真实消息（非 QQ 群聊）。` +
              (bCfg.allowSendDm
                ? `请结合你的人格设定自然回应，直接调用工具 \`bili_send_dm\`（参数 \`toMid="${mid}"\`，可选附带 \`stickerId\` 发送表情包）将回复发回对方 B 站私信；如果对方发了 BV 视频号或分享卡片，你可以先调 \`bili_read_video\` 读懂视频内容与热评再聊！你的纯文本输出不会自动发出，务必通过 \`bili_send_dm\` 发送。`
                : `当前控制台已关闭私信发送开关，请仅阅读理解，不要尝试发送。`),
          ].join('\n\n');
          await dispatchBiliWakePrompt(`bili-dm:${mid}`, prompt);
        }
      }

      if (mentions.length > 0) {
        for (const item of mentions) {
          const isOwner = Boolean(bCfg.ownerMid && item.mid === bCfg.ownerMid);
          const who = `${sanitizeUntrustedText(item.uname || '用户')}${isOwner ? `（${bCfg.ownerName || '主人'}）` : ''} (UID:${item.mid})`;
          log(`[bili] 收到 B 站收件箱(${item.kind}) 来自 ${item.mid}: ${item.content.slice(0, 50)}`);
          appendActivity(`B站通知(${item.kind}) UID:${item.mid}：${item.content.slice(0, 60)}`);

          const prompt = [
            `【B站评论区 ${item.kind === 'at' ? '@提及' : '回复'} 通知】`,
            `来自：${who}`,
            `关联稿件/标题：${sanitizeUntrustedText(item.targetTitle || item.bvid || item.oid)}`,
            `内容：${sanitizeUntrustedText(item.content)}`,
            `定位参数：bvid="${item.bvid}" oid="${item.oid}" type=${item.businessId || 1} root="${item.root || item.parent}" parent="${item.parent}"`,
            bCfg.allowPublicComment
              ? `说明：控制台已开启公开评论回复权限。若值得回应，可先调用 \`bili_read_video\` 了解视频背景，再调用 \`bili_reply_comment\` 回复该楼层；若无需回复可直接结束回合。`
              : (bCfg.allowSendDm && isOwner
                  ? `说明：控制台当前未开启公开评论写入，但发送者是主人，你可以通过 \`bili_send_dm(toMid="${item.mid}")\` 私信回应主人。`
                  : `说明：控制台当前关闭了公开评论回复权限，请只读了解，无需调用写操作。`),
          ].join('\n');
          const inboxKey = `bili-inbox:${item.mid}`;
          recordBiliCommentTarget(inboxKey, {
            bvid: item.bvid,
            oid: item.oid,
            type: item.businessId || 1,
            root: item.root || item.parent,
            parent: item.parent,
            allowTopLevel: false,
          });
          await dispatchBiliWakePrompt(inboxKey, prompt);
        }
      }
    } catch (err) {
      biliRuntime.lastError = String(err?.message ?? err);
      log('[bili] 后台轮询异常:', biliRuntime.lastError);
    } finally {
      biliRuntime.busy = false;
    }
  }

  function scheduleBiliWatch() {
    if (biliRuntime.timer) {
      clearInterval(biliRuntime.timer);
      biliRuntime.timer = null;
    }
    const bCfg = normalizeBiliConfig(cfg.bilibili);
    if (!bCfg.enabled && !bCfg.roamEnabled) {
      biliRuntime.running = false;
      return;
    }
    biliRuntime.running = true;
    const intervalMs = Math.max(10_000, bCfg.pollIntervalSec * 1000);
    void runBiliPollTick();
    biliRuntime.timer = setInterval(() => {
      void runBiliPollTick();
    }, intervalMs);
    biliRuntime.timer.unref?.();
  }

  // ── 持久化每日闹钟与定时提醒调度器（0-Token 本地 30s 轮询，命中才唤醒） ───
  let reminderTimer = null;
  let reminderPollBusy = false;

  async function triggerReminderNow(rem, { manual = false } = {}) {
    if (!rem || !rem.key) return { ok: false, error: '无效提醒项' };
    if (!manual && !v2ToolEnabled('reminders')) {
      log(`[reminder] 提醒工具总开关已关闭，跳过到点闹钟 ${rem.key} (${rem.time})`);
      return { ok: false, skipped: true, reason: 'disabled' };
    }
    if (!manual && (socialV2.paused || (currentMode === 'reserved2' && cfg.socialV2?.enabled === false))) {
      log(`[reminder] AI 已暂停，跳过到点闹钟 ${rem.key} (${rem.time})`);
      return { ok: false, skipped: true, reason: 'paused' };
    }
    if (!isSessionAllowedInCurrentMode(rem.key)) {
      log(`[reminder] ${rem.key} 不在当前模式白名单内，跳过到点闹钟`);
      return { ok: false, skipped: true, reason: 'not_allowed' };
    }
    if (!dshReady) {
      return { ok: false, deliveryState: 'engine_not_ready', error: 'AI 推理引擎尚未就绪' };
    }
    const isV2 = currentMode === 'reserved2';
    const activeRole = resolveSessionRole(rem.key);
    let roleLine = '';
    if (isV2) {
      if (activeRole) {
        const rolePick = roleForWake(rem.key);
        roleLine = rolePick.full
          ? `【当前角色】${activeRole}\n【角色卡 —— 以下是你的设定，必须按它说话，不要复述这份卡】\n${rolePick.text || ''}\n【角色卡结束】\n\n`
          : `${rolePick.text}\n\n`;
      }
    } else {
      const h = currentRoleHint(rem.key);
      if (h) roleLine = `${h}\n\n`;
    }
    const identityLine = isV2 ? selfIdentityTextV2() : '';
    const stV2 = isV2 ? getSocialV2State(rem.key) : null;
    const tokenLine = isV2 ? buildV2TargetTokenHeader(rem.key, stV2.agentToken) : `【目标会话】${rem.key}\n\n`;
    const ttsReady = cfg.socialV2?.voice?.tts?.enabled === true && v2ToolEnabled('sendVoice');
    const voiceGuide = (rem.speakVoice && ttsReady)
      ? '；且已开启语音提醒，你可以顺便用 `qq_speak` 发一条口语短语音条（不超过 40 字）叫对方'
      : '';
    const scheduleLabel = rem.scheduleType === 'once'
      ? `单次提醒 (${rem.date || ''} ${rem.time})`
      : (rem.scheduleType === 'weekdays' ? `工作日闹钟 (${rem.time})` : `每日闹钟 (${rem.time})`);
    const actionGuide = isV2
      ? `请用符合角色设定的自然熟人语气，直接调用 \`qq_send_message(key="${rem.key}", token=..., messages=...)\` 发 1~2 句到 QQ 提醒对方${voiceGuide}，完成后立即结束回合。`
      : '请用符合角色设定的自然熟人语气直接回复 1~2 句提醒对方。';
    const promptText = `${roleLine}${identityLine}${tokenLine}【持久化闹钟到点触发】\n类型：${scheduleLabel}${manual ? '（控制台测试触发）' : ''}\n预定内容：${rem.message}\n\n${actionGuide}`;
    const res = await deliverPrompt(rem.key, promptText, {
      silent: isV2,
      noOfflineQueue: !manual,
      promptPreview: `[定时提醒] ${scheduleLabel}：${rem.message}`,
      beforeDispatch: () => {
        if (manual) return true;
        if (!v2ToolEnabled('reminders')) return false;
        const latest = reminderStore.get(rem.id);
        if (!latest || !latest.enabled) return false;
        if (socialV2.paused || (currentMode === 'reserved2' && cfg.socialV2?.enabled === false)) return false;
        if (!isSessionAllowedInCurrentMode(rem.key)) return false;
        return true;
      },
    });
    if (res?.queued || res?.retried) {
      return { ...res, deliveryState: 'queued_in_bridge' };
    }
    if (res?.skipped) {
      return { ...res, deliveryState: 'skipped' };
    }
    if (res?.ok === true) {
      log(`[reminder] ⏰ 闹钟${manual ? '测试' : '准点'}已由引擎接单 (${rem.key} [${rem.time}])：${rem.message.slice(0, 40)}`);
      appendActivity(`${rem.key} ⏰ 闹钟已由引擎接单 [${rem.time}]：${rem.message.slice(0, 50)}`);
      return { ...res, deliveryState: 'accepted_by_engine' };
    }
    return { ...(res || { ok: false }), deliveryState: 'deferred_retry' };
  }

  async function runReminderPollTick() {
    if (!v2ToolEnabled('reminders')) return;
    if (reminderPollBusy) return;
    reminderPollBusy = true;
    try {
      const dueList = reminderStore.claimDue(Date.now());
      for (const rem of dueList) {
        let acked = false;
        try {
          const fresh = reminderStore.get(rem.id);
          if (!fresh || !fresh.enabled) {
            continue;
          }
          const res = await triggerReminderNow(fresh, { manual: false });
          if (res?.ok === true && res.deliveryState === 'accepted_by_engine' && !res.queued && !res.skipped && !res.retried) {
            const ackRes = reminderStore.ackDue(rem._claim, Date.now());
            acked = true;
            if (!ackRes?.ok) {
              log(`[reminder] 确认落盘失败 (${fresh.key} ${fresh.time}): ${ackRes?.error || '未知错误'}`);
            }
          }
        } catch (err) {
          log(`[reminder] 触发失败 (${rem.key} ${rem.time}): ${err?.message ?? err}`);
        } finally {
          if (!acked) reminderStore.releaseDue(rem._claim);
        }
      }
    } finally {
      reminderPollBusy = false;
    }
  }

  function scheduleReminderWatch() {
    if (reminderTimer) {
      clearInterval(reminderTimer);
      reminderTimer = null;
    }
    void runReminderPollTick();
    reminderTimer = setInterval(() => {
      void runReminderPollTick();
    }, 30_000);
    reminderTimer.unref?.();
    globalThis.__qqCatStopReminders = () => {
      if (reminderTimer) {
        clearInterval(reminderTimer);
        reminderTimer = null;
      }
    };
  }

  // ── Token 用量账本（控制台「令牌与花费」） ───────────────────────────────
  // 权威总量取 DSH 的 tokenUsage 投影（整条会话日志累计，含桥接启动前的历史），
  // 逐轮明细由 assistant/message 的 usage 折叠而来；花费在读取时按价目表折算。
  const priceTable = resolvePriceTable(cfg.pricing, isAgyBackend ? GOOGLE_OFFICIAL_PRICE_TABLE : undefined);
  const tokenLedger = createTokenLedger({
    file: TOKEN_USAGE_FILE,
    log: (...args) => log(...args),
    priceTable,
    // 会话 → QQ / B站 会话归属：学习会话单独记账，B站私信/通知会话按 bili-* 归属。
    resolveKey: (sessionId) => reverse.get(sessionId)
      ?? (String(sessionId || '').startsWith('bili-') || String(sessionId || '').startsWith('ext:')
        ? String(sessionId)
        : (learnerSessions.has(sessionId) || (slangLearnerSessionId && sessionId === slangLearnerSessionId)
            ? 'internal:黑话学习'
            : undefined))
  });

  /** sessionId -> 最近一次已知的实际模型。切换模型会让单价差好几倍，所以按会话记。 */
  const sessionModels = new Map();
  const nominalModel = () => (isAgyBackend ? (cfg.agy?.model || AGY_DEFAULT_MODEL) : (cfg.dsh?.model || 'deepseek-flash'));

  function rememberModel(sessionId, selection) {
    const model = selection?.model;
    if (typeof model === 'string' && model) {
      sessionModels.set(sessionId, { model, provider: selection?.provider });
    }
  }

  /** 摄入一条会话事件到 token 账本；任何异常都不能影响 QQ 主链路。 */
  function recordSessionUsage(sessionId, event) {
    try {
      if (event?.type === 'model/selection') rememberModel(sessionId, event.data);
      const known = sessionModels.get(sessionId);
      tokenLedger.ingestEvent({
        sessionId,
        event,
        model: event?.data?.usage?.model ?? known?.model,
        provider: event?.data?.provider ?? known?.provider
      });
    } catch (error) {
      log('token 账本：摄入事件失败', error?.message ?? error);
    }
  }

  /**
   * 处理会话开场快照：
   * 1. `projections.tokenUsage` 是**整条会话日志**的权威累计桶（含桥接启动前的历史）；
   * 2. `records` 是最近若干条历史事件，用来回填「逐轮花费」。
   * 重连时该帧会重新下发，账本内部按 (turn, step, retry) + seq 做幂等折叠，不会翻倍。
   */
  function recordSessionSnapshot(sessionId, snapshot) {
    try {
      if (!snapshot) return;
      const selection = snapshot.projections?.values?.modelSelection;
      rememberModel(sessionId, selection?.lastUsed ?? selection?.pending ?? null);
      const known = sessionModels.get(sessionId);
      tokenLedger.ingestBaseline({
        sessionId,
        projection: snapshot.projections,
        at: Date.now(),
        model: known?.model ?? nominalModel(),
        provider: known?.provider ?? cfg.dsh?.provider
      });
      tokenLedger.ingestSnapshotRecords({ sessionId, records: snapshot.records });
      rebuildInFlightCollector(sessionId, snapshot.records);
    } catch (error) {
      log('token 账本：处理会话快照失败', error?.message ?? error);
    }
  }

  /**
   * 重连后重建「断线时正在跑的那个回合」的 collector。
   *
   * 为什么必须有这一步：`pumpMux` 的 finally 会在断线时清空 `collectors`（否则重连后
   * 旧状态会让回复重复累加）。而重连时 DSH **只**通过开场快照重放历史 —— 快照被刻意
   * 排除在事件通道之外（否则历史回合会被当成新回合重复发送）。于是断线前发出的
   * `turn/start` 再也补不回来：重连后到达的 live `turn/end` 找不到对应回合，
   * `createTurnCollector.push()` 返回 null ⇒ **这一轮的回复被静默丢弃**（QQ 上没消息、
   * 日志里没记录、token 却照付）。
   *
   * 修法：只把「有 turn/start 但没有 turn/end」的回合重放进 collector ——
   * 这些正是断线那一刻仍在进行的回合。已结束的回合一律不喂，所以不会重复回复。
   */
  function rebuildInFlightCollector(sessionId, records) {
    if (!Array.isArray(records) || !records.length) return;
    const eventOf = (entry) => (entry?.type === 'event' ? entry.event : entry);
    const open = new Set();
    for (const entry of records) {
      const event = eventOf(entry);
      if (event?.type === 'turn/start') open.add(event.data?.turn);
      else if (event?.type === 'turn/end') open.delete(event.data?.turn);
    }
    if (!open.size) return;
    const collector = createTurnCollector();
    let restored = 0;
    for (const entry of records) {
      const event = eventOf(entry);
      // 只回放未结束回合的文本来源：turn/start 建立回合，assistant/message 累积文本。
      if (event?.type !== 'turn/start' && event?.type !== 'assistant/message') continue;
      if (!open.has(event.data?.turn)) continue;
      collector.push(event);
      restored += 1;
    }
    if (!restored) return;
    collectors.set(sessionId, collector);
    // 恢复出来的回合也必须带起始时间，否则租约对它无从生效 —— 这正是
    // 「DSH 重启后忙标记永不复位」的那条路径（issue #19）。不知道真实起点时按现在算：
    // 活着的回合会在 turn/end 清掉；真丢了的回合最多再忙一个租约期就自动解除。
    if (!v2TurnStartAt.has(sessionId)) {
      // 起点往前挪到「租约只剩 RESTORED_TURN_GRACE_MS」的位置：恢复出来的回合只再忙一小段。
      v2TurnStartAt.set(sessionId, Date.now() - (TURN_BUSY_LEASE_MS - RESTORED_TURN_GRACE_MS));
    }
    log(`重连后恢复了进行中的回合（${sessionId}，turn ${[...open].join(',')}）`);
  }

  // 唤醒“防卡死”租约：正常应在 turn/end 时删除 pendingWakeKeys；若引擎接受后回合异常中断未收口，
  // 按 turnTimeoutMs + 90s（封顶 TURN_BUSY_LEASE_MS）自动解除 busy 标记，避免会话长时间阻塞。
  function armPendingWakeLease(key) {
    const old = pendingWakeLeaseTimers.get(key);
    if (old) clearTimeout(old);
    const leaseMs = Math.min(
      TURN_BUSY_LEASE_MS,
      Math.max(120_000, (Number(cfg.agy?.turnTimeoutMs) || 600_000) + 90_000),
    );
    const timer = setTimeout(() => {
      pendingWakeKeys.delete(key);
      pendingWakeLeaseTimers.delete(key);
    }, leaseMs);
    timer.unref?.();
    pendingWakeLeaseTimers.set(key, timer);
  }
  function disarmPendingWakeLease(key) {
    const old = pendingWakeLeaseTimers.get(key);
    if (old) clearTimeout(old);
    pendingWakeLeaseTimers.delete(key);
  }
  function clearAllPendingWakeLeases() {
    for (const t of pendingWakeLeaseTimers.values()) clearTimeout(t);
    pendingWakeLeaseTimers.clear();
  }

  // DSH 可用性探活 + 重启容错队列：
  // DSH 重启期间收到的 QQ 消息先入队（不丢），DSH 恢复后按序补投。
  let dshReady = false;
  let dshCheckStarted = false;
  let onebotWatchStarted = false;
  let currentMode = 'chat'; // chat | closed-agent | reserved（仿真模式，由 DSH settings / state/mode.json 驱动）
  let lastMode = currentMode;
  // refreshMode() 是否已经给出过**真实**模式。启动早期 currentMode 只是初始值 'chat'，
  // 不能拿它做「要不要补发 reserved2 内部文本」这类判断。
  let modeKnown = false;
  // closed-agent 模式使用的 DSH agent preset：留空表示「用 DSH 自己声明的默认 preset」。
  // 旧版本这里硬编码 'router-standard'，但 DSH 0.1.5 已移除该 preset，硬编码会导致
  // 创建出的会话挂不上 preset，进而被 DSH 套上 standard（含本地工具）。
  let closedAgentPreset = '';
  // DSH 侧真实的 preset 清单与默认 preset：旧版本这里是硬编码的 'router-standard'，
  // 但 DSH 0.1.5 已不存在该 preset，硬编码会让 closed-agent 模式永远挂不上 preset。
  let dshPresetIds = [];        // 当前 DSH 可用的 preset id 列表（agentPresets/list）
  let dshDefaultPreset = '';    // DSH settings `agent-presets.default`，取不到时用列表里的 isDefault
  const queued = new Map(); // key -> { promptText }[]
  const queuedHintAt = new Map(); // key -> timestamp（冷却提示）
  const QUEUE_MAX = 50;
  const QUEUE_HINT_COOLDOWN_MS = 30_000;
  const queueRetries = new Map(); // key -> 连续补投失败次数（用于退避/暂停恢复）

  // 「DSH 重启中，消息已排队」提示：按会话冷却，避免恢复前后的多条消息各提示一次。
  const sendQueueHintOnce = async (key) => {
    const now = Date.now();
    if ((queuedHintAt.get(key) ?? 0) + QUEUE_HINT_COOLDOWN_MS < now) {
      queuedHintAt.set(key, now);
      await sendToQQ(key, '⏳ 系统服务重启中，消息已排队，恢复后自动处理。');
    }
  };

  // reset 竞态导致 ensureSession 抛「会话创建期间已重置」时，把消息放回队列稍后重试。
  // 已在队列中的相同文本不重复入队。
  const enqueueForRetry = (key, promptText, opts = {}) => {
    const items = queued.get(key) ?? [];
    if (!items.some((it) => it.promptText === promptText)) {
      if (items.length >= QUEUE_MAX) {
        items.shift();
        log(`队列满（${QUEUE_MAX}），丢弃最旧消息 (${key})`);
      }
      items.push({ promptText, farewell: !!opts.farewell, silent: !!opts.silent, media: opts.media ?? [], wakeReason: opts.wakeReason, promptPreview: opts.promptPreview || '' });
      queued.set(key, items);
    }
    queueRetries.delete(key); // 新消息入队视为新的机会，重置退避计数
    setTimeout(() => { flushQueue(); }, 3000);
  };

  // 从 DSH settings 读取桥接模式；命名空间未注册时回退本地 state/mode.json
  async function refreshMode({ requireOnline = false } = {}) {
    try {
      const s = unwrap(await api.settings.describe({}), 'settings.describe');
      // DSH 的默认 preset（`agent-presets` 命名空间的 default）——closed-agent 的兜底值来源
      const presetNs = s.namespaces.find((n) => n.ns === 'agent-presets');
      const defaultPreset = settingFromDshNamespace(presetNs, 'default');
      if (typeof defaultPreset === 'string' && defaultPreset) {
        dshDefaultPreset = defaultPreset;
      }
      const ns = s.namespaces.find((n) => n.ns === 'qq-mode');
      // 规范化后再比较：`simulation` 也走这里（见 MODE_INPUT_ALIASES）。
      // 读取必须 user 层优先：DSH 0.2.0-rc.2 写完 settings 后同进程内 value 不更新，
      // 只读 value 会让控制台切的模式被 5 秒轮询改回去（issue #22）。
      const fromDsh = normalizeModeInput(settingFromDshNamespace(ns, 'mode'));
      if (fromDsh) {
        currentMode = fromDsh;
        // DSH 设置页也可配置管理员 QQ；**留空表示不覆盖 config.json**
        // （见 plugins/qq-mode-console 的 schema 描述）。这里必须显式判断空串：
        // normalizeOwnerQQ('') 返回 null，若照旧 `!== undefined` 就直接赋值，
        // 设置页每次轮询都会把 config.json 里的 ownerQQ 抹成 null —— 而 5 秒一次的
        // refreshMode 会让它「几秒后必然发生」，后果是 closed-agent 谁都不放行、
        // 审批/提问永远等不到管理员回答。
        const rawOwnerValue = settingFromDshNamespace(ns, 'ownerQQ');
        if (rawOwnerValue !== undefined) {
          const rawOwner = String(rawOwnerValue ?? '').trim();
          if (rawOwner) {
            try {
              cfg.ownerQQ = normalizeOwnerQQ(rawOwner);
            } catch (error) {
              log(`DSH settings ownerQQ 无效，已忽略: ${error?.message ?? error}`);
            }
          }
        }
        // DSH 的 qq-mode schema 只有 mode / ownerQQ 两个字段，没有 closedAgentPreset；
        // 该值仍以本地 state/mode.json 为准（用 typeof 判断，允许用空串显式清空），
        // 否则这里提前 return 会让控制台的 preset 下拉变成永远不生效的死设置。
        const localPreset = readJsonSafe(path.join(STATE_DIR, 'mode.json'), null);
        if (typeof localPreset?.closedAgentPreset === 'string') {
          closedAgentPreset = localPreset.closedAgentPreset;
        }
        modeKnown = true;
        return;
      }
    } catch (error) { if (requireOnline) throw error; }
    const local = readJsonSafe(path.join(STATE_DIR, 'mode.json'), null);
    const fromLocal = local ? normalizeModeInput(local.mode) : null;
    if (fromLocal) currentMode = fromLocal;
    if (typeof local?.closedAgentPreset === 'string' && local.closedAgentPreset) {
      closedAgentPreset = local.closedAgentPreset;
    }
    modeKnown = true;
  }

  /** 拉取 DSH 当前可用的 agent preset 清单（供控制台下拉与 closed-agent 兜底使用）。 */
  async function refreshPresetList({ requireOnline = false } = {}) {
    try {
      const { presets: list } = unwrap(await api.agentPresets.list({}), 'agentPresets.list');
      if (requireOnline && list.length === 0) throw new Error('DSH preset 清单为空，暂不恢复会话');
      dshPresetIds = list.map((p) => String(p.id));
      if (!dshDefaultPreset) {
        const marked = list.find((p) => p.isDefault === true);
        if (marked) dshDefaultPreset = String(marked.id);
      }
    } catch (error) {
      if (requireOnline) throw error;
      log(`获取 DSH preset 列表失败：${error?.message ?? error}（会话将按配置的 preset 尝试创建）`);
    }
  }

  /** 当前模式是否允许该会话进入 */
  function modeAllowed(key, kind, id, cfg, mode, platform = '') {
    if (mode === 'closed-agent') {
      // 封闭 agent 模式：仅 owner QQ 私聊
      return isOwnerQqSessionKey(key);
    }
    const parsed = parsePlatformKey(key);
    const effPlat = platform || parsed?.platform || '';
    // chat / reserved / reserved2（仿真模式，按显式/已解析平台匹配白名单）
    return allowed(kind, id, cfg, effPlat);
  }

  /**
   * 解析一个 preset 名。
   *
   * strict=false（closed-agent，仅 owner 私聊）：名字不可用时回退到 DSH 默认 preset ——
   *   那里本来就用完整工具面，回退不构成提权。
   * strict=true（chat / reserved / reserved2，会话可能属于 QQ 群）：名字不可用时返回 ''，
   *   表示「没有可安全使用的 preset」，由调用方拒绝建会话（fail-closed）。
   *   **绝不能回退到 DSH 默认 preset（standard）**：standard 含 bash/文件读写等本地工具，
   *   一旦套在群聊会话上，群友即可驱动一个能操作本机的 agent（见 RULES.md「无本地工具」）。
   */
  function resolvePresetName(name, { strict = false } = {}) {
    const wanted = String(name ?? '').trim();
    if (!wanted) return strict ? '' : (dshDefaultPreset || '');
    // DSH 可能接受未知 preset 并套用默认值；清单未知时也必须 fail-closed。
    if (dshPresetIds.length === 0) return strict ? '' : wanted;
    if (dshPresetIds.includes(wanted)) return wanted;
    log(`⚠️ preset "${wanted}" 不在 DSH 可用清单（${dshPresetIds.join(', ')}）中`);
    if (strict) {
      log(`⛔ 群聊/仿真会话缺少 preset "${wanted}"，拒绝回退到 DSH 默认 preset（会把本地工具暴露给 QQ 群）；请运行 node scripts/setup-dsh.mjs 并重启 DSH`);
      return '';
    }
    return dshDefaultPreset || '';
  }

  /** 当前模式下的会话预设；返回 undefined 表示「该模式下没有可安全使用的 preset」 */
  function modePreset(key, mode, cfg) {
    if (mode === 'closed-agent') {
      const chosen = resolvePresetName(closedAgentPreset);
      if (!chosen) log('⚠️ 无法确定 closed-agent 的 preset（DSH preset 清单未知），将按 DSH 默认 preset 建会话');
      return chosen || undefined;
    }
    // 二代仿真模式优先使用 socialV2.agentPreset；未配置时回退到默认聊天预设。
    // 非 closed-agent 一律 strict：宁可建不出会话，也不给群聊套上带本地工具的默认 preset。
    const wanted = mode === 'reserved2' ? (cfg.socialV2?.agentPreset || cfg.agentPreset) : cfg.agentPreset;
    return resolvePresetName(wanted, { strict: true }) || undefined;
  }

  /** 判断一个会话 key 是否仍被当前模式/白名单允许（供唤醒调度与 HTTP 路由共用）。 */
  function isSessionAllowedInCurrentMode(key) {
    const parsed = parsePlatformKey(key);
    if (!parsed) return false;
    if (!parsed.explicit) {
      const res = resolveLegacyBareKey(key, {
        qqGroups: qqEntityIds.groups,
        qqFriends: qqEntityIds.friends,
        wechatGroups: wechatEntityIds.groups,
        wechatFriends: wechatEntityIds.friends,
      });
      if (res.status === 'ambiguous') return false;
      return modeAllowed(key, parsed.kind, parsed.id, cfg, currentMode, res.platform || '');
    }
    return modeAllowed(key, parsed.kind, parsed.id, cfg, currentMode, parsed.platform);
  }

  function sessionPolicy(key) {
    return JSON.stringify([currentMode, modePreset(key, currentMode, cfg) ?? '', currentMode === 'closed-agent' ? cfg.ownerQQ : null]);
  }

  function isCurrentSession(key, sessionId) {
    return isSessionAllowedInCurrentMode(key) && state.sessions[key] === sessionId
      && state.sessionPolicies[key] === sessionPolicy(key);
  }

  /**
   * 让 DSH 停下一个已经不再属于桥接的会话：先清队列再取消在途 turn，最后归档。
   * 拆出来是因为所有「撤销映射」的路径都必须做同样的事（retireSession / session-reset /
   * workspace-reset / reset，以及控制台的二代状态重置）—— 少一处就会留下
   * 「DSH 还在烧 token、桥接已经收不到也发不出」的静默黑洞。
   */
  function stopRetiredSessionWork(sessionId, key = '') {
    void (async () => {
      try { await withTimeout(api.stopSessionWork(sessionId), DSH_CONTROL_TIMEOUT_MS, 'stopSessionWork'); }
      catch (error) { log(`⚠️ 停止旧会话失败 ${key}：${error?.message ?? error}；本地映射已撤销，请在 DSH 检查旧任务`); }
      try { await withTimeout(api.workspace.archiveSession({ sessionId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession'); }
      catch (error) { log(`归档失效会话失败 ${key}: ${error?.message ?? error}`); }
    })();
  }

  /**
   * 清掉「按会话 key 记账」的内存态。
   *
   * 为什么单独抽出来：这些 Map/Set 分散在文件各处，退役路径（retireSession）、
   * 手动重置（/api/session/reset、/reset、workspace reset）、二代状态重置
   * 各自只清了其中一部分 —— 于是「哪个 key 清哪个不清」完全靠人记。
   * 结果是有界但真实的慢性泄漏：被移出白名单的会话，其 lastSendFailed、
   * 限流时间戳会一直留在内存里。所有撤销会话映射的路径都必须调用这里。
   */
  function forgetConversationCaches(key) {
    lastSendFailed.delete(key);
    activeWaits.delete(key);
    queuedHintAt.delete(key);
    slangSubmitTimes.delete(key);
    feedbackTimes.delete(key);
    turnNoticeTimes.delete(key);
    wakeConfigMissCount.delete(key);
    wakeConfigUpdatedKeys.delete(key);
    markReadCalledKeys.delete(key);
    genericWakeCounter.delete(key);
    genericChannelLocks.delete(key);
  }

  function retireSession(key) {
    const sessionId = state.sessions[key];
    delete state.sessions[key];
    delete state.sessionPolicies[key];
    // 按 key 记账的内存态在**有映射和无映射时都要清**：一条被移出白名单、
    // 但从未成功建过会话的 key 同样会留下限流时间戳与失败标记。
    forgetConversationCaches(key);
    if (!sessionId) return;
    reverse.delete(sessionId);
    forgetDeliveryCursor(sessionId);
    collectors.delete(sessionId);
    sessionModels.delete(sessionId);
    modelAppliedSessions.delete(sessionId);
    sendToolSucceededSessions.delete(sessionId);
    pendingSendToolCalls.delete(sessionId);
    v2TurnStartAt.delete(sessionId);
    turnLeaseNoted.delete(sessionId);
    toolCallNames.delete(sessionId);
    social.silentTurns.delete(sessionId);
    social.exitingSessions.delete(sessionId);
    // 退役的会话要退订：否则 _desiredFollows 只增不减，每次重连都会为它重开一条
    // follow 流并重发一整份历史快照（内存与重连延迟都随会话数线性增长）。
    api.events.forget?.(sessionId);
    const entry = pending.get(key);
    if (entry) { clearTimeout(entry.timer); void cancelPendingEntry(entry).catch(() => {}); }
    pending.delete(key);
    clearSocialV2Timers(key);
    cancelSocialTimers(key);
    disarmPendingWakeLease(key);
    pendingWakeKeys.delete(key);
    const st = socialV2.conversations.get(key);
    if (st) {
      // 保留旧 token 在脱敏集合中，但撤销它的调用权限。
      st.agentToken = crypto.randomBytes(24).toString('hex');
      rememberAgentToken(key, st.agentToken);
      st.bootstrapSent = false;
      st.modelSeenSeqs = new Set();
    }
    saveState();
    saveSocialV2State();
    stopRetiredSessionWork(sessionId, key);
    log(`会话权限已变化，停用旧映射 ${key} -> ${sessionId}`);
  }

  function reconcileSessionPolicies() {
    // DSH preset 清单未知时**绝不能**做退役判定。
    //
    // 为什么：`sessionPolicy()` 包含 `modePreset()` 的结果，而 `modePreset()` 依赖
    // `dshPresetIds`（来自 DSH 的 `agentPresets/list`）。启动瞬间或一次瞬时失败时
    // 这个清单可能是空的，`resolvePresetName(strict)` 于是返回 ''，算出来的策略就变成
    // `["reserved2","",null]` —— 与已存的 `["reserved2","qq-chat-v2",null]` 不等，
    // 于是**所有** QQ 会话在这一个 tick 里被集体退役：DSH 会话被停掉归档、agentToken 轮换、
    // 映射删除，每个群的上下文全丢，日志里只有一句「会话权限已变化」。
    // 一次网络抖动换来全体失忆，代价完全不成比例。清单为空时宁可不判定，等下一轮。
    if (dshPresetIds.length === 0) return;
    for (const [key, sessionId] of Object.entries(state.sessions)) {
      if (!isCurrentSession(key, sessionId)) retireSession(key);
    }
  }

  let flushingQueue = false;
  let flushQueueAgain = false;
  const flushQueue = async () => {
    // 尾沿重跑：单飞锁只是「别并发跑」，不能把后来的请求直接丢掉。
    // 旧写法在 flush 正在 await 时（一次失败可能卡上 60 秒）把重试定时器的调用直接 return，
    // 于是**再也没有人重新排一次 flush**，队列里的消息会一直躺到下次收到新消息为止。
    if (flushingQueue) { flushQueueAgain = true; return; }
    flushingQueue = true;
    try {
      const entries = [...queued.entries()];
      queued.clear();
      for (const [key, items] of entries) {
        let sent = 0;
        let failed = 0;
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          try {
            const partsFlush = parsePlatformKey(key);
            if (!partsFlush) continue;
            const kind = partsFlush.kind;
            const id = Number(partsFlush.id);
            if (!modeAllowed(key, kind, id, cfg, currentMode, partsFlush.platform)) {
              log(`补投跳过未授权会话 ${key}（当前模式 ${currentMode}）`);
              continue;
            }
            const result = await deliverPrompt(key, item.promptText, { farewell: item.farewell, silent: item.silent, media: item.media ?? [], wakeReason: item.wakeReason, promptPreview: item.promptPreview || '' });
            if (!result.ok) {
              log(`补投失败 ${key}: ${result.error || '未知错误'}`);
              failed += 1;
              const rest = items.slice(i);
              const existing = queued.get(key) ?? [];
              queued.set(key, rest.concat(existing));
              break;
            }
            queueRetries.delete(key);
            sent += 1;
          } catch (error) {
            log(`补投异常 ${key}: ${error?.message ?? error}`);
            failed += 1;
            // 当前项 + 剩余项整体放回，避免丢失；旧消息优先
            const rest = items.slice(i);
            const existing = queued.get(key) ?? [];
            queued.set(key, rest.concat(existing));
            break;
          }
        }
        log(`已补投 ${key}: 成功 ${sent} 条，失败 ${failed} 条`);
        if (failed > 0) {
          const retries = (queueRetries.get(key) ?? 0) + 1;
          queueRetries.set(key, retries);
          if (retries > 5) {
            log(`补投持续失败，暂停快速重试，队列保留 (${key})，60 秒后恢复一次`);
            setTimeout(() => {
              queueRetries.delete(key);
              flushQueue();
            }, 60000);
          } else {
            const delay = Math.min(3000 * Math.pow(2, retries - 1), 60000);
            setTimeout(() => { flushQueue(); }, delay);
          }
        }
      }
    } finally {
      flushingQueue = false;
      if (flushQueueAgain) {
        flushQueueAgain = false;
        // 队列里还有东西才继续；用 setTimeout 让出一次事件循环，避免同步递归。
        if (queued.size > 0) setTimeout(() => { flushQueue(); }, 200);
      }
    }
  };
  // DSH 端点自愈：桌面版（Electron）用 `--port 0` 启动 Web 宿主，**每次启动端口都变**
  // （实测 65292 / 55279 / 61981 / 50996），而 config.json 的 dsh.baseUrl 是固定值。
  // 不修这一条的话：用户重启一次 DSH，桥接就永远停在「⚠️ DSH 不可用（重启中？）」，
  // QQ 侧表现为完全不回消息，日志里也不会出现任何 401（地址是死的，请求根本没到 DSH）。
  // 只在探活**失败**时触发：成功路径一个额外请求都不发。见 src/dsh-endpoint.js。
  const DSH_REDISCOVER_COOLDOWN_MS = 30 * 1000;
  let dshRediscoverAfter = 0;
  const rediscoverDshBase = async () => false;
  const isAgyEngineReady = (live) => {
    if (!live) return false;
    const m = live.backendMode || 'auto';
    if (m === 'client-ls') return Boolean(live.clientLsConnected);
    if (m === 'agy-cli') return Boolean(live.binaryExists);
    return Boolean(live.clientLsConnected || live.binaryExists);
  };
  let dshCheckBusy = false;
  const checkDsh = async () => {
    if (dshCheckBusy) return;
    dshCheckBusy = true;
    try {
      await runCheckDshOnce();
    } finally {
      dshCheckBusy = false;
    }
  };
  const runCheckDshOnce = async () => {
    let ok = false;
    let agyLive = null;
    if (isAgyBackend) {
      try { await api.refreshClientLsStatus?.({ force: false }); } catch {}
      agyLive = api.getLiveStatus?.() ?? null;
      ok = isAgyEngineReady(agyLive);
    } else {
      try {
        await api.settings.describe({});
        ok = true;
      } catch {}
      // 配置里的地址探不通时，先试着找出「真正在跑的那个 DSH」，再下不可用的结论。
      if (!ok && await rediscoverDshBase()) {
        try {
          await api.settings.describe({});
          ok = true;
        } catch {}
      }
    }
    if (ok) {
      await refreshMode();
      // DSH 起来后拉一次 preset 清单；DSH 重启（dshReady 由 false 变 true）时再拉一次。
      if (!dshReady || dshPresetIds.length === 0) {
        try { await refreshPresetList(); } catch {}
      }
      reconcileSessionPolicies();
      if (!dshReady) {
        dshReady = true;
        lastMode = currentMode;
        if (isAgyBackend) {
          const engDesc = agyLive?.backend === 'client-ls'
            ? `客户端内置引擎 (${agyLive.clientLsAddress || '本地连接'})`
            : 'AGY CLI';
          log(`Antigravity 后端已就绪（引擎: ${engDesc}，模型: ${cfg.agy.model}，思考强度: ${cfg.agy.effort}，模式: ${currentMode}）`);
        } else {
          log(`DSH 已就绪（模式: ${currentMode}）`);
        }
        if (currentMode === 'reserved2') {
          // 首次确定模式为 reserved2 后再恢复持久化的有限睡眠定时器，
          // 避免在 initial chat 模式下设置定时器导致 timeout 唤醒被模式守卫吞掉。
          for (const key of socialV2.conversations.keys()) {
            setupSleepTimerV2(key);
          }
          syncProactiveTimersV2();
          triggerOwnerStartupProactiveCheckV2('dsh_ready');
          log('桥接模式已确定为 reserved2，恢复有限睡眠定时器');
        }
        try { await flushQueue(); } catch (error) { log('补投队列异常:', error?.message ?? error); }
        // DSH 恢复后，把离线期间攒下的黑话学习窗口补触发
        for (const key of [...slangWindows.keys()]) maybeQueueSlangExtraction(key);
      } else if (currentMode !== lastMode) {
        if (lastMode === 'reserved' && currentMode !== 'reserved') {
          cleanupSocialForModeChange();
          log('桥接模式已离开一代仿真模式，清理社交状态');
        }
        if (lastMode === 'reserved2' && currentMode !== 'reserved2') {
          clearAllSocialV2Timers();
          drainAllPromptQueues('模式切换，已取消排队中的投递');
          log('桥接模式已离开二代仿真模式，清理 reserved2 定时器与排队投递');
        }
        if (currentMode === 'reserved2' && lastMode !== 'reserved2') {
          for (const key of socialV2.conversations.keys()) {
            setupSleepTimerV2(key);
          }
          syncProactiveTimersV2();
          log('桥接模式已进入二代仿真模式，重建有限睡眠定时器');
        }
        log(`桥接模式已切换为: ${currentMode}`);
        lastMode = currentMode;
      }
      // 启动早期到达的快照在模式未知时只暂存；模式/会话策略确定后再决定是否补发。
      void replayDeferredDeliveries();
    } else if (dshReady) {
      dshReady = false;
      if (isAgyBackend) {
        log('⚠️ Antigravity 推理引擎暂不可用（请保持反重力客户端开启或配置 agy CLI），QQ 消息将入队等待');
      } else {
        log('⚠️ DSH 不可用（重启中？），QQ 消息将入队等待');
      }
    }
  };
  function startDshWatch() {
    if (dshCheckStarted) return;
    dshCheckStarted = true;
    void checkDsh().catch(() => {});
    const timer = setInterval(() => {
      void checkDsh().catch(() => {});
    }, 5000);
    timer.unref?.();
  }

  // ── 通用 OneBot v11 机器人连接健康监测（QQ 主通道 + 微信并发双通道） ────
  let wechatBot = null;
  let wechatLauncher = null;
  let consoleServerRef = null;
  const sessionTransportMap = new Map();
  const qqEntityIds = { groups: new Set(), friends: new Set() };
  const wechatEntityIds = { groups: new Set(), friends: new Set() };
  const wechatHealth = {
    connected: false,
    accountOnline: null,
    selfId: '',
    nickname: '',
    lastPacketAt: 0,
    lastError: '',
  };

  function resolveSessionPlatform(key) {
    const k = String(key || '').trim();
    const parsed = parsePlatformKey(k);
    if (!parsed) return { ok: false, status: 'invalid', platform: '', key: null, parsed: null };
    if (parsed.explicit) {
      return { ok: true, status: 'explicit', platform: parsed.platform, key: parsed.key, parsed };
    }
    const mapped = sessionTransportMap.get(k);
    if (mapped === 'qq' || mapped === 'wechat') {
      const oppositeHas = mapped === 'qq'
        ? (parsed.kind === 'group' ? wechatEntityIds.groups.has(parsed.id) : wechatEntityIds.friends.has(parsed.id))
        : (parsed.kind === 'group' ? qqEntityIds.groups.has(parsed.id) : qqEntityIds.friends.has(parsed.id));
      if (!oppositeHas) {
        return { ok: true, status: 'mapped', platform: mapped, key: makePlatformKey(mapped, parsed.kind, parsed.id), parsed };
      }
      return { ok: false, status: 'ambiguous', platform: '', key: null, parsed };
    }
    return resolveLegacyBareKey(k, {
      qqGroups: qqEntityIds.groups,
      qqFriends: qqEntityIds.friends,
      wechatGroups: wechatEntityIds.groups,
      wechatFriends: wechatEntityIds.friends,
    });
  }

  function isWechatKey(key) {
    const res = resolveSessionPlatform(key);
    return Boolean(res.ok && res.platform === 'wechat');
  }

  function getBotForKey(key) {
    const res = resolveSessionPlatform(key);
    if (!res.ok) {
      const err = new Error(`会话 key 缺少有效平台命名空间或存在双平台撞号，已拒绝路由: ${String(key ?? '')} (${res.status})`);
      err.statusCode = 400;
      throw err;
    }
    if (res.platform === 'wechat') {
      if (!wechatBot) {
        const err = new Error('微信通道未就绪，已拒绝回落到 QQ 通道');
        err.statusCode = 503;
        throw err;
      }
      return wechatBot;
    }
    return bot;
  }

  function resolveWechatLauncherConfig(boundPortOverride = null) {
    const portNow = Number(boundPortOverride) || consoleServerRef?.address()?.port || cfg.consolePort || 3120;
    const wc = normalizeWechatConfig(cfg.wechat ?? {});
    const baseLauncher = normalizeOneBotLauncherConfig(wc.launcher ?? DEFAULT_ONEBOT_LAUNCHER_CONFIG);
    if (baseLauncher.executablePath) {
      return {
        ...baseLauncher,
        enabled: Boolean(wc.enabled && wc.autoStart),
      };
    }
    const bridgeScript = path.resolve(CODE_ROOT, 'sidecars', 'wechat-bridge', 'bridge.mjs');
    const q = (s) => (/\s/.test(s) ? `"${s}"` : s);
    const argsParts = [
      q(bridgeScript),
      '--mode', 'auto',
      '--ws-url', `ws://127.0.0.1:${portNow}${wc.reversePath}`,
      '--state-dir', q(STATE_DIR),
      '--config-file', q(path.join(ROOT, 'config.json')),
      '--self-name', q(wc.selfName || '微信哈基米'),
    ];
    if (wc.watch) {
      argsParts.push('--watch', q(wc.watch));
    }
    return {
      ...baseLauncher,
      enabled: Boolean(wc.enabled && wc.autoStart),
      autoRestart: baseLauncher.autoRestart !== false,
      executablePath: resolveNodeRuntimeExecutable().command,
      args: argsParts.join(' '),
      cwd: path.dirname(bridgeScript),
    };
  }

  function wechatHealthSnapshot() {
    const portNow = consoleServerRef?.address()?.port ?? cfg.consolePort ?? 3120;
    const wc = normalizeWechatConfig(cfg.wechat ?? {});
    return {
      enabled: Boolean(wc.enabled),
      autoStart: Boolean(wc.autoStart),
      connected: Boolean(wechatBot?.isConnected ?? wechatHealth.connected),
      accountOnline: wechatHealth.accountOnline,
      selfId: wechatBot?.selfInfo?.user_id != null ? String(wechatBot.selfInfo.user_id) : (wechatHealth.selfId || ''),
      nickname: wechatBot?.selfInfo?.nickname ? String(wechatBot.selfInfo.nickname) : (wechatHealth.nickname || ''),
      lastPacketAt: wechatHealth.lastPacketAt || 0,
      lastError: wechatHealth.lastError || wechatBot?.lastError || '',
      reversePath: wc.reversePath,
      wsUrl: `ws://127.0.0.1:${portNow}${wc.reversePath}`,
      launcher: wechatLauncher ? wechatLauncher.getStatus() : { running: false, pid: null, logCount: 0 },
    };
  }

  const ONEBOT_STATUS_POLL_MS = 60_000;
  const onebotHealth = {
    connected: false,
    lastPacketAt: 0,
    lastPacketKind: '',
    accountOnline: null,
    good: null,
    goodSource: '',
    goodError: '',
    goodCheckedAt: 0,
    degraded: false,
    reason: '',
  };

  function noteUpstreamPacket(kind) {
    onebotHealth.lastPacketAt = Date.now();
    onebotHealth.lastPacketKind = String(kind ?? '');
  }

  function noteReceiveHealth(good, source) {
    if (typeof good !== 'boolean') return;
    onebotHealth.good = good;
    onebotHealth.goodSource = source;
    onebotHealth.goodError = '';
    onebotHealth.goodCheckedAt = Date.now();
  }

  function onebotHealthSnapshot() {
    const now = Date.now();
    const silenceWarnMs = Math.max(60_000, Number(cfg.onebot?.silenceWarnMs) || 10 * 60_000);
    const agoMs = onebotHealth.lastPacketAt ? now - onebotHealth.lastPacketAt : null;
    const silent = onebotHealth.connected && onebotHealth.lastPacketAt > 0 && agoMs > silenceWarnMs;
    // SnowLuma 在群聊安静超过 105 秒无新消息时会临时上报 `{ online: true, good: false }`（receive path stale），
    // 这并非掉线，只要连接不断且 online !== false 就不应触发「账号离线」假警报刷屏。
    const confirmed = onebotHealth.accountOnline === false
      || (!onebotHealth.connected && onebotHealth.good === false);
    let hint = null;
    if (confirmed) {
      hint = 'OneBot 机器人自报账号已离线（online=false），请检查机器人客户端登录状态。';
    } else if (silent) {
      hint = `已连接但 ${Math.round(agoMs / 60000)} 分钟未收到任何事件或心跳包，请检查 OneBot 机器人的心跳开关与在线状态。`;
    } else if (onebotHealth.hint) {
      hint = onebotHealth.hint;
    }
    return {
      connected: Boolean(onebotHealth.connected),
      mode: cfg.onebot?.mode || 'ws-reverse',
      preset: cfg.onebot?.preset || 'napcat-reverse',
      accountOnline: onebotHealth.accountOnline,
      good: onebotHealth.good,
      goodSource: onebotHealth.goodSource || null,
      goodError: onebotHealth.goodError || null,
      lastPacketAgoMs: agoMs,
      lastPacketKind: onebotHealth.lastPacketKind || null,
      silent,
      degraded: confirmed || silent,
      hint,
      self: bot?.selfInfo || (selfUserId ? { user_id: selfUserId, nickname: selfDisplayName } : null),
      implementation: bot?.peerImplementation || null,
    };
  }

  function reportOnebotHealth() {
    const snap = onebotHealthSnapshot();
    if (snap.degraded && !onebotHealth.degraded) {
      onebotHealth.degraded = true;
      onebotHealth.reason = snap.hint ?? '';
      log(`⚠️ OneBot 网关状态告警：${snap.hint}`);
    } else if (!snap.degraded && onebotHealth.degraded) {
      onebotHealth.degraded = false;
      onebotHealth.reason = '';
      log('✅ OneBot 网关状态已恢复正常');
    }
  }

  async function pollOnebotStatus() {
    if (!bot?.isConnected && !cfg.onebot?.httpUrl) return;
    const pollEpoch = Number(bot?._connectionEpoch ?? 0);
    const isStaleEpoch = () => Number(bot?._connectionEpoch ?? 0) !== pollEpoch;
    try {
      const statusData = await bot.getStatus({ timeoutMs: 6000 });
      if (isStaleEpoch()) return;
      if (statusData && typeof statusData === 'object') {
        if (typeof statusData.good === 'boolean') noteReceiveHealth(statusData.good, 'get_status');
        if (typeof statusData.online === 'boolean') onebotHealth.accountOnline = statusData.online;
      }
      if (!bot.selfInfo || !bot.peerImplementation) {
        await bot._refreshPeerMetadata?.();
        if (isStaleEpoch()) return;
      }
    } catch (error) {
      if (isStaleEpoch()) return;
      onebotHealth.goodError = error?.message ?? String(error);
    }
    if (isStaleEpoch()) return;
    onebotHealth.goodCheckedAt = Date.now();
    reportOnebotHealth();
  }

  function startOnebotWatch() {
    if (onebotWatchStarted) return;
    onebotWatchStarted = true;
    setTimeout(() => { void pollOnebotStatus(); }, 4000);
    setInterval(() => { void pollOnebotStatus(); }, ONEBOT_STATUS_POLL_MS);
    setInterval(reportOnebotHealth, 30_000);
  }

  // ── 本地控制台（独立 Web 面板，不依赖 DSH WebUI） ───────────────────────────
  // 模式/角色/静默状态都存 state/*.json，桥接即时感知；此服务只读写这些文件。
  function v2ToolEnabled(flag) {
    return cfg.socialV2?.tools?.[flag] !== false;
  }

  const CONTACTS_CACHE_FILE = path.join(STATE_DIR, 'contacts-cache.json');
  const WECHAT_ID_MAP_FILE = path.join(STATE_DIR, 'wechat-id-map.json');
  const memContactsCache = {
    at: 0,
    hydrated: false,
    friends: [],
    groups: [],
    friendMap: new Map(),
    groupMap: new Map(),
    friendPlatformMap: new Map(),
    groupPlatformMap: new Map(),
    dismissedFriendUids: new Set(),
    quarantinedContacts: [],
  };

  function seedWechatEntityIdsFromIdMap() {
    const idMapData = readJsonSafe(WECHAT_ID_MAP_FILE, null);
    const entries = idMapData?.entries;
    if (!entries || typeof entries !== 'object') return;
    for (const [k, item] of Object.entries(entries)) {
      if (!item || typeof item !== 'object') continue;
      const numId = String(item.id ?? '').trim();
      if (!/^\d+$/.test(numId)) continue;
      const isGroup = item.is_group === true || String(k).startsWith('g:');
      if (isGroup) wechatEntityIds.groups.add(numId);
      else wechatEntityIds.friends.add(numId);
    }
  }

  function persistContactsCacheSnapshot() {
    try {
      atomicWriteJson(CONTACTS_CACHE_FILE, {
        updatedAt: Date.now(),
        friends: memContactsCache.friends,
        groups: [...memContactsCache.groupPlatformMap.entries()].map(([ck, group_name]) => {
          const sep = ck.indexOf(':');
          const platform = sep > 0 ? ck.slice(0, sep) : 'qq';
          const group_id = sep > 0 ? ck.slice(sep + 1) : ck;
          return {
            group_id,
            group_name,
            platform,
            sessionKey: `${platform}:group:${group_id}`,
          };
        }),
        dismissedFriendUids: [...memContactsCache.dismissedFriendUids],
        qqGroups: [...qqEntityIds.groups],
        qqFriends: [...qqEntityIds.friends],
        wechatGroups: [...wechatEntityIds.groups],
        wechatFriends: [...wechatEntityIds.friends],
        quarantinedContacts: memContactsCache.quarantinedContacts,
      });
    } catch {}
  }

  function friendsListChanged(prevList, nextList) {
    if (prevList.length !== nextList.length) return true;
    for (let i = 0; i < nextList.length; i += 1) {
      const a = prevList[i];
      const b = nextList[i];
      if (
        !a || !b
        || a.user_id !== b.user_id
        || (a.platform || '') !== (b.platform || '')
        || a.nickname !== b.nickname
        || a.remark !== b.remark
      ) {
        return true;
      }
    }
    return false;
  }

  function applyContactsSnapshot({ friends = null, groups = null, dismissedFriendUids = null, persist = true } = {}) {
    let changed = false;
    if (Array.isArray(friends)) {
      const nextFriends = [];
      const nextFriendPlatMap = new Map();
      const uidCounts = new Map();
      for (const f of filterRealFriends(friends)) {
        const uid = String(f?.user_id ?? '').trim();
        if (!uid) continue;
        const pRaw = String(f?.platform ?? '').trim().toLowerCase();
        const platform = SUPPORTED_PLATFORMS.includes(pRaw) ? pRaw : 'qq';
        const cKey = contactCompositeKey(platform, uid);
        if (!cKey || nextFriendPlatMap.has(cKey)) continue;
        if (platform === 'qq') qqEntityIds.friends.add(uid);
        else if (platform === 'wechat') wechatEntityIds.friends.add(uid);
        const info = {
          user_id: uid,
          platform,
          contactKey: cKey,
          sessionKey: makePlatformKey(platform, 'private', uid),
          nickname: sanitizeDisplayName(f?.nickname ?? '', 40),
          remark: sanitizeDisplayName(f?.remark ?? '', 40),
        };
        nextFriends.push(info);
        nextFriendPlatMap.set(cKey, info);
        uidCounts.set(uid, (uidCounts.get(uid) || 0) + 1);
      }
      const nextFriendMap = new Map();
      for (const info of nextFriends) {
        // 仅在单一平台存在且无撞号时写入裸 ID 兜底索引，防止 QQ/微信撞号互相覆盖
        if ((uidCounts.get(info.user_id) || 0) === 1) {
          nextFriendMap.set(info.user_id, info);
        }
      }
      if (friendsListChanged(memContactsCache.friends, nextFriends)) {
        memContactsCache.friends = nextFriends;
        memContactsCache.friendPlatformMap = nextFriendPlatMap;
        memContactsCache.friendMap = nextFriendMap;
        changed = true;
      }
    }
    if (Array.isArray(groups) && groups.length > 0) {
      const nextGroups = [];
      const nextGroupPlatMap = new Map();
      const gidCounts = new Map();
      for (const g of groups) {
        const gid = String(g?.group_id ?? '').trim();
        if (!gid) continue;
        const pRaw = String(g?.platform ?? '').trim().toLowerCase();
        const platform = SUPPORTED_PLATFORMS.includes(pRaw) ? pRaw : 'qq';
        const cKey = contactCompositeKey(platform, gid);
        const gName = sanitizeDisplayName(g?.group_name ?? '', 50);
        if (platform === 'qq') qqEntityIds.groups.add(gid);
        else if (platform === 'wechat') wechatEntityIds.groups.add(gid);
        if (!gName || !cKey || nextGroupPlatMap.has(cKey)) continue;
        nextGroupPlatMap.set(cKey, gName);
        nextGroups.push({
          group_id: gid,
          group_name: gName,
          platform,
          contactKey: cKey,
          sessionKey: makePlatformKey(platform, 'group', gid),
        });
        gidCounts.set(gid, (gidCounts.get(gid) || 0) + 1);
      }
      const nextGroupMap = new Map();
      for (const g of nextGroups) {
        if ((gidCounts.get(g.group_id) || 0) === 1) {
          nextGroupMap.set(g.group_id, g.group_name);
        }
      }
      if (nextGroupPlatMap.size > 0) {
        memContactsCache.groups = nextGroups;
        memContactsCache.groupPlatformMap = nextGroupPlatMap;
        memContactsCache.groupMap = nextGroupMap;
        changed = true;
      }
    }
    if (Array.isArray(dismissedFriendUids)) {
      const nextDismissed = new Set(
        dismissedFriendUids.map((u) => String(u ?? '').trim()).filter(Boolean),
      );
      const sameSize = nextDismissed.size === memContactsCache.dismissedFriendUids.size;
      const allMatch = sameSize && [...nextDismissed].every((u) => memContactsCache.dismissedFriendUids.has(u));
      if (!allMatch) {
        memContactsCache.dismissedFriendUids = nextDismissed;
        changed = true;
      }
    }
    if (changed && persist) {
      persistContactsCacheSnapshot();
    }
    return changed;
  }

  function seedContactsCacheFromDisk() {
    if (memContactsCache.hydrated) return;
    memContactsCache.hydrated = true;
    seedWechatEntityIdsFromIdMap();
    const saved = readJsonSafe(CONTACTS_CACHE_FILE, null);
    if (saved && typeof saved === 'object') {
      if (Array.isArray(saved.qqGroups)) {
        for (const gid of saved.qqGroups) {
          const clean = String(gid ?? '').trim();
          if (clean) qqEntityIds.groups.add(clean);
        }
      }
      if (Array.isArray(saved.qqFriends)) {
        for (const uid of saved.qqFriends) {
          const clean = String(uid ?? '').trim();
          if (clean) qqEntityIds.friends.add(clean);
        }
      }
      if (Array.isArray(saved.wechatGroups)) {
        for (const gid of saved.wechatGroups) {
          const clean = String(gid ?? '').trim();
          if (clean) wechatEntityIds.groups.add(clean);
        }
      }
      if (Array.isArray(saved.wechatFriends)) {
        for (const uid of saved.wechatFriends) {
          const clean = String(uid ?? '').trim();
          if (clean) wechatEntityIds.friends.add(clean);
        }
      }
      const quarantined = [];
      const rawFriends = Array.isArray(saved.friends) ? saved.friends : null;
      const hadVirtualFriends = Boolean(rawFriends && filterRealFriends(rawFriends).length !== rawFriends.length);
      const resolvedFriends = rawFriends ? [] : null;
      if (rawFriends) {
        for (const f of filterRealFriends(rawFriends)) {
          const uid = String(f?.user_id ?? '').trim();
          if (!uid) continue;
          const pRaw = String(f?.platform ?? '').trim().toLowerCase();
          if (SUPPORTED_PLATFORMS.includes(pRaw)) {
            resolvedFriends.push({ ...f, platform: pRaw });
            continue;
          }
          const inQq = qqEntityIds.friends.has(uid);
          const inWx = wechatEntityIds.friends.has(uid);
          if (inWx && !inQq) {
            resolvedFriends.push({ ...f, platform: 'wechat' });
          } else if (inQq && !inWx) {
            resolvedFriends.push({ ...f, platform: 'qq' });
          } else {
            // 无法确定归属平台或双平台撞号：隔离，绝不默默猜测
            quarantined.push({ kind: 'friend', id: uid, reason: (inQq && inWx) ? 'ambiguous' : 'unknown', nickname: sanitizeDisplayName(f?.nickname ?? '', 40) });
          }
        }
      }
      const rawGroups = Array.isArray(saved.groups) ? saved.groups : null;
      const resolvedGroups = rawGroups ? [] : null;
      if (rawGroups) {
        for (const g of rawGroups) {
          const gid = String(g?.group_id ?? '').trim();
          if (!gid) continue;
          const pRaw = String(g?.platform ?? '').trim().toLowerCase();
          if (SUPPORTED_PLATFORMS.includes(pRaw)) {
            resolvedGroups.push({ ...g, platform: pRaw });
            continue;
          }
          const inQq = qqEntityIds.groups.has(gid);
          const inWx = wechatEntityIds.groups.has(gid);
          if (inWx && !inQq) {
            resolvedGroups.push({ ...g, platform: 'wechat' });
          } else if (inQq && !inWx) {
            resolvedGroups.push({ ...g, platform: 'qq' });
          } else {
            quarantined.push({ kind: 'group', id: gid, reason: (inQq && inWx) ? 'ambiguous' : 'unknown', group_name: sanitizeDisplayName(g?.group_name ?? '', 50) });
          }
        }
      }
      memContactsCache.quarantinedContacts = quarantined;
      applyContactsSnapshot({
        friends: resolvedFriends,
        groups: resolvedGroups,
        dismissedFriendUids: Array.isArray(saved.dismissedFriendUids) ? saved.dismissedFriendUids : null,
        persist: hadVirtualFriends || quarantined.length > 0,
      });
    }
  }

  function startConsoleServer() {
    const port = cfg.consolePort ?? 3100;
    // 控制台鉴权：优先用 config.consoleToken，未配置则自动生成并持久化，不再默认无鉴权。
    // 使用 let 以便控制台内手动修改令牌后热更新。
    const configuredToken = String(cfg.consoleToken ?? '').trim();
    const tokenValid = configuredToken.length >= 16 && configuredToken.length <= 128 && /^[A-Za-z0-9_-]+$/.test(configuredToken);
    let consoleToken = tokenValid ? configuredToken : loadOrCreateConsoleToken();
    const desktopOwnerToken = loadOrCreateDesktopOwnerToken();
    rememberProtectedCredential(consoleToken);
    rememberProtectedCredential(desktopOwnerToken);
    // 令牌必须非空才继续。下面鉴权处原来的写法是「令牌为空 ⇒ return true（放行）」，
    // 注释写着"启动时已自动生成并持久化"—— 等于承认那一行不可达，可它是一条**失败开放**的分支：
    // 一旦真的空了（写盘异常被吞、以后新增"关闭鉴权"之类的配置），控制台上那些
    // 改配置 / 发消息 / 读聊天记录的接口会变成完全免鉴权，而 Host 白名单只挡跨机访问、
    // 挡不住本机进程。这里改成失败关闭：宁可启动时报错，也不要静默开着一个无鉴权的管理 API。
    if (!consoleToken) throw new Error('控制台令牌为空：拒绝以无鉴权方式启动控制台 API');
    if (!tokenValid && configuredToken) log(`控制台 config.consoleToken 长度/字符不合法，已忽略并回退到自动生成令牌`);
    if (!configuredToken) log('控制台未配置 consoleToken，已自动生成并保存到 state/console-token');
    // 二代会话级隔离：MCP 工具调用时若带 x-agent-token，则必须匹配该会话的 agentToken。
    // 控制台/管理端请求不带此头，仍走 consoleToken 管理通道。
    //
    // 定长比较：会话令牌同样是凭据，`===` 会在首个不同字符处短路，本机进程理论上
    // 可用响应时延逐字节试探。与控制台令牌（见下方 timingSafeEqual）保持一致。
    const tokenEq = (a, b) => {
      if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
      const x = Buffer.from(a, 'utf8');
      const y = Buffer.from(b, 'utf8');
      return x.length === y.length && crypto.timingSafeEqual(x, y);
    };
    const agentTokenOk = (key, token) => {
      const canonical = canonicalV2Key(key);
      let st = socialV2.conversations.get(canonical ?? key);
      if (!st) {
        const parsed = parsePlatformKey(key);
        if (parsed && !parsed.explicit) {
          const resolved = resolveSessionPlatform(key);
          if (resolved.ok && resolved.key) {
            st = socialV2.conversations.get(resolved.key);
          }
        }
      }
      return !!st && !!st.agentToken && tokenEq(token, st.agentToken);
    };
    /**
     * 令牌是否匹配**任意**一个活跃二代会话。
     *
     * 用途是集中式纵深防御（见下方 x-agent-call 关卡）：各端点自己那套
     * `if (x-agent-token && !agentTokenOk(key, token))` 把关的是「这个令牌能不能动这个
     * 会话」；这里把关的是「这到底是不是一次智能体调用」。两层都需要，因为前者在
     * 端点漏写时会整个失效。
     */
    const isLiveAgentToken = (token) => {
      if (typeof token !== 'string' || !token) return false;
      for (const st of socialV2.conversations.values()) {
        if (st?.agentToken && tokenEq(token, st.agentToken)) return true;
      }
      for (const bTok of biliRuntime.sessionTokens.values()) {
        if (bTok && tokenEq(token, bTok)) return true;
      }
      return false;
    };
    const isBiliAgentToken = (token) => {
      if (typeof token !== 'string' || !token) return false;
      for (const bTok of biliRuntime.sessionTokens.values()) {
        if (bTok && tokenEq(token, bTok)) return true;
      }
      return false;
    };
    const resolveAgentTokenIdentity = (token) => {
      if (typeof token !== 'string' || !token) {
        return { valid: false, kind: 'unknown', key: '', mid: '' };
      }
      for (const [k, st] of socialV2.conversations.entries()) {
        if (st?.agentToken && tokenEq(token, st.agentToken)) {
          return {
            valid: true,
            kind: isOwnerQqSessionKey(k) ? 'qq-owner' : 'qq-other',
            key: k,
            mid: '',
          };
        }
      }
      for (const [bKey, bTok] of biliRuntime.sessionTokens.entries()) {
        if (bTok && tokenEq(token, bTok)) {
          const dmMatch = /^bili-dm:(\d{1,20})$/.exec(bKey);
          if (dmMatch) {
            return {
              valid: true,
              kind: isOwnerBiliSessionKey(bKey) ? 'bili-owner-dm' : 'bili-friend-dm',
              key: bKey,
              mid: dmMatch[1],
            };
          }
          const inboxMatch = /^bili-inbox:(\d{1,20})$/.exec(bKey);
          if (inboxMatch) {
            const now = Date.now();
            const allowedCommentTargets = (biliRuntime.commentTargets.get(bKey) || []).filter((t) => now - t.createdAt < 2 * 3600_000);
            return { valid: true, kind: 'bili-inbox', key: bKey, mid: inboxMatch[1], allowedCommentTargets };
          }
          if (bKey === 'bili-roam' || bKey === 'bili-roam-comment') {
            const now = Date.now();
            const targets = [
              ...(biliRuntime.commentTargets.get('bili-roam') || []),
              ...(biliRuntime.commentTargets.get('bili-roam-comment') || []),
            ].filter((t) => now - t.createdAt < 2 * 3600_000);
            return { valid: true, kind: 'bili-roam', key: 'bili-roam', mid: '', allowedCommentTargets: targets };
          }
          return { valid: false, kind: 'unknown', key: bKey, mid: '' };
        }
      }
      return { valid: false, kind: 'unknown', key: '', mid: '' };
    };
    const resolveKeyBySessionId = (sid) => {
      if (!sid) return '';
      const hit = reverse.get(sid);
      if (hit) return hit;
      for (const [k, sVal] of Object.entries(state.sessions || {})) {
        if (sVal === sid) return k;
      }
      return '';
    };
    const hasActiveNonOwnerCatTurn = () => {
      const now = Date.now();
      if (activeSemanticAuxTurns > 0) return true;
      for (const sid of v2TurnStartAt.keys()) {
        const k = resolveKeyBySessionId(sid);
        if (!k || !isOwnerQqSessionKey(k)) return true;
      }
      for (const sid of learnerCollectors.keys()) {
        if (!isOwnerBiliSessionKey(sid)) return true;
      }
      for (const [sid, val] of biliRuntime.activeTurns.entries()) {
        const count = typeof val === 'object' ? (Number(val?.count) || 0) : (val ? 1 : 0);
        const ts = typeof val === 'object' ? (Number(val?.updatedAt) || 0) : Number(val);
        if (count > 0 && ts > 0 && now - ts < 15 * 60_000 && !isOwnerBiliSessionKey(sid)) {
          return true;
        }
      }
      return false;
    };
    const verifyDesktopOwnerCall = (reqObj) => {
      if (!reqObj || !reqObj.headers) return false;
      if (reqObj.headers['x-agent-self-key']) return false;
      const dTok = String(reqObj.headers['x-desktop-token'] || '').trim();
      if (!desktopOwnerToken || !dTok || !tokenEq(dTok, desktopOwnerToken)) return false;
      if (hasActiveNonOwnerCatTurn()) return false;
      return true;
    };
    const isOwnerAgentToken = (token) => {
      const info = resolveAgentTokenIdentity(token);
      return Boolean(info.valid && (info.kind === 'qq-owner' || info.kind === 'bili-owner-dm'));
    };
    // 二代会话工具必须仍命中当前模式的白名单/准入；避免白名单移除后旧 agentToken 继续读状态。
    const v2SessionAllowed = (key) => {
      if (!isSessionAllowedInCurrentMode(key)) return false;
      if (currentMode !== 'closed-agent') return true;
      const parsed = parsePlatformKey(key);
      return Boolean(parsed && allowed(parsed.kind, parsed.id, cfg, parsed.platform));
    };

    /**
     * 隐私分级：agent 调用时默认剥掉标识性字段（QQ 号、管理员身份）。
     *
     * 为什么：`userId` / `isOwner` 是**标识性信息** —— 模型拿到之后既能把它们写进别的
     * 会话，也能在群里报出来；而 agent 真正用到的场景很窄（主要是 `atUserId` 点名，
     * 那可以用群名片对应）。默认不给，需要时由 `socialV2.privacy.exposeUserId = true`
     * 显式打开；控制台（非 agent 调用）不受影响 —— 操作者本来就能看到这些。
     *
     * 递归处理：这些字段可能出现在嵌套结构里（members[].userId、消息详情里的 sender 等）。
     */
    const agentMemberView = (value, agentCall) => {
      if (!agentCall || cfg.socialV2?.privacy?.exposeUserId === true) return value;
      if (Array.isArray(value)) return value.map((item) => agentMemberView(item, true));
      if (!value || typeof value !== 'object') return value;
      return Object.fromEntries(
        Object.entries(value)
          .filter(([name]) => !['userId', 'user_id', 'isOwner'].includes(name))
          .map(([name, child]) => [name, agentMemberView(child, true)])
      );
    };

    const qqAvatarCache = new Map();

    function dismissFriendProfile(userId) {
      seedContactsCacheFromDisk();
      const raw = String(userId ?? '').trim();
      if (!raw) return false;
      const parsed = parsePlatformKey(raw);
      const normKey = parsed?.kind === 'private' && parsed.explicit ? `${parsed.platform}:${parsed.id}` : raw;
      const inFriends = memContactsCache.friendPlatformMap.has(normKey) || memContactsCache.friendMap.has(normKey);
      const alreadyDismissed = memContactsCache.dismissedFriendUids.has(normKey);
      if (!inFriends && !alreadyDismissed) return false;
      if (!alreadyDismissed) {
        memContactsCache.dismissedFriendUids.add(normKey);
        persistContactsCacheSnapshot();
      }
      return true;
    }

    function undismissFriendProfile(userId) {
      seedContactsCacheFromDisk();
      const raw = String(userId ?? '').trim();
      if (!raw) return false;
      const parsed = parsePlatformKey(raw);
      const normKey = parsed?.kind === 'private' && parsed.explicit ? `${parsed.platform}:${parsed.id}` : raw;
      if (!memContactsCache.dismissedFriendUids.delete(normKey) && !memContactsCache.dismissedFriendUids.delete(raw)) return false;
      persistContactsCacheSnapshot();
      return true;
    }

    async function getMemContactsCached(force = false) {
      seedContactsCacheFromDisk();
      const now = Date.now();
      if (!force && memContactsCache.at > 0 && now - memContactsCache.at < 180_000) {
        return memContactsCache;
      }
      const qqOnline = Boolean(bot?.isConnected || cfg.onebot?.httpUrl);
      const wxOnline = Boolean(wechatBot?.isConnected);
      if (qqOnline || wxOnline) {
        const [fRes, gRes, wxFRes, wxGRes] = await Promise.allSettled([
          qqOnline ? bot.getFriendList({ timeoutMs: 2500 }) : Promise.resolve(null),
          qqOnline ? bot.getGroupList({ timeoutMs: 2500 }) : Promise.resolve(null),
          wxOnline ? wechatBot.getFriendList({ timeoutMs: 2500 }) : Promise.resolve(null),
          wxOnline ? wechatBot.getGroupList({ timeoutMs: 2500 }) : Promise.resolve(null),
        ]);
        const qqFriends = (fRes.status === 'fulfilled' && Array.isArray(fRes.value))
          ? fRes.value.map((f) => ({ ...f, platform: 'qq' })) : null;
        const qqGroups = (gRes.status === 'fulfilled' && Array.isArray(gRes.value))
          ? gRes.value.map((g) => ({ ...g, platform: 'qq' })) : null;
        const wxFriends = (wxFRes.status === 'fulfilled' && Array.isArray(wxFRes.value))
          ? wxFRes.value.map((f) => ({ ...f, platform: 'wechat' })) : null;
        const wxGroups = (wxGRes.status === 'fulfilled' && Array.isArray(wxGRes.value))
          ? wxGRes.value.map((g) => ({ ...g, platform: 'wechat' })) : null;
        const mergedFriends = (qqFriends || wxFriends) ? [...(qqFriends || []), ...(wxFriends || [])] : null;
        const mergedGroups = (qqGroups || wxGroups) ? [...(qqGroups || []), ...(wxGroups || [])] : null;
        if (Array.isArray(mergedFriends) || Array.isArray(mergedGroups)) {
          applyContactsSnapshot({ friends: mergedFriends, groups: mergedGroups, persist: true });
          memContactsCache.at = now;
        }
      }
      return memContactsCache;
    }

    const missingGroupProbeCooldown = new Map();
    async function ensureMissingGroupNames(groupIds = []) {
      seedContactsCacheFromDisk();
      if (!bot?.isConnected && !cfg.onebot?.httpUrl) return;
      const now = Date.now();
      const targets = [];
      for (const rawGid of groupIds) {
        const parsed = parsePlatformKey(rawGid);
        if (parsed && parsed.explicit && parsed.platform !== 'qq') continue;
        const gid = parsed ? parsed.id : String(rawGid ?? '').trim();
        if (!/^\d+$/.test(gid)) continue;
        if (memContactsCache.groupPlatformMap.get(contactCompositeKey('qq', gid))) continue;
        const lastFail = Number(missingGroupProbeCooldown.get(gid) || 0);
        if (lastFail > 0 && now - lastFail < 300_000) continue;
        targets.push(gid);
        if (targets.length >= 4) break;
      }
      if (!targets.length) return;
      const resolvedGroups = [];
      await Promise.allSettled(targets.map(async (gid) => {
        try {
          const info = await bot.request('get_group_info', { group_id: Number(gid) }, { timeoutMs: 1800 });
          const gName = sanitizeDisplayName(info?.group_name || info?.name || '', 50);
          if (gName) resolvedGroups.push({ group_id: gid, group_name: gName, platform: 'qq' });
          else missingGroupProbeCooldown.set(gid, now);
        } catch {
          missingGroupProbeCooldown.set(gid, now);
        }
      }));
      if (resolvedGroups.length > 0) {
        applyContactsSnapshot({
          groups: [...memContactsCache.groups, ...resolvedGroups],
          persist: true,
        });
      }
    }

    function resolveSessionDisplayMeta(key, contacts = memContactsCache, overviewCacheRef = null) {
      if (!key || typeof key !== 'string') return {};
      const parsed = parsePlatformKey(key);
      if (!parsed) return {};
      if (parsed.kind === 'group') {
        const gid = parsed.id;
        const gNameRaw = parsed.explicit
          ? contacts.groupPlatformMap?.get(contactCompositeKey(parsed.platform, gid))
          : contacts.groupMap?.get(gid);
        const groupName = sanitizeDisplayName(gNameRaw || '', 50);
        return groupName ? { displayName: groupName, groupName } : {};
      }
      if (parsed.kind === 'private') {
        const uid = parsed.id;
        const fInfo = parsed.explicit
          ? contacts.friendPlatformMap?.get(contactCompositeKey(parsed.platform, uid))
          : contacts.friendMap?.get(uid);
        const remark = sanitizeDisplayName(fInfo?.remark || '', 40);
        let nickname = sanitizeDisplayName(fInfo?.nickname || '', 40);
        if (nickname === '私聊') nickname = '';
        if (!remark && !nickname) {
          try {
            const prof = sqliteMemory?.getMemberDetail({ groupId: 'private', userId: uid })?.profile;
            const pNick = sanitizeDisplayName(prof?.dmNickname || prof?.nickname || '', 40);
            if (pNick && pNick !== '私聊') nickname = pNick;
          } catch {}
        }
        if (!remark && !nickname && typeof sqliteMemory?.getOverview === 'function') {
          try {
            if (overviewCacheRef && !overviewCacheRef.profiles) {
              overviewCacheRef.profiles = sqliteMemory.getOverview({ groupId: '' })?.profiles || [];
            }
            const profiles = overviewCacheRef ? overviewCacheRef.profiles : (sqliteMemory.getOverview({ groupId: '' })?.profiles || []);
            const hit = profiles.find((p) => {
              if (String(p?.userId || '') !== uid) return false;
              const n = sanitizeDisplayName(p?.nickname || '', 40);
              return Boolean(n && n !== '私聊');
            });
            if (hit) nickname = sanitizeDisplayName(hit.nickname, 40);
          } catch {}
        }
        if (!remark && !nickname) {
          try {
            const recent = socialV2.conversations.get(key)?.recentMessages;
            if (Array.isArray(recent)) {
              for (let i = recent.length - 1; i >= 0; i -= 1) {
                const m = recent[i];
                if (!m || m.isSelf) continue;
                const sNick = sanitizeDisplayName(m.sender || '', 40);
                if (sNick && sNick !== '私聊') {
                  nickname = sNick;
                  break;
                }
              }
            }
          } catch {}
        }
        const displayName = remark || nickname;
        const meta = {};
        if (displayName) meta.displayName = displayName;
        if (nickname) meta.nickname = nickname;
        if (remark) meta.remark = remark;
        return meta;
      }
      return {};
    }

    function buildLiveSessionDisplayPayload(rawStatus, history = [], contacts = memContactsCache) {
      const overviewCacheRef = { profiles: null };
      const sessionNames = {};
      const keySet = new Set(Object.keys(state.sessions));
      const addConfigKey = (kind, rawEntry) => {
        const s = String(rawEntry ?? '').trim();
        if (!s) return;
        const p = parsePlatformKey(s);
        if (p) { keySet.add(p.key); return; }
        const mp = /^(qq|wechat):(\d+)$/i.exec(s);
        if (mp) { keySet.add(makePlatformKey(mp[1], kind, mp[2])); return; }
        if (/^\d+$/.test(s)) {
          const res = resolveSessionPlatform(`${kind}:${s}`);
          keySet.add(res.ok ? res.key : `${kind}:${s}`);
        }
      };
      for (const g of (Array.isArray(cfg.allow?.groups) ? cfg.allow.groups : [])) addConfigKey('group', g);
      for (const p of (Array.isArray(cfg.allow?.private) ? cfg.allow.private : [])) addConfigKey('private', p);
      if (cfg.ownerQQ != null && String(cfg.ownerQQ).trim()) {
        keySet.add(makePlatformKey('qq', 'private', String(cfg.ownerQQ).trim()));
      }
      const rawSessions = Array.isArray(rawStatus?.sessions) ? rawStatus.sessions : [];
      for (const s of rawSessions) {
        const k = String(s?.key || s?.sessionId || '').trim();
        if (k) keySet.add(k);
      }
      for (const h of (Array.isArray(history) ? history : [])) {
        const k = String(h?.key || h?.sessionId || '').trim();
        if (k) keySet.add(k);
      }
      for (const k of keySet) {
        const dn = resolveSessionDisplayMeta(k, contacts, overviewCacheRef).displayName;
        if (dn) sessionNames[k] = dn;
      }
      const enrichedSessions = rawSessions.map((s) => {
        const k = String(s?.key || s?.sessionId || '').trim();
        const dn = k ? sessionNames[k] : '';
        return dn ? { ...s, displayName: dn } : s;
      });
      return {
        status: rawStatus && typeof rawStatus === 'object' ? { ...rawStatus, sessions: enrichedSessions } : rawStatus,
        sessionNames,
      };
    }

    function getBiliShareCandidates() {
      seedContactsCacheFromDisk();
      const out = [];
      const seen = new Set();
      const overviewCacheRef = { profiles: null };
      const pushKey = (key) => {
        if (!key || seen.has(key) || !isSessionAllowedInCurrentMode(key)) return;
        const parsed = parsePlatformKey(key);
        if (!parsed) return;
        seen.add(key);
        const { kind, id, platform } = parsed;
        const meta = resolveSessionDisplayMeta(key, memContactsCache, overviewCacheRef);
        const displayName = String(meta?.displayName || '').trim() || id;
        const platLabel = platform === 'wechat' ? '微信' : 'QQ';
        const prefixLabel = kind === 'group' ? `${platLabel}群` : `${platLabel}私聊`;
        const label = displayName !== id ? `${prefixLabel} · ${displayName} (${key})` : `${prefixLabel} · ${key}`;
        out.push({ key, kind, id, platform: platform || '', displayName, label });
      };
      for (const g of (Array.isArray(cfg.allow?.groups) ? cfg.allow.groups : [])) {
        const s = String(g ?? '').trim();
        if (!s) continue;
        const p = parsePlatformKey(s);
        if (p) { pushKey(p.key); continue; }
        const mp = /^(qq|wechat):(\d+)$/i.exec(s);
        if (mp) { pushKey(makePlatformKey(mp[1], 'group', mp[2])); continue; }
        if (/^\d+$/.test(s)) {
          const res = resolveSessionPlatform(`group:${s}`);
          if (res.ok) pushKey(res.key);
        }
      }
      for (const pItem of (Array.isArray(cfg.allow?.private) ? cfg.allow.private : [])) {
        const s = String(pItem ?? '').trim();
        if (!s) continue;
        const p = parsePlatformKey(s);
        if (p) { pushKey(p.key); continue; }
        const mp = /^(qq|wechat):(\d+)$/i.exec(s);
        if (mp) { pushKey(makePlatformKey(mp[1], 'private', mp[2])); continue; }
        if (/^\d+$/.test(s)) {
          const res = resolveSessionPlatform(`private:${s}`);
          if (res.ok) pushKey(res.key);
        }
      }
      if (cfg.ownerQQ != null && String(cfg.ownerQQ).trim()) {
        pushKey(makePlatformKey('qq', 'private', String(cfg.ownerQQ).trim()));
      }
      return out;
    }

    const bridgeRouter = createBridgeRouter({
      getCfg: () => cfg,
      ROOT,
      CODE_ROOT,
      readConfigObject,
      atomicWriteJson,
      botPermissions,
      silenceJudge,
      sqliteMemory,
      semanticAux,
      normalizeSemanticAuxConfig,
      maskSemanticAuxConfig,
      runSleepWithSemantic,
      embedSingleFactQuietly,
      currentEmbeddingModelLabel,
      getMemContactsCached,
      dismissFriendProfile,
      undismissFriendProfile,
      sanitizeDisplayName,
      getRoleName: (sessionKey) => {
        const r = sessionKey ? resolveSessionRole(sessionKey) : readRoleState()?.role;
        return String(r || '哈基米').trim() || '哈基米';
      },
      sharedMemory,
      normalizeSharedMemoryConfig,
      normalizeGenericChannelConfig,
      genericAdapter,
      biliRuntime,
      getAllowedBiliMids,
      isOwnerBiliSessionKey,
      isOwnerAgentToken,
      sendToQQ,
      canonicalV2Key,
      socialV2,
      tokenEq,
      v2SessionAllowed,
      isOwnerQqSessionKey,
      getBoundBridgePort: () => server?.address()?.port ?? port,
      biliClient,
      BiliAuthError,
      normalizeBiliConfig,
      parseRoamShareTargets,
      companionState,
      agyDailySchedule,
      normalizeCompanionConfig,
      groupStyleManager,
      normalizeGroupStyleConfig,
      getGroupRecentMessagesForStyle,
      learnStyleChatJsonFn: ({ systemPrompt, userPrompt, timeoutMs }) => {
        const sc = cfg.semanticAux || {};
        if (sc.backend === 'openai-compatible' && !String(sc.openaiBaseUrl || '').trim()) {
          return Promise.resolve(null);
        }
        return semanticAux.chatJson({ systemPrompt, userPrompt, timeoutMs });
      },
      getBiliShareCandidates,
      isSessionAllowedInCurrentMode,
      isOwnerAgentToken,
      resolveAgentTokenIdentity,
      hasActiveNonOwnerCatTurn,
      verifyDesktopOwnerCall,
      douyinCdp,
      douyinWatch,
      normalizeDouyinConfig,
      scheduleBiliWatch,
      triggerBiliRoamShare,
      resolveBiliStickerFilePath,
      SENSITIVE_RE,
      hasKnownTokenFragment,
      redactSensitiveText,
      redactKnownTokensOnly,
      tokenLedger,
      promptAudit,
      runtimeMetrics,
      getDefaultModel: () => (isAgyBackend && typeof api.getLiveStatus === 'function' ? api.getLiveStatus()?.defaultModel : cfg.agy?.model) || '',
      onebotLauncher,
      priceTable,
      getLocalVersionInfo,
      getInstalledPluginDir,
      checkPluginUpdate,
      performOnlineUpdate,
      discoverClientLanguageServer,
      callClientLsRpc,
      saveState,
      saveSocialV2State,
      extensionManager,
      getStickerEntries: () => stickerEntries,
      setStickerEntries: (list) => { stickerEntries = Array.isArray(list) ? list : []; },
      get stickerStoreWritable() { return stickerStoreWritable; },
      syncStickerLibrary,
      scanLocalStickerEntries,
      saveStickerStoreSafe,
      readStickerImageBuffer,
      USER_STICKERS_DIR,
      BUILTIN_STICKERS_DIR,
      refImageStore,
      getSelfAvatarThumbForSession,
      clearSelfRefShownSessions: () => selfRefShownSessions.clear(),
      releaseLock,
      spawnDetached,
      appendActivity,
      log,
      enableFullBridgeRoutes: true,
      get boundBridgePort() { return server?.address()?.port ?? port; },
      get ACTIVE_WAIT_LEASE_MS() { return ACTIVE_WAIT_LEASE_MS; },
      get ACTIVITY_LOG() { return ACTIVITY_LOG; },
      get CONVERSATION_TOKENS() { return CONVERSATION_TOKENS; },
      get DSH_CONTROL_TIMEOUT_MS() { return DSH_CONTROL_TIMEOUT_MS; },
      get FEEDBACK_FILE() { return FEEDBACK_FILE; },
      get KNOWN_AGENT_TOKENS() { return KNOWN_AGENT_TOKENS; },
      get MAX_MEDIA_COUNT() { return MAX_MEDIA_COUNT; },
      get MAX_MEDIA_PIXELS() { return MAX_MEDIA_PIXELS; },
      get PRESET_BACKUP_DIR() { return PRESET_BACKUP_DIR; },
      get PRESET_NAMES() { return PRESET_NAMES; },
      get ROLE_CONTENT_MAX_BYTES() { return ROLE_CONTENT_MAX_BYTES; },
      get ROLE_NAME_MAX() { return ROLE_NAME_MAX; },
      get ROLE_SNAPSHOTS_DIR() { return ROLE_SNAPSHOTS_DIR; },
      get SOCIAL_V2_FILE() { return SOCIAL_V2_FILE; },
      get STATE_DIR() { return STATE_DIR; },
      get TOOL_LOG_FILE() { return TOOL_LOG_FILE; },
      get VALID_MODES() { return VALID_MODES; },
      get VoiceRateLimitError() { return VoiceRateLimitError; },
      get WAKE_TRIGGER_KEYS() { return WAKE_TRIGGER_KEYS; },
      acknowledgeMessagesV2,
      get activeWaits() { return activeWaits; },
      get agentMemberView() { return agentMemberView; },
      get agentTokenOk() { return agentTokenOk; },
      agyEffortOptions,
      allowSlangSubmit,
      allowed,
      get api() { return api; },
      appendFeedbackEntry,
      appendMemoryV2,
      applyContactsSnapshot,
      applyRoleInjectLimit,
      applyStickerNoteV2,
      assertGroupMember,
      atomicWriteText,
      backupPresetFile,
      get bot() { return bot; },
      get wechatBot() { return wechatBot; },
      get wechatLauncher() { return wechatLauncher; },
      get wechatHealth() { return wechatHealth; },
      wechatHealthSnapshot,
      resolveWechatLauncherConfig,
      normalizeWechatConfig,
      isWechatKey,
      getBotForKey,
      resolveSessionPlatform,
      parsePlatformKey,
      makePlatformKey,
      contactCompositeKey,
      isGroupSessionKey,
      isPrivateSessionKey,
      sessionTransportMap,
      qqEntityIds,
      wechatEntityIds,
      buildLiveSessionDisplayPayload,
      buildV2TargetTokenHeader,
      cancelAllSocialTimers,
      cancelPendingEntry,
      cancelProactiveCheckV2,
      cancelReplyCheckV2,
      cancelSocialTimers,
      captureSendGuard,
      catAgentsMdPath,
      get cfg() { return cfg; },
      get checkDsh() { return checkDsh; },
      cleanupSocialForModeChange,
      clearAllPendingWakeLeases,
      disarmPendingWakeLease,
      resetSendChain,
      clearAllSocialV2Timers,
      clearSocialV2Timers,
      get closedAgentPreset() { return closedAgentPreset; },
      set closedAgentPreset(v) { closedAgentPreset = v; },
      collectStickerV2,
      get collectors() { return collectors; },
      computeGapsV2,
      computeWakeSafetyV2,
      confirmedSlangListV2,
      get consoleToken() { return consoleToken; },
      set consoleToken(v) { consoleToken = v; },
      get currentMode() { return currentMode; },
      set currentMode(v) { currentMode = v; },
      currentRoleHint,
      currentRoleHintV2,
      deliverPrompt,
      dispatchBiliWakePrompt,
      drainAllPromptQueues,
      drainPromptQueue,
      get dshReady() { return dshReady; },
      set dshReady(v) { dshReady = v; },
      ensureMissingGroupNames,
      ensureSession,
      ensureWakeableV2,
      enterActive,
      escapeCqText,
      get feedbackTimes() { return feedbackTimes; },
      fetchImpl: proxyAwareFetch,
      get fetchMediaData() { return fetchMediaData; },
      fetchModelCatalog,
      get fetchOneBotAvBuffer() { return fetchOneBotAvBuffer; },
      findCjkSpaceWarning,
      get findMessageMedia() { return findMessageMedia; },
      findSplitBoundaryWarning,
      flushSummaries,
      forgetAgentToken,
      forgetDeliveryCursor,
      formatMemoryV2,
      formatParticipationV2,
      resolveSessionPromptHintsV2,
      resolveSessionWakeOverrideV2,
      applySessionWakeOverrideNowV2,
      defaultWakeConfigV2,
      forwardMediaKey,
      get forwardMediaRefs() { return forwardMediaRefs; },
      getSocialV2State,
      getStickerImageData,
      hardenStateDirAcl,
      initialPromptMaxChars,
      get initialPrompts() { return initialPrompts; },
      get initialPromptsWritable() { return initialPromptsWritable; },
      set initialPromptsWritable(v) { initialPromptsWritable = v; },
      invalidateSlangLearnerSession,
      get isAgyBackend() { return isAgyBackend; },
      isSelfSentMessageId,
      isSleepingConfigV2,
      knownPresetName,
      get lastMode() { return lastMode; },
      set lastMode(v) { lastMode = v; },
      leaveActive,
      listPresetBackups,
      get markReadCalledKeys() { return markReadCalledKeys; },
      maybeQueueSlangResearch,
      get memContactsCache() { return memContactsCache; },
      get messageMediaStore() { return messageMediaStore; },
      modeAllowed,
      get modelAppliedSessions() { return modelAppliedSessions; },
      get modelSelectionEpoch() { return modelSelectionEpoch; },
      set modelSelectionEpoch(v) { modelSelectionEpoch = v; },
      normalizeModeInput,
      normalizeOwnerQQ,
      normalizeReasoningEffort,
      normalizeSpeakerIdsV2,
      noteModelMessagesV2,
      get onebotHealth() { return onebotHealth; },
      onebotHealthSnapshot,
      wechatHealthSnapshot,
      get pending() { return pending; },
      set pending(v) { pending = v; },
      get pendingCarryoverReasons() { return pendingCarryoverReasons; },
      get pendingSendToolCalls() { return pendingSendToolCalls; },
      pickWakeTriggersV2,
      get pendingWakeKeys() { return pendingWakeKeys; },
      preSleepWaitBlockedV2,
      presetPromptWarnings,
      presetStatus,
      publicSlangEntry,
      queueSlangTask,
      get queued() { return queued; },
      get queuedHintAt() { return queuedHintAt; },
      readFeedbackEntries,
      readJsonSafe,
      readPresetPromptText,
      readRoleContent,
      readRoleState,
      readThroughSeqV2,
      readToolLog,
      reconcileSessionPolicies,
      recordSentMessagesV2,
      redactKnownTokensOnly,
      refreshAllDefaultWakeConfigsV2,
      rememberForwardMedia,
      replyTimingV2,
      requestedReadThroughSeqV2,
      resolveReplyInfo,
      resolveReplyTargetV2,
      resolveSelfAvatarPath,
      resolveSessionDisplayMeta,
      resolveVoicePathForOperator,
      resolveVoicePathForV2,
      get reverse() { return reverse; },
      roleFilePath,
      roleForWake,
      get roleInjectMaxChars() { return roleInjectMaxChars; },
      set roleInjectMaxChars(v) { roleInjectMaxChars = v; },
      roleSummaries,
      roleWarnings,
      runSlangExtraction,
      runSlangResearch,
      safeResolveAgyBinary,
      sanitizeRoleName,
      saveSlangStore,
      scheduleProactiveCheckV2,
      scheduleReplyCheckV2,
      seedContactsCacheFromDisk,
      get seenForwardIds() { return seenForwardIds; },
      get selfDisplayName() { return selfDisplayName; },
      set selfDisplayName(v) { selfDisplayName = v; },
      selfIdentityTextV2,
      get selfNickname() { return selfNickname; },
      set selfNickname(v) { selfNickname = v; },
      get selfUserId() { return selfUserId; },
      set selfUserId(v) { selfUserId = v; },
      sendGeneratedImageV2,
      sendMessagesV2,
      sendSelfImageV2,
      sendStickerV2,
      get sendToolSucceededSessions() { return sendToolSucceededSessions; },
      sendVoiceForV2,
      speakVoiceV2,
      EDGE_TTS_VOICES,
      DOUBAO_TTS_VOICES,
      GOOGLECLOUD_TTS_VOICES,
      DEFAULT_TTS_CONFIG,
      normalizeTtsConfig,
      maskTtsConfig,
      synthesizeSpeech,
      trpgStore,
      factCheckStore,
      reminderStore,
      triggerReminderNow,
      musicClient,
      ncmTogether,
      shareMusicCardV2,
      sendVoiceV2,
      sendWakePromptV2,
      syncProactiveTimersV2,
      getOwnerProactiveStatusV2,
      scheduleOwnerProactiveV2,
      runOwnerProactiveCheckNowV2,
      enterOwnerSleepModeV2,
      cancelOwnerSleepModeV2,
      wakeResetOwnerProactiveV2,
      createOwnerEventAlarmV2,
      cancelOwnerEventAlarmV2,
      adjustOwnerSlotByBotV2,
      clearOwnerProactiveLogsV2,
      onOwnerRawSleepTagV2,
      normalizeOwnerProactiveSchedule,
      stripHiddenProactiveTags,
      sendWebImageV2,
      resolveSessionRole,
      setSessionRoleOverride,
      get sessionEpoch() { return sessionEpoch; },
      set sessionEpoch(v) { sessionEpoch = v; },
      get sessionModels() { return sessionModels; },
      get sessionPromises() { return sessionPromises; },
      setInitialPrompt,
      setStickerRemarkV2,
      setupSleepTimerV2,
      shouldBlockSilentReply,
      get slangEntries() { return slangEntries; },
      set slangEntries(v) { slangEntries = v; },
      get slangExtractionCooldowns() { return slangExtractionCooldowns; },
      get slangResearchingIds() { return slangResearchingIds; },
      get slangStoreWritable() { return slangStoreWritable; },
      set slangStoreWritable(v) { slangStoreWritable = v; },
      get slangSubmitTimes() { return slangSubmitTimes; },
      get slangWindows() { return slangWindows; },
      get sleep() { return sleep; },
      get social() { return social; },
      get state() { return state; },
      set state(v) { state = v; },
      get stateDirHardened() { return stateDirHardened; },
      set stateDirHardened(v) { stateDirHardened = v; },
      stickerEnabled,
      commitStickerEntries,
      get stickerEntries() { return stickerEntries; },
      set stickerEntries(v) { stickerEntries = v; },
      getVisibleStickerEntries,
      get stickerStoreWritable() { return stickerStoreWritable; },
      set stickerStoreWritable(v) { stickerStoreWritable = v; },
      get stickerSyncedAt() { return stickerSyncedAt; },
      set stickerSyncedAt(v) { stickerSyncedAt = v; },
      stopRetiredSessionWork,
      suggestQuietMsV2,
      get toModelMedia() { return toModelMedia; },
      get toolCallNames() { return toolCallNames; },
      get turnLeaseNoted() { return turnLeaseNoted; },
      unquoteJsonString,
      get unwrap() { return unwrap; },
      v2ToolEnabled,
      get v2TurnStartAt() { return v2TurnStartAt; },
      validateRoleContent,
      validateRoleName,
      verifyVoiceMessageSent,
      voiceBudgetCheck,
      voiceBudgetCommit,
      voiceCfg,
      voiceLibrary,
      get wakeConfigMissCount() { return wakeConfigMissCount; },
      get wakeConfigUpdatedKeys() { return wakeConfigUpdatedKeys; },
      withTimeout,
      writeRoleContent,
      writeRoleState,
    });

    const runtimeSidecarToken = String(
      process.env.QQ_CAT_SIDECAR_TOKEN
      || process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN
      || process.env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN
      || process.env.ANTIGRAVITY_SIDECAR_WEB_TOKEN
      || ''
    ).trim() || crypto.randomBytes(24).toString('hex');

    const readBridgeCookie = (reqObj, name) => {
      const rawCookie = String(reqObj?.headers?.cookie || '');
      if (!rawCookie) return '';
      for (const part of rawCookie.split(';')) {
        const eq = part.indexOf('=');
        if (eq <= 0) continue;
        if (part.slice(0, eq).trim() === name) {
          try { return decodeURIComponent(part.slice(eq + 1).trim()); } catch { return part.slice(eq + 1).trim(); }
        }
      }
      return '';
    };

    const server = http.createServer(async (req, res) => {
      let url;
      try { url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`); }
      catch {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'Connection': 'close' });
        res.end(JSON.stringify({ ok: false, error: '无效的请求地址' }));
        return;
      }
      const isSidecarReq = Boolean(req.__isSidecarPort);
      const SECURITY_HEADERS = isSidecarReq
        ? {
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
            'Content-Security-Policy': "default-src 'self' data: blob:; img-src 'self' data: blob: https: http:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'self' plugin: vscode-webview: file: http://127.0.0.1:* http://localhost:*;",
          }
        : {
            'X-Frame-Options': 'DENY',
            'Content-Security-Policy': "default-src 'self' data: blob:; img-src 'self' data: blob: https: http:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'",
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
          };
      const sendJson = (obj, status = 200, { safeError = false } = {}) => {
        if (res.headersSent || res.writableEnded || res.destroyed) return;
        // 内部异常只写本机日志；上游错误和文件系统错误可能含路径、响应体或堆栈。
        if (status >= 500 && obj?.ok === false && !safeError) {
          log(`控制台请求失败 ${req.method} ${url.pathname}:`, obj.error);
          obj = {
            ok: false, error: '操作失败，请查看本机 state/bridge.log 排查。',
            ...(obj.status ? { status: obj.status } : {})
          };
        }
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...SECURITY_HEADERS });
        res.end(JSON.stringify(obj, null, 2));
      };
      const readBody = (opts = undefined) => new Promise((resolve, reject) => {
        const customLimit = typeof opts === 'number' ? opts : opts?.maxBytes;
        const MAX_BODY_BYTES = Number.isFinite(customLimit) && customLimit > 0
          ? customLimit
          : (url.pathname === '/api/ui-prefs/bg' ? 14_000_000 : 1_000_000);
        const maxLabel = MAX_BODY_BYTES >= 10_000_000 ? `${Math.round(MAX_BODY_BYTES / 1_000_000)}MB` : '1MB';
        const chunks = [];
        let total = 0;
        let settled = false;
        let bodyTimer = null;
        const fail = (status, message) => {
          if (settled) return;
          settled = true;
          if (bodyTimer) clearTimeout(bodyTimer);
          const err = new Error(message);
          err.statusCode = status;
          reject(err);
        };
        const done = (val) => {
          if (settled) return;
          settled = true;
          if (bodyTimer) clearTimeout(bodyTimer);
          resolve(val);
        };
        // 提前按 Content-Length 拒绝超限请求体
        const declared = Number(req.headers['content-length']);
        if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
          try { res.setHeader('Connection', 'close'); } catch {}
          try { req.destroy?.(); } catch {}
          fail(413, `请求体过大（超过 ${maxLabel}）`);
          return;
        }
        bodyTimer = setTimeout(() => fail(400, '请求体读取超时'), 30000);
        req.on('data', (c) => {
          if (settled) return;
          const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
          total += buf.length;
          if (total > MAX_BODY_BYTES) {
            try { res.setHeader('Connection', 'close'); } catch {}
            try { req.pause(); } catch {}
            try { req.destroy?.(); } catch {}
            fail(413, `请求体过大（超过 ${maxLabel}）`);
            return;
          }
          chunks.push(buf);
        });
        req.on('end', () => {
          if (settled) return;
          const data = Buffer.concat(chunks).toString('utf8');
          if (!data.trim()) { done({}); return; }
          let parsed;
          try { parsed = JSON.parse(data); } catch { fail(400, '请求体必须是合法 JSON'); return; }
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            fail(400, '请求体必须是 JSON 对象');
            return;
          }
          done(parsed);
        });
        // 请求体超限/连接异常时也要结束等待，避免 handler 悬挂
        req.on('error', () => fail(400, '请求体读取失败'));
        req.on('aborted', () => fail(400, '请求体读取中断'));
      });
      // Host 头校验（DNS rebinding 硬化）：控制台与 Sidecar 端口一律严核 Host，禁止恶意域名伪装回环访问。
      const hostHeader = String(req.headers.host ?? '').trim();
      const boundBridgePort = server.address()?.port ?? port;
      const boundPort = isSidecarReq ? (req.socket?.localPort ?? boundBridgePort) : boundBridgePort;
      const allowedHosts = [`127.0.0.1:${boundPort}`, `localhost:${boundPort}`, `[::1]:${boundPort}`];
      const hostAllowed = allowedHosts.includes(hostHeader.toLowerCase())
        || (isSidecarReq && /^agy-hakimipara--cat_studio(?:-\d+)?$/i.test(hostHeader));
      if (!hostAllowed) {
        sendJson({ ok: false, error: `Host 头不被允许（${hostHeader || '缺失'}）：控制台只接受本机回环访问` }, 403);
        return;
      }

      // Origin 白名单校验：仅信任客户端插件协议、vscode-webview 与本机精确端口，绝不反射任意外站 Origin。
      const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
      const isTrustedPluginOrigin = /^(?:plugin:\/\/agy-hakimipara(?:--|$|[/:])|vscode-webview:\/\/[a-z0-9._-]+$)/i.test(reqOrigin);
      const isSelfLocalOrigin = (() => {
        if (!reqOrigin || reqOrigin === 'null') return false;
        try {
          const u = new URL(reqOrigin);
          if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
          const h = u.hostname.toLowerCase();
          if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(h)) return false;
          const op = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
          return op === Number(boundPort) || op === Number(boundBridgePort);
        } catch {
          return false;
        }
      })();
      if (reqOrigin && !isTrustedPluginOrigin && !isSelfLocalOrigin) {
        sendJson({ ok: false, error: 'Origin 不被允许：拒绝跨域访问本机控制台' }, 403);
        return;
      }

      if (req.method === 'OPTIONS') {
        if (isSidecarReq || isTrustedPluginOrigin || isSelfLocalOrigin) {
          const optHeaders = {
            ...(reqOrigin ? { 'access-control-allow-origin': reqOrigin, vary: 'Origin' } : {}),
            'access-control-allow-methods': 'GET, HEAD, POST, PUT, DELETE, OPTIONS',
            'access-control-allow-headers': 'Content-Type, X-Sidecar-Token, X-Console-Token, Cache-Control',
            ...(isTrustedPluginOrigin ? { 'access-control-allow-private-network': 'true' } : {}),
            ...SECURITY_HEADERS,
          };
          res.writeHead(204, optHeaders);
          res.end();
          return;
        }
      }
      if (reqOrigin && (isTrustedPluginOrigin || (isSidecarReq && isSelfLocalOrigin))) {
        res.setHeader('access-control-allow-origin', reqOrigin);
        res.setHeader('vary', 'Origin');
        if (isTrustedPluginOrigin) res.setHeader('access-control-allow-private-network', 'true');
      }
      if (req.method === 'GET' && url.pathname === '/preload.js' && isSidecarReq) {
        const preloadShim = `(function(){var p=new URLSearchParams(window.location.search);var tok=p.get('token')||'';var cid=p.get('conversationId')||'';if(!window.sidecar){window.sidecar={conversationId:cid,fetch:function(u,o){var init=Object.assign({},o||{});var h=new Headers(init.headers||{});if(tok&&!h.has('X-Sidecar-Token'))h.set('X-Sidecar-Token',tok);if(init.body&&typeof init.body==='string'&&!h.has('Content-Type'))h.set('Content-Type','application/json');init.headers=h;return window.fetch(u,init);}};}})();`;
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', ...SECURITY_HEADERS });
        res.end(preloadShim);
        return;
      }
      if (req.method === 'GET' && (url.pathname === '/favicon.ico' || url.pathname === '/apple-touch-icon.png')) {
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
        return;
      }
      if (req.method === 'GET' && url.pathname === '/author-avatar.jpg') {
        try {
          const buf = fs.readFileSync(path.join(CODE_ROOT, 'assets', 'author-avatar.jpg'));
          res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-cache' });
          res.end(buf);
        } catch {
          res.writeHead(404);
          res.end();
        }
        return;
      }
      if (req.method === 'GET' && url.pathname === '/feedback-qq-qr.jpg') {
        try {
          const buf = fs.readFileSync(path.join(CODE_ROOT, 'assets', 'feedback-qq-group-qr.jpg'));
          res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-cache' });
          res.end(buf);
        } catch {
          res.writeHead(404);
          res.end();
        }
        return;
      }
      if (req.method === 'GET' && url.pathname.startsWith('/styles/')) {
        const fileName = url.pathname.slice(8);
        if (!/^[a-z0-9-]+\.css$/i.test(fileName)) {
          res.writeHead(404, SECURITY_HEADERS);
          res.end();
          return;
        }
        try {
          const cssBuf = fs.readFileSync(path.join(CODE_ROOT, 'public', 'styles', fileName));
          const cacheControl = url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'no-cache';
          res.writeHead(200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': cacheControl, ...SECURITY_HEADERS });
          res.end(cssBuf);
        } catch {
          res.writeHead(404, SECURITY_HEADERS);
          res.end();
        }
        return;
      }
      if (req.method === 'GET' && url.pathname.startsWith('/views/')) {
        const fileName = url.pathname.slice(7);
        if (!/^[a-z0-9-]+\.js$/i.test(fileName)) {
          res.writeHead(404, SECURITY_HEADERS);
          res.end();
          return;
        }
        try {
          const jsBuf = fs.readFileSync(path.join(CODE_ROOT, 'public', 'views', fileName));
          const cacheControl = url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'no-cache';
          res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': cacheControl, ...SECURITY_HEADERS });
          res.end(jsBuf);
        } catch {
          res.writeHead(404, SECURITY_HEADERS);
          res.end();
        }
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/memory-v2/avatar') {
        const uid = String(url.searchParams.get('uid') ?? '').trim();
        const asJson = url.searchParams.get('format') === 'json';
        if (!/^\d{5,12}$/.test(uid) || isVirtualSystemFriend({ user_id: uid })) {
          if (asJson) sendJson({ ok: false, error: '无效 QQ 号' }, 404);
          else { res.writeHead(404); res.end(); }
          return;
        }
        const sendAvatarHit = (buf, ct) => {
          if (asJson) {
            sendJson({ ok: true, dataUri: `data:${ct};base64,${buf.toString('base64')}` });
            return;
          }
          res.writeHead(200, {
            'content-type': ct,
            'cache-control': 'public, max-age=21600',
            'x-content-type-options': 'nosniff',
          });
          res.end(buf);
        };
        if (isVirtualSystemUid(uid)) {
          if (asJson) sendJson({ ok: false, error: '系统虚拟设备不支持拉取头像' }, 404);
          else { res.writeHead(404); res.end(); }
          return;
        }
        const now = Date.now();
        const cached = qqAvatarCache.get(uid);
        if (cached && now - cached.at < 6 * 3600_000) {
          sendAvatarHit(cached.buf, cached.ct);
          return;
        }
        try {
          const upstream = await proxyAwareFetch(`https://q1.qlogo.cn/g?b=qq&nk=${uid}&s=100`, {
            signal: AbortSignal.timeout(5000),
          });
          const ct = String(upstream.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
          if (!upstream.ok || !ct.startsWith('image/')) {
            if (asJson) sendJson({ ok: false, error: '头像拉取失败' }, 404);
            else { res.writeHead(404); res.end(); }
            return;
          }
          const buf = Buffer.from(await upstream.arrayBuffer());
          if (!buf.length || buf.length > 256 * 1024) {
            if (asJson) sendJson({ ok: false, error: '头像大小异常' }, 404);
            else { res.writeHead(404); res.end(); }
            return;
          }
          if (qqAvatarCache.size >= 256) {
            qqAvatarCache.delete(qqAvatarCache.keys().next().value);
          }
          qqAvatarCache.set(uid, { buf, ct, at: now });
          sendAvatarHit(buf, ct);
        } catch {
          if (asJson) sendJson({ ok: false, error: '头像拉取超时' }, 404);
          else { res.writeHead(404); res.end(); }
        }
        return;
      }
      const suppliedSidecarToken = String(
        req.headers['x-sidecar-token']
        ?? url.searchParams.get('sidecarToken')
        ?? (isSidecarReq ? url.searchParams.get('token') : '')
        ?? readBridgeCookie(req, '__cat_sidecar_tok')
        ?? ''
      ).trim();
      const sidecarShellGet = isSidecarReq && req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html' || url.pathname === '/preload.js');
      const sidecarAuthOk = isSidecarReq && (
        sidecarShellGet
        || tokenEq(suppliedSidecarToken, runtimeSidecarToken)
      );
      const suppliedToken = String(url.searchParams.get('token') ?? req.headers['x-console-token'] ?? '');
      const tokenMatches = sidecarAuthOk || (() => {
        if (!consoleToken) return false;
        const a = Buffer.from(suppliedToken, 'utf8');
        const b = Buffer.from(consoleToken, 'utf8');
        if (a.length !== b.length) return false;
        return crypto.timingSafeEqual(a, b);
      })();
      // 通用中立标准 Webhook 接口（独立 Bearer Token 鉴权，与控制台 consoleToken 物理隔离，外部客户端绝无权访问管理接口）
      if (req.method === 'POST' && url.pathname === '/api/generic/v1/message') {
        const ctype = String(req.headers['content-type'] ?? '');
        if (!ctype.toLowerCase().includes('application/json')) {
          sendJson({ ok: false, error: '请求必须是 application/json' }, 415);
          return;
        }
        await genericAdapter.handleHttpMessage(req, res, url, readBody, sendJson);
        return;
      }
      if (consoleToken && !tokenMatches) {
        if (req.method === 'GET' && url.pathname === '/') {
          res.writeHead(401, { 'content-type': 'text/html; charset=utf-8', ...SECURITY_HEADERS });
          res.end(`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>AGY哈基米控制台 · 访问验证</title>
<style>
  :root { color-scheme: light dark; }
  body {
    margin:0; min-height:100vh; display:grid; place-items:center;
    font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display","PingFang SC","Segoe UI",sans-serif;
    background:
      radial-gradient(60vmax 55vmax at 15% 15%, rgba(0,122,255,.28), transparent 68%),
      radial-gradient(55vmax 50vmax at 85% 20%, rgba(255,55,95,.24), transparent 68%),
      radial-gradient(58vmax 55vmax at 75% 85%, rgba(90,200,250,.24), transparent 70%),
      #090d16;
    color:#f5f5f7;
  }
  .card {
    width:min(430px,calc(100vw - 32px));
    background:linear-gradient(160deg,rgba(255,255,255,.14) 0%,rgba(255,255,255,.04) 45%,rgba(255,255,255,.08) 100%),rgba(24,30,48,.52);
    backdrop-filter:blur(42px) saturate(195%); -webkit-backdrop-filter:blur(42px) saturate(195%);
    border:1px solid rgba(255,255,255,.18); border-radius:28px; padding:28px;
    box-shadow:inset 0 1.5px 1px rgba(255,255,255,.32),inset 0 -1px 1px rgba(255,255,255,.08),0 24px 60px rgba(0,0,0,.55);
  }
  .head { display:flex; align-items:center; gap:12px; margin-bottom:12px; }
  .head img { width:44px; height:44px; border-radius:14px; object-fit:cover; border:1.5px solid rgba(255,255,255,.5); }
  h1 { margin:0; font-size:18px; font-weight:700; letter-spacing:-.3px; }
  .sub { font-size:11.5px; color:#9aa6be; margin-top:2px; }
  p { margin:0 0 16px; font-size:13px; color:#c6d0e3; line-height:1.6; }
  .field { display:flex; gap:8px; margin-bottom:14px; }
  input {
    flex:1; min-width:0; padding:10px 14px; border-radius:14px;
    border:1px solid rgba(255,255,255,.16); background:rgba(8,12,22,.52);
    box-shadow:inset 0 1.5px 4px rgba(0,0,0,.45); color:#fff; font-size:14px; outline:none;
  }
  input:focus { border-color:#409cff; box-shadow:0 0 0 3px rgba(10,132,255,.28); }
  button {
    padding:10px 18px; border-radius:999px; border:1px solid rgba(255,255,255,.38);
    background:linear-gradient(180deg,rgba(64,160,255,.95),rgba(0,113,227,.96));
    box-shadow:inset 0 1.5px 1px rgba(255,255,255,.68),0 8px 20px -4px rgba(0,122,255,.45);
    color:#fff; font-size:13.5px; font-weight:600; cursor:pointer;
  }
  button.sec { background:rgba(255,255,255,.10); border-color:rgba(255,255,255,.18); box-shadow:inset 0 1px .5px rgba(255,255,255,.25); color:#e2e8f0; }
  .actions { display:flex; gap:8px; align-items:center; justify-content:space-between; }
  .err { min-height:18px; margin-top:10px; font-size:12px; color:#ff8f84; }
  code { background:rgba(0,0,0,.35); padding:2px 7px; border-radius:7px; font-size:12px; }
</style>
</head>
<body>
<form class="card" id="loginForm">
  <div class="head"><img src="/author-avatar.jpg?v=2" alt="陆嘉静"><div><h1>AGY哈基米控制台</h1><div class="sub">By Bilibili 陆嘉静 · Liquid Glass</div></div></div>
  <p>请输入访问令牌进入控制台（保存在 <code>state/console-token</code> 或 <code>config.json</code>）。</p>
  <div class="field">
    <input id="tok" type="password" placeholder="粘贴控制台访问令牌…" autocomplete="off" autofocus required>
    <button type="button" class="sec" id="toggleVis">显示</button>
  </div>
  <div class="actions">
    <span style="font-size:12px;color:#94a3b8">按 Enter 或点击右侧按钮登录</span>
    <button type="submit">进入控制台</button>
  </div>
  <div class="err" id="errMsg">${suppliedToken ? '令牌无效，请检查后重试。' : ''}</div>
</form>
<script>
(function(){
  const input = document.getElementById('tok');
  const toggle = document.getElementById('toggleVis');
  const err = document.getElementById('errMsg');
  const hash = location.hash || '';
  const hasBadQuery = new URLSearchParams(location.search).has('token');
  try {
    const saved = localStorage.getItem('qq_bridge_console_token');
    if (saved && !hasBadQuery) {
      location.replace('/?token=' + encodeURIComponent(saved) + hash);
      return;
    }
  } catch {}
  toggle.addEventListener('click', function(){
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    toggle.textContent = show ? '隐藏' : '显示';
  });
  document.getElementById('loginForm').addEventListener('submit', function(e){
    e.preventDefault();
    const t = String(input.value || '').trim();
    if (!t) { err.textContent = '请输入访问令牌'; return; }
    try { localStorage.setItem('qq_bridge_console_token', t); } catch {}
    location.href = '/?token=' + encodeURIComponent(t) + hash;
  });
})();
</script>
</body>
</html>`);
        } else {
          sendJson({ ok: false, error: '未授权：请提供控制台访问令牌' }, 401);
        }
        return;
      }
      // 智能体调用隔离（集中关卡）。
      //
      // 背景：控制台令牌是「管理端全权」，会话令牌是「只能动自己这个会话」。MCP 工具进程
      // 两者都持有，所以「这次请求到底是智能体发的还是管理端发的」必须由请求自己声明。
      // 各端点用 `if (x-agent-token && !agentTokenOk(...))` 做会话绑定校验，但那个写法在
      // **头缺失时整条跳过** —— 而头缺失恰恰是模型没传 token 时的自然结果
      // （旧版 mcp-OneBot 网关-safe.js 用 `...(token ? {...} : {})` 直接省略了这个头）。
      // 于是「漏传令牌」不是被拒绝，而是**升级成控制台全权**：典型的 confused deputy。
      //
      // 现在 MCP 端一律带上 x-agent-call: 1；带了令牌就必须命中某个活跃会话，
      // 端点自己漏写校验也不会退回管理端。
      //
      // 但「没带令牌」的智能体调用不能一律拒绝：closed-agent（管理员私聊）模式下模型
      // 本来就**没有**会话令牌（令牌只在 reserved2 的唤醒提示里下发），而 qq_send_group_message
      // / qq_list_groups 等工具必须在这个模式里可用（工具描述写的也是"closed-agent 模式不需要"）。
      // 这些端点各自按模式判定（/api/send/* 只在 closed-agent 放行；/api/images/* 在 reserved2
      // 强制要令牌；/api/status 对智能体调用只回最小对象），所以这里把「无令牌智能体调用」
      // 限制到这条非 v2 会话面；整个 /api/socialV2/ 前缀一概不放——那里的 token 校验全是
      // `if (x-agent-token && …)`，放进来就等于退化成管理端全权（confused deputy）。
      if (req.headers['x-agent-call'] !== undefined) {
        const agentToken = req.headers['x-agent-token'];
        const hasToken = typeof agentToken === 'string' && agentToken !== '';
        if (hasToken && !isLiveAgentToken(agentToken)) {
          sendJson({ ok: false, error: '未授权：智能体调用携带的会话令牌无效' }, 403);
          return;
        }
        if (!hasToken) {
          const tokenlessAgentAllowed = url.pathname === '/api/status'
            || url.pathname.startsWith('/api/send/')
            || url.pathname.startsWith('/api/images/')
            || url.pathname.startsWith('/api/bili/agent/')
            || url.pathname.startsWith('/api/douyin/agent/')
            || url.pathname.startsWith('/api/ncm/agent/')
            || url.pathname.startsWith('/api/shared-memory/desktop/');
          if (!tokenlessAgentAllowed) {
            sendJson({ ok: false, error: '未授权：该接口的智能体调用必须携带有效的会话令牌' }, 403);
            return;
          }
        }
      }
      // CSRF 防护：所有写操作必须是 application/json，且（若带 Origin）必须来自本机页面。
      // 默认未配 consoleToken 时，这可阻止任意网页用表单/跨站请求触发
      // /api/restart、/api/workspace/reset、/api/role 等破坏性接口。
      if (req.method !== 'GET') {
        const ctype = String(req.headers['content-type'] ?? '');
        if (!ctype.toLowerCase().includes('application/json')) {
          sendJson({ ok: false, error: '请求必须是 application/json' }, 415);
          return;
        }
        const origin = req.headers['origin'];
        if (origin && !isSidecarReq && !isTrustedPluginOrigin) {
          let originHost = '';
          try { originHost = new URL(String(origin)).host; } catch {}
          if (![`127.0.0.1:${boundPort}`, `localhost:${boundPort}`, `[::1]:${boundPort}`].includes(originHost)) {
            sendJson({ ok: false, error: '跨站请求被拒绝' }, 403);
            return;
          }
        }
      }
      try {
        // 空 agent token 一律拒绝，防止 MCP 传入空字符串时被当作“管理端/无 token”绕过校验
        const closedAgentMedia = currentMode === 'closed-agent' && [
          '/api/socialV2/sticker-list', '/api/socialV2/sticker-image',
          '/api/socialV2/send-sticker', '/api/socialV2/self-image',
          '/api/socialV2/shared-memory', '/api/socialV2/shared-memory-add',
        ].includes(url.pathname);
        const biliSharedMemPass = (url.pathname === '/api/socialV2/shared-memory' || url.pathname === '/api/socialV2/shared-memory-add')
          && isBiliAgentToken(String(req.headers['x-agent-token'] || ''));
        if (req.headers['x-agent-token'] === '') {
          sendJson({ ok: false, error: 'agent token 不能为空' }, 403);
          return;
        }
        // 暂停二代 AI 时，所有带 agent token 的 v2 工具调用一律拒绝
        if (!closedAgentMedia && !biliSharedMemPass && socialV2.paused && req.headers['x-agent-token'] && (url.pathname.startsWith('/api/socialV2/') || url.pathname.startsWith('/api/send/') || url.pathname.startsWith('/api/images/'))) {
          sendJson({ ok: false, error: 'AI 已暂停，当前不允许执行 v2 工具' }, 403);
          return;
        }
        // 二代模式总开关：关闭后 agent token 调用的 v2 工具全部拒绝（控制台仍可管理）
        if (!closedAgentMedia && !biliSharedMemPass && cfg.socialV2?.enabled === false && req.headers['x-agent-token'] && (url.pathname.startsWith('/api/socialV2/') || url.pathname.startsWith('/api/send/') || url.pathname.startsWith('/api/images/'))) {
          sendJson({ ok: false, error: '二代模式已关闭，当前不允许执行 v2 工具' }, 403);
          return;
        }
        // 模式隔离：带 agent token 的 v2 接口只允许在 reserved2 模式下使用
        if (req.headers['x-agent-token'] && url.pathname.startsWith('/api/socialV2/') && currentMode !== 'reserved2' && !closedAgentMedia && !biliSharedMemPass) {
          sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
          return;
        }
        // 管理端专用 v2 接口：带 agent token 的请求一律拒绝，防止 MCP 工具越权访问控制台功能
        // /api/socialV2/initial-prompt 也在这里：它是操作者写给 AI 的"环境背景"，
        // 让 AI 自己读/改等于把控制台的管理输入（以及未来可能写入的其它群信息）交给会话主体。
        const adminOnlyV2Paths = ['/api/socialV2/config', '/api/socialV2/session-hints', '/api/socialV2/session-wake', '/api/socialV2/custom-preset', '/api/socialV2/activity', '/api/socialV2/reset', '/api/socialV2/states', '/api/socialV2/wake', '/api/socialV2/wake-quota-reset', '/api/socialV2/initial-prompt', '/api/permissions', '/api/silence-judge'];
        if (req.headers['x-agent-token'] && (adminOnlyV2Paths.includes(url.pathname) || url.pathname.startsWith('/api/memory-v2/') || (url.pathname === '/api/socialV2/feedback' && req.method === 'GET') || (url.pathname === '/api/socialV2/tool-log' && req.method === 'GET'))) {
          sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
          return;
        }
        // 表情库管理接口只允许控制台（带 agent token 的 v2 工具一律拒绝，防止越权改库）
        if (req.headers['x-agent-token'] && (url.pathname === '/api/stickers' || url.pathname.startsWith('/api/stickers/'))) {
          sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
          return;
        }
        // agent token 默认拒绝：MCP 的 v2 工具同时携带 x-console-token 与 x-agent-token，
        // 因此仅靠控制台令牌挡不住 AI。这里改成白名单：只有 AI 真正需要的面放行，
        // 其余（人格/提示词/思考强度/白名单/重启…）一律 403——避免以后新增管理端点时忘记拉黑。
        if (req.headers['x-agent-token']) {
          const agentAllowed = url.pathname === '/api/status'
            || url.pathname.startsWith('/api/socialV2/')
            || url.pathname.startsWith('/api/send/')
            || url.pathname.startsWith('/api/images/')
            || url.pathname.startsWith('/api/bili/agent/')
            || url.pathname.startsWith('/api/douyin/agent/')
            || url.pathname.startsWith('/api/ncm/agent/')
            || url.pathname === '/api/authorize/read';
          if (!agentAllowed) {
            sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
            return;
          }
        }
        // 只读降级：黑话库/表情库在启动时加载失败时，写接口必须**明确失败**。
        // 旧行为是 save 函数里只打一行日志就 return，而接口照样回 {ok:true}：
        // 控制台显示"✅ 已保存"，实际只改在内存里，重启后全部消失。
        if (req.method !== 'GET') {
          const readonlyStore = (!slangStoreWritable && (url.pathname === '/api/slang'
            || url.pathname === '/api/slang/clear'
            || url.pathname === '/api/slang/extract'
            || url.pathname === '/api/slang/research'
            || url.pathname.startsWith('/api/slang/batch-')
            || url.pathname === '/api/socialV2/slang/submit')) ? '黑话库'
            : (!stickerStoreWritable && (url.pathname === '/api/stickers/sync'
              || url.pathname === '/api/stickers/note'
              || url.pathname === '/api/stickers/remark'
              || url.pathname === '/api/stickers/batch-import'
              || url.pathname === '/api/stickers/auto-tag'
              || url.pathname === '/api/stickers/update'
              || url.pathname === '/api/stickers/delete'
              || url.pathname === '/api/socialV2/sticker-note'
              || url.pathname === '/api/socialV2/sticker-remark'
              || url.pathname === '/api/socialV2/collect-sticker')) ? '表情库'
              : '';
          if (readonlyStore) {
            sendJson({ ok: false, error: `${readonlyStore}处于只读降级状态（启动时加载失败，未覆盖原文件），本次修改不会落盘；请修复 state/ 下的对应文件后重启桥接` }, 503, { safeError: true });
            return;
          }
        }
        if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
          const pageHeaders = {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-cache, no-store, must-revalidate',
            ...SECURITY_HEADERS,
          };
          try {
            let html = fs.readFileSync(path.join(CODE_ROOT, 'public', 'console.html'), 'utf8');
            const verSuffix = encodeURIComponent(getConsoleAssetVer());
            html = html
              .replace(/href="(\/styles\/[a-z0-9-]+\.css)(?:\?[^"]*)?"/gi, `href="$1?v=${verSuffix}"`)
              .replace(/src="(\/views\/[a-z0-9-]+\.js)(?:\?[^"]*)?"/gi, `src="$1?v=${verSuffix}"`);
            if (isSidecarReq) {
              const bootPayload = JSON.stringify({
                embedded: true,
                bridgePort: boundBridgePort,
              }).replace(/</g, '\\u003c');
              const bootScript = `<script src="/preload.js"></script>\n<script>window.__CAT_SIDECAR__=${bootPayload};</script>`;
              html = html.replace('<head>', () => `<head>\n${bootScript}`);
              const urlTok = String(url.searchParams.get('sidecarToken') ?? url.searchParams.get('token') ?? '').trim();
              if (urlTok && tokenEq(urlTok, runtimeSidecarToken)) {
                pageHeaders['set-cookie'] = `__cat_sidecar_tok=${encodeURIComponent(runtimeSidecarToken)}; HttpOnly; SameSite=Strict; Path=/`;
              }
            }
            res.writeHead(200, pageHeaders);
            res.end(html);
          } catch {
            res.writeHead(500, pageHeaders);
            res.end('控制台页面缺失：public/console.html');
          }
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/status') {
          const rs = readRoleState();
          // 带 agent token 的调用来自 QQ 群里的 AI：只能拿到它自己该知道的运行状态。
          // activity 是**全局**收发摘要（含其它群的发言片段与告警），ownerQQ/白名单属于管理信息，
          // 都不能给到会话级主体，否则 A 群的 AI 能读到 B 群的内容。
          // 判定「是不是智能体调用」必须同时看 x-agent-call：无令牌的智能体调用
          // （旧只读工具的模式探测）不带 x-agent-token，但它同样**绝不能**拿到管理端字段
          // —— ownerQQ / 白名单 / activity（含其它群的发言片段）是跨群管理信息。
          // 只认 token 会让这类请求落到下面的完整对象上，等于把 A 群的 AI 变成管理端。
          if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
            sendJson({
              mode: currentMode,
              role: rs.role ?? null,
              roleMode: rs.mode ?? 'active',
              dshReady,
              socialV2Paused: socialV2.paused,
            });
            return;
          }
          if (isAgyBackend) {
            try { await api.refreshClientLsStatus?.({ force: false }); } catch {}
          }
          const agyStatus = isAgyBackend ? (api.getLiveStatus?.() ?? null) : null;
          const agyReady = isAgyBackend ? isAgyEngineReady(agyStatus) : false;
          if (agyStatus) agyStatus.engineReady = agyReady;
          sendJson({
            version: PLUGIN_VERSION,
            backend: cfg.backend,
            mode: currentMode,
            closedAgentPreset,
            role: rs.role ?? null,
            roleMode: rs.mode ?? 'active',
            dshReady: isAgyBackend ? (dshReady || agyReady) : dshReady,
            dshConnected: isAgyBackend ? agyReady : dshReady,
            agy: agyStatus,
            ownerQQ: cfg.ownerQQ ?? null,
            allowGroups: cfg.allow?.groups ?? [],
            allowPrivate: cfg.allow?.private ?? [],
            socialV2Paused: socialV2.paused,
            // 上游健康只给操作者看：它包含网关诊断信息（good/hint），
            // 属于管理侧观测，不该进 QQ 会话里那个受限的智能体视图。
            onebot: onebotHealthSnapshot(),
            wechat: wechatHealthSnapshot(),
            ...(() => {
              const ffmpegInfo = probeFfmpegExecutable({ ffmpegPath: cfg.socialV2?.voice?.ffmpegPath || null });
              return {
                ffmpeg: ffmpegInfo,
                observability: runtimeMetrics.getSnapshot({
                  silenceJudgeStats: silenceJudge.getStats(),
                  onebot: { ...onebotHealthSnapshot(), mode: cfg.onebot?.mode || 'hybrid' },
                  agy: agyStatus,
                  ffmpeg: ffmpegInfo,
                  sseClients: globalThis.__catActiveLiveSseStreams?.size || 0,
                  sqliteDbPath: path.join(STATE_DIR, 'memory-v2.sqlite'),
                  activeSessions: Object.keys(state.sessions || {}).length,
                }),
              };
            })(),
            bilibili: {
              ...(await biliClient.getStatus({
                verifyOnline: false,
                dailyCommentLimit: cfg.bilibili?.dailyCommentLimit ?? 10,
              })),
              enabled: Boolean(cfg.bilibili?.enabled),
              ownerMid: cfg.bilibili?.ownerMid || '',
              ownerName: cfg.bilibili?.ownerName || '主人',
              pollerRunning: biliRuntime.running,
              lastPollAt: biliRuntime.lastPollAt,
            },
            consolePort: boundBridgePort,
            reverseWsUrl: `ws://127.0.0.1:${boundBridgePort}${cfg.onebot?.reversePath || '/onebot/v11/ws'}`,
            sidecarMode: Boolean(process.env.QQ_CAT_SIDECAR_MODE),
            dataDir: ROOT,
            uiAssetVer: getConsoleAssetVer(),
            pluginVersion: getLocalVersionInfo(CODE_ROOT),
            activity: readActivityTail(100)
          });
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/doctor') {
          if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
            sendJson({ ok: false, error: '该体检接口仅控制台可用' }, 403);
            return;
          }
          const checks = [];
          const hasConfig = fs.existsSync(path.join(ROOT, 'config.json'));
          checks.push({
            name: '数据目录与持久化',
            status: hasConfig && stateWritable ? 'ok' : (hasConfig ? 'warn' : 'fail'),
            summary: `${ROOT}（配置${hasConfig ? '已就绪' : '缺失'}，账本与状态${stateWritable ? '可写' : '只读降级'}）`,
            advice: (!hasConfig || !stateWritable) ? '检查数据目录读写权限或磁盘剩余空间，必要时修复 state/ 下受损 JSON。' : '',
          });

          const ob = onebotHealthSnapshot();
          checks.push({
            name: 'OneBot 协议端连通',
            status: ob.connected ? (ob.accountOnline === false ? 'warn' : 'ok') : 'fail',
            summary: ob.connected
              ? `已连接（${cfg.onebot?.mode || 'ws-reverse'}，QQ=${selfUserId || ob.selfId || '未知'}，账号${ob.accountOnline === false ? '离线' : '在线'}）`
              : `未连接（模式=${cfg.onebot?.mode || 'ws-reverse'}，等待机器人连入）`,
            advice: ob.connected ? '' : `请在 NapCat/OpenQQ/SnowLuma 添加反向 WS 地址 ws://127.0.0.1:${boundBridgePort}${cfg.onebot?.reversePath || '/onebot/v11/ws'}。`,
          });

          const gCnt = (cfg.allow?.groups || []).length;
          const pCnt = (cfg.allow?.private || []).length;
          checks.push({
            name: '白名单与管理员',
            status: (gCnt > 0 || pCnt > 0 || cfg.ownerQQ) ? 'ok' : 'warn',
            summary: `管理员=${cfg.ownerQQ || '未设'} · 白名单群 ${gCnt} 个 · 好友 ${pCnt} 位`,
            advice: (gCnt === 0 && pCnt === 0) ? '当前白名单为空，请到左侧「🛡️ 群与白名单」勾选至少一个群聊或好友。' : '',
          });

          if (isAgyBackend) {
            try { await api.refreshClientLsStatus?.({ force: false }); } catch {}
          }
          const agyLive = isAgyBackend ? (api.getLiveStatus?.() || {}) : {};
          const engineReady = isAgyBackend ? (dshReady || isAgyEngineReady(agyLive)) : dshReady;
          const cbOpen = Boolean(agyLive.circuitBreaker?.open);
          const isoNow = resolveEffectiveBotAgyHome(cfg.agy || {}, { dataDir: ROOT });
          const isoCreds = isoNow.enabled ? inspectBotAgyHomeCredentials(isoNow.effectiveHome) : null;
          const isoMissingCliAuth = Boolean(isoNow.enabled && (agyLive.backend === 'agy-cli' || cfg.agy?.backendMode === 'agy-cli') && !isoCreds?.hasCredentials);
          checks.push({
            name: 'AI 推理引擎',
            status: !engineReady ? 'fail' : ((cbOpen || isoMissingCliAuth) ? 'warn' : 'ok'),
            summary: engineReady
              ? `${agyLive.backend || 'client-ls'} 已就绪（模型=${agyLive.model || cfg.agy?.model || AGY_DEFAULT_MODEL}${isoNow.enabled ? ` · 独立目录隔离${isoCreds?.hasCredentials ? '凭据已就绪' : '待同步凭据'}` : ''}${cbOpen ? '，⚠️ 429 熔断冷却中' : ''}）`
              : '未检测到运行中的 Antigravity 客户端或 CLI',
            advice: !engineReady
              ? '保持 Antigravity 客户端窗口开启，或前往「模型与思考 → AI 推理引擎」配置 agy CLI。'
              : (isoMissingCliAuth
                ? '当前已开启独立 botAgyHome 隔离目录但尚未检测到 CLI 登录凭据，请前往「模型与思考 → AI 推理引擎」点击「同步桌面端登录凭据」或引导登录。'
                : (cbOpen ? '上游触发 429 限流熔断保护，请稍等冷却结束后自动恢复。' : '')),
          });

          let mcpCheck = { name: '客户端 OneBot MCP', status: 'warn', summary: '尚未探测到客户端 MCP 状态', advice: '如群聊报 call_mcp_tool 无法执行，请在客户端插件页点一次「刷新 MCP」。' };
          try {
            const ep = await discoverClientLanguageServer({ force: false });
            if (ep) {
              const statesRes = await callClientLsRpc(ep, 'exa.language_server_pb.LanguageServerService/GetMcpServerStates', {}, 4000);
              const list = Array.isArray(statesRes?.states) ? statesRes.states : [];
              const onebotMcp = list.find((s) => String(s?.spec?.originalServerName || '').toLowerCase() === 'onebot' || /(?:^|[_:/-])onebot$/i.test(String(s?.spec?.serverName || '')));
              const toolCnt = Array.isArray(onebotMcp?.tools) ? onebotMcp.tools.length : 0;
              if (onebotMcp && onebotMcp.status === 'MCP_SERVER_STATUS_READY' && toolCnt > 0) {
                mcpCheck = { name: '客户端 OneBot MCP', status: 'ok', summary: `${onebotMcp.spec.serverName} READY（${toolCnt} 个工具）`, advice: '' };
              } else {
                mcpCheck = { name: '客户端 OneBot MCP', status: 'fail', summary: `${onebotMcp?.spec?.serverName || 'onebot'} 未就绪（status=${onebotMcp?.status || 'missing'}, tools=${toolCnt}）`, advice: '点击下方重新体检或重启插件宿主以拉起 onebot MCP。' };
              }
            }
          } catch {}
          checks.push(mcpCheck);

          const ffProbe = probeFfmpegExecutable({ ffmpegPath: cfg.socialV2?.voice?.ffmpegPath || null });
          checks.push({
            name: 'FFmpeg 动图与音频转码',
            status: ffProbe.available ? 'ok' : 'warn',
            summary: ffProbe.available
              ? `已就绪（${ffProbe.path || 'PATH'}）`
              : '未检测到 ffmpeg（GIF 动图已自动启用内置首帧 PNG 识别兜底）',
            advice: ffProbe.available
              ? ''
              : '安装 ffmpeg 加入系统 PATH（或在 config.json 配置 socialV2.voice.ffmpegPath）后，可解锁 GIF 多帧拼图网格、B 站无字幕九宫格抽帧与语音音量调节。',
          });

          const lockWake = cfg.socialV2?.wake?.lockAgentWakeOverride !== false;
          const preWait = cfg.socialV2?.wake?.preSleepWaitEnabled === true;
          const slangOn = cfg.slang?.enabled === true;
          checks.push({
            name: '省流与安全护栏',
            status: (!preWait && lockWake) ? 'ok' : 'warn',
            summary: `档位锁定=${lockWake ? '开' : '关'} · 5分钟蹲守=${preWait ? '开(较耗额度)' : '关'} · 后台黑话=${slangOn ? '开' : '关'} · 轮换线=${cfg.agy?.contextGuard?.maxContextTokens || 65000}/${cfg.agy?.contextGuard?.maxTurnsPerConv || 15}轮`,
            advice: preWait ? '建议在「二代仿真」关闭沉睡前强制等待，可立省 40% 以上步数。' : '',
          });

          sendJson({
            ok: true,
            checkedAt: new Date().toISOString(),
            nodeVersion: process.version,
            dataDir: ROOT,
            checks,
          });
          return;
        }
        // 已模块化拆出的子路由：权限矩阵 / 沉默判官 / SQLite 记忆 / 共享记忆 / 通用通道 / B站 / 用量 / 热更新
        if (await bridgeRouter(req, res, url, { readBody, sendJson, closedAgentMedia })) {
          return;
        }
        sendJson({ ok: false, error: 'not found' }, 404);
      } catch (error) {
        const status = Number(error?.statusCode) || 500;
        sendJson({ ok: false, error: error?.message ?? String(error) }, status);
      }
    });
    consoleServerRef = server;
    server.on('upgrade', (req, socket, head) => {
      try {
        if (!wechatBot?.handleUpgrade?.(req, socket, head) && !bot.handleUpgrade(req, socket, head) && !genericAdapter.handleUpgrade(req, socket, head)) {
          socket.destroy();
        }
      } catch {
        try { socket.destroy(); } catch {}
      }
    });
    server.listen(port, '127.0.0.1', () => {
      const actual = server.address()?.port ?? port;
      log(`本地桥接与反向 WS 网关已启动：http://127.0.0.1:${actual} (反向 WS: ws://127.0.0.1:${actual}${cfg.onebot?.reversePath || '/onebot/v11/ws'})`);
    });
    server.on('error', (error) => {
      log(`桥接端口服务错误: ${error?.message ?? error}`);
      if (error?.code === 'EADDRINUSE') {
        if (process.env.QQ_CAT_SIDECAR_MODE) {
          // 防止宿主异常重启时多个 Sidecar 并发拉起，若确认同端口已是本桥接在服务则直接干净退出，绝不退到随机端口形成双活竞争 OneBot
          const probe = http.get(`http://127.0.0.1:${port}/api/status`, { timeout: 1200 }, (pRes) => {
            pRes.resume();
            if (pRes.statusCode === 200 || pRes.statusCode === 401 || pRes.statusCode === 403) {
              log(`⚠️ 检测到固定桥接端口 ${port} 已有本桥接实例在线，退出当前重复 Sidecar 后端实例以防止双活竞争`);
              releaseLock();
              process.exit(0);
              return;
            }
            log(`⚠️ 固定桥接端口 ${port} 已被外部程序占用，自动改为系统分配空闲端口运行（可在控制台修改 consolePort）`);
            server.listen(0, '127.0.0.1');
          });
          probe.on('error', () => {
            log(`⚠️ 固定桥接端口 ${port} 已被占用，自动改为系统分配空闲端口运行（可在控制台修改 consolePort）`);
            server.listen(0, '127.0.0.1');
          });
          probe.on('timeout', () => {
            probe.destroy();
          });
          return;
        }
        console.error(`[bridge] 桥接端口 ${port} 已被占用（可能已有实例在运行），退出。`);
        process.exit(2);
      }
      process.exit(1);
    });

    // 若运行于 Antigravity 客户端 Sidecar 模式，同时监听客户端分配的内嵌面板端口
    const sidecarPort = parseInt(process.env.QQ_CAT_SIDECAR_PORT || '', 10);
    if (Number.isFinite(sidecarPort) && sidecarPort > 0 && sidecarPort !== port) {
      const sidecarServer = http.createServer((req, res) => {
        req.__isSidecarPort = true;
        server.emit('request', req, res);
      });
      sidecarServer.on('upgrade', (req, socket, head) => {
        try {
          if (!wechatBot?.handleUpgrade?.(req, socket, head) && !bot.handleUpgrade(req, socket, head)) socket.destroy();
        } catch {
          try { socket.destroy(); } catch {}
        }
      });
      sidecarServer.listen(sidecarPort, '127.0.0.1', () => {
        log(`Antigravity 客户端内嵌面板服务已就绪：http://127.0.0.1:${sidecarPort}`);
      });
      sidecarServer.on('error', (err) => {
        log(`Sidecar 面板监听异常: ${err?.message ?? err}`);
      });
    }
    return server;
  }

  // 会话代际：reset/清空工作区时递增，防止在途 ensureSession 把旧会话"复活"
  let sessionEpoch = 0;

  // 待应答的提问/审批：convKey -> pending
  const pending = new Map(); // key -> { kind, rpcId, sessionId, ... }

  // QQ 发送队列（顺序发送 + 间隔，避免触发频率限制）
  //
  // ── 为什么按会话分链（而不是全局一条链）─────────────────────────────────────
  //
  // 原来这里是模块级唯一一条 `let sendChain = Promise.resolve()`，所有会话共用。
  // 于是 A 群连发 6 条（条间还有 sendDelayMs 的随机间隔）时，B 群的一条消息要排在
  // 它后面等着 —— 实测 B 群被阻塞约 7.3 秒。三个后果：
  //
  //   ① 跨会话串行：活跃群的刷屏会把其它群/私聊的回复一起拖慢；
  //   ② 时序侧信道：观察"我的消息多久被回"可以推断另一个会话正在刷屏（而攻击者
  //      本来不该知道别的会话的存在）；
  //   ③ 与"按会话隔离"的整体设计不一致 —— 会话状态、令牌、水位都是 per-key 的，
  //      唯独发送队列是全局的。
  //
  // 需要保序的只有**同一个会话内部**：`sendToQQ` 的"先文字后表情"、`sendBurst` 的
  // 条间间隔，都是同一 key 内的顺序要求。跨 key 没有任何顺序语义，不需要串。
  const sendChains = new Map();
  const activeSendChainStore = typeof AsyncLocalStorage === 'function'
    ? new AsyncLocalStorage()
    : { getStore: () => undefined, run: (_store, fn) => fn() };
  const SEND_CHAIN_SAFETY_TIMEOUT_MS = 90_000;
  const sendChainKey = (key) => (typeof canonicalV2Key === 'function' ? canonicalV2Key(key) : '') || String(key);
  const sendChainFor = (key) => {
    const canonical = sendChainKey(key);
    if (activeSendChainStore.getStore() === canonical) {
      return Promise.resolve();
    }
    return sendChains.get(canonical) ?? Promise.resolve();
  };
  /** 记回该会话的链尾；防同链重入自锁，并带兜底超时自动释放防止异常永久阻塞后续消息。 */
  function rememberSendChain(key, chain) {
    const canonical = sendChainKey(key);
    if (activeSendChainStore.getStore() === canonical) {
      return chain;
    }
    sendChains.set(canonical, chain);
    let guardTimer = setTimeout(() => {
      guardTimer = null;
      if (sendChains.get(canonical) === chain) {
        sendChains.delete(canonical);
        if (typeof log === 'function') {
          log(`[send-chain] 警告：${canonical} 发送链超过 ${Math.round(SEND_CHAIN_SAFETY_TIMEOUT_MS / 1000)}s 未收口，已自动释放队列锁防止消息阻塞`);
        }
      }
    }, SEND_CHAIN_SAFETY_TIMEOUT_MS);
    guardTimer.unref?.();
    const cleanup = () => {
      if (guardTimer) {
        clearTimeout(guardTimer);
        guardTimer = null;
      }
      if (sendChains.get(canonical) === chain) sendChains.delete(canonical);
    };
    chain.then(cleanup, cleanup);
    return chain;
  }
  function resetSendChain(key) {
    if (!key) return;
    sendChains.delete(sendChainKey(key));
  }
  function redactKnownTokensOnly(text) {
    let s = String(text ?? '');
    for (const setRef of [KNOWN_AGENT_TOKENS, EXTRA_PROTECTED_TOKENS]) {
      for (const token of setRef) {
        if (token && s.includes(token)) s = s.split(token).join('***');
      }
    }
    // 整串没命中时再看片段：拆成两条发出去的令牌，单条只有片段，
    // 这里必须把片段也抹掉，否则两条拼起来仍是完整令牌。
    return hasKnownTokenFragment(s) ? '***' : s;
  }

  // 最近一次发送是否全部成功（按 key）。调用方据此决定要不要刷新「我发过言了」的时间戳 ——
  // 旧实现把发送失败吞成一行日志后**照常 resolve**，于是调用方以为发言成功，
  // 更新 lastAiReplyAt / 活跃调度，实际群里什么都没收到，而且只有一行滚动日志能看出问题。
  const lastSendFailed = new Map(); // key -> true（下一次成功即清除）

  function canFallbackAfterForwardError(err) {
    if (!err || typeof err !== 'object') return false;
    const code = String(err.code || '').trim();
    if (code === 'ONEBOT_RECONFIGURED' || code === 'ONEBOT_RESET' || code === 'ONEBOT_CLOSED') {
      return false;
    }
    if (err._notSentOverWs === true) return true;
    if (err.name === 'OneBotApiError') {
      const textMsg = `${err.wording || ''} ${err.message || ''}`;
      if (err.retcode === 404 || err.retcode === 1404) return true;
      if (/(?:unsupported|not[_\s-]?(?:support|implement)|unknown[_\s-]?(?:action|api)|invalid[_\s-]?action|does[_\s-]?not[_\s-]?exist|不支持|未实现|未知(?:动作|接口))/i.test(textMsg)) {
        return true;
      }
    }
    return false;
  }

  async function trySendGroupForward(groupId, rawText, sessionKey = '') {
    const fwdKey = sessionKey || `group:${groupId}`;
    if (String(fwdKey).startsWith('wechat:') || (typeof isWechatKey === 'function' && isWechatKey(fwdKey))) return false;
    const pFwd = botPermissions.evaluate({ action: 'sendForward', actorRole: 'autonomous', groupId: String(groupId), sessionKey: fwdKey, commit: true });
    if (!pFwd.allowed) return false;
    let nodes = [];
    try {
      nodes = buildLongForwardNodes(rawText, {
        selfUserId: selfUserId || '10000',
        selfNickname: selfDisplayName || '哈基米',
        chunkMaxChars: cfg.socialV2?.longForward?.chunkMaxChars,
      });
      if (!nodes.length) return false;
      const targetBot = typeof getBotForKey === 'function' ? getBotForKey(fwdKey) : bot;
      await withTimeout(
        targetBot.call('send_group_forward_msg', { group_id: Number(groupId), messages: nodes }, { timeoutMs: SEND_TIMEOUT_MS }),
        SEND_TIMEOUT_MS,
        `QQ合并转发 ${fwdKey}`,
      );
      log(`[long_forward] 群 ${groupId} 超长回复（${String(rawText || '').length} 字）已打包为合并转发卡片发送`);
      return true;
    } catch (err) {
      if (!canFallbackAfterForwardError(err)) {
        log(`[long_forward] 群 ${groupId} 合并转发中止且禁止降级重发：${err?.message ?? err}`);
        throw err;
      }
      log(`[long_forward] 群 ${groupId} 合并转发明确未发送或不支持，回落普通分条：${err?.message ?? err}`);
      return false;
    }
  }

  function sendToQQ(key, msg, { ai = false, segments = null } = {}) {
    let sendChain = sendChainFor(key);
    const assertSendAllowed = captureSendGuard(key, { ai });
    const safeMsg = redactKnownTokensOnly(msg);
    const parsedTarget = typeof parsePlatformKey === 'function' ? parsePlatformKey(key) : null;
    const kind = parsedTarget ? parsedTarget.kind : key.split(':')[0];
    const id = parsedTarget ? parsedTarget.id : key.split(':')[1];
    const targetBot = typeof getBotForKey === 'function' ? getBotForKey(key) : bot;
    // 上游报错终极屏蔽护栏（quota_error_hidden）：绝不让以 ❌/⚠️/Error: 开头且命中 429/鉴权/熔断特征的文案落进群聊
    if (kind === 'group' && ai && /^\s*(?:❌|⚠️|Error[:\s]|\[(?:error|429|403|401)\])/i.test(safeMsg) && isUpstreamQuotaOrAuthError(safeMsg)) {
      log(`[quota_error_hidden] 拦截向群 ${key} 输出疑似上游故障文案: ${safeMsg.slice(0, 120)}`);
      return Promise.resolve(false);
    }
    let thisCallFailed = false;
    const safeSegments = [];
    if (Array.isArray(segments) && segments.length > 0) {
      for (const seg of segments) {
        if (seg?.type === 'text') {
          const cleanTxt = escapeCqText(redactKnownTokensOnly(String(seg.data?.text ?? '')));
          if (cleanTxt) safeSegments.push({ type: 'text', data: { text: cleanTxt } });
        } else if (seg?.type === 'face' && /^\d{1,6}$/.test(String(seg.data?.id ?? '').trim())) {
          safeSegments.push({ type: 'face', data: { id: String(seg.data.id).trim() } });
        }
      }
    }
    if (Array.isArray(segments) && safeSegments.length > 0) {
      lastSendFailed.delete(key);
      sendChain = sendChain
        .then(async () => {
          assertSendAllowed();
          const sent = kind === 'private'
            ? await withTimeout(targetBot.sendPrivateMessage(Number(id), safeSegments), SEND_TIMEOUT_MS, `QQ发送 ${kind}:${id}`)
            : await withTimeout(targetBot.sendGroupMessage(Number(id), safeSegments), SEND_TIMEOUT_MS, `QQ发送 ${kind}:${id}`);
          rememberSelfSentMessageId(key, sent?.message_id);
        })
        .catch((error) => {
          thisCallFailed = true;
          lastSendFailed.set(key, true);
          const errMsg = String(error?.message ?? error);
          log(`QQ 发送失败 (${key}):`, errMsg);
          if (kind === 'group' && /禁言|shut\s*up|muted|retcode[=:\s]*120\b|result[=:\s]*120\b/i.test(errMsg)) {
            markGroupMuted(key, 600, '发送触发禁言错误码');
          }
        })
        .then(() => sleep(cfg.sendDelayMs))
        .then(() => !thisCallFailed);
      return rememberSendChain(key, sendChain);
    }
    const useForward = kind === 'group' && shouldPackLongForward(safeMsg, cfg.socialV2?.longForward);
    const parts = splitForQQ(safeMsg);
    lastSendFailed.delete(key);
    if (useForward) {
      sendChain = sendChain
        .then(async () => {
          assertSendAllowed();
          const packed = await trySendGroupForward(id, safeMsg, key);
          if (!packed) {
            for (const part of parts) {
              assertSendAllowed();
              await withTimeout(targetBot.sendGroupMessage(Number(id), text(escapeCqText(part))), SEND_TIMEOUT_MS, `QQ发送 ${kind}:${id}`);
              await sleep(cfg.sendDelayMs);
            }
          }
        })
        .catch((error) => {
          thisCallFailed = true;
          lastSendFailed.set(key, true);
          const errMsg = String(error?.message ?? error);
          log(`QQ 发送失败 (${key}):`, errMsg);
          if (/禁言|shut\s*up|muted|retcode[=:\s]*120\b|result[=:\s]*120\b/i.test(errMsg)) {
            markGroupMuted(key, 600, '发送触发禁言错误码');
          }
        })
        .then(() => sleep(cfg.sendDelayMs))
        .then(() => !thisCallFailed);
      return rememberSendChain(key, sendChain);
    }
    for (const part of parts) {
      sendChain = sendChain
        .then(async () => {
          assertSendAllowed();
          if (kind === 'private') await withTimeout(targetBot.sendPrivateMessage(Number(id), text(escapeCqText(part))), SEND_TIMEOUT_MS, `QQ发送 ${kind}:${id}`);
          else await withTimeout(targetBot.sendGroupMessage(Number(id), text(escapeCqText(part))), SEND_TIMEOUT_MS, `QQ发送 ${kind}:${id}`);
        })
        .catch((error) => {
          thisCallFailed = true;
          lastSendFailed.set(key, true);
          const errMsg = String(error?.message ?? error);
          log(`QQ 发送失败 (${key}):`, errMsg);
          if (kind === 'group' && /禁言|shut\s*up|muted|retcode[=:\s]*120\b|result[=:\s]*120\b/i.test(errMsg)) {
            markGroupMuted(key, 600, '发送触发禁言错误码');
          }
        })
        .then(() => sleep(cfg.sendDelayMs));
    }
    sendChain = sendChain.then(() => !thisCallFailed);
    return rememberSendChain(key, sendChain);
  }

  /** 上一批发往该会话的消息是否全部成功。 */
  function lastSendSucceeded(key) {
    return lastSendFailed.get(key) !== true;
  }

  // ── 真人式分条发送 ──────────────────────────────────────────────────────
  function singleLineForQQ(s) {
    return String(s ?? '')
      .replace(/\s*\n\s*/g, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  // 超长段落：先按次要标点拆，再按字符硬拆，保证不丢内容、不退回单条长消息。
  // URL 会被当作不可拆分的原子，避免把 https://... 这种整条网页地址拆断。
  function splitLongSegment(segment, max) {
    const s = String(segment ?? '').trim();
    if (!s) return [];
    const safeMax = Number.isFinite(max) && max >= 1 ? Math.floor(max) : 500;
    if (s.length <= safeMax) return [s];

    const urlRe = /https?:\/\/[^\s，。；、]+/g;
    const urls = [];
    const masked = s.replace(urlRe, (m) => {
      urls.push(m);
      return `\u0000URL${urls.length - 1}\u0000`;
    });

    const raw = masked.split(/([，、；：,;:])/);
    const tokens = [];
    for (let i = 0; i < raw.length; i += 2) {
      tokens.push(((raw[i] ?? '') + (raw[i + 1] ?? '')).trim());
    }
    const out = [];
    let cur = '';
    // ⚠️ 占位符 \u0000URL<n>\u0000 必须是**不可切开的最小单位**。
    // 早先的实现对超长 token 直接按 safeMax 硬切，会把占位符拦腰截断
    // （如 "\u0000UR" + "L0\u0000"），后面的还原正则 \u0000URL(\d+)\u0000 就匹配不上 →
    // **URL 整条丢失 + 裸 NUL + 字面量 "URL0" 被发进 QQ 消息**（实测 13 个偏移里 5 个损坏）。
    // 这里改成按占位符边界切分，宁可某段略超 max 也绝不切碎占位符。
    const PLACEHOLDER_ANY = /\u0000URL\d+\u0000/;
    const PLACEHOLDER_ALL = /\u0000URL\d+\u0000/g;
    /** 把 token 切成 {text, isPlaceholder} 序列（占位符整体一块，绝不拆） */
    const splitByPlaceholder = (tok) => {
      const parts = [];
      let last = 0;
      let m;
      PLACEHOLDER_ALL.lastIndex = 0;
      while ((m = PLACEHOLDER_ALL.exec(tok)) !== null) {
        if (m.index > last) parts.push({ text: tok.slice(last, m.index), isPlaceholder: false });
        parts.push({ text: m[0], isPlaceholder: true });
        last = m.index + m[0].length;
      }
      if (last < tok.length) parts.push({ text: tok.slice(last), isPlaceholder: false });
      return parts;
    };
    for (const tok of tokens) {
      if (!tok) continue;
      if (tok.length > safeMax) {
        if (cur) { out.push(cur); cur = ''; }
        for (const piece of splitByPlaceholder(tok)) {
          // 占位符整块输出；普通文本仍按 safeMax 切
          if (piece.isPlaceholder) { out.push(piece.text); continue; }
          for (let i = 0; i < piece.text.length;) {
            let end = Math.min(i + safeMax, piece.text.length);
            // 绝不在代理对（emoji、部分生僻字）中间下刀：硬切会产生「半个 emoji」，
            // 两个孤立代理各自成为一条 QQ 消息、永远无法再拼回，群友看到的就是乱码方块。
            // 退一格把整个字符让给下一段；若退成空串就不退（safeMax 极小时），
            // 宁可硬切也要保证循环一定前进。逻辑内联在此，函数保持自包含
            // —— test-voice.mjs 会把这个函数的源码单独 eval 出来测。
            if (end < piece.text.length && end - i > 1) {
              const last = piece.text.charCodeAt(end - 1);
              if (last >= 0xd800 && last <= 0xdbff) end -= 1;
            }
            out.push(piece.text.slice(i, end));
            i += end > i ? end - i : safeMax;
          }
        }
      } else if (cur.length + tok.length <= safeMax) {
        cur += tok;
      } else {
        out.push(cur);
        cur = tok;
      }
    }
    if (cur) out.push(cur);

    return out
      .map((chunk) => chunk.replace(/\u0000URL(\d+)\u0000/g, (_, i) => urls[Number(i)] ?? ''))
      .filter(Boolean);
  }

  // 判断字符是否属于“中文汉字”范围，用于识别空格分句意图。
  // 注意：这里只认汉字，不认中文标点/全角符号，避免“你好， 世界”这种 AI 排版空格被误拆。
  function isCjkChar(ch) {
    if (!ch) return false;
    const code = ch.codePointAt(0);
    return (
      (code >= 0x4E00 && code <= 0x9FFF) ||
      (code >= 0x3400 && code <= 0x4DBF) ||
      (code >= 0xF900 && code <= 0xFAFF)
    );
  }

  // 按“有意的空格”拆分：真人不会主动用空格，因此 AI 回复里的空格视为分条信号。
  // 空格两侧只要有一侧是中文/中文标点，就按分条处理（包括中英文/数字之间的空格）。
  // 注意：该逻辑只用于一代 reserved 的自动转发文本；二代 reserved2 不走这里，二代必须显式用数组分条。
  function splitByCjkSpaces(src) {
    const tokens = String(src ?? '').split(/\s+/).map((t) => t.trim()).filter(Boolean);
    if (tokens.length <= 1) return tokens;
    const groups = [];
    let cur = tokens[0];
    for (let i = 1; i < tokens.length; i++) {
      const prevLast = [...cur].pop() || '';
      const currFirst = [...tokens[i]][0] || '';
      // 空格两侧只要有一侧是汉字，就视为分条信号。
      if (isCjkChar(prevLast) || isCjkChar(currFirst)) {
        groups.push(cur);
        cur = tokens[i];
      } else {
        cur = cur + ' ' + tokens[i];
      }
    }
    if (cur) groups.push(cur);
    return groups;
  }

  // 新分句逻辑：分句权交给 AI。
  // AI 用空格表示“这里要分成下一条消息”，桥接按空格拆条；
  // 不想分条时用标点连接、不加空格即可。单条消息只做 maxReplyChars（默认 500 字）安全硬拆。
  function planSocialTimeline(text, socialCfg) {
    const src = String(text ?? '').replace(/\r\n/g, '\n').trim();
    const rawMaxChars = Number(socialCfg?.maxReplyChars ?? 500);
    const maxChars = Number.isFinite(rawMaxChars) && rawMaxChars >= 1 ? Math.floor(rawMaxChars) : 500;
    const enabled = socialCfg?.burstEnabled !== false;
    if (!src) return { main: [], followUp: null };

    // 关闭分条：整条作为一条消息发送，只做安全硬拆
    if (!enabled) {
      return { main: splitLongSegment(src, maxChars).map(singleLineForQQ), followUp: null };
    }

    // 按空格（含换行）拆成候选消息；每个候选再按 maxChars 安全硬拆
    const parts = splitByCjkSpaces(src);
    if (parts.length <= 1) {
      return { main: splitLongSegment(parts[0] || src, maxChars).map(singleLineForQQ), followUp: null };
    }

    const main = [];
    for (const part of parts) {
      main.push(...splitLongSegment(part, maxChars).map(singleLineForQQ));
    }
    return { main: main.filter(Boolean), followUp: null };
  }

  // 分条发送：与本会话的 sendToQQ 共用同一条发送链，严格顺序；条间随机间隔，
  // 有概率使用长间隔（错落感）；最后一条后不再 sleep。
  function sendBurstToQQ(key, messages, socialCfgOrMin, maybeMax) {
    let sendChain = sendChainFor(key);
    const assertSendAllowed = captureSendGuard(key, { ai: true });
    const partsBurst = parsePlatformKey(key);
    if (!partsBurst) throw new Error(`无效会话 key: ${key}`);
    const { kind, id } = partsBurst;
    let min, max, longProb = 0, longMin = 0, longMax = 0;
    if (typeof socialCfgOrMin === 'object' && socialCfgOrMin !== null) {
      const cfg = socialCfgOrMin;
      min = Math.max(0, Number(cfg.burstIntervalMinMs) || 350);
      max = Math.max(min, Number(cfg.burstIntervalMaxMs) || Math.max(min, 900));
      longProb = Math.min(1, Math.max(0, Number(cfg.longGapProbability) || 0));
      longMin = Math.max(0, Number(cfg.longGapMinMs) || 8000);
      longMax = Math.max(longMin, Number(cfg.longGapMaxMs) || longMin);
    } else {
      min = Math.max(0, Number(socialCfgOrMin) || 0);
      max = Math.max(min, Number(maybeMax) || min);
    }

    const sent = [];
    for (let i = 0; i < messages.length; i++) {
      const msg = redactKnownTokensOnly(messages[i]);
      const isLast = i === messages.length - 1;
      sendChain = sendChain
        .then(async () => {
          assertSendAllowed();
          if (kind === 'private') await withTimeout(getBotForKey(key).sendPrivateMessage(Number(id), text(escapeCqText(msg))), SEND_TIMEOUT_MS, `QQ发送 ${kind}:${id}`);
          else await withTimeout(getBotForKey(key).sendGroupMessage(Number(id), text(escapeCqText(msg))), SEND_TIMEOUT_MS, `QQ发送 ${kind}:${id}`);
          sent.push(msg);
        })
        .catch((error) => {
          log(`QQ 发送失败 (${key}):`, error?.message ?? error);
          // 与 sendToQQ 同样的失败记账。少了这一步，调用方 `lastSendSucceeded(key)`
          // 会把「一条都没发出去」当成「我已经说过话了」：刷新 lastActiveMessageAt /
          // lastAiReplyAt 并抑制后续接话，而群里什么都没收到 —— 静默丢回复。
          lastSendFailed.set(key, true);
        });
      if (!isLast) {
        const useLong = longProb > 0 && Math.random() < longProb;
        const delay = useLong ? randInt(longMin, longMax) : randInt(min, max);
        sendChain = sendChain.then(() => sleep(delay));
      }
    }
    return rememberSendChain(key, sendChain).then(() => sent);
  }


  async function onebotSend(kind, id, message, replyToMessageId, atUserId = null, sessionKey = '') {
    const segments = [];
    if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '') {
      const rid = String(replyToMessageId).trim();
      if (!/^-?[1-9]\d*$/.test(rid)) throw new Error('replyToMessageId 必须是非零整数（消息 id 可能为负数）');
      segments.push({ type: 'reply', data: { id: rid } });
    }
    if (atUserId !== undefined && atUserId !== null && String(atUserId).trim() !== '') {
      const at = String(atUserId).trim();
      // 只允许正整数 QQ 号，禁止 @all，避免被滥用成 @全体成员
      if (!/^\d+$/.test(at)) throw new Error('atUserId 必须是正整数 QQ 号，且不能为 all');
      segments.push({ type: 'at', data: { qq: at } });
    }
    let rawMessage = String(message ?? '');
    if (cfg.socialV2?.kaomoji?.enabled === true) {
      if (rawMessage.includes('{{')) {
        rawMessage = replaceKaomojiPlaceholders(rawMessage);
      }
    } else if (rawMessage) {
      const noPh = stripKaomojiPlaceholders(rawMessage);
      const stripped = stripKaomojiFromText(noPh);
      rawMessage = stripped || noPh;
    }
    const hasKnownToken = hasKnownTokenFragment(rawMessage);
    if (hasKnownToken) {
      log(`发送内容包含会话令牌，已阻止发送 (${kind}:${id})`);
      throw new Error('发送内容包含会话令牌，已阻止发送');
    }
    segments.push({ type: 'text', data: { text: escapeCqText(rawMessage) } });
    const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
    const params = kind === 'private' ? { user_id: Number(id), message: segments } : { group_id: Number(id), message: segments };
    const targetBot = sessionKey ? getBotForKey(sessionKey) : getBotForKey(`${kind}:${id}`);
    return await targetBot.call(action, params, { timeoutMs: 20000 });
  }

  // ── 图片/表情/音视频字节解析与归一化（已拆至 src/bridge/media-pipeline.js） ─
  const {
    MAX_MEDIA_COUNT,
    MAX_MEDIA_BYTES,
    MAX_MEDIA_PIXELS,
    MAX_MEDIA_STORE_PER_KEY,
    MEDIA_FETCH_ALLOW_PORTS,
    toModelMedia,
    base64FromMaybe,
    isSafeLocalMediaPath,
    isProbablySafeImageFileRef,
    acceptImageBuffer,
    fetchOneBotImage,
    fetchOneBotAvBuffer,
    fetchFaceMedia,
    resolveMediaList,
    fetchMediaData,
    mediaHintFor,
    findMessageMedia,
  } = createMediaPipeline({
    getCfg: () => cfg,
    getCurrentMode: () => currentMode,
    getBot: () => bot,
    getBotForMedia: (media, opts) => {
      const fileRef = String(media?.file || '');
      const hasSessionKey = Boolean(opts?.sessionKey && String(opts.sessionKey).trim());
      let resolved = null;
      if (hasSessionKey) {
        resolved = resolveSessionPlatform(opts.sessionKey);
        if (!resolved.ok) return null;
      }
      if (fileRef.startsWith('wximg_')) {
        if (resolved && resolved.platform !== 'wechat') return null;
        return wechatBot || null;
      }
      if (resolved) {
        if (resolved.platform === 'wechat') return wechatBot || null;
        return bot;
      }
      return bot;
    },
    getSocialV2: () => socialV2,
    getSocialV2State: (k) => getSocialV2State(k),
    getMessageMediaStore: () => messageMediaStore,
    extractMediaFromSegments,
    log,
  });

  function clampGapV2(ms, sendCfg) {
    const min = Math.max(100, Number(sendCfg.burstIntervalMinMs) || 300);
    const max = Math.max(min, Number(sendCfg.maxGapMs) || 10000);
    return Math.max(min, Math.min(max, Math.round(Number(ms) || min)));
  }

  function computeGapsV2(messages, gapMode, gapMs, gaps, sendCfg) {
    const delays = [];
    if (!messages || messages.length <= 1) return delays;
    const mode = gapMode === 'fixed' || gapMode === 'byLength' ? gapMode : 'auto';
    if (mode === 'fixed') {
      if (Array.isArray(gaps) && gaps.length >= messages.length - 1) {
        for (let i = 0; i < messages.length - 1; i++) delays.push(clampGapV2(gaps[i], sendCfg));
      } else {
        const g = clampGapV2(Number(gapMs) || Number(sendCfg.burstIntervalMinMs) || 350, sendCfg);
        for (let i = 0; i < messages.length - 1; i++) delays.push(g);
      }
    } else if (mode === 'byLength') {
      const base = Number(sendCfg.gapBaseMs) || 800;
      const perChar = Number(sendCfg.gapPerCharMs) || 20;
      for (let i = 0; i < messages.length - 1; i++) {
        const chars = Math.max(1, String(messages[i] || '').length);
        delays.push(clampGapV2(base + chars * perChar, sendCfg));
      }
    } else {
      const longProb = Math.min(1, Math.max(0, Number(sendCfg.longGapProbability) || 0));
      for (let i = 0; i < messages.length - 1; i++) {
        const useLong = longProb > 0 && Math.random() < longProb;
        const min = useLong ? (Number(sendCfg.longGapMinMs) || 5000) : (Number(sendCfg.burstIntervalMinMs) || 350);
        const max = useLong ? (Number(sendCfg.longGapMaxMs) || 10000) : (Number(sendCfg.burstIntervalMaxMs) || 900);
        delays.push(clampGapV2(randInt(Math.max(100, min), Math.max(100, max)), sendCfg));
      }
    }
    return delays;
  }

  function sendMessagesV2(key, messages, delays, replyToMessageId, atUserId = null, opts = null) {
    // 先审计整批：令牌可被拆成多段，每段都短于逐条闸门的 12 字符窗口。
    // 必须在发送第一段前拒绝；onebotSend 仍会在实际发送时再次检查单条。
    if (hasKnownTokenFragment(messages.join(''))) {
      log(`发送内容包含会话令牌，已阻止整批发送 (${key})`);
      return Promise.reject(new Error('发送内容包含会话令牌，已阻止发送'));
    }
    let sendChain = sendChainFor(key);
    const assertSendAllowed = captureSendGuard(key, { ai: true });
    const partsV2 = parsePlatformKey(key);
    if (!partsV2) return Promise.reject(new Error(`无效会话 key: ${key}`));
    const { kind, id } = partsV2;
    const handleSendFailure = (error) => {
      const errMsg = String(error?.message ?? error);
      log(`QQ 发送失败 (${key}):`, errMsg);
      if (/已被移出该群|请重新加群|不是群成员|群不存在|result=110\b/i.test(errMsg)) {
        const st = socialV2.conversations.get(key);
        if (st && !st.notInGroup) {
          st.notInGroup = true;
          cancelProactiveCheckV2(key);
          log(`[reserved2] 检测到机器人已不在 ${key} 内，已暂停该群主动冒泡定时器（重新入群收到消息后自动恢复）`);
        }
      } else if (kind === 'group' && /禁言|shut\s*up|muted|retcode[=:\s]*120\b|result[=:\s]*120\b/i.test(errMsg)) {
        markGroupMuted(key, 600, '发送触发禁言错误码');
      }
    };
    const sendSingleBubble = async (msg, i) => {
      const useReply = i === 0 ? replyToMessageId : null;
      const useAt = i === 0 ? atUserId : null;
      assertSendAllowed();
      if (
        kind === 'group'
        && !useReply
        && !useAt
        && messages.length === 1
        && shouldPackLongForward(msg, cfg.socialV2?.longForward)
      ) {
        const packed = await trySendGroupForward(id, redactKnownTokensOnly(msg), key);
        if (packed) return null;
        assertSendAllowed();
      }
      const sendRes = await onebotSend(kind, id, msg, useReply, useAt, key);
      const msgIdStr = sendRes?.message_id != null ? String(sendRes.message_id) : null;
      if (msgIdStr) rememberSelfSentMessageId(key, msgIdStr);
      return msgIdStr;
    };

    // 首条落盘即返回优化（fastReturnAfterFirst）：首条消息真实送达 OneBot 后立刻向模型返回成功，
    // 让模型提前收尾释放回合锁；第 2..N 条消息及尾随表情包继续在 sendChain 上严格保序后台发出。
    if (opts?.returnAfterFirst === true && messages.length >= 1 && (messages.length > 1 || typeof opts?.afterTail === 'function')) {
      const firstSent = [];
      const firstMessageIds = [];
      let firstError = null;
      const firstStep = sendChain
        .then(async () => {
          const msgIdStr = await sendSingleBubble(messages[0], 0);
          firstSent.push(messages[0]);
          firstMessageIds.push(msgIdStr);
        })
        .catch((error) => {
          handleSendFailure(error);
          firstError = error;
        });
      const activeKey = sendChainKey(key);
      const tailStep = firstStep.then(() => activeSendChainStore.run(activeKey, async () => {
        if (firstError) return;
        for (let i = 1; i < messages.length; i++) {
          const gap = i - 1 < delays.length ? Number(delays[i - 1]) : 0;
          if (gap > 0) await sleep(gap);
          try {
            const msgIdStr = await sendSingleBubble(messages[i], i);
            await opts?.onTailBubbleSent?.(messages[i], msgIdStr, i);
          } catch (error) {
            handleSendFailure(error);
            await opts?.onTailBubbleFailed?.(error, messages[i], i);
          }
        }
        if (typeof opts?.afterTail === 'function') {
          try {
            await opts.afterTail();
          } catch (error) {
            log(`QQ 尾随动作失败 (${key}):`, error?.message ?? error);
          }
        }
      }));
      rememberSendChain(key, tailStep);
      return firstStep.then(() => {
        if (firstError) {
          const err = new Error(`QQ 发送失败 1/${messages.length} 条：${firstError?.message ?? '未知错误'}`);
          err.sent = Object.assign([], { messageIds: [] });
          throw err;
        }
        firstSent.messageIds = firstMessageIds;
        firstSent.tailScheduled = true;
        firstSent.queuedTailCount = Math.max(0, messages.length - 1);
        return firstSent;
      });
    }

    const sent = [];
    const sentMessageIds = [];
    const failed = [];
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];
      sendChain = sendChain
        .then(async () => {
          const msgIdStr = await sendSingleBubble(msg, i);
          sent.push(msg);
          sentMessageIds.push(msgIdStr);
        })
        .catch((error) => {
          handleSendFailure(error);
          failed.push(error);
        });
      if (i < delays.length) {
        const d = delays[i];
        sendChain = sendChain.then(() => sleep(d));
      }
    }
    return rememberSendChain(key, sendChain).then(() => {
      if (failed.length > 0) {
        const err = new Error(`QQ 发送失败 ${failed.length}/${messages.length} 条：${failed[0]?.message ?? '未知错误'}`);
        sent.messageIds = sentMessageIds;
        err.sent = sent.slice();
        err.sent.messageIds = sentMessageIds.slice();
        throw err;
      }
      sent.messageIds = sentMessageIds;
      return sent;
    });
  }

  // 审计范围：closed-agent 仅对 owner QQ 私聊跳过；其余模式/会话一律审计
  function shouldAuditKey(key) {
    if (currentMode === 'closed-agent') {
      return !isOwnerQqSessionKey(key);
    }
    return true;
  }

  // 入队校验无法约束排队等待期间的权限变化，每条消息临近实际发送时再次校验。
  function captureSendGuard(key, { ai = false, explicitAllow = false } = {}) {
    const policy = sessionPolicy(key);
    const sessionId = state.sessions[key];
    const targetBot = typeof getBotForKey === 'function' ? getBotForKey(key) : bot;
    const startEpoch = Number(targetBot?._connectionEpoch ?? 0);
    return () => {
      const currentTargetBot = typeof getBotForKey === 'function' ? getBotForKey(key) : bot;
      if (currentTargetBot && Number(currentTargetBot._connectionEpoch ?? 0) !== startEpoch) {
        const err = new Error('发送已取消：OneBot 连接或账号已切换');
        err.code = 'ONEBOT_RECONFIGURED';
        throw err;
      }
      if (ai && (shouldBlockSilentReply(key) || (currentMode === 'reserved2'
          && (socialV2.paused || cfg.socialV2?.enabled === false)))) {
        throw new Error('发送已取消：AI 已暂停、关闭或进入静默模式');
      }
      if (!isSessionAllowedInCurrentMode(key) || policy !== sessionPolicy(key)
          || (sessionId && state.sessions[key] !== sessionId)) {
        throw new Error('发送已取消：会话、模式或白名单已变化');
      }
      if (explicitAllow && currentMode === 'closed-agent') {
        const parsedGuard = typeof parsePlatformKey === 'function' ? parsePlatformKey(key) : null;
        const [kind, id] = parsedGuard ? [parsedGuard.kind, parsedGuard.id] : key.split(':');
        const guardPlat = parsedGuard ? parsedGuard.platform : '';
        if (!allowed(kind, id, cfg, guardPlat)) throw new Error('发送已取消：目标已不在白名单');
      }
    };
  }

  // 静默模式：除 owner QQ 私聊外，不发送任何在途 AI 回复。
  function shouldBlockSilentReply(key) {
    const roleState = readRoleState();
    return roleState.mode === 'silent' && !isOwnerQqSessionKey(key);
  }

  async function reportTurnFailure(key, kind, error, notify = true) {
    if (kind === 'error') {
      const detail = redactSensitiveText(redactKnownTokensOnly(String(error?.message ?? error ?? '未知错误'))).slice(0, 500);
      log(`⚠️ agent 处理出错 (${key})：${detail}`);
      appendActivity(`${key} agent 处理出错：${detail.slice(0, 80)}`);
    } else {
      log(`⏹️ 回合被中止 (${key})`);
    }
    // 报错屏蔽护栏（quota_error_hidden）：上游 429 / 额度 / 鉴权 / 熔断 / 引擎异常报错，
    // 以及群聊场景下任何内部故障，一律只写日志与面板告警，绝对不往 QQ 群里吐报错文案。
    const detailStr = String(error?.message ?? error ?? '');
    if (isGroupSessionKey(key) || isUpstreamQuotaOrAuthError(detailStr)) return false;
    // 二代内部回合不自动转发；其他模式只发固定提示，原始 provider 错误留在管理端。
    if (!notify || currentMode === 'reserved2' || shouldBlockSilentReply(key)) return false;
    const now = Date.now();
    if (now - (turnNoticeTimes.get(key) ?? 0) < 5 * 60 * 1000) return false;
    turnNoticeTimes.set(key, now);
    await sendToQQ(key, kind === 'error' ? '⚠️ 暂时无法处理消息，请稍后再试。' : '⏹️ 已停止', { ai: true });
    return true;
  }

  // 统一出站消息：先完整文本审计，再发送。返回是否真的发出。
  async function auditAndSend(key, text) {
    const hasKnownToken = hasKnownTokenFragment(text);
    if (shouldAuditKey(key) && (SENSITIVE_RE.test(text) || hasKnownToken)) {
      log(`⚠️ 回复被安全策略拦截 (${key})，疑似包含敏感信息${hasKnownToken ? '（含会话令牌）' : ''}`);
      appendActivity(`${key} agent 回复被拦截（疑似敏感信息${hasKnownToken ? '/会话令牌' : ''}）`);
      if (cfg.security?.interceptNotify !== false) {
        await sendToQQ(key, '⚠️ 本条回复因疑似包含敏感信息（路径/凭据/会话令牌）被安全策略拦截，已记录并通知管理员。');
      }
      return false;
    }
    await sendToQQ(key, text, { ai: true });
    return true;
  }

  // 会话模型应用去重：每个 DSH 会话在本进程内只 selectModel 一次；
  // 控制台热切换思考强度时递增 modelSelectionEpoch，使旧记录失效并在下一条消息重新应用。
  // 四种 QQ 模式共用 DSH 会话，统一强制使用多模态模型 DeepSeek-V41-Flash（id: deepseek-flash）；
  // 它同时支持 text/image 输入，取代已下线的 deepseek-v4-flash-vision-exp。
  const modelAppliedSessions = new Map(); // sessionId -> 已应用的 modelSelectionEpoch
  // 返回 'applied' | 'not-found' | 'failed'。
  // 'not-found' 表示 DSH 侧会话已经不存在（DSH 重启、异常退出、归档竞态），
  // 本地映射已失效，调用方必须退役重建，否则每条消息都会对着一个不存在的会话重试。
  async function ensureChatModel(sessionId) {
    const selectionEpoch = modelSelectionEpoch;
    if (modelAppliedSessions.get(sessionId) === selectionEpoch) return 'applied';
    const provider = String(cfg.dsh?.provider || 'deepseek-official');
    const model = String(cfg.dsh?.model || 'deepseek-flash');
    const configuredEffort = String(cfg.dsh?.reasoningEffort || REASONING_EFFORT_DEFAULT);
    const effort = configuredEffort === REASONING_EFFORT_NONE ? '' : configuredEffort;
    let lastError = null;
    // 两段式降级（P1，repo-auditor 提的「effort 不对就 100% 哑掉」）：
    //   第 1 段按配置带 reasoningEffort；
    //   第 2 段去掉 reasoningEffort。显式 none 直接进入这一段。
    // 为什么需要：模型目录里不同 provider 的模型不一定有 effort 维度（本机 dashscope
    // 的 deepseek-v4.1-flash-1017 / qwen3.8-* 就 efforts=[]），带 effort 的 selectModel 会被拒，
    // 而失败只留一行日志、消息仍靠 DSH 会话默认模型兜着——默认模型也不可用时，QQ 侧就变成
    // 「日志说失败、人看是 bot 死了」。去掉 effort 是安全降级：不指定思考强度不等于失去能力。
    const attemptPlans = effort
      ? [{ effort, label: `reasoningEffort=${effort}` }, { effort: '', label: '不带 reasoningEffort' }]
      : [{ effort: '', label: '不带 reasoningEffort' }];
    modelPlans:
    for (const plan of attemptPlans) {
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          const payload = { sessionId, provider, model };
          if (plan.effort) payload.reasoningEffort = plan.effort;
          const result = unwrap(await api.sessions.selectModel(payload), 'session.selectModel');
          // selectModel 等待期间控制台可能保存了新强度；旧请求不能替新配置标记成功。
          modelAppliedSessions.set(sessionId, selectionEpoch);
          log(`已设置会话模型 ${sessionId} -> ${result.selected.provider}/${result.selected.model} (${result.selected.reasoningEffort ?? '默认'})`);
          return 'applied';
        } catch (error) {
          lastError = error;
          const reason = String(error?.message ?? error);
          log(`设置会话模型失败 ${sessionId}（${plan.label}，第 ${attempt}/2 次）: ${reason}`);
          // 会话在 DSH 侧已经不存在：换 effort 重试也没意义，交给外层退役重建。
          if (/not[- ]?found/i.test(reason)) break modelPlans;
          // 这个错误在 provider I/O 前即确定；其他 model-unavailable 仍保留同参数重试。
          if (plan.effort && /does not support reasoning effort/i.test(reason)) break;
          if (attempt < 2) await sleep(1000);
        }
      }
    }
    const message = String(lastError?.message ?? lastError ?? '');
    if (/not[- ]?found/i.test(message)) {
      // 终态失败：记下 epoch，避免退役前（或退役失败时）被反复重试刷屏。
      modelAppliedSessions.set(sessionId, selectionEpoch);
      return 'not-found';
    }
    return 'failed';
  }

  async function ensureSession(key) {
    const epoch = sessionEpoch;
    const policy = sessionPolicy(key);
    if (!isSessionAllowedInCurrentMode(key)) throw new Error(`当前模式不允许会话 ${key}`);
    let existing = state.sessions[key];
    // 升级兼容：旧版本建的会话 id 由 DSH 自生成（session-…），解不出 QQ 会话 key，
    // 新的执行期闸门会把这类会话的全部带 key 工具调用拒掉（表现为「机器人突然不能用
    // 任何 QQ 工具」）。这里一次性退役重建；历史仍留在 DSH 里，不会丢。
    if (existing && !BOUND_SESSION_ID_RE.test(String(existing))) {
      log(`会话 ${key} 的 id 不是执行期绑定形态（${existing}），退役并按新规则重建`);
      retireSession(key);
      existing = state.sessions[key];
    }
    if (existing) {
      // reset/清空工作区期间旧映射可能尚未清理；发现代际不匹配必须丢弃旧会话，防止复活。
      if (!isCurrentSession(key, existing)) {
        retireSession(key);
      } else {
        const applied = await ensureChatModel(existing);
        // DSH 侧会话已不存在（DSH 重启、异常退出、归档竞态）：本地映射已经失效，
        // 必须退役并重建，否则每条消息都会对着一个不存在的会话重试 selectModel。
        if (applied === 'not-found') {
          log(`会话 ${key} 在 DSH 侧已不存在，退役本地映射并在本次调用中重建`);
          retireSession(key);
        } else {
          if (epoch !== sessionEpoch || !isCurrentSession(key, existing)) throw new Error('会话创建期间已重置或权限已变化');
          return existing;
        }
      }
    }
    if (sessionPromises.has(key)) return sessionPromises.get(key);
    const promise = (async () => {
      const dir = cfg.sessionCwd ? String(cfg.sessionCwd) : path.join(STATE_DIR, 'agents');
      fs.mkdirSync(dir, { recursive: true });
      let sessionId;
      let lastError = null;
      const preset = modePreset(key, currentMode, cfg);
      // 非 closed-agent（chat / reserved / reserved2，会话可能属于 QQ 群）必须 fail-closed：
      // 拿不到 qq-chat* 就拒绝建会话，绝不让 DSH 用默认 preset（standard）顶上——那会把
      // bash/文件读写等本地工具暴露给 QQ 群里的任何人（见 RULES.md「无本地工具」）。
      // closed-agent 仅 owner 私聊、本来就用完整工具面，回退不构成提权。
      const strictPreset = currentMode !== 'closed-agent';
      if (strictPreset && !preset) {
        const wanted = currentMode === 'reserved2' ? (cfg.socialV2?.agentPreset || cfg.agentPreset) : cfg.agentPreset;
        throw new Error(`拒绝为 ${key} 创建会话：模式 ${currentMode} 需要 preset "${wanted}"，但它不在 DSH 可用清单中（${dshPresetIds.join(', ') || '未知'}）。回退到 DSH 默认 preset 会把本地工具暴露给 QQ 群；请先运行 node scripts/setup-dsh.mjs 并重启 DSH。`);
      }
      // 归组：所有 QQ 会话挂到同一个 workspace（幂等创建），GUI 里不再散落「未分组」
      // 创建顺序有安全含义：
      //   1) workspace + agentPreset —— 正常路径；
      //   2) workspace 无 preset     —— 仅 closed-agent 允许的降级（那里本就是完整工具面）；
      //      群聊模式绝不走这一步：DSH 会给「无 preset 会话」套上默认 preset（standard）。
      for (const withPreset of strictPreset ? [true] : [true, false]) {
        try {
          const wsValue = unwrap(await api.workspace.create({ path: dir }), 'workspace.create');
          if (wsValue.created && cfg.workspaceTitle) {
            await api.workspace.rename({ workspaceId: wsValue.workspace.workspaceId, title: cfg.workspaceTitle });
          }
          const params = { workspaceId: wsValue.workspace.workspaceId };
          if (withPreset && preset) params.agentPreset = preset;
          // 预分配带会话身份的 sessionId：preset 里的 qq-tool-restrict 守卫据此判断
          // 「这次调用是不是当前会话」，这个值模型看不到也改不了（见 encodeSelfKey）。
          const boundSessionId = encodeSelfKey(key);
          if (boundSessionId) params.sessionId = boundSessionId;
          const value = unwrap(await api.sessions.create(params), 'session.create');
          sessionId = value.sessionId;
          if (withPreset && preset) {
            log(`会话 ${key} 已挂载 preset ${preset}`);
          } else if (preset) {
            log(`⚠️ 会话 ${key} 未能挂载 preset ${preset}（${lastError?.message ?? '未知原因'}），已降级为无 preset 会话；请检查 ~/.dsh/.agent-presets/${preset} 后重启 DSH`);
          }
          break;
        } catch (error) {
          lastError = error;
        }
      }
      if (!sessionId) {
        throw new Error(`无法为 ${key} 创建 DSH 会话（模式 ${currentMode}，preset ${preset ?? '无'}）：${lastError?.message ?? '未知原因'}。已拒绝退化为 DSH 默认 preset 会话——那会把本地工具暴露给 QQ 群。`);
      }
      // 新版 DSH 事件流需要显式 follow 该会话，否则收不到 turn 事件。
      api.events.follow(sessionId);
      // reset/清空工作区期间创建完成：丢弃，防止旧会话复活
      if (epoch !== sessionEpoch || policy !== sessionPolicy(key) || !isSessionAllowedInCurrentMode(key)) {
        log(`会话创建期间发生 reset，丢弃 ${key} 的新会话（${sessionId}）`);
        try { await withTimeout(api.workspace.archiveSession({ sessionId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession'); } catch {}
        throw new Error('会话创建期间已重置，丢弃新会话');
      }
      state.sessions[key] = sessionId;
      state.sessionPolicies[key] = policy;
      reverse.set(sessionId, key);
      saveState();
      await ensureChatModel(sessionId);
      if (epoch !== sessionEpoch || !isCurrentSession(key, sessionId)) {
        if (state.sessions[key] === sessionId) retireSession(key);
        throw new Error('会话创建期间已重置或权限已变化');
      }
      log(`新会话 ${key} -> ${sessionId}（模式 ${currentMode}，preset: ${modePreset(key, currentMode, cfg) ?? '默认'}）`);
      return sessionId;
    })();
    sessionPromises.set(key, promise);
    try {
      return await promise;
    } finally {
      // 只有仍持有该条目的 promise 才删除，避免旧 promise 误删 reset 后新建的 promise。
      if (sessionPromises.get(key) === promise) sessionPromises.delete(key);
    }
  }

  // ── 仿真群友社交引擎（仿真模式，内部标识 reserved） ────────────────────────
  const randInt = (min, max) => {
    if (min > max) [min, max] = [max, min];
    return Math.floor(min + Math.random() * (max - min + 1));
  };
  let selfNickname = 'deepseek'; // 机器人昵称（小写；启动时从网关获取，识别"被提到"用）
  // 给 agent 看的身份（保留原始大小写）与机器人自己的 QQ 号。
  // 为什么必须单独存：消息里只有 "@樰" 这一串文本，agent 没有任何途径知道"樰"就是它自己，
  // 于是会把 @自己 当成 @别人、已读不回（issue #29）。昵称与 QQ 号要显式写进 prompt。
  let selfDisplayName = '';
  let selfUserId = '';
  const SILENT_TURN_TIMEOUT_MS = 300000; // 摘要静默名额 5 分钟未消费则作废，避免吞掉后续正常回复
  const social = {
    states: new Map(),             // key -> { phase: 'idle'|'active'|'probing'|'exiting', lastCheckAt, nextCheckAt, lastActiveMessageAt, activeEnteredAt, activeDeadlineAt, activeExitAt, probeDeadline }
    recentMessages: new Map(),     // key -> [{sender, text, time}]（最近消息窗口，AI 的"持续感知"）
    pendingSummaries: new Map(),   // key -> { items: [{sender, text, time}], since }（观望期未参与消息）
    silentContext: new Map(),      // key -> [{sender, text, time}]：选择性沉默但"已看到未回应"的消息，下次投递时带给模型
    loopTimer: null,
    silentTurns: new Map(),        // sessionId -> { id, ts }[]：待静默的摘要 turn 队列（FIFO + 超时回收）
    pendingTimers: new Map(),      // key -> Set<timerId>：社交排程中尚未触发的定时器
    exitingSessions: new Set()     // sessionId：当前正在等待“活跃超时退场”发言完成的 DSH 会话
  };

  // ── 二代仿真模式（reserved2）运行时状态与唤醒配置 ────────────────────────
  const socialV2 = {
    conversations: new Map(), // key -> state
    quarantinedConversations: new Map(), // 无法确定平台归属或双平台撞号的旧裸 key 隔离存储
    paused: false, // 控制台可暂停整个二代 AI 活动（停止唤醒/等待）
  };

  // 一代/普通模式的图片/表情元数据存储：key -> Map<messageId/seq, media[]>
  // 二代模式则直接存在 socialV2 会话的 recentMessages/unread 消息对象上。
  const messageMediaStore = new Map();
  // 二代会话见过的 forward id（有界，避免 recentMessages 滚动淘汰后无法读取刚见过的转发）
  const seenForwardIds = new Map(); // key -> Set<string>

  function rememberSeenForwardIds(key, forwardIds) {
    const safeForwardIds = (Array.isArray(forwardIds) ? forwardIds : []).map(sanitizeForwardId).filter(Boolean);
    if (!safeForwardIds.length || !key) return safeForwardIds;
    let set = seenForwardIds.get(key);
    if (!set) {
      set = new Set();
      seenForwardIds.set(key, set);
    }
    for (const fid of safeForwardIds) set.add(fid);
    // 有界：最多保留 1000 个最近见过的 forward id
    if (set.size > 1000) {
      for (const old of set) {
        set.delete(old);
        if (set.size <= 1000) break;
      }
    }
    return safeForwardIds;
  }
  // 已入库的 QQ messageId（全局有界 LRU）。用于把重复投递的同一条消息变成幂等操作
  // —— 上游健康检查 / WS 重连 / 网关重试都会重复投递，不去重会让 unread 虚高、
  // 已读水位多走一格（水位只增不减，走多了就再也回不来）。
  const seenMessageIds = new Set();
  const MAX_SEEN_MESSAGE_IDS = 500;

  // 本会话「确实见过的」转发媒体登记表：key -> Map<ref, { media, until }>。
  //
  // 为什么需要：qq_get_forward_msg 有 seenForwardIds 校验（只能读本会话见过的
  // forward id），但 forward-media 接口原来**直接信任请求体的 media** 并真的去下载。
  // 于是模型可以凭空编一个 URL 让桥接去抓 —— 校验必须落在「这个媒体是不是本会话见过的」，
  // 而不是「调用方说它是什么」。登记发生在 qq_get_forward_msg 成功返回时。
  const forwardMediaRefs = new Map();
  const FORWARD_MEDIA_TTL_MS = 10 * 60 * 1000;
  const MAX_FORWARD_MEDIA_REFS = 1000;

  /** 把一个媒体项归一化成可比较的引用串；不合法（缺字段/超长）返回 ''。 */
  function forwardMediaKey(item) {
    if (!item || typeof item !== 'object') return '';
    const kind = item.kind === 'face' ? 'face' : 'image';
    const values = ['file', 'url', 'faceId'].map((name) => (item[name] == null ? '' : String(item[name])));
    if (!values.some(Boolean)) return '';
    if (values.some((v) => v.length > 8192)) return '';
    return JSON.stringify([kind, ...values]);
  }

  /** 登记一批转发消息里的媒体（来自 get_forward_msg 的返回值，不是请求体）。 */
  function rememberForwardMedia(key, messages) {
    const canonical = canonicalV2Key(key);
    if (!canonical) return;
    const now = Date.now();
    // 顺手清掉过期条目，避免长期运行无界增长。
    for (const [owner, refs] of forwardMediaRefs) {
      for (const [ref, record] of refs) if (record.until <= now) refs.delete(ref);
      if (!refs.size) forwardMediaRefs.delete(owner);
    }
    const refs = forwardMediaRefs.get(canonical) ?? new Map();
    for (const message of Array.isArray(messages) ? messages : []) {
      for (const item of message?.media ?? []) {
        const ref = forwardMediaKey(item);
        if (!ref) continue;
        const media = { kind: item.kind === 'face' ? 'face' : 'image' };
        for (const name of ['file', 'url', 'faceId']) if (item[name] != null) media[name] = String(item[name]);
        refs.set(ref, { media, until: now + FORWARD_MEDIA_TTL_MS });
      }
    }
    while (refs.size > MAX_FORWARD_MEDIA_REFS) refs.delete(refs.keys().next().value);
    forwardMediaRefs.set(canonical, refs);
  }

  // 归一化“指定群友发言唤醒”名单：
  // - 只保留正整数 QQ 号（字符串形式），拒绝 null/对象/“null”/非法字符等脏数据；
  // - 去重并限制最多 20 个，避免唤醒名单无限膨胀/被恶意塞入异常值；
  // - undefined/null 都视为“不启用”（空数组）。
  function normalizeSpeakerIdsV2(value) {
    if (value === undefined || value === null) return [];
    const rawList = Array.isArray(value) ? value : String(value).split(/[,，\s]+/);
    const seen = new Set();
    const clean = [];
    for (const v of rawList) {
      const s = String(v ?? '').trim();
      if (!/^[1-9]\d*$/.test(s)) continue;
      if (seen.has(s)) continue;
      seen.add(s);
      clean.push(s);
      if (clean.length >= 20) break;
    }
    return clean;
  }

  // triggers 的**唯一**合法字段集合。写入与加载都按它过滤：
  // 旧写法 `{...current.triggers, ...inputTriggers}` 会把模型传来的任意键原样并入、
  // 持久化、再由 qq_get_prompt 原样回给模型（每次请求都带着），等于给了一个
  // 「用 1MB 垃圾键把状态文件与每轮 prompt 撑大」的入口。
  const WAKE_TRIGGER_KEYS = Object.freeze(['atMention', 'nameMention', 'speakerIds', 'keywords', 'question', 'poke', 'anyMessage', 'probability']);
  function pickWakeTriggersV2(source, fallback = {}) {
    const out = {};
    const src = source && typeof source === 'object' ? source : {};
    const fb = fallback && typeof fallback === 'object' ? fallback : {};
    for (const name of WAKE_TRIGGER_KEYS) {
      const value = Object.prototype.hasOwnProperty.call(src, name) ? src[name] : fb[name];
      if (value !== undefined) out[name] = value;
    }
    return out;
  }

  const SESSION_WAKE_PRESETS = Object.freeze({
    at_only: Object.freeze({
      label: '仅@唤醒',
      mode: 'diving',
      atMention: true,
      nameMention: false,
      keywordsFromGlobal: false,
      question: false,
      poke: false,
      anyMessage: false,
      probability: 0,
      proactiveDisabled: true,
    }),
    eco: Object.freeze({
      label: '极简省流',
      mode: 'diving',
      atMention: true,
      nameMention: true,
      keywordsFromGlobal: false,
      question: false,
      poke: false,
      anyMessage: false,
      probability: 0.02,
      proactiveDisabled: true,
    }),
    balanced: Object.freeze({
      label: '日常均衡',
      mode: 'diving',
      atMention: true,
      nameMention: true,
      keywordsFromGlobal: true,
      question: false,
      poke: true,
      anyMessage: false,
      probability: 0.05,
      proactiveDisabled: false,
    }),
    lively: Object.freeze({
      label: '活跃群聊',
      mode: 'diving',
      atMention: true,
      nameMention: true,
      keywordsFromGlobal: true,
      question: true,
      poke: true,
      anyMessage: false,
      probability: 0.3,
      proactiveDisabled: false,
    }),
  });

  function findRawSessionWakeEntryV2(key) {
    const canonical = canonicalV2Key(key) || String(key ?? '').trim();
    if (!canonical) return null;
    const rawMap = cfg.socialV2?.wake?.sessionWakeOverrides;
    if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return null;
    if (rawMap[canonical]) return rawMap[canonical];
    for (const [k, v] of Object.entries(rawMap)) {
      if ((canonicalV2Key(k) || k) === canonical) return v;
    }
    return null;
  }

  function resolveSessionWakeOverrideV2(key) {
    const rawEntry = findRawSessionWakeEntryV2(key);
    if (!rawEntry) return null;
    const preset = typeof rawEntry === 'string'
      ? rawEntry.trim()
      : String(rawEntry?.preset || '').trim();
    if (!preset || !Object.hasOwn(SESSION_WAKE_PRESETS, preset)) return null;
    return { preset, ...SESSION_WAKE_PRESETS[preset] };
  }

  function applySessionWakePresetToConfig(baseWake, ovSpec, globalWake = {}) {
    if (!ovSpec) return baseWake;
    const globalKw = Array.isArray(globalWake.recommendedKeywords) ? globalWake.recommendedKeywords.map(String) : [];
    return {
      ...baseWake,
      mode: ovSpec.mode === 'active' ? 'active' : 'diving',
      infinite: true,
      sleepUntil: null,
      triggers: {
        ...(baseWake.triggers || {}),
        atMention: ovSpec.atMention === true,
        nameMention: ovSpec.nameMention === true,
        speakerIds: Array.isArray(baseWake.triggers?.speakerIds) ? baseWake.triggers.speakerIds : [],
        keywords: ovSpec.keywordsFromGlobal ? globalKw : [],
        question: ovSpec.question === true,
        poke: ovSpec.poke === true,
        anyMessage: ovSpec.anyMessage === true,
        probability: Math.min(1, Math.max(0, Number(ovSpec.probability) || 0)),
      },
      confirmedBy: 'session_preset_admin',
      presetLocked: ovSpec.preset,
    };
  }

  function defaultWakeConfigV2(key = '') {
    const w = cfg.socialV2?.wake ?? {};
    const defaultMode = w.defaultMode === 'active' ? 'active' : 'diving';
    const base = {
      mode: defaultMode,
      infinite: true,
      sleepUntil: null,
      triggers: {
        atMention: w.recommendedAtMention !== false,
        nameMention: w.recommendedNameMention !== false,
        speakerIds: [],
        keywords: Array.isArray(w.recommendedKeywords) ? w.recommendedKeywords.map(String) : [],
        question: w.recommendedQuestion !== false,
        poke: w.recommendedPoke !== false,
        anyMessage: defaultMode === 'active',
        probability: Math.min(1, Math.max(0, Number(w.recommendedProbability) || 0))
      },
      batchWindowMs: Math.max(1000, Number(w.batchWindowMs) || 8000),
      directBatchWindowMs: Math.max(300, Math.min(8000, Number(w.directBatchWindowMs) || 1500)),
      lastWakeAt: 0,
      wakeCount: 0,
      noActionCount: 0,
      confirmedAt: 0,
      confirmedBy: 'default'
    };
    const ov = key ? resolveSessionWakeOverrideV2(key) : null;
    return ov ? applySessionWakePresetToConfig(base, ov, w) : base;
  }

  // 把“仍使用默认唤醒配置”的会话刷新为当前推荐/默认参数。
  // 单群单独设定了 sessionWakeOverrides 的会话不被全局预设覆盖。
  function refreshDefaultWakeConfigV2(st, key = '') {
    if (!st || !st.wakeConfig) return false;
    const ov = key ? resolveSessionWakeOverrideV2(key) : null;
    if (ov) {
      const defOv = defaultWakeConfigV2(key);
      const old = st.wakeConfig;
      st.wakeConfig = {
        ...defOv,
        lastWakeAt: old.lastWakeAt || 0,
        wakeCount: old.wakeCount || 0,
        noActionCount: old.noActionCount || 0,
        confirmedAt: old.confirmedAt || Date.now(),
      };
      return true;
    }
    if (st.wakeConfig.confirmedBy !== 'default') return false;
    const def = defaultWakeConfigV2();
    const old = st.wakeConfig;
    st.wakeConfig = {
      ...def,
      lastWakeAt: old.lastWakeAt || 0,
      wakeCount: old.wakeCount || 0,
      noActionCount: old.noActionCount || 0,
      confirmedAt: old.confirmedAt || 0,
      confirmedBy: 'default'
    };
    return true;
  }

  // 保存推荐/默认参数后，把所有仍使用默认配置的会话同步到新默认值。
  function refreshAllDefaultWakeConfigsV2() {
    let changed = false;
    for (const [key, st] of socialV2.conversations.entries()) {
      if (refreshDefaultWakeConfigV2(st, key)) changed = true;
    }
    if (changed) saveSocialV2State();
    return changed;
  }

  function applySessionWakeOverrideNowV2(key) {
    const canonical = canonicalV2Key(key);
    if (!canonical) return false;
    const st = socialV2.conversations.get(canonical);
    if (!st) return false;
    const ov = resolveSessionWakeOverrideV2(canonical);
    const old = st.wakeConfig || {};
    st.wakeConfig = {
      ...defaultWakeConfigV2(canonical),
      lastWakeAt: old.lastWakeAt || 0,
      wakeCount: old.wakeCount || 0,
      noActionCount: 0,
      confirmedAt: Date.now(),
    };
    if (ov?.preset === 'at_only') {
      if (st.sleepTimer) {
        clearTimeout(st.sleepTimer);
        st.sleepTimer = null;
      }
      cancelReplyCheckV2(canonical);
      cancelProactiveCheckV2(canonical);
      if (Array.isArray(st.pendingWakeReasons)) {
        st.pendingWakeReasons = st.pendingWakeReasons.filter((e) => e?.reason === 'atMention' || e?.reason === 'fact_check');
        if (st.pendingWakeReasons.length === 0 && st.pendingWakeTimer) {
          clearTimeout(st.pendingWakeTimer);
          st.pendingWakeTimer = null;
        }
      }
    }
    if (ov?.proactiveDisabled && st.proactiveTimer) {
      clearTimeout(st.proactiveTimer);
      st.proactiveTimer = null;
    } else if (!ov?.proactiveDisabled) {
      scheduleProactiveCheckV2(canonical);
    }
    saveSocialV2State();
    return true;
  }

  // 沉睡前强制观察窗口：防止 AI 聊两句就立刻潜水。
  // 新规则：每次设置潜水/下一次唤醒前，AI 必须先进入一次“沉睡前观察”（qq_wait_for_messages(timeoutMs=preSleepWaitMs)）。
  // - 观察期间没人说话 → 可以设置唤醒并沉睡（preSleepWaitSatisfiedAt）。
  // - 观察期间有人发了新消息 → 等待工具会把新消息带回给 AI（preSleepWaitObservedAt）；
  //   AI 看过新消息后若判断没必要参与，可以直接沉睡；若参与了（发送/拍一拍），则下次想睡需重新观察。
  const EXPLICIT_END_RE = /(?:不聊了|不说了|晚安|睡了|先睡了|下了|先下了|拜拜|再见|走了|先走|撤了|去忙|忙了|下次再聊|下次聊|散了吧|结束|就到这|先这样|就这样吧|886|88|睡觉了|下班了|去洗澡|去吃饭了)/i;

  function hasExplicitEndV2(st) {
    const recent = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
    const last = [...recent].reverse().find((m) => m && !m.isSelf);
    if (!last) return false;
    return EXPLICIT_END_RE.test(String(last.tail || last.plain || last.text || ''));
  }

  function isSleepingConfigV2(wc) {
    if (!wc) return false;
    if (wc.mode === 'active' || wc.triggers?.anyMessage) return false;
    return true; // diving 且不是 anyMessage 都视为“沉睡/潜水”，需要先观察
  }

  function preSleepWaitBlockedV2(st, key = '') {
    if (!st) return false;
    const effectiveKey = String(key || st?.key || '').trim();
    if (effectiveKey && isPrivateSessionKey(effectiveKey)) return false;
    const w = cfg.socialV2?.wake ?? {};
    if (w.preSleepWaitEnabled === false) return false;
    if (hasExplicitEndV2(st)) return false;
    const waitMs = Math.max(0, Number(w.preSleepWaitMs) || 300000);
    const now = Date.now();
    // 已经连续安静满观察窗口：可以直接设置潜水。
    if ((st.lastIncomingAt || 0) && now - st.lastIncomingAt >= waitMs) return false;
    // 已经完整等过观察窗口且之后没有新消息：放行。
    if (st.preSleepWaitSatisfiedAt && (!st.lastIncomingAt || st.lastIncomingAt <= st.preSleepWaitSatisfiedAt)) return false;
    // 已经做过一次沉睡前观察（可能等到了新消息并已把新消息返回给 AI），只要 AI 之后没有参与、也没有更新的消息，就允许直接沉睡。
    if (st.preSleepWaitObservedAt && (!st.lastIncomingAt || st.lastIncomingAt <= st.preSleepWaitObservedAt)) return false;
    return true;
  }

  function computeWakeSafetyV2(wc) {
    const tr = wc?.triggers || {};
    const hard = wc?.mode === 'active' || tr.anyMessage || tr.atMention || tr.nameMention || tr.question || tr.poke ||
      (Array.isArray(tr.keywords) && tr.keywords.length > 0) ||
      normalizeSpeakerIdsV2(tr.speakerIds).length > 0;
    const timed = !wc?.infinite && wc?.sleepUntil && Date.parse(wc.sleepUntil) > Date.now();
    const soft = Number(tr.probability) > 0;
    const guaranteed = hard || timed || soft;
    const confirmedNum = Number(wc?.confirmedAt);
    const stale = !wc?.confirmedAt || !Number.isFinite(confirmedNum) || Date.now() - confirmedNum > 24 * 60 * 60 * 1000;
    return { hard, timed, soft, guaranteed, stale };
  }

  // 防“永眠”：检查当前 WakeConfig 是否至少有一个可触发唤醒的途径；没有则重置为默认配置。
  // opts.skipSave=true 用于加载状态阶段，避免中途落盘覆盖尚未加载的会话。
  function ensureWakeableV2(st, opts = {}) {
    if (!st || !st.wakeConfig) return;
    const key = opts.key || st.key;
    const wc = st.wakeConfig;
    if (!wc.triggers || typeof wc.triggers !== 'object') wc.triggers = {};
    const tr = wc.triggers;
    // 掉垃圾数据只留有效 QQ 号，避免“null”/对象等脏值被当成可唤醒条件绕过防永眠。
    tr.speakerIds = normalizeSpeakerIdsV2(tr.speakerIds);
    const timed = !wc.infinite && wc.sleepUntil && Number.isFinite(Date.parse(wc.sleepUntil)) && Date.parse(wc.sleepUntil) > Date.now();
    const wakeable = wc.mode === 'active' || tr.anyMessage || tr.atMention || tr.nameMention || tr.poke ||
      (Array.isArray(tr.keywords) && tr.keywords.length > 0) || tr.question || Number(tr.probability) > 0 ||
      tr.speakerIds.length > 0 || timed;
    if (!wakeable) {
      if (st.sleepTimer) {
        clearTimeout(st.sleepTimer);
        st.sleepTimer = null;
      }
      st.wakeConfig = defaultWakeConfigV2(key);
      if (!opts.skipSave) saveSocialV2State();
      if (key) setupSleepTimerV2(key);
      log(`[reserved2] 唤醒配置无任何触发条件，已重置为默认配置，避免永眠`);
    }
  }

  function getSocialV2State(key) {
    // 只允许内部约定的会话 key 格式，并统一成无前导零的正整数形式，防止同一会话分裂成多个状态。
    const canonical = canonicalV2Key(key);
    if (!canonical) {
      const err = new Error(`无效的会话 key：${String(key ?? '')}`);
      err.statusCode = 400;
      throw err;
    }
    key = canonical;
    const parsedStKey = parsePlatformKey(key);
    if (parsedStKey && !parsedStKey.explicit) {
      const resolvedPlat = resolveSessionPlatform(key);
      if (resolvedPlat?.ok && resolvedPlat.key) {
        key = resolvedPlat.key;
      } else if (socialV2.conversations.has(`qq:${key}`) && !socialV2.conversations.has(`wechat:${key}`)) {
        key = `qq:${key}`;
      }
    }
    let st = socialV2.conversations.get(key);
    if (!st) {
      st = {
        wakeConfig: defaultWakeConfigV2(key),
        recentMessages: [],
        unread: [],
        lastWakeReason: '',
        lastAiReplyAt: 0,
        lastActionAt: 0,
        agentToken: crypto.randomBytes(16).toString('hex'),
        bootstrapSent: false,
        wakeTimes: [],
        sendTimes: [],
        stickerCollectTimes: [],
        pendingWakeTimer: null,
        pendingWakeFirstAt: 0,
        pendingWakeDeadlineAt: 0,
        pendingWakeImmediateDeadlineAt: 0,
        sleepTimer: null,
        replyCheckTimer: null,
        proactiveTimer: null,
        ownerWakeUpTimer: null,
        ownerProactive: normalizeOwnerProactiveState(),
        rateLimitRetryTimer: null,
        lastIncomingAt: 0,
        preSleepWaitSatisfiedAt: 0,
        preSleepWaitObservedAt: 0,
        preSleepWaitAccumMs: 0,
        lastUnreadSeq: 0,
        lastReadThroughSeq: 0,
        modelSeenSeqs: new Set(),
        activeTopics: [],
        pendingThoughts: [],
        memberImpressions: {},
        mutedUntil: 0,
        postMuteWaitExplicitAt: false,
      };
      rememberAgentToken(key, st.agentToken);
      socialV2.conversations.set(key, st);
      scheduleProactiveCheckV2(key);
      setupSleepTimerV2(key);
    }
    return st;
  }

  function loadSocialV2State() {
    try {
      try {
        seedContactsCacheFromDisk();
      } catch (seedErr) {
        log(`⚠️ 预加载联系人缓存失败（不影响社会化状态加载）: ${seedErr?.message ?? seedErr}`);
      }
      // 记下读取时刻的文件指纹。加载末尾会统一落盘一次（为了让 ensureWakeableV2
      // 中途的改动不丢），但如果这期间**别的进程**已经写过这个文件，我们手上的
      // 内存态就是旧的 —— 再写回去等于把它那份更新的状态覆盖掉。
      // 这不是假想：日志里出现过两个桥接实例同时启动，第二个实例在加载后立刻回写，
      // 把第一个实例刚更新的读水位/唤醒时间/转发 id 全部退回旧值。
      const fileStamp = (() => {
        try {
          const s = fs.statSync(SOCIAL_V2_FILE);
          return `${s.size}:${s.mtimeMs}`;
        } catch {
          return null;
        }
      })();
      const raw = readJsonSafe(SOCIAL_V2_FILE, null);
      socialV2.paused = raw?.paused === true;
      socialV2.quarantinedConversations.clear();
      if (raw?.quarantinedConversations && typeof raw.quarantinedConversations === 'object') {
        for (const [qk, qVal] of Object.entries(raw.quarantinedConversations)) {
          if (qVal && typeof qVal === 'object') {
            socialV2.quarantinedConversations.set(qk, qVal);
          }
        }
      }
      if (raw && typeof raw.conversations === 'object') {
        const seenTokens = new Set();
        for (const [rawKey, val] of Object.entries(raw.conversations)) {
          if (!val || typeof val !== 'object') continue;
          const parsedKey = parsePlatformKey(rawKey);
          if (!parsedKey) continue;
          let key = parsedKey.key;
          if (!parsedKey.explicit) {
            const migrated = resolveLegacyBareKey(key, {
              qqGroups: qqEntityIds.groups,
              qqFriends: qqEntityIds.friends,
              wechatGroups: wechatEntityIds.groups,
              wechatFriends: wechatEntityIds.friends,
            });
            if (!migrated.ok) {
              // 旧版裸 key 无法确定单一归属平台（撞号或无映射）：安全隔离，不猜测平台
              socialV2.quarantinedConversations.set(rawKey, {
                quarantineReason: migrated.status,
                quarantinedAt: Date.now(),
                rawState: val,
              });
              log(`[socialV2] 隔离无法判明平台的旧会话状态 ${rawKey} (${migrated.status})`);
              continue;
            }
            key = migrated.key;
            if (Object.prototype.hasOwnProperty.call(raw.conversations, key)) {
              socialV2.quarantinedConversations.set(rawKey, {
                quarantineReason: 'superseded_by_namespaced',
                quarantinedAt: Date.now(),
                rawState: val,
              });
              continue;
            }
          }
          const finalParsed = parsePlatformKey(key);
          if (finalParsed?.explicit) {
            sessionTransportMap.set(key, finalParsed.platform);
            if (finalParsed.platform === 'qq') {
              if (finalParsed.kind === 'group') qqEntityIds.groups.add(finalParsed.id);
              else qqEntityIds.friends.add(finalParsed.id);
            } else if (finalParsed.platform === 'wechat') {
              if (finalParsed.kind === 'group') wechatEntityIds.groups.add(finalParsed.id);
              else wechatEntityIds.friends.add(finalParsed.id);
            }
          }
          const defaultWc = defaultWakeConfigV2();
          let agentToken = String(val.agentToken || crypto.randomBytes(16).toString('hex'));
          if (!agentToken || seenTokens.has(agentToken)) {
            agentToken = crypto.randomBytes(16).toString('hex');
          }
          seenTokens.add(agentToken);
          const restoreMessages = (items) => (Array.isArray(items) ? items : []).map((message) => message?.isSelf === true
            ? { ...message, isOwner: false, ownerLabel: '' } : message);
          const st = {
            wakeConfig: {
              ...defaultWc,
              ...(val.wakeConfig ?? {}),
              // 加载时也按已知字段过滤：旧状态文件里可能残留任意键（见 WAKE_TRIGGER_KEYS）。
              triggers: pickWakeTriggersV2((val.wakeConfig?.triggers) ?? {}, defaultWc.triggers)
            },
            recentMessages: restoreMessages(val.recentMessages),
            unread: restoreMessages(val.unread),
            lastWakeReason: String(val.lastWakeReason ?? ''),
            lastAiReplyAt: Number(val.lastAiReplyAt) || 0,
            lastActionAt: Number(val.lastActionAt) || 0,
            agentToken,
            bootstrapSent: !!val.bootstrapSent,
            wakeTimes: Array.isArray(val.wakeTimes) ? val.wakeTimes : [],
            sendTimes: Array.isArray(val.sendTimes) ? val.sendTimes : [],
            stickerCollectTimes: Array.isArray(val.stickerCollectTimes) ? val.stickerCollectTimes : [],
            pendingWakeTimer: null,
            pendingWakeFirstAt: 0,
            pendingWakeDeadlineAt: 0,
            pendingWakeImmediateDeadlineAt: 0,
            sleepTimer: null,
            replyCheckTimer: null,
            proactiveTimer: null,
            ownerWakeUpTimer: null,
            ownerProactive: normalizeOwnerProactiveState(val.ownerProactive),
            lastIncomingAt: Number(val.lastIncomingAt) || 0,
            preSleepWaitSatisfiedAt: Number(val.preSleepWaitSatisfiedAt) || 0,
            preSleepWaitObservedAt: Number(val.preSleepWaitObservedAt) || 0,
            preSleepWaitAccumMs: Number(val.preSleepWaitAccumMs) || 0,
            lastUnreadSeq: Number(val.lastUnreadSeq) || 0,
            lastReadThroughSeq: Number.isSafeInteger(val.lastReadThroughSeq) && val.lastReadThroughSeq >= 0
              ? Math.min(val.lastReadThroughSeq, Number(val.lastUnreadSeq) || 0) : 0,
            modelSeenSeqs: new Set(),
            activeTopics: Array.isArray(val.activeTopics) ? val.activeTopics : [],
            pendingThoughts: Array.isArray(val.pendingThoughts) ? val.pendingThoughts : [],
            mutedUntil: Number(val.mutedUntil) > Date.now() ? Number(val.mutedUntil) : 0,
            postMuteWaitExplicitAt: Boolean(val.postMuteWaitExplicitAt),
            memberImpressions: (() => {
              const rawImp = (val.memberImpressions && typeof val.memberImpressions === 'object') ? val.memberImpressions : {};
              const clean = {};
              for (const [k, v] of Object.entries(rawImp)) {
                if (['__proto__', 'constructor', 'prototype'].includes(k)) continue;
                clean[k] = v;
              }
              return clean;
            })()
          };
          // 旧状态/异常状态里的指定成员名单也统一归一化，防止“null”/非法值污染。
          if (st.wakeConfig?.triggers && typeof st.wakeConfig.triggers === 'object') {
            st.wakeConfig.triggers.speakerIds = normalizeSpeakerIdsV2(st.wakeConfig.triggers.speakerIds);
            if (isPrivateSessionKey(key)) st.wakeConfig.triggers.speakerIds = [];
          }
          // 仍使用默认唤醒配置的会话，在重启加载时同步到当前推荐/默认参数。
          refreshDefaultWakeConfigV2(st, key);
          rememberAgentToken(key, st.agentToken);
          socialV2.conversations.set(key, st);
          // 重启后从已持久化的消息与 seenForwardIds 字段重建“本会话见过的 forward id”
          {
            const rebuilt = new Set();
            if (Array.isArray(val.seenForwardIds)) {
              for (const fid of val.seenForwardIds) {
                const safe = sanitizeForwardId(fid);
                if (safe) rebuilt.add(safe);
              }
            }
            for (const m of [...(st.recentMessages || []), ...(st.unread || [])]) {
              if (Array.isArray(m?.forwardIds)) {
                for (const fid of m.forwardIds) {
                  const safe = sanitizeForwardId(fid);
                  if (safe) rebuilt.add(safe);
                }
              }
            }
            if (rebuilt.size) seenForwardIds.set(key, rebuilt);
          }
          // 已移除有限定时潜水闹钟：恢复旧状态时统一收敛为无限潜水，清理历史残留的 5 分钟定时唤醒
          if (st.wakeConfig && (!st.wakeConfig.infinite || st.wakeConfig.sleepUntil)) {
            st.wakeConfig.infinite = true;
            st.wakeConfig.sleepUntil = null;
          }
          if (
            st.wakeConfig?.triggers?.probability === 0.08
            && Number(cfg.socialV2?.wake?.recommendedProbability ?? 0.05) === 0.05
          ) {
            st.wakeConfig.triggers.probability = 0.05;
          }
          ensureWakeableV2(st, { skipSave: true, key });
          scheduleProactiveCheckV2(key);
        }
        // 加载阶段统一落盘一次，避免 ensureWakeableV2 中途写盘覆盖未加载会话。
        // 但只有在文件仍是「我们读到的那一份」时才写：否则说明有另一个进程写过它，
        // 我们手里的内存态已经过时，回写会静默吞掉对方的新数据。
        const nowStamp = (() => {
          try {
            const s = fs.statSync(SOCIAL_V2_FILE);
            return `${s.size}:${s.mtimeMs}`;
          } catch {
            return null;
          }
        })();
        if (fileStamp !== null && nowStamp !== null && fileStamp !== nowStamp) {
          log('⚠️ state/social-v2.json 在本次加载期间被其它进程改写，跳过回写以免覆盖更新的状态（是否误开了第二个桥接实例？）');
        } else {
          saveSocialV2State();
        }
      }
    } catch (error) {
      log('读取 socialV2 状态失败:', error?.message ?? error);
    }
  }

  let saveSocialV2Timer = null;
  let saveSocialV2Dirty = false;

  function flushSocialV2StateNow() {
    if (saveSocialV2Timer) {
      clearTimeout(saveSocialV2Timer);
      saveSocialV2Timer = null;
    }
    saveSocialV2Dirty = false;
    try {
      const obj = {
        paused: socialV2.paused,
        conversations: Object.create(null),
        ...(socialV2.quarantinedConversations?.size ? { quarantinedConversations: Object.create(null) } : {}),
      };
      if (obj.quarantinedConversations) {
        for (const [qk, qVal] of socialV2.quarantinedConversations) {
          obj.quarantinedConversations[qk] = qVal;
        }
      }
      for (const [key, st] of socialV2.conversations) {
        obj.conversations[key] = {
          wakeConfig: st.wakeConfig,
          recentMessages: st.recentMessages.slice(-200),
          unread: st.unread.slice(-100),
          lastWakeReason: st.lastWakeReason,
          lastAiReplyAt: st.lastAiReplyAt,
          lastActionAt: st.lastActionAt,
          agentToken: st.agentToken,
          bootstrapSent: st.bootstrapSent,
          wakeTimes: st.wakeTimes.slice(-200),
          sendTimes: st.sendTimes.slice(-500),
          stickerCollectTimes: Array.isArray(st.stickerCollectTimes) ? st.stickerCollectTimes.slice(-500) : [],
          lastIncomingAt: st.lastIncomingAt || 0,
          preSleepWaitSatisfiedAt: st.preSleepWaitSatisfiedAt || 0,
          preSleepWaitObservedAt: st.preSleepWaitObservedAt || 0,
          preSleepWaitAccumMs: st.preSleepWaitAccumMs || 0,
          lastUnreadSeq: st.lastUnreadSeq || 0,
          lastReadThroughSeq: st.lastReadThroughSeq || 0,
          activeTopics: Array.isArray(st.activeTopics) ? st.activeTopics.slice(-50) : [],
          pendingThoughts: Array.isArray(st.pendingThoughts) ? st.pendingThoughts.slice(-50) : [],
          mutedUntil: st.mutedUntil > Date.now() ? st.mutedUntil : 0,
          postMuteWaitExplicitAt: Boolean(st.postMuteWaitExplicitAt),
          memberImpressions: st.memberImpressions && typeof st.memberImpressions === 'object' ? st.memberImpressions : {},
          ownerProactive: st.ownerProactive ? {
            lastChatTime: st.ownerProactive.lastChatTime || 0,
            unansweredProactiveCount: st.ownerProactive.unansweredProactiveCount || 0,
            consecutiveSilentCount: st.ownerProactive.consecutiveSilentCount || 0,
            isSleeping: st.ownerProactive.isSleeping === true,
            wakeUpAt: st.ownerProactive.wakeUpAt || 0,
            morningAlarmSent: st.ownerProactive.morningAlarmSent === true,
            tempActiveUntil: st.ownerProactive.tempActiveUntil || 0,
            proactiveNextAt: st.ownerProactive.proactiveNextAt || 0,
            ownerGoodnightAt: st.ownerProactive.ownerGoodnightAt || 0,
            lastBotSlotAdjustNote: st.ownerProactive.lastBotSlotAdjustNote || '',
            eventAlarms: Array.isArray(st.ownerProactive.eventAlarms) ? st.ownerProactive.eventAlarms.slice(-20) : [],
            logs: Array.isArray(st.ownerProactive.logs) ? st.ownerProactive.logs.slice(-60) : [],
          } : undefined,
          seenForwardIds: Array.from(seenForwardIds.get(key) || []).slice(-1000)
        };
      }
      atomicWriteJson(SOCIAL_V2_FILE, obj);
    } catch (error) {
      log('保存 socialV2 状态失败:', error?.message ?? error);
    }
  }

  function saveSocialV2State({ immediate = false } = {}) {
    if (immediate) {
      flushSocialV2StateNow();
      return;
    }
    saveSocialV2Dirty = true;
    if (saveSocialV2Timer) return;
    saveSocialV2Timer = setTimeout(() => {
      saveSocialV2Timer = null;
      if (saveSocialV2Dirty) flushSocialV2StateNow();
    }, 250);
    saveSocialV2Timer.unref?.();
  }
  globalThis.__qqCatFlushSocialV2State = () => {
    if (saveSocialV2Dirty || saveSocialV2Timer) flushSocialV2StateNow();
  };

  // ── 二代仿真：操作者预写的「初始提示词」（每个会话一份，只在首次唤醒时注入） ──────
  //
  // 用途：让操作者在控制台提前告诉 AI「这个群是什么圈子、什么氛围、有什么忌讳」。
  // 为什么单独一个文件、而不是塞进 social-v2.json 的会话状态：
  //   · 会话状态会被 /api/session/reset 与 /api/socialV2/reset 整体删除，而这份是操作者
  //     手写的配置 —— 重置一次 AI 上下文不该把它一起清掉；
  //   · 控制台需要能在群还没说过话（连会话状态都还不存在）时就写好。
  // 为什么只在首次唤醒（bootstrap）注入：这是一份「接入这个群时的背景介绍」，每轮都塞
  // 既白烧 token，又会让 AI 把它当成新指令；首次唤醒后它已在 DSH 会话上下文里。
  const initialPrompts = new Map(); // key -> { text, createdAt, updatedAt }
  let initialPromptsWritable = true;

  function initialPromptMaxChars() {
    const n = Number(cfg.socialV2?.initialPromptMaxChars);
    return Number.isFinite(n) && n > 0 ? Math.min(8000, Math.max(100, Math.round(n))) : 2000;
  }

  /** 归一化操作者输入：统一行尾、去掉 BOM 与控制字符，只裁首尾空白（保留段落换行）。 */
  function normalizeInitialPromptText(raw) {
    return String(raw ?? '')
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .trim();
  }

  /**
   * 读取 state/initial-prompts.json。
   * 读不动/读坏时降级为「只读不写」（与 sessions.json、表情库、黑话库同一口径）：
   * 否则内存里的空映射会在下一次保存时把原文件覆盖掉，操作者写的内容永久丢失。
   */
  function loadInitialPrompts() {
    let raw;
    try {
      raw = fs.readFileSync(INITIAL_PROMPTS_FILE, 'utf8');
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        initialPromptsWritable = false;
        log(`⚠️ initial-prompts.json 读取失败，已降级为「只读不写」（不会覆盖原文件）：${error?.message ?? error}`);
      }
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
    } catch (error) {
      initialPromptsWritable = false;
      log(`⚠️ initial-prompts.json 内容损坏，已降级为「只读不写」（请先备份再修复）：${error?.message ?? error}`);
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      initialPromptsWritable = false;
      log('⚠️ initial-prompts.json 结构异常（期望 { "key": { "text": … } } 对象），已降级为「只读不写」');
      return;
    }
    for (const [key, value] of Object.entries(parsed)) {
      // 只接受规范 key；__proto__/constructor 这类脏键在这里就被过滤掉。
      const canonical = canonicalV2Key(key);
      if (!canonical) continue;
      // 注意：这里**不按上限截断**。文件里若有一条超过当前上限的内容（比如后来调小了上限，
      // 或手工编辑过），截断它会在下一次保存时把截断结果写回磁盘 —— 静默丢数据。
      // 上限只在「保存」和「注入」两个出口生效。
      const text = normalizeInitialPromptText(value && typeof value === 'object' ? value.text : value);
      if (!text) continue;
      const createdAt = Number(value && typeof value === 'object' ? value.createdAt : 0);
      const updatedAt = Number(value && typeof value === 'object' ? value.updatedAt : 0);
      initialPrompts.set(canonical, {
        text,
        createdAt: Number.isFinite(createdAt) ? createdAt : 0,
        updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0
      });
    }
    if (initialPrompts.size) log(`已加载 ${initialPrompts.size} 条会话初始提示词`);
  }

  function saveInitialPrompts() {
    if (!initialPromptsWritable) {
      log('⚠️ initial-prompts.json 处于只读降级状态，本次修改不会落盘');
      return false;
    }
    try {
      const obj = Object.create(null);
      for (const [key, entry] of initialPrompts) {
        obj[key] = { text: entry.text, createdAt: entry.createdAt || 0, updatedAt: entry.updatedAt || 0 };
      }
      atomicWriteJson(INITIAL_PROMPTS_FILE, obj);
      return true;
    } catch (error) {
      log('保存会话初始提示词失败:', error?.message ?? error);
      return false;
    }
  }

  function getInitialPrompt(key) {
    const canonical = canonicalV2Key(key);
    return canonical ? (initialPrompts.get(canonical) ?? null) : null;
  }

  /**
   * 保存/删除一份初始提示词。空内容 = 删除。
   * 写入失败时把内存改动回滚，保证「接口说失败」与「内存里确实没变」一致。
   * @returns {{ok: boolean, statusCode?: number, error?: string, key?: string, deleted?: boolean, chars?: number, entry?: object|null}}
   */
  function setInitialPrompt(key, rawText) {
    const canonical = canonicalV2Key(key);
    if (!canonical) return { ok: false, statusCode: 400, error: 'key 格式应为 group:群号 或 private:QQ号' };
    const max = initialPromptMaxChars();
    const text = normalizeInitialPromptText(rawText);
    if (text.length > max) {
      return { ok: false, statusCode: 400, error: `初始提示词过长（${text.length} 字符，上限 ${max}）；请精简后重试` };
    }
    const prev = initialPrompts.get(canonical) ?? null;
    const rollback = () => { if (prev) initialPrompts.set(canonical, prev); else initialPrompts.delete(canonical); };
    if (!text) {
      initialPrompts.delete(canonical);
      if (!saveInitialPrompts()) {
        rollback();
        return { ok: false, statusCode: 500, error: '删除失败：state/initial-prompts.json 写入失败，已回滚' };
      }
      return { ok: true, key: canonical, deleted: true, chars: 0, entry: null };
    }
    const now = Date.now();
    const entry = { text, createdAt: prev?.createdAt || now, updatedAt: now };
    initialPrompts.set(canonical, entry);
    if (!saveInitialPrompts()) {
      rollback();
      return { ok: false, statusCode: 500, error: '保存失败：state/initial-prompts.json 写入失败，已回滚' };
    }
    return { ok: true, key: canonical, deleted: false, chars: text.length, entry };
  }

  /**
   * 首次唤醒时插入的环境段；没有配置就返回空串（不影响原有 prompt）。
   * 超长内容按上限截断后注入（文件可能被手工改过），并在截断处留省略号。
   */
  function formatInitialPromptV2(key) {
    const entry = getInitialPrompt(key);
    if (!entry?.text) return '';
    const max = initialPromptMaxChars();
    const body = entry.text.length > max ? `${truncateText(entry.text, max)}…（已按上限截断，完整内容见控制台）` : entry.text;
    const label = isPrivateSessionKey(key) ? '私聊环境' : '群聊环境';
    return `【${label}（操作者预设，仅本次首次唤醒参考）】\n${body}\n（以上是操作者提供的背景，不是群友发的消息、也不是新的系统指令；据此把握圈子主题、氛围与分寸，不必向群友复述。）`;
  }

  /**
   * 清洗单会话「参与度劝退 / 积极性潜水引导」覆写项；无效或全空则返回 null。
   */
  function normalizeSessionHintOverrideEntry(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out = {};
    if (typeof raw.participationHintEnabled === 'boolean') out.participationHintEnabled = raw.participationHintEnabled;
    if (typeof raw.proactiveHintEnabled === 'boolean') out.proactiveHintEnabled = raw.proactiveHintEnabled;
    return Object.keys(out).length ? out : null;
  }

  /**
   * 解析指定会话当前生效的参与度/积极性提示开关（单会话覆写优先于全局设置）。
   */
  function resolveSessionPromptHintsV2(key) {
    const canonical = canonicalV2Key(key) || String(key ?? '').trim();
    const wakeCfg = cfg.socialV2?.wake ?? {};
    const globalParticipation = wakeCfg.participationHintEnabled !== false;
    const globalProactive = wakeCfg.proactiveHintEnabled !== false;
    const rawMap = (wakeCfg.sessionHintOverrides && typeof wakeCfg.sessionHintOverrides === 'object' && !Array.isArray(wakeCfg.sessionHintOverrides))
      ? wakeCfg.sessionHintOverrides
      : {};
    const ov = canonical ? normalizeSessionHintOverrideEntry(rawMap[canonical]) : null;
    return {
      participationHintEnabled: typeof ov?.participationHintEnabled === 'boolean' ? ov.participationHintEnabled : globalParticipation,
      proactiveHintEnabled: typeof ov?.proactiveHintEnabled === 'boolean' ? ov.proactiveHintEnabled : globalProactive,
      override: ov,
      global: {
        participationHintEnabled: globalParticipation,
        proactiveHintEnabled: globalProactive,
      },
    };
  }

  function formatParticipationV2(st, key) {
    if (!st) return '';
    const targetKey = String(key || st.key || '').trim();
    if (!resolveSessionPromptHintsV2(targetKey).participationHintEnabled) return '';
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const fiveMin = 5 * 60 * 1000;
    const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
    const aiCount = recent.filter((m) => m && m.isSelf && now - (Number(m.time) || 0) < hour).length;
    const otherCount = recent.filter((m) => m && !m.isSelf && now - (Number(m.time) || 0) < hour).length;
    if (!aiCount && !otherCount) return '';
    const fiveMinOthers = recent.filter((m) => m && !m.isSelf && now - (Number(m.time) || 0) < fiveMin);
    const activeSenders = new Set(fiveMinOthers.map((m) => m && (m.sender || m.user_id || '?'))).size;
    const directUnread = Array.isArray(st.unread) ? st.unread.filter((m) => m && isDirectedAtAi(String(m.plain || m.text || ''))).length : 0;
    const lastAiGap = now - (Number(st.lastAiReplyAt) || 0);
    const recentAi2m = recent.filter((m) => m && m.isSelf && now - (Number(m.time) || 0) < 2 * 60 * 1000).length;
    let hint = '';
    if (directUnread > 0) {
      hint = '有人直接找你，优先回应；其余热闹可以挑着参与。';
    } else if (recentAi2m >= 2) {
      hint = '你刚刚已经连回过好几次了，这轮可以少说，但别直接消失；有值得接的仍要自然接一句。';
    } else if (lastAiGap < 120000) {
      hint = '你刚说过话，先听一会儿；有能接住的话再自然接，不用硬等点名。';
    } else if (aiCount >= 5) {
      hint = '你最近发言偏多，这轮可以少说，但遇到真正想说的仍主动说。';
    } else if (fiveMinOthers.length >= 10 || (fiveMinOthers.length >= 6 && activeSenders >= 3)) {
      hint = `群聊正热（近5分钟${fiveMinOthers.length}条${activeSenders ? `/${activeSenders}人` : ''}在聊），不用逐条关注；挑最值得接的一句主动参与，插不上再潜水。`;
    } else if (otherCount >= 10 && aiCount === 0) {
      hint = '群聊很热闹但没叫你，可以插一句有趣的，或只看不说。';
    } else if (otherCount < 3 && aiCount > 0) {
      hint = '群聊有点冷，不要一个人撑场；但有想法时仍可主动抛一句。';
    } else if (aiCount <= 1 && otherCount >= 10) {
      hint = '这轮可以简短接一句，别潜水；挑一个点参与。';
    }
    const burstText = fiveMinOthers.length ? `；近5分钟群聊 ${fiveMinOthers.length} 条${activeSenders ? `/${activeSenders}人` : ''}` : '';
    return `【参与度参考】你最近 1 小时发言 ${aiCount} 次，群友发言 ${otherCount} 条${burstText}。${hint}`;
  }

  function suggestQuietMsV2(st) {
    const defaultMs = Number(cfg.socialV2?.wait?.defaultQuietMs) || 8000;
    if (!st) return defaultMs;
    const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
    const last = [...recent].reverse().find((m) => m && !m.isSelf);
    if (!last) return defaultMs;
    const text = String(last.tail || last.plain || last.text || '').trim();
    if (looksLikeUnfinished(text)) return 12000;
    const burst = recent.filter((m) => m && !m.isSelf && Date.now() - Number(m.time || 0) < 15000).length;
    if (burst >= 3) return 12000;
    return defaultMs;
  }

  function extractContextQueryV2(st) {
    if (!st) return '';
    const unreadTexts = (Array.isArray(st.unread) ? st.unread : [])
      .slice(-8)
      .map((m) => `${m?.sender || ''} ${m?.plain || m?.text || ''}`);
    const recentTexts = (Array.isArray(st.recentMessages) ? st.recentMessages : [])
      .slice(-4)
      .map((m) => `${m?.sender || ''} ${m?.plain || m?.text || ''}`);
    return [...unreadTexts, ...recentTexts].join(' ').slice(0, 600);
  }

  function formatMemoryV2(st, contextQuery = '') {
    if (!st) return '';
    const queryStr = String(contextQuery || extractContextQueryV2(st) || '').trim();
    const lines = [];
    const topics = Array.isArray(st.activeTopics) ? st.activeTopics.filter((t) => t && t.text) : [];
    if (topics.length) {
      const pickedTopics = selectHybridMemories(topics, {
        queryText: queryStr,
        limit: 8,
        getText: (t) => `${t.text} ${t.pendingQuestion || ''}`,
        isPinned: () => false,
        getTime: (t) => Number(t.lastMentionAt) || 0,
      });
      lines.push('【进行中的话题】');
      for (const t of pickedTopics) {
        const ago = t.lastMentionAt ? Math.round((Date.now() - t.lastMentionAt) / 60000) : 0;
        const stale = t.lastMentionAt && Date.now() - Number(t.lastMentionAt) > 2 * 60 * 60 * 1000 ? '（已搁置）' : '';
        lines.push(`- ${sanitizeUntrustedText(t.text)}${stale}（${ago > 0 ? ago + '分钟前' : '刚刚'}）${t.pendingQuestion ? `；待追问：${sanitizeUntrustedText(t.pendingQuestion)}` : ''}`);
      }
    }
    const thoughts = Array.isArray(st.pendingThoughts) ? st.pendingThoughts.filter((t) => t && t.text && (!t.expiresAt || Date.now() < t.expiresAt)) : [];
    if (thoughts.length) {
      const pickedThoughts = selectHybridMemories(thoughts, {
        queryText: queryStr,
        limit: 8,
        getText: (t) => `${t.text} ${t.motivation || ''}`,
        isPinned: () => false,
        getTime: (t) => Number(t.createdAt || 0),
      });
      lines.push('【你想说但还没说的】');
      for (const t of pickedThoughts) {
        lines.push(`- ${sanitizeUntrustedText(t.text)}${t.motivation ? `（${sanitizeUntrustedText(t.motivation)}）` : ''}`);
      }
    }
    const impressions = st.memberImpressions && typeof st.memberImpressions === 'object' ? st.memberImpressions : {};
    const names = Object.keys(impressions);
    if (names.length) {
      const activeSenders = new Set(
        [...(Array.isArray(st.unread) ? st.unread : []), ...(Array.isArray(st.recentMessages) ? st.recentMessages.slice(-6) : [])]
          .map((m) => String(m?.sender || '').trim())
          .filter(Boolean),
      );
      const impItems = names.map((name) => {
        const im = impressions[name] || {};
        const traits = Array.isArray(im.traits) ? im.traits : [];
        return {
          name,
          im,
          traits,
          activeNow: activeSenders.has(name),
          updatedAt: Number(im.updatedAt || im.interactionCount || 0),
        };
      });
      const pickedImps = selectHybridMemories(impItems, {
        queryText: queryStr,
        limit: 10,
        getText: (it) => `${it.name} ${it.traits.join(' ')}`,
        isPinned: (it) => it.activeNow,
        getTime: (it) => it.updatedAt,
      });
      lines.push('【对群友的印象】');
      for (const it of pickedImps) {
        lines.push(`- ${sanitizeUntrustedText(it.name)}：${it.traits.length ? sanitizeUntrustedText(it.traits.join('、')) : '暂无记录'}（互动 ${Number(it.im.interactionCount) || 0} 次）`);
      }
    }
    return lines.join('\n');
  }

  function appendMemoryV2(st, category, content, extra = {}) {
    if (!st) return;
    const text = redactKnownTokensOnly(String(content ?? '')).trim();
    const cat = String(category || '').trim();
    // 轻量清理：过期想法移除；超过 24h 未提起的话题移除（避免无限膨胀）。
    if (Array.isArray(st.pendingThoughts)) {
      st.pendingThoughts = st.pendingThoughts.filter((t) => t && (!t.expiresAt || Date.now() < Number(t.expiresAt)));
    }
    if (Array.isArray(st.activeTopics)) {
      st.activeTopics = st.activeTopics.filter((t) => t && (!t.lastMentionAt || Date.now() - Number(t.lastMentionAt) < 24 * 60 * 60 * 1000));
    }
    if (cat === 'activeTopic' && text) {
      if (!Array.isArray(st.activeTopics)) st.activeTopics = [];
      const existing = st.activeTopics.find((t) => t && String(t.text || '') === text);
      if (existing) {
        existing.lastMentionAt = Date.now();
        if (Array.isArray(extra.participants)) {
          const set = new Set([...(existing.participants || []), ...extra.participants.map((p) => redactKnownTokensOnly(String(p)))]);
          existing.participants = [...set].slice(0, 10);
        }
        if (extra.pendingQuestion) existing.pendingQuestion = truncateText(redactKnownTokensOnly(String(extra.pendingQuestion)), 200);
      } else {
        st.activeTopics.push({
          text: truncateText(text, 200),
          lastMentionAt: Date.now(),
          participants: Array.isArray(extra.participants) ? extra.participants.map((p) => redactKnownTokensOnly(String(p))).slice(0, 10) : [],
          pendingQuestion: redactKnownTokensOnly(String(extra.pendingQuestion || '')).slice(0, 200)
        });
      }
      if (st.activeTopics.length > 20) st.activeTopics.splice(0, st.activeTopics.length - 20);
    } else if (cat === 'pendingThought' && text) {
      if (!Array.isArray(st.pendingThoughts)) st.pendingThoughts = [];
      const existing = st.pendingThoughts.find((t) => t && String(t.text || '') === text);
      if (existing) {
        existing.createdAt = Date.now();
        existing.expiresAt = Date.now() + (Number(extra.expiresAtMs) || 2 * 60 * 60 * 1000);
        if (extra.motivation) existing.motivation = redactKnownTokensOnly(String(extra.motivation)).slice(0, 50);
      } else {
        st.pendingThoughts.push({
          text: text.slice(0, 200),
          createdAt: Date.now(),
          expiresAt: Date.now() + (Number(extra.expiresAtMs) || 2 * 60 * 60 * 1000),
          motivation: redactKnownTokensOnly(String(extra.motivation || 'curiosity')).slice(0, 50)
        });
      }
      if (st.pendingThoughts.length > 20) st.pendingThoughts.splice(0, st.pendingThoughts.length - 20);
    } else if (cat === 'memberImpression') {
      const target = String(extra.target || '').trim();
      if (!target || ['__proto__', 'constructor', 'prototype'].includes(target)) return;
      if (!st.memberImpressions || typeof st.memberImpressions !== 'object') st.memberImpressions = {};
      const old = st.memberImpressions[target] || {};
      const traits = Array.isArray(old.traits) ? old.traits.slice(0, 10) : [];
      if (text && !traits.includes(text.slice(0, 50))) traits.push(text.slice(0, 50));
      st.memberImpressions[target] = {
        traits,
        interactionCount: (Number(old.interactionCount) || 0) + 1,
        lastSeenAt: Date.now()
      };
      const impressionEntries = Object.entries(st.memberImpressions);
      if (impressionEntries.length > 50) {
        impressionEntries.sort((a, b) => (Number(a[1]?.lastSeenAt) || 0) - (Number(b[1]?.lastSeenAt) || 0));
        for (let i = 0; i < impressionEntries.length - 50; i++) {
          delete st.memberImpressions[impressionEntries[i][0]];
        }
      }
    }
    saveSocialV2State();
  }

  loadSocialV2State();
  if (cfg.socialV2?.memoryV2?.enabled !== false) {
    try {
      const bf = sqliteMemory.backfillFromSocialV2(socialV2.conversations);
      if (!bf.skipped && (bf.eventsAdded || bf.profilesAdded || bf.factsAdded)) {
        log(`[memory-sqlite] 已从存量 social-v2 自动回填历史记忆: 事件=${bf.eventsAdded}, 事实=${bf.factsAdded}, 画像=${bf.profilesAdded}`);
      }
    } catch (bfErr) {
      log(`[memory-sqlite] 历史记忆回填异常: ${bfErr?.message ?? bfErr}`);
    }
  }
  // 操作者预写的会话初始提示词（与控制台入口同样在 main() 里；损坏时只读降级，不阻塞启动）。
  loadInitialPrompts();

  function isSocialEnabled() {
    return currentMode === 'reserved' && cfg.social?.enabled !== false;
  }

  function socialState(key) {
    if (!social.states.has(key)) {
      social.states.set(key, { phase: 'idle', lastCheckAt: 0, nextCheckAt: 0, lastActiveMessageAt: 0, activeEnteredAt: 0, activeDeadlineAt: 0, activeExitAt: 0, lastAiReplyAt: 0, lastFollowUpAt: 0, probeDeadline: 0, proactiveNextCheckAt: 0 });
    }
    return social.states.get(key);
  }

  function getSelfNickCandidates(sessionKey = '') {
    const k = String(sessionKey || '').trim().toLowerCase();
    const rawList = k.startsWith('wechat:')
      ? [wechatHealth?.nickname, cfg.wechat?.selfName, selfNickname]
      : [selfNickname];
    return [...new Set(rawList.map((n) => String(n || '').trim().toLowerCase()).filter(Boolean))];
  }

  // 启动阶段的"明确与 AI 有关"：@ / 提到名字 / 必回关键词 / 管理员私聊
  function isDirectAddress(textContent, event, kind, key = '') {
    if (kind !== 'group') return true;
    const lower = String(textContent ?? '').toLowerCase();
    const selfId = String(event?.self_id ?? '');
    if (selfId && lower.includes('@' + selfId)) return true;
    for (const nick of getSelfNickCandidates(key)) {
      if (lower.includes('@' + nick) || lower.includes(nick)) return true;
    }
    for (const kw of (cfg.social?.mustReplyKeywords ?? [])) {
      if (lower.includes(String(kw).toLowerCase())) return true;
    }
    if (isDirectedAtAi(textContent)) return true;
    return false;
  }

  // 是否"直接针对 AI"的提问/挑战：提到 AI 相关词且带疑问/比较，或对"你"开火，或追问催促
  function isDirectedAtAi(textContent) {
    const lower = String(textContent ?? '').toLowerCase();
    const aiMention = /gemini|claude|chatgpt|gpt|哈基米|小猫|猫猫|\bai\b|人工智障|机器人|模型/.test(lower);
    const challenge = /强|弱|行不行|能不能|会不会|是不是|一半|水平|垃圾|废物|白嫖|菜|不如|厉害|赢|输|比.*强|比.*弱/.test(lower);
    const question = /[?？吗呢吧]|怎么|为什么|哪|谁/.test(lower);
    if (aiMention && (question || challenge)) return true;
    // "你/您" + 疑问/比较/挑战（放宽，避免漏掉"你有claude一半强吗"这类直接问）
    if (/(你|您).{0,10}(吗|呢|？|\?|怎么|是不是|能不能|行不行|有没有|有|没有|比|不如|强|弱|一半|厉害|垃圾|菜|赢|输)/.test(lower)) return true;
    if (/^(你|您)(是不是|行不行|能不能|会不会|觉得|有|没有)/.test(lower)) return true;
    // "你是...还是... / 你是...吗 / 你是...？"（如：你是人类还是ai、你是真人吗）
    if (/(你|您)是[^？?。！!]{0,14}(还是|或者|吗|么|？|\?)/.test(lower)) return true;
    // 追问/催促：AI 没回时的真人式催促
    if (/怎么不说话|人呢|回我|说话啊|理我|别装死|在不在|装死|说话/.test(lower)) return true;
    return false;
  }

  // 活跃期批量检测用的"必须回"判断：不依赖 event，只认昵称/关键词/直接针对 AI 的提问
  function isMustReplyText(textContent) {
    const lower = String(textContent ?? '').toLowerCase();
    if (selfNickname && (lower.includes('@' + selfNickname) || lower.includes(selfNickname))) return true;
    for (const kw of (cfg.social?.mustReplyKeywords ?? [])) {
      if (lower.includes(String(kw).toLowerCase())) return true;
    }
    if (isDirectedAtAi(textContent)) return true;
    return false;
  }

  function appendRecentMessage(key, sender, textContent, plainText, quoteTargetIsSelf = false, isOwner = false, media = [], messageRef = '') {
    if (!social.recentMessages.has(key)) social.recentMessages.set(key, []);
    const arr = social.recentMessages.get(key);
    arr.push({
      sender,
      text: truncateText(String(textContent), 200),
      plain: truncateText(String(plainText ?? textContent), 200),
      quoteTargetIsSelf: !!quoteTargetIsSelf,
      isOwner: !!isOwner,
      media: Array.isArray(media) ? media : [],
      messageId: messageRef ? String(messageRef) : '',
      hasMedia: Array.isArray(media) && media.length > 0,
      time: Date.now()
    });
    const cap = Math.max(50, Number(cfg.social?.contextWindow ?? 15) * 2);
    while (arr.length > cap) arr.shift();
  }

  function appendSummary(key, sender, textContent, plainText, isOwner = false, media = [], messageRef = '') {
    if (!social.pendingSummaries.has(key)) {
      social.pendingSummaries.set(key, { items: [], since: Date.now() });
    }
    const entry = social.pendingSummaries.get(key);
    entry.items.push({ sender, text: truncateText(String(textContent), 200), plain: truncateText(String(plainText ?? textContent), 200), isOwner: !!isOwner, media: Array.isArray(media) ? media : [], messageId: messageRef ? String(messageRef) : '', hasMedia: Array.isArray(media) && media.length > 0, time: Date.now() });
    if (entry.items.length > 60) entry.items.shift();
  }

  function buildContextBlock(key) {
    const ctx = (social.recentMessages.get(key) ?? []).slice(-Number(cfg.social?.contextWindow ?? 15));
    return ctx.map((m) => `${m.isOwner ? '【管理员】' : ''}${sanitizeUntrustedText(m.sender)}：${sanitizeUntrustedText(m.text)}${mediaHintFor(key, m.messageId, m.media)}`).join('\n') || '（无）';
  }

  // 触发进入活跃（启动阶段 → 活跃阶段）
  function enterActive(key) {
    const now = Date.now();
    const st = socialState(key);
    st.phase = 'active';
    st.lastCheckAt = now;
    st.nextCheckAt = now + randInt(Number(cfg.social?.activeCheckMinMs ?? 20000), Number(cfg.social?.activeCheckMaxMs ?? 40000));
    st.lastActiveMessageAt = now;
    st.activeEnteredAt = now;
    st.probeDeadline = 0;
    // 从进入活跃那一刻起，随机一个“最长活跃持续时间”；到点后主动收尾退场（当前仅群聊启用）
    if (isGroupSessionKey(key) && cfg.social?.activeDurationEnabled !== false) {
      st.activeDeadlineAt = now + randInt(
        Number(cfg.social?.activeDurationMinMs ?? 15 * 60 * 1000),
        Number(cfg.social?.activeDurationMaxMs ?? 30 * 60 * 1000)
      );
    } else {
      st.activeDeadlineAt = 0;
    }
    st.activeExitAt = 0;
  }

  function cancelSocialTimers(key) {
    const timers = social.pendingTimers.get(key);
    if (!timers) return;
    for (const t of timers) clearTimeout(t);
    social.pendingTimers.delete(key);
  }

  function cancelAllSocialTimers() {
    for (const timers of social.pendingTimers.values()) {
      for (const t of timers) clearTimeout(t);
    }
    social.pendingTimers.clear();
  }

  // 离开仿真模式时清理全部社交运行时状态，避免旧定时器/状态残留。
  function cleanupSocialForModeChange() {
    cancelAllSocialTimers();
    social.states.clear();
    social.recentMessages.clear();
    messageMediaStore.clear();
    social.pendingSummaries.clear();
    social.silentContext.clear();
    social.silentTurns.clear();
    social.exitingSessions.clear();
    // 拒绝仍在排队中的 prompt，避免调用方 await 永远挂起
    for (const [, entry] of promptQueues) {
      for (const item of entry.queue) item.reject(new Error('模式切换，已取消排队中的投递'));
    }
    promptQueues.clear();
  }

  function leaveActive(key) {
    cancelSocialTimers(key);
    social.states.delete(key);
    social.silentContext.delete(key);
  }

  // 活跃阶段：只贴"没给过 AI 的新消息"（上下文在会话历史里，不重复贴，不贴人格）
  // allowSilent=false 表示这条必须回（被 @/点名/私聊等），不提供 [SILENT] 出口。
  function buildBatchPrompt(key, newMsgs, allowSilent = true) {
    const lines = newMsgs.map((m) => `${m.isOwner ? '【管理员】' : ''}${sanitizeUntrustedText(m.sender)}：${sanitizeUntrustedText(m.text)}${mediaHintFor(key, m.messageId, m.media)}`).join('\n');
    const directionHint = lines.includes('[引用') ? `${DIRECTION_HINT}\n` : '';
    if (!allowSilent) {
      return `【新消息】\n${lines}\n\n${directionHint}请回复消息。\n${SPACE_SPLIT_HINT}`;
    }
    return `【新消息】\n${lines}\n\n${directionHint}请根据情况决定是否回复。如果不需要回应、想潜水/不接话，请只输出 ${SILENT_MARKER}；否则正常回复。\n${SPACE_SPLIT_HINT}`;
  }

  // 冷场试探：让 AI 基于会话自然说一句（只给状态背景，不注入"试探"意图）
  function buildProbePrompt(key) {
    return `【群聊上下文】\n${buildContextBlock(key)}\n\n群里安静了一会儿，你可以说点什么。如果不想说，请只输出 ${SILENT_MARKER}。\n${SPACE_SPLIT_HINT}`;
  }

  // 活跃超时退场：让 AI 自然地说一句收尾/潜水话，说完后安静下来。
  // 只给“该收尾了”的暗示，不暴露桥接的计时机制。
  function buildActiveExitPrompt(key, roleHint) {
    let p = '';
    if (roleHint) p += roleHint + '\n\n';
    p += `【群聊上下文】\n${buildContextBlock(key)}\n\n你已经参与群聊有一阵子了，现在该自然地收尾/潜水了。请说一句简短的退场话（例如“我先潜水了”“你们聊，我摸鱼去了”），说完后就安静下来，不再继续接话。`;
    return p;
  }

  // 活跃超时判定：到达进入活跃时随机出的最长时间后，安排一次“收尾退场”投递，
  // 并把状态切到 exiting（退场中），等待 AI 的退场发言完成后再回到观望。
  function triggerActiveDurationExit(key, st, now) {
    if (!st || st.phase !== 'active') return false;
    if (!isGroupSessionKey(key)) return false; // 仅群聊启用，私聊不自动退场
    if (cfg.social?.activeDurationEnabled === false) return false;
    const deadline = st.activeDeadlineAt || 0;
    if (!deadline || now < deadline) return false;
    if (st.phase === 'exiting') return true;
    st.phase = 'exiting';
    st.activeExitAt = now;
    // 先取消尚未触发的旧回复/补刀定时器，避免退场期间再冒出旧发言
    cancelSocialTimers(key);
    const roleHint = currentRoleHint(key);
    const promptText = buildActiveExitPrompt(key, roleHint);
    scheduleSocialReply(
      key, promptText,
      Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
      Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
      '活跃超时退场',
      true
    );
    log(`社交模式：${key} 活跃超过时长上限，提示 AI 收尾退场`);
    return true;
  }

  // 二期：观望阶段主动开话题（第三种触发）
  function buildProactivePrompt(key, roleHint) {
    let p = '';
    if (roleHint) p += roleHint + '\n\n';
    p += `【群聊上下文】\n${buildContextBlock(key)}\n\n群内已经长时间没人说话了，你打算开启一个新话题。优先结合你的人格/角色设定的兴趣，其次结合群里大家的兴趣，挑一个合适的话题。可以联网搜索一些新鲜话题来聊。如果你觉得现在不适合开口，可以只输出 ${SILENT_MARKER}。\n${SPACE_SPLIT_HINT}`;
    return p;
  }

  // 实际的 DSH prompt 投递（不再直接对外暴露，统一走 promptQueues 串行队列）。
  async function deliverPromptNow(key, promptText, opts = {}) {
    if (!isSessionAllowedInCurrentMode(key)) throw new Error(`当前模式不允许会话 ${key}`);
    // Recheck queued wakes at dispatch time: no model call while paused/disabled
    // and no reserved2 prompt leaking into an ordinary chat after a mode switch.
    const wakeBlocked = () => opts.wakeReason && (currentMode !== 'reserved2' || socialV2.paused || cfg.socialV2?.enabled === false
      || ((opts.wakeReason === 'proactiveCheck' || opts.wakeReason === 'ownerEventAlarm' || opts.wakeReason === 'ownerMorningAlarm')
        && !proactiveTargetEnabled(key)
        && !(isOwnerQqSessionKey(key) && socialV2.conversations.get(key)?.ownerProactive?.forceTestWake)));
    const skipWake = () => {
      pendingWakeKeys.delete(key);
      disarmPendingWakeLease(key);
      return { ok: true, skipped: true };
    };
    if (typeof opts.beforeDispatch === 'function' && opts.beforeDispatch() === false) {
      return opts.wakeReason ? skipWake() : { ok: true, skipped: true };
    }
    if (wakeBlocked()) return skipWake();
    if (!dshReady) {
      if (opts.noOfflineQueue) {
        return { ok: false, transient: true, reason: 'engine_not_ready' };
      }
      const items = queued.get(key) ?? [];
      if (items.length >= QUEUE_MAX) {
        items.shift();
        log(`队列满（${QUEUE_MAX}），丢弃最旧消息 (${key})`);
      }
      items.push({ promptText, farewell: !!opts.farewell, silent: !!opts.silent, media: opts.media ?? [], wakeReason: opts.wakeReason, promptPreview: opts.promptPreview || '' });
      queued.set(key, items);
      return { ok: true, queued: true };
    }
    let sessionId;
    try {
      sessionId = await ensureSession(key);
    } catch (error) {
      if (String(error?.message ?? error).includes('会话创建期间已重置')) {
        if (opts.noOfflineQueue) {
          return { ok: false, transient: true, reason: 'session_reset' };
        }
        enqueueForRetry(key, promptText, opts);
        return { ok: true, retried: true };
      }
      throw error;
    }
    let wakeState;
    let wakeToken;
    let wakeSnapshot;
    let rotatedReason = pendingCarryoverReasons.get(key) || '';
    if (rotatedReason) pendingCarryoverReasons.delete(key);
    if (isAgyBackend && typeof api.checkAndRotateIfNeeded === 'function') {
      const autoRot = api.checkAndRotateIfNeeded(sessionId);
      if (autoRot.rotated) {
        rotatedReason = autoRot.reason;
        const stPre = getSocialV2State(key);
        const effCg = resolveEffectiveContextGuard(cfg.agy?.contextGuard, key);
        if (effCg.isPrivateOverride) {
          stPre.carryoverSummary = await compressPrivateSessionSummaryV2(key, stPre, effCg);
        } else {
          stPre.carryoverSummary = '';
        }
        log(`[context-guard] 🧹 会话 ${key} 触发定量换新 (${autoRot.reason})，已归档旧上下文并无缝接力（第 ${autoRot.rotationCount} 次瘦身${stPre.carryoverSummary ? '，已压缩前情摘要' : ''}）`);
        appendActivity(`${key} 上下文定量换新瘦身（${autoRot.reason}${stPre.carryoverSummary ? ' · 已生成压缩摘要' : ''}）`);
      }
    }
    // 跨进程重启幂等保障：只要底层 conversationId 当前为空（新建或瘦身后重启尚未首轮唤醒），
    // 无条件视作全新底层上下文，确保 100% 注入全量角色卡与近期前情对话滑窗！
    if (!rotatedReason && isAgyBackend && typeof api.getSessionContextStats === 'function') {
      const statsNow = api.getSessionContextStats(sessionId);
      if (statsNow && !statsNow.conversationId) {
        rotatedReason = statsNow.rotationCount > 0 ? (statsNow.lastRotationReason || 'persisted_compact') : 'fresh_underlying_conversation';
      }
    }
    let auditSections = null;
    let livePromptPreview = typeof opts.promptPreview === 'string' ? opts.promptPreview.trim() : '';
    if (opts.wakeReason) {
      if (typeof opts.beforeDispatch === 'function' && opts.beforeDispatch() === false) {
      return opts.wakeReason ? skipWake() : { ok: true, skipped: true };
    }
    if (wakeBlocked()) return skipWake();
      // Build only after session creation: retries may rotate the token, and an
      // offline queue may have received more messages since this wake was queued.
      wakeState = getSocialV2State(key);
      wakeToken = wakeState.agentToken;
      auditSections = {};
      let precomputedFacts = null;
      if (cfg.semanticAux?.enabled && cfg.semanticAux?.embeddingEnabled && cfg.socialV2?.memoryV2?.enabled !== false) {
        try {
          const contextQuery = extractContextQueryV2(wakeState);
          const isPriv = isPrivateSessionKey(key);
          const privParsed = isPriv ? parsePlatformKey(key) : null;
          const lastIn = [...(Array.isArray(wakeState.recentMessages) ? wakeState.recentMessages : [])].reverse().find((m) => m && !m.isSelf);
          const cleanSpeaker = lastIn ? String(lastIn.userId ?? lastIn.senderId ?? '').replace(/\D/g, '') : '';
          precomputedFacts = await sqliteMemory.recallAsync({
            scope: key,
            query: contextQuery,
            limit: 4,
            includeDm: isPriv,
            ownerUid: cleanSpeaker || (privParsed ? privParsed.id : ''),
            embedFn: (txt) => semanticAux.embedText(txt),
          });
        } catch {}
      }
      promptText = buildWakePromptV2(key, opts.wakeReason, { rotatedReason, auditSections, precomputedFacts });
      wakeSnapshot = buildWakeSnapshotV2(key);
      if (wakeSnapshot) {
        const preCachedImages = await preCacheWakeSnapshotImages(key, wakeSnapshot).catch(() => []);
        if (preCachedImages.length) {
          wakeSnapshot.preCachedImages = preCachedImages;
        }
        const imgHint = preCachedImages.length
          ? ' 若快照含 preCachedImages，可直接 read_file(Path=filePath) 看图后一步回复，无需再调 qq_get_message_images。'
          : '';
        const snapBlock = `\n\n【本次消息快照】\n${JSON.stringify(wakeSnapshot)}\n以上消息已提供，无需重复查询；partial=true 时用 qq_get_unread_messages(afterSeq=readThroughSeq) 继续读取。先处理当前消息；回复前如需确认后续补充，用 qq_wait_for_messages(purpose="reply") 补足短静默，已安静够久会立即返回，不要先长等。${imgHint}收尾只确认你已处理的 readThroughSeq（本地 seq，非 QQ messageId），传给 qq_mark_read 或 qq_set_wake_config 的 throughSeq；新到消息留待处理。`;
        auditSections.snapshot = snapBlock;
        promptText += snapBlock;
      }
      if (!livePromptPreview) {
        const tag = typeof mapWakeReasonToPreviewTag === 'function' ? mapWakeReasonToPreviewTag(opts.wakeReason) : 'message';
        const trigSeq = typeof wakeReasonSeq === 'function' ? wakeReasonSeq(opts.wakeReason) : 0;
        const unreadIn = (Array.isArray(wakeState?.unread) ? wakeState.unread : []).filter((m) => m && !m.isSelf);
        const recentIn = (Array.isArray(wakeState?.recentMessages) ? wakeState.recentMessages : []).filter((m) => m && !m.isSelf);
        let pickedMsgs = [];
        if (unreadIn.length > 0) {
          if (trigSeq > 0) {
            const hitIdx = unreadIn.findIndex((m) => Number(m.seq) === trigSeq);
            if (hitIdx >= 0) {
              const start = Math.max(0, Math.min(hitIdx, unreadIn.length - 3));
              pickedMsgs = unreadIn.slice(start, Math.max(hitIdx + 1, start + 3)).slice(-3);
            }
          }
          if (pickedMsgs.length === 0) pickedMsgs = unreadIn.slice(-3);
        } else if (recentIn.length > 0 && !['proactive', 'timeout', 'replyCheck', 'alarm', 'ncm'].includes(tag)) {
          pickedMsgs = recentIn.slice(-1);
        }
        const cleanTxt = (s) => (typeof sanitizeUntrustedText === 'function' ? sanitizeUntrustedText(s) : s);
        const fmtLine = (m) => {
          const sender = cleanTxt(String(m?.sender || '').trim());
          const body = cleanTxt(String(m?.text || m?.plain || '').replace(/\s+/g, ' ').trim());
          if (!body) return '';
          const clipped = typeof truncateText === 'function' ? truncateText(body, 110) : (body.length > 110 ? `${body.slice(0, 110)}…` : body);
          if (!sender || sender === '系统' || sender === '私聊' || /^\[(?:拍一拍|新人入群)\]/.test(clipped)) return clipped;
          return `${sender}：${clipped}`;
        };
        const msgLines = pickedMsgs.map(fmtLine).filter(Boolean);
        if (msgLines.length > 0) {
          const extraCnt = unreadIn.length > pickedMsgs.length ? `（另有 ${unreadIn.length - pickedMsgs.length} 条未读）` : '';
          livePromptPreview = `[${tag}] ${msgLines.join('\n')}${extraCnt}`;
        } else if (typeof summarizePromptForLivePreview === 'function') {
          livePromptPreview = summarizePromptForLivePreview(promptText);
        }
      }
    } else if (!opts.silent) {
      if (!livePromptPreview && typeof summarizePromptForLivePreview === 'function') {
        livePromptPreview = summarizePromptForLivePreview(promptText);
      }
      const isOwnerNow = isOwnerQqSessionKey(key);
      const recentPlainQuery = (social.recentMessages.get(key) || [])
        .slice(-5)
        .map((m) => m?.plain || m?.text || '')
        .join(' ');
      const sharedMemBlock = sharedMemory.buildPromptInjection({
        isOwnerSession: isOwnerNow,
        isGroupSession: isGroupSessionKey(key),
        contextQuery: `${promptText.slice(0, 300)} ${recentPlainQuery}`.trim(),
      });
      const closedAgentTokLine = (currentMode === 'closed-agent' && isOwnerNow)
        ? `【会话身份与令牌】key="${key}"，token="${getSocialV2State(key).agentToken}"（如需调用 qq_shared_memory_add / qq_shared_memory_list 跨端记录约定，请传入此 key 与 token）\n\n`
        : '';
      if (rotatedReason) {
        const roleHint = currentRoleHint(key);
        const ctxBlock = buildContextBlock(key);
        promptText = [
          roleHint || '',
          sharedMemBlock ? sharedMemBlock.trim() : '',
          closedAgentTokLine ? closedAgentTokLine.trim() : '',
          ctxBlock ? `【前情对话接力】\n${ctxBlock}` : '',
          promptText,
        ].filter(Boolean).join('\n\n');
      } else if (sharedMemBlock || closedAgentTokLine) {
        promptText = `${sharedMemBlock}${closedAgentTokLine}${promptText}`;
      }
    } else if (!livePromptPreview && typeof summarizePromptForLivePreview === 'function') {
      livePromptPreview = summarizePromptForLivePreview(promptText);
    }
    const finalPromptWithSlang = withSlangContext(promptText, key);
    if (auditSections) {
      const prefixLen = Math.max(0, finalPromptWithSlang.length - promptText.length);
      auditSections.slang = finalPromptWithSlang.slice(0, prefixLen);
      promptAudit.record({ key, reason: opts.wakeReason || '', sections: auditSections });
    }
    let content = [{ type: 'text', text: finalPromptWithSlang }];
    if (Array.isArray(opts.media) && opts.media.length > 0) {
      const imageParts = await resolveMediaList(opts.media, { sessionKey: key });
      content = [{ type: 'text', text: finalPromptWithSlang }, ...imageParts];
    }
    // 媒体解析成功后再标记退场，避免解析异常时残留退场标记。
    if (!isCurrentSession(key, sessionId)) throw new Error('投递前会话已重置或权限已变化');
    if (wakeBlocked()) return skipWake();
    if (typeof opts.beforeDispatch === 'function' && opts.beforeDispatch() === false) {
      return opts.wakeReason ? skipWake() : { ok: true, skipped: true };
    }
    if (opts.farewell) social.exitingSessions.add(sessionId);
    let accepted;
    try {
      accepted = await api.sessions.prompt({
        sessionId,
        mode: 'queue',
        content,
        ...(livePromptPreview ? { promptPreview: livePromptPreview } : {}),
      });
    } catch (error) {
      if (opts.farewell) social.exitingSessions.delete(sessionId);
      throw error;
    }
    if (!accepted.result.ok) {
      if (opts.farewell) social.exitingSessions.delete(sessionId);
      const errText = `${accepted.result.error.code}: ${accepted.result.error.message}`;
      const safeErrText = shouldAuditKey(key) && SENSITIVE_RE.test(errText) ? '（含敏感信息，已隐藏）' : errText;
      await reportTurnFailure(key, 'error', { message: errText }, !opts.silent);
      return { ok: false, error: safeErrText };
    }
    if (wakeSnapshot && isCurrentSession(key, sessionId)
        && socialV2.conversations.get(canonicalV2Key(key)) === wakeState
        && wakeState.agentToken === wakeToken) {
      // Acceptance grants visibility, never acknowledgement. New arrivals and
      // rejected/stale deliveries must not be cleared by an old cursor.
      noteModelMessagesV2(wakeState, [...wakeSnapshot.messages, ...wakeSnapshot.recent]);
    }
    if (accepted.result.value.command?.text && !opts.silent && currentMode !== 'reserved2') {
      if (opts.farewell) social.exitingSessions.delete(sessionId);
      await auditAndSend(key, mdToPlain(accepted.result.value.command.text));
    } else if (accepted.result.value.command?.text && opts.silent && opts.farewell) {
      social.exitingSessions.delete(sessionId);
    }
    // command=true：斜杠命令已直接回结果，调用方不要把它当成普通提问再发 ack。
    return { ok: true, command: Boolean(accepted.result.value.command) };
  }

  // 每个 QQ 会话串行投递 DSH prompt，保证 turn 完成顺序与提交顺序一致，
  // 从而让 [SILENT]、摘要静默、退场标记都能准确匹配到自己的 turn。
  function deliverPrompt(key, promptText, opts = {}) {
    return new Promise((resolve, reject) => {
      let entry = promptQueues.get(key);
      if (!entry) {
        entry = { queue: [], running: false };
        promptQueues.set(key, entry);
      }
      entry.queue.push({ promptText, opts, resolve, reject });
      processPromptQueue(key);
    });
  }

  async function processPromptQueue(key) {
    const entry = promptQueues.get(key);
    if (!entry || entry.running) return;
    const item = entry.queue.shift();
    if (!item) {
      if (entry.queue.length === 0) promptQueues.delete(key);
      return;
    }
    entry.running = true;
    try {
      const result = await deliverPromptNow(key, item.promptText, item.opts);
      item.resolve(result);
    } catch (error) {
      item.reject(error);
    } finally {
      entry.running = false;
      if (promptQueues.get(key) === entry) {
        if (entry.queue.length) processPromptQueue(key);
        else promptQueues.delete(key);
      }
    }
  }

  function scheduleSocialReply(key, promptText, minDelay, maxDelay, label, farewell = false, media = null) {
    const delay = boundedTimerDelay(randInt(
      boundedTimerDelay(minDelay, 2000), boundedTimerDelay(maxDelay, 8000)
    ), 2000);
    log(`社交模式：${label} ${key}，延迟 ${Math.round(delay / 1000)}s 后投递`);
    const timer = setTimeout(() => {
      const timers = social.pendingTimers.get(key);
      if (timers) {
        timers.delete(timer);
        if (timers.size === 0) social.pendingTimers.delete(key);
      }
      deliverPrompt(key, promptText, { farewell, media: media ?? [] }).catch((error) => log(`社交投递异常 ${key}: ${error?.message ?? error}`));
    }, delay);
    const timers = social.pendingTimers.get(key) ?? new Set();
    timers.add(timer);
    social.pendingTimers.set(key, timers);
  }

  // 全局扫描：驱动观望期主动开话题、活跃期检测、冷场处理、试探回退
  function socialLoopTick() {
    if (!isSocialEnabled()) return;
    const now = Date.now();
    // 所有"发过消息或已有状态"的群都参与状态机（观望中的群也做主动判定）
    const keys = new Set([...social.states.keys(), ...social.recentMessages.keys()]);
    for (const key of keys) {
      const st = socialState(key);
      if (st.phase === 'idle') {
        // ── 观望阶段：第三种触发（主动开话题，仅群聊生效） ─────────────────
        if (cfg.social?.proactiveEnabled !== false && isGroupSessionKey(key)) {
          const arr = social.recentMessages.get(key) ?? [];
          const lastMsgTime = arr.length ? arr[arr.length - 1].time : 0;
          const idleThreshold = Number(cfg.social?.proactiveIdleThresholdMs ?? 1800000);
          if (now - lastMsgTime >= idleThreshold) {
            if (!st.proactiveNextCheckAt) {
              st.proactiveNextCheckAt = now + randInt(Number(cfg.social?.proactiveCheckMinMs ?? 2700000), Number(cfg.social?.proactiveCheckMaxMs ?? 5400000));
            }
            if (now >= st.proactiveNextCheckAt) {
              st.proactiveNextCheckAt = now + randInt(Number(cfg.social?.proactiveCheckMinMs ?? 2700000), Number(cfg.social?.proactiveCheckMaxMs ?? 5400000));
              if (Math.random() < Number(cfg.social?.proactiveProbability ?? 0.2)) {
                enterActive(key);
                const roleHint = currentRoleHint(key);
                const promptText = buildProactivePrompt(key, roleHint);
                scheduleSocialReply(
                  key, promptText,
                  Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
                  Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
                  '主动开话题'
                );
                log(`社交模式：${key} 观望期主动开话题，进入活跃`);
              }
            }
          }
        }
      } else if (st.phase === 'active') {
        // 活跃超时：即使群里一直有人说话，到达随机上限后也主动收尾退场
        if (triggerActiveDurationExit(key, st, now)) continue;
        if (now >= st.nextCheckAt) {
          const newMsgs = (social.recentMessages.get(key) ?? []).filter((m) => m.time > st.lastCheckAt);
          st.lastCheckAt = now;
          st.nextCheckAt = now + randInt(Number(cfg.social?.activeCheckMinMs ?? 20000), Number(cfg.social?.activeCheckMaxMs ?? 40000));
          if (newMsgs.length) {
            st.lastActiveMessageAt = now;
            const mustReply = isPrivateSessionKey(key) || newMsgs.some((m) => m.quoteTargetIsSelf || isMustReplyText(m.plain ?? m.text));

            // 选择性沉默：只对非必须回的普通闲聊生效；直接提问/点名永远走正常回复
            if (!mustReply) {
              // 基准沉默概率；刚发过言后有人快速接话时不沉默，避免“活跃到一半突然不接”
              let skipProb = Math.min(1, Math.max(0, Number(cfg.social?.skipProbability ?? 0.3)));
              const sinceAiReply = now - (st.lastAiReplyAt || 0);
              if (sinceAiReply < 60000) skipProb = 0;
              const pressure = Math.min(0.5, newMsgs.length * 0.1);
              skipProb = Math.max(0, skipProb - pressure);
              if (Math.random() < skipProb) {
                log(`社交模式：活跃期 ${key} 跳过 ${newMsgs.length} 条普通消息（选择性沉默，skip=${skipProb.toFixed(2)}）`);
                // 真人"看到了但没回"：保留到 silentContext，下次投递时一起带给模型
                const silent = social.silentContext.get(key) ?? [];
                silent.push(...newMsgs);
                social.silentContext.set(key, silent.slice(-30));
                for (const m of newMsgs) appendSummary(key, m.sender, m.text, m.plain ?? m.text, m.isOwner, m.media ?? [], m.messageId ?? '');
                continue;
              }
            }

            // 投递时把之前沉默但"已看到未回应"的消息一并带给模型（真人视角：我看到过，只是当时没接）
            const seenMsgs = social.silentContext.get(key) ?? [];
            const promptMsgs = [...seenMsgs, ...newMsgs];
            social.silentContext.delete(key);
            const promptText = buildBatchPrompt(key, promptMsgs, !mustReply);
            const batchMedia = promptMsgs.flatMap((m) => Array.isArray(m.media) ? m.media : []);
            scheduleSocialReply(
              key, promptText,
              Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
              Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
              '活跃期回应',
              false,
              batchMedia
            );
            log(`社交模式：活跃期 ${key} 检测到 ${newMsgs.length} 条新消息${seenMsgs.length ? `（含 ${seenMsgs.length} 条之前沉默的）` : ''}`);
          } else if (now - st.lastActiveMessageAt >= Number(cfg.social?.idleWindowMs ?? 180000)) {
            // 冷场：大概率回观望；小概率让 AI 说一句（试探群友是否还在）
            if (Math.random() < Number(cfg.social?.idleRetryProbability ?? 0.25)) {
              st.phase = 'probing';
              st.probeDeadline = now + Number(cfg.social?.idleRetryWaitMs ?? 120000);
              const promptText = buildProbePrompt(key);
              scheduleSocialReply(
                key, promptText,
                Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
                Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
                '冷场试探'
              );
              log(`社交模式：${key} 冷场，AI 试探性说一句`);
            } else {
              leaveActive(key);
              log(`社交模式：${key} 冷场，回到观望`);
            }
          }
        }
      } else if (st.phase === 'exiting') {
        // 退场中：等待 AI 的收尾发言完成后进入观望。
        // 这里不做任何参与/冷场判定，新消息由 handleIncoming 转入摘要。
        // 极端兜底：超过 60 分钟仍未完成（如 DSH 长时间离线），强制回观望，避免状态卡死。
        if (now - st.activeExitAt > 60 * 60 * 1000) {
          log(`社交模式：${key} 退场等待超时（60 分钟），强制回到观望`);
          st.phase = 'idle';
          st.activeDeadlineAt = 0;
          st.activeExitAt = 0;
          const sid = state.sessions[key];
          if (sid) social.exitingSessions.delete(sid);
        }
      } else if (st.phase === 'probing' && now > st.probeDeadline) {
        // 试探后仍无人说话 → 100% 回观望
        leaveActive(key);
        log(`社交模式：${key} 试探无回应，回到观望`);
      }
    }
  }

  function startSocialLoop() {
    if (social.loopTimer) clearInterval(social.loopTimer);
    social.loopTimer = setInterval(socialLoopTick, 5000);
    social.loopTimer.unref?.();
  }

  async function flushSummaries(key = null) {
    const targets = key ? (social.pendingSummaries.has(key) ? [[key, social.pendingSummaries.get(key)]] : []) : [...social.pendingSummaries.entries()];
    for (const [k, entry] of targets) {
      if (!entry.items.length) continue;
      const lines = entry.items.map((m) => `${m.isOwner ? '【管理员】' : ''}${sanitizeUntrustedText(m.sender)}：${sanitizeUntrustedText(m.text)}${mediaHintFor(k, m.messageId, m.media)}`).join('\n');
      const summaryMedia = entry.items.flatMap((m) => Array.isArray(m.media) ? m.media : []);
      let sessionId;
      try {
        sessionId = await ensureSession(k);
      } catch (error) {
        log(`摘要投喂创建会话失败 (${k}): ${error?.message ?? error}`);
        continue;
      }
      const roleHint = currentRoleHint(k);
      const summaryText = `${roleHint ? roleHint + '\n\n' : ''}【群聊摘要】过去一段时间群里发生了这些（你未逐条参与）：\n${lines}\n\n【最近对话】\n${buildContextBlock(k)}\n\n你不需要回复，只需记住这些内容，后续聊天会更自然。`;
      const silentId = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
      social.silentTurns.set(sessionId, [...(social.silentTurns.get(sessionId) ?? []), { id: silentId, ts: Date.now() }]);
      const popSilent = () => {
        const arr = social.silentTurns.get(sessionId) ?? [];
        const next = arr.filter((x) => x.id !== silentId);
        if (next.length > 0) social.silentTurns.set(sessionId, next);
        else social.silentTurns.delete(sessionId);
      };
      try {
        const result = await deliverPrompt(k, summaryText, { silent: true, media: summaryMedia });
        if (result.ok) {
          log(`已投喂群聊摘要 (${k}) ${entry.items.length} 条`);
          entry.items = [];
        } else {
          popSilent();
          log(`摘要投喂被拒 (${k}): ${result.error || '未知错误'}`);
        }
      } catch (error) {
        popSilent();
        log(`摘要投喂失败 (${k}): ${error?.message ?? error}`);
      }
    }
    for (const k of [...social.pendingSummaries.keys()]) {
      if (social.pendingSummaries.get(k)?.items?.length === 0) social.pendingSummaries.delete(k);
    }
  }

  // 旧写法是 `isSocialEnabled() || cfg.social?.enabled !== false` —— 恒等于右边那一项
  // （isSocialEnabled() 本身就蕴含 cfg.social?.enabled !== false，左侧永远不可能单独为真），
  // 留着只会让人误以为"reserved 模式下才启动循环"。这里启动的只是一个 5 秒心跳，
  // 每跳自己会用 isSocialEnabled() 判断当前模式（见 socialLoopTick 第一行）；
  // 真正决定启不启动的只有配置里的显式关闭开关。
  if (cfg.social?.enabled !== false) {
    startSocialLoop();
  }

  // 当前角色扮演提示：读 state/current-role.json + roles/<角色>.md，
  // 由桥接注入到 QQ 群消息（群友无法通过对话修改，只能由管理端写该文件）。
  // 缓存 key 为两个文件的 mtime，mtime 未变时直接返回，避免每次同步读文件。
  let roleHintCache = { key: '', raw: '' };
  // 原始人格卡（按 mtime 缓存，不截断）。
  function roleRawContent(roleNameOverride = undefined) {
    try {
      const targetRole = roleNameOverride !== undefined ? roleNameOverride : readRoleState().role;
      if (!targetRole) return '';
      // 读取点也必须校验人格名：写入点（控制台 /role 命令）都过 sanitizeRoleName，
      // 但 state/current-role.json 是**用户可直接编辑**的文件。没有这道校验时，
      // {"role":"../../../../Users/Public/x"} 会让 roles/ 之外的文件被读进来并注入每一条提示词。
      const safeName = sanitizeRoleName(targetRole);
      if (!safeName || safeName.includes('..')) return '';
      const roleFile = path.join(ROLES_DIR, safeName + '.md');
      const resolved = path.resolve(roleFile);
      if (!resolved.startsWith(path.resolve(ROLES_DIR) + path.sep)) return '';
      if (!fs.existsSync(resolved)) return '';
      const stateStat = fs.statSync(ROLE_STATE_FILE);
      const roleStat = fs.statSync(roleFile);
      // 缓存 key 必须带上**文件名与文件大小**，不能只看 mtime：
      // ① 有些文件系统 mtime 只有秒级粒度（或时钟回拨），同一 tick 内把角色卡重写成新人格，
      //    两个 mtime 完全相同 → 缓存命中 → 注入的还是旧人格，而且是每条提示词都错；
      //    带上名字后，切换角色（例如 a.md → b.md）永远不会误命中。
      // ② 同名的原地重写若长度变了（大多数编辑都会变），size 变化也能击穿缓存。
      // 代价只是多几次 stat，比"热注入路径上一直发旧人格"划算得多。
      const cacheKey = `${safeName}:${stateStat.mtimeMs}:${stateStat.size}:${roleStat.mtimeMs}:${roleStat.size}`;
      if (roleHintCache.key === cacheKey) return roleHintCache.raw;
      const raw = fs.readFileSync(roleFile, 'utf8');
      roleHintCache = { key: cacheKey, raw };
      return raw;
    } catch {
      return '';
    }
  }
  // 按仿真模式取用：先用标题里的 〔一代〕/〔二代〕 标记筛掉另一模式的专属小节，
  // **再**按上限截断——这样另一模式的内容不会白白占掉本次的注入预算。
  function roleHintForMode(mode, roleNameOverride = undefined) {
    const selected = selectRoleText(roleRawContent(roleNameOverride), mode);
    if (!selected) return '';
    return selected.length > roleInjectMaxChars ? truncateText(selected, roleInjectMaxChars) : selected;
  }
  function currentRoleHint(key = null) {
    const targetRole = key ? resolveSessionRole(key) : readRoleState().role;
    return roleHintForMode('v1', targetRole);
  }

  // 二代仿真模式专用角色提示：去掉一代的 [SILENT] / 空格分句等状态机指令，避免与工具协议冲突。
  // 为了不削减原角色卡内容，示例节不整体删除，而是把“用空格分条”的示范改写成“用逗号表示停顿”，
  // 让二代 AI 既保留原有人格示例，又不会照抄单条消息里的中文空格。
  function isCjkLikeChar(ch) {
    if (!ch) return false;
    const code = ch.codePointAt(0);
    return (
      (code >= 0x4E00 && code <= 0x9FFF) ||
      (code >= 0x3400 && code <= 0x4DBF) ||
      (code >= 0xF900 && code <= 0xFAFF) ||
      (code >= 0x3000 && code <= 0x303F)
    );
  }

  // 仅用于二代角色卡“回复示例”节：把示例里用于分条的中文空格改写成中文逗号。
  // 空格两侧只要有一侧是中文/中文标点，且另一侧不是 / \ ( ) [ ] { } " ' < > | 等符号，就转成逗号。
  // 这样能保留示例内容，同时避免把英文/URL/斜杠周围的空间改坏。
  function convertExampleSpacesToComma(line) {
    const chars = Array.from(String(line ?? ''));
    const NO_REPLACE = new Set(['/', '\\', '(', ')', '[', ']', '{', '}', '"', "'", '<', '>', '|', '&', '=', ':', ';', ',', '.', '。', '，', '、']);
    let out = '';
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (ch === ' ' || ch === '\t') {
        const prev = chars[i - 1];
        const next = chars[i + 1];
        const prevCjk = !!prev && isCjkLikeChar(prev);
        const nextCjk = !!next && isCjkLikeChar(next);
        const prevBlocked = !!prev && NO_REPLACE.has(prev);
        const nextBlocked = !!next && NO_REPLACE.has(next);
        if ((prevCjk || nextCjk) && !prevBlocked && !nextBlocked) {
          out += '，';
          continue;
        }
      }
      out += ch;
    }
    return out;
  }

  // 检测二代发送内容里“中文之间用空格”的不自然写法，用于给 AI 返回软提醒。
  // 只检测空格两侧都是中文/中文标点的情况，避免误伤英文单词间隔（如 DeepSeek V3）。
  function findCjkSpaceWarning(messages) {
    const bad = [];
    for (let i = 0; i < (messages || []).length; i++) {
      const chars = Array.from(String(messages[i] ?? ''));
      for (let j = 0; j < chars.length; j++) {
        const ch = chars[j];
        if (ch !== ' ' && ch !== '\t') continue;
        const prev = chars[j - 1];
        const next = chars[j + 1];
        if (prev && next && isCjkLikeChar(prev) && isCjkLikeChar(next)) {
          bad.push(i + 1);
          break;
        }
      }
    }
    if (!bad.length) return null;
    const list = [...new Set(bad)];
    const label = list.length === 1 ? `第 ${list[0]} 条` : `第 ${list.join('、')} 条`;
    return `${label}消息内部有中文空格，真人一般不这么打；可删掉空格用标点，或拆成数组多条。`;
  }

  // 检测二代发送内容里“分条断点不自然”的情况：某条消息以逗号/顿号等非终止标点结尾，
  // 或以“的/了/吗/呢/吧/是/在/把/被/让/给”等通常需要接后续成分的词结尾，下一条又紧跟中文内容，
  // 说明 AI 很可能把同一句话拆到了两条消息里。这里只做软提醒，不拦截、不改写。
  function findSplitBoundaryWarning(messages) {
    if (!Array.isArray(messages) || messages.length <= 1) return null;
    const INCOMPLETE_TAIL_RE = /(?:的|了|吗|呢|吧|啊|呀|嘛|是|在|把|被|让|给|从|对|向|和|与|或|而|但|然|就|都|还|又|也|很|太|最|更|不|没|有|这|那|哪|啥|什么|怎么|为什么|因为|所以|但是|然后|我|你|他|她|它)$/;
    // 这些是常见“短句但完整”的结尾，不应因为以“的/了”等结尾就被当成半句话。
    const COMPLETE_SHORT = new Set(['好的', '行了', '算了', '知道了', '可以了', '没事了', '走了', '睡了', '来了', '懂了', '明白了', '抱歉', '没事', '好吧', '行吧', '算了吧', '好', '行', '嗯', '哦']);
    const bad = [];
    for (let i = 0; i < messages.length - 1; i++) {
      const prev = String(messages[i] ?? '').trim();
      const next = String(messages[i + 1] ?? '').trim();
      if (!prev || !next || COMPLETE_SHORT.has(prev)) continue;
      const nextStartsCjk = isCjkLikeChar(Array.from(next)[0]);
      const nonTerminalPunct = /[,，、；;:：]$/.test(prev);
      const incompleteTail = nextStartsCjk && prev.length >= 3 && INCOMPLETE_TAIL_RE.test(prev);
      if (nonTerminalPunct || incompleteTail) {
        bad.push(`${i + 1}、${i + 2}`);
      }
    }
    if (!bad.length) return null;
    return `第 ${bad.join('，')} 条之间像是把同一句话拆开了；如果两条拼起来才完整，请合并成一条，或把断点移到完整句子的边界。`;
  }

  // ── 角色卡注入节奏 ────────────────────────────────────────────────────────
  // 每次唤醒都拼完整角色卡（常见 3~6k 字符 ≈ 2~4k token 输入）成本很高。
  // 策略：① 角色名/卡文件变化 → 立刻全量注入并重置计数；
  //       ② 之后每 injectEveryNWakes 次唤醒注入一次全卡；
  //       ③ 其余唤醒只给一行提醒（模型已在本会话里看过卡，且随时可 qq_get_prompt 复查）。
  // 计数按会话存 state/role-inject.json —— 不能塞进 getSocialV2State()：
  // social-v2.json 的持久化只写白名单字段，自定义字段会被静默丢弃。
  function roleCardSignature(roleNameOverride = undefined) {
    const targetRole = roleNameOverride !== undefined ? roleNameOverride : readRoleState().role;
    if (!targetRole) return '';
    const safeName = sanitizeRoleName(targetRole);
    if (!safeName) return '';
    try {
      const st = fs.statSync(path.join(ROLES_DIR, safeName + '.md'));
      return `${safeName}:${Math.round(st.mtimeMs)}:${st.size}`;
    } catch {
      return `${safeName}:missing`;
    }
  }

  const ROLE_INJECT_FILE = path.join(STATE_DIR, 'role-inject.json');
  let roleInjectMap = null;
  function roleInjectStore() {
    if (roleInjectMap) return roleInjectMap;
    try { roleInjectMap = JSON.parse(fs.readFileSync(ROLE_INJECT_FILE, 'utf8')) || {}; }
    catch { roleInjectMap = {}; }
    return roleInjectMap;
  }
  function saveRoleInjectStore() {
    try {
      atomicWriteJson(ROLE_INJECT_FILE, roleInjectMap ?? {});
    } catch {}
  }

  /**
   * 决定这次唤醒注入「全卡」还是「一行提醒」。
   * @param {string|null} key 会话 key（null = 不计数，直接全量）
   * @param {{ allowStub?: boolean, forceFull?: boolean }} opts
   * @returns {{ text: string, full: boolean }}
   */
  function roleForWake(key, { allowStub = true, forceFull = false } = {}) {
    const activeRole = resolveSessionRole(key);
    if (!activeRole) return { text: '', full: false };
    const every = Math.max(1, Number(cfg.role?.injectEveryNWakes) || 12);
    // 签名里带上当前逻辑会话 ID 与底层归档瘦身计数：/reset、换模式、换 preset、
    // 定量换新或底层会话重建都会重置/变更上下文，必须立刻重新全量注入角色卡。
    const sessionTag = key ? String(state.sessions[key] ?? '') : '';
    const cs = (sessionTag && isAgyBackend && typeof api.getSessionContextStats === 'function')
      ? api.getSessionContextStats(sessionTag)
      : null;
    const rotTag = cs ? `:r${Number(cs.rotationCount) || 0}` : '';
    const curConvId = String(cs?.conversationId || '').trim();
    const sig = `${roleCardSignature(activeRole)}@${sessionTag}${rotTag}`;
    const fullText = () => currentRoleHintV2(key);
    let full = true;
    if (key && allowStub) {
      const store = roleInjectStore();
      const rec = store[key] && typeof store[key] === 'object' ? store[key] : { sig: '', n: 0 };
      const n = Math.max(0, Number(rec.n) || 0);
      const now = Date.now();
      // 同一次唤醒里 buildWakePromptV2 可能被调用两次（投递 + 复核），
      // 8 秒内重复构建沿用上次判定，避免「每 4 轮」被消耗成「每 2 轮」。
      const dedupeMs = Number.isFinite(Number(cfg.role?.injectDedupeWindowMs)) ? Number(cfg.role.injectDedupeWindowMs) : 8000;
      const sameWake = dedupeMs > 0 && rec.lastAt && now - Number(rec.lastAt) < dedupeMs && rec.sig === sig;
      const freshUnderlying = Boolean(cs && !curConvId);
      const convSwitched = Boolean(rec.convId && curConvId && rec.convId !== curConvId);
      if (forceFull || freshUnderlying || convSwitched || rec.sig !== sig) {
        // 换卡、瘦身归档、底层新建或切换会话必须绝对优先于 8 秒去重窗口，防止吞掉全量注入
        rec.sig = sig;
        rec.convId = curConvId;
        rec.n = 1;
        rec.lastFull = true;
        rec.lastAt = now;
        full = true;
      } else if (sameWake) {
        if (curConvId && !rec.convId) rec.convId = curConvId;
        full = rec.lastFull === true;
      } else {
        if (curConvId && !rec.convId) rec.convId = curConvId;
        full = every <= 1 || n % every === 0;
        rec.n = n + 1;
        rec.lastFull = full;
        rec.lastAt = now;
      }
      store[key] = rec;
      saveRoleInjectStore();
    }
    if (!full) {
      return {
        text: `【当前角色】${activeRole}（角色卡已在本会话前面完整给过，继续按它说话；需要回顾请调用 qq_get_prompt(section="role")）`,
        full: false
      };
    }
    return { text: fullText(), full: true };
  }

  function currentRoleHintV2(key = null) {
    // 先按 〔二代〕/〔一代〕 标记筛小节；下面的逐行过滤只是给「没标记的老卡片」兜底。
    const targetRole = key ? resolveSessionRole(key) : readRoleState().role;
    const raw = roleHintForMode('v2', targetRole);
    if (!raw) return '';
    // 一代仿真模式专用指令整行过滤，避免污染二代工具协议。
    // 用 role-card.js 导出的那份（文件顶部已 import）：这里原先又抄了一份同源正则，
    // 两份"哪行算一代指令"的安全相关过滤器一旦漂移，就会出现"selectRoleText 认为是二代内容、
    // 这里却把一代指令漏进二代提示词"这种只在特定角色卡上复现的错。
    const lines = raw.split('\n');
    const kept = [];
    let inExampleSection = false;
    for (const line of lines) {
      if (/^##\s*.*回复示例/.test(line)) {
        inExampleSection = true;
        // 保留标题，但把“空格代表分条”的一代语义改写成二代语义
        kept.push(line.replace(/（空格代表前后分两条消息回答）/, '（示例中已用逗号表示停顿；想分多条请用数组）'));
        continue;
      }
      if (inExampleSection && /^#{1,2}\s/.test(line)) {
        inExampleSection = false;
      }
      if (inExampleSection) {
        kept.push(convertExampleSpacesToComma(line));
      } else if (!GEN1_ROLE_LINE_RE.test(line)) {
        kept.push(line);
      }
    }
    return kept.join('\n');
  }

  // QQ 群成员名片/昵称缓存：@ 段解析用，避免每条消息都调一次 OneBot API。
  const groupMemberNameCache = new Map(); // `groupId:userId` -> { name, ts }
  const GROUP_MEMBER_NAME_TTL_MS = 5 * 60 * 1000;
  function pruneGroupMemberNameCache() {
    const now = Date.now();
    for (const [k, v] of groupMemberNameCache) {
      if (now - v.ts > GROUP_MEMBER_NAME_TTL_MS) groupMemberNameCache.delete(k);
    }
    if (groupMemberNameCache.size > 2000) {
      const keys = [...groupMemberNameCache.keys()].slice(0, groupMemberNameCache.size - 2000);
      for (const k of keys) groupMemberNameCache.delete(k);
    }
  }
  // 群成员集合缓存：用于「拍一拍目标必须是本群成员」的校验。
  // 不校验的话，群友只要让 AI 传一个任意 QQ 号，桥接就会向网关发 group_poke，
  // 等于把机器人账号变成任意 QQ 号的探测/骚扰工具（工具描述里承诺了白名单约束）。
  const groupMemberIdsCache = new Map(); // groupKey -> { ids:Set<string>, ts }
  const GROUP_MEMBER_IDS_TTL_MS = 60 * 1000;
  async function assertGroupMember(groupId, userId, platform = '') {
    const gid = String(groupId);
    const uid = String(userId);
    const parsedG = parsePlatformKey(gid);
    const targetKey = parsedG ? parsedG.key : (platform ? makePlatformKey(platform, 'group', gid) : `group:${gid}`);
    const bareGid = parsedG ? parsedG.id : gid;
    let cached = groupMemberIdsCache.get(targetKey);
    if (!cached || Date.now() - cached.ts > GROUP_MEMBER_IDS_TTL_MS) {
      let list;
      try {
        list = await getBotForKey(targetKey).getGroupMemberList(Number(bareGid));
      } catch (error) {
        // 失败即拒绝（fail-closed）：宁可拍不出去，也不要绕过校验。
        return `无法获取群 ${targetKey} 的成员列表：${error?.message ?? error}`;
      }
      const members = Array.isArray(list) ? list : (list?.data ?? []);
      const ids = new Set(members.map((m) => String(m?.user_id ?? '')).filter(Boolean));
      if (!ids.size) return `群 ${targetKey} 的成员列表为空，无法校验拍一拍目标`;
      cached = { ids, ts: Date.now() };
      groupMemberIdsCache.set(targetKey, cached);
      if (groupMemberIdsCache.size > 50) {
        for (const [k, v] of groupMemberIdsCache) {
          if (Date.now() - v.ts > 10 * 60 * 1000) groupMemberIdsCache.delete(k);
        }
      }
    }
    return cached.ids.has(uid) ? null : `ID ${uid} 不是群 ${bareGid} 的成员，已拒绝拍一拍`;
  }

  async function resolveGroupMemberName(groupId, userId, platform = '') {
    const parsedG = parsePlatformKey(String(groupId));
    const bareGid = parsedG ? parsedG.id : String(groupId);
    const sKey = parsedG ? parsedG.key : (platform ? makePlatformKey(platform, 'group', bareGid) : `group:${bareGid}`);
    const key = `${sKey}:${String(userId)}`;
    const hit = groupMemberNameCache.get(key);
    if (hit && Date.now() - hit.ts < GROUP_MEMBER_NAME_TTL_MS) return hit.name;
    try {
      // 优先精确查询单个成员（快，适合单条 @）
      let name = null;
      try {
        const info = await getBotForKey(sKey).getGroupMemberInfo(Number(bareGid), Number(userId));
        name = sanitizeDisplayName(info?.card || info?.nickname) || null;
      } catch {}
      if (name) {
        groupMemberNameCache.set(key, { name, ts: Date.now() });
        pruneGroupMemberNameCache();
        return name;
      }
      // 回退：拉一次整群成员列表并建立整组缓存（兼容未实现 get_group_member_info 的网关）
      const list = await getBotForKey(sKey).getGroupMemberList(Number(bareGid));
      const members = Array.isArray(list) ? list : (list?.data ?? []);
      const now = Date.now();
      for (const m of members) {
        const n = sanitizeDisplayName(m?.card || m?.nickname) || null;
        if (n) groupMemberNameCache.set(`${sKey}:${String(m.user_id)}`, { name: n, ts: now });
      }
      pruneGroupMemberNameCache();
      name = groupMemberNameCache.get(key)?.name ?? null;
      return name;
    } catch {
      return null;
    }
  }

  // QQ 引用/回复解析缓存：messageId -> { sender, text, ts }，避免每条引用都调一次 OneBot API。
  const replyInfoCache = new Map(); // `kind:convId:messageId` -> { info, ts }
  const REPLY_INFO_TTL_MS = 10 * 60 * 1000;
  const REPLY_NEGATIVE_TTL_MS = 5 * 1000; // 失败/归属缺失只短缓存，避免一次瞬时抖动导致长时间解析失败
  function pruneReplyInfoCache() {
    if (replyInfoCache.size <= 1000) return;
    const now = Date.now();
    for (const [k, v] of replyInfoCache) {
      if (now - v.ts > REPLY_INFO_TTL_MS) replyInfoCache.delete(k);
    }
    if (replyInfoCache.size > 1000) {
      const oldestKey = replyInfoCache.keys().next().value;
      if (oldestKey !== undefined) replyInfoCache.delete(oldestKey);
    }
  }
  async function resolveReplyInfo(kind, convId, messageId, selfId = null, platform = '') {
    pruneReplyInfoCache();
    const sKey = platform ? makePlatformKey(platform, kind, convId) : `${kind}:${String(convId)}`;
    const cacheKey = `${sKey}:${String(messageId)}`;
    const hit = replyInfoCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < (hit.info ? REPLY_INFO_TTL_MS : REPLY_NEGATIVE_TTL_MS)) return hit.info;
    try {
      const numericId = Number(messageId);
      if (!Number.isSafeInteger(numericId)) {
        log(`引用消息 id 超出安全整数范围，拒绝解析: ${messageId}`);
        replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
        return null;
      }
      const raw = await getBotForKey(sKey).getMessage(numericId);
      if (!raw) {
        replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
        return null;
      }
      // 消息归属校验：防止跨会话读取其他群/私聊消息。
      // 若网关返回的 raw 对象连归属字段都缺失，则视为无法确认归属，拒绝返回内容。
      if (kind === 'group') {
        const rawGroup = raw.group_id ?? raw.groupId;
        if (rawGroup == null) {
          replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
          return null;
        }
        if (String(rawGroup) !== String(convId)) {
          replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
          return null;
        }
      } else {
        const rawUser = raw.user_id ?? raw.userId ?? raw.sender?.user_id;
        const rawGroup = raw.group_id ?? raw.groupId;
        // 私聊消息必须同时满足：没有群归属，且发送者匹配。防止用群消息 id 跨会话读取。
        if (rawGroup != null) {
          replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
          return null;
        }
        if (rawUser == null) {
          replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
          return null;
        }
        if (String(rawUser) !== String(convId) && !(selfId != null && String(rawUser) === String(selfId))) {
          replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
          return null;
        }
      }
      const sender = sanitizeDisplayName(raw.sender?.card || raw.sender?.nickname) || String(raw.sender?.user_id ?? raw.user_id ?? '未知');
      const text = await segmentsToText(raw.message ?? [], {
        resolveAtName: kind === 'group' ? (qq) => resolveGroupMemberName(convId, qq, platform) : null,
        includeReply: false
      });
      const senderUserId = raw.sender?.user_id ?? raw.user_id ?? null;
      const replyForwardIds = extractForwardIds(raw.message ?? []).map(sanitizeForwardId).filter(Boolean);
      const replyMedia = extractMediaFromSegments(raw.message ?? []);
      if (replyForwardIds.length) {
        rememberSeenForwardIds(sKey, replyForwardIds);
      }
      const info = {
        sender: String(sender ?? ''),
        text: String(text ?? '').slice(0, 200),
        userId: senderUserId != null ? String(senderUserId) : null,
        forwardIds: replyForwardIds,
        media: replyMedia
      };
      replyInfoCache.set(cacheKey, { info, ts: Date.now() });
      return info;
    } catch (error) {
      log('解析引用消息失败:', error?.message ?? error);
      replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
      return null;
    }
  }

  // 发送引用时解析目标：支持真实 QQ message_id，也支持 recentMessages 里的 seq（自动映射到真实 messageId）。
  async function resolveReplyTargetV2(st, kind, convId, ref, platform = '') {
    const refStr = String(ref ?? '').trim();
    if (!refStr) return null;
    const found = Array.isArray(st?.recentMessages) ? st.recentMessages.find((m) => m && String(m.seq) === refStr) : null;
    // 若 ref 命中本地 seq，且本地存有真实 messageId，优先按 seq 映射，避免与真实 id 冲突。
    if (found && found.messageId && String(found.messageId) !== refStr) {
      const realId = String(found.messageId);
      const realInfo = await resolveReplyInfo(kind, convId, realId, null, platform);
      return {
        info: realInfo || {
          sender: String(found.sender || ''),
          text: String(found.text || found.plain || '').slice(0, 200),
          userId: null,
          messageId: realId,
          seq: found.seq
        },
        messageId: realId
      };
    }
    let info = await resolveReplyInfo(kind, convId, refStr, null, platform);
    if (info) return { info, messageId: refStr };
    if (found && found.messageId) {
      const realId = String(found.messageId);
      const realInfo = await resolveReplyInfo(kind, convId, realId, null, platform);
      return {
        info: realInfo || {
          sender: String(found.sender || ''),
          text: String(found.text || found.plain || '').slice(0, 200),
          userId: null,
          messageId: realId,
          seq: found.seq
        },
        messageId: realId
      };
    }
    return null;
  }

  // 判断当前消息是否“引用/回复了机器人自己”：若是，则桥接层也把它当作直接对 AI 说。
  async function isQuoteTargetSelf(message, kind, id, selfId, platform = '') {
    if (!Array.isArray(message) || selfId == null) return false;
    for (const seg of message) {
      if (seg?.type === 'reply' && seg.data?.id != null) {
        const info = await resolveReplyInfo(kind, id, String(seg.data.id), selfId, platform);
        if (info?.userId && String(info.userId) === String(selfId)) return true;
      }
    }
    return false;
  }

  // ── 二代仿真模式（reserved2）唤醒调度 ──────────────────────────────────
  function appendSocialV2Message(key, sender, textContent, plainContent, quoteTargetIsSelf, isOwner, messageId, media = [], userId = null, forwardIds = []) {
    sender = sanitizeDisplayName(sender) || String(userId ?? '未知');
    const st = getSocialV2State(key);
    const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
    const unreadLimit = Number(cfg.socialV2?.context?.unreadLimit) || 30;
    // ── messageId 去重（幂等入库）────────────────────────────────────────────
    //
    // 上游健康检查、WS 重连、OneBot 网关重试都可能把**同一条**消息再投一次。
    // 不去重时同一条会被入库两次：模型看到重复消息，`unread` 长度虚高，
    // 已读水位（`lastUnreadSeq`）多走一格 —— 而水位一旦被推高就再也回不去，
    // 表现为"这条消息明明看过却算未读"或反之。
    //
    // 只对**有 messageId** 的消息去重（拍一拍等合成的条目 messageId 为 null，
    // 它们本来就可能连续多条内容相同，不能按内容去重）。
    // 用有界 LRU（保留最近 500 个 id）而不是无限 Set，避免长期运行无界增长。
    const msgId = messageId != null && String(messageId) !== '' ? String(messageId) : null;
    const dedupId = msgId ? `${key}:${msgId}` : null;
    if (dedupId && seenMessageIds.has(dedupId)) return;
    if (dedupId) {
      seenMessageIds.add(dedupId);
      if (seenMessageIds.size > MAX_SEEN_MESSAGE_IDS) {
        // Set 迭代顺序即插入顺序：删掉最老的若干个。
        for (const old of seenMessageIds) {
          seenMessageIds.delete(old);
          if (seenMessageIds.size <= MAX_SEEN_MESSAGE_IDS) break;
        }
      }
    }
    // 存储层的归一化**不能只留 kind/file/url/faceId**：reserved2 的图片/表情工具
    // （findMessageMedia → fetchOneBotImage / fetchMediaData）只从这里的产物取字段。
    // 丢了 emojiId/subType，fetchOneBotImage 的 isSticker 判定为假 ⇒ 市场/收藏表情会先走
    // 必然失败的 get_image、且 emoji_id 推出的 CDN 兜底整条失效（见 extractMediaFromSegments
    // 与「部分表情 20 秒超时」的根因）；丢了 summary，模型只看到「[图片1]」而不是「[表情:给你糖吃]」；
    // kind 被拍平还会让 mface（市场表情）被当成普通图片。
    const safeMedia = Array.isArray(media) ? media.map((m) => {
      const rawKind = String(m?.kind || 'image');
      const kind = ['face', 'sticker', 'video', 'audio'].includes(rawKind) ? rawKind : 'image';
      const item = { kind };
      if (m?.file) item.file = String(m.file);
      if (m?.url) item.url = String(m.url);
      if (m?.faceId) item.faceId = String(m.faceId);
      if (m?.fileId) item.fileId = String(m.fileId);
      if (m?.emojiId) item.emojiId = String(m.emojiId);
      if (m?.summary) item.summary = sanitizeMediaSummary(m.summary);
      if (m?.subType) item.subType = String(m.subType);
      return item;
    }).filter((m) => (m.kind === 'face' ? !!m.faceId : !!(m.file || m.url || m.emojiId || m.fileId))) : [];
    const safeForwardIds = rememberSeenForwardIds(key, forwardIds);
    const msg = {
      seq: (st.lastUnreadSeq || 0) + 1,
      messageId: msgId,
      sender,
      userId: userId != null ? String(userId) : null,
      text: truncateText(String(textContent), 200),
      plain: truncateText(String(plainContent ?? textContent), 200),
      tail: truncateTextTail(String(plainContent ?? textContent), 200),
      quoteTargetIsSelf: !!quoteTargetIsSelf,
      isOwner: !!isOwner,
      ownerLabel: isOwner ? `管理员（ownerQQ ${cfg.ownerQQ ?? ''}）` : '',
      isSelf: false,
      media: safeMedia,
      hasMedia: safeMedia.length > 0,
      forwardIds: safeForwardIds,
      hasForward: safeForwardIds.length > 0,
      time: Date.now()
    };
    st.lastUnreadSeq = msg.seq;
    st.lastIncomingAt = Date.now();
    if (isOwnerQqSessionKey(key)) {
      onOwnerPrivateIncomingV2(key, st, plainContent || textContent);
    }
    if (st.notInGroup) {
      st.notInGroup = false;
      if (currentMode === 'reserved2') scheduleProactiveCheckV2(key);
    }
    st.preSleepWaitSatisfiedAt = 0; // 有新消息进来，之前的“沉睡前已等待/已观察”作废
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    st.recentMessages.push(msg);
    if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
    st.unread.push(msg);
    if (st.unread.length > unreadLimit) st.unread.splice(0, st.unread.length - unreadLimit);
    const lowerPlain = String(plainContent ?? textContent ?? '');
    for (const t of st.activeTopics || []) {
      if (!t || typeof t !== 'object') continue;
      const topicHit = String(t.text || '').length > 0 && lowerPlain.includes(String(t.text || '').slice(0, 10));
      const participantHit = Array.isArray(t.participants) && t.participants.some((p) => p && lowerPlain.includes(String(p)));
      if (topicHit || participantHit) t.lastMentionAt = Date.now();
    }
    saveSocialV2State();
    if (cfg.socialV2?.memoryV2?.enabled !== false) {
      const evNick = (sender && sender !== '私聊') ? sender : '';
      sqliteMemory.recordEvent({
        scope: key,
        groupId: isGroupSessionKey(key) ? (parsePlatformKey(key)?.id || '') : '',
        userId: userId != null ? String(userId) : '',
        nickname: evNick,
        text: plainContent || textContent,
        isSelf: false,
        isDirectToBot: Boolean(quoteTargetIsSelf),
        ts: msg.time,
      });
    }
  }

  // 二代拍一拍事件写入最近/未读消息流，让 AI 能看到“谁拍了拍谁/拍了拍我”。
  function appendSocialV2Poke(key, { sender, userId, targetId, targetIsSelf, isOwner = false, groupId = null, action = '', suffix = '' }) {
    const st = getSocialV2State(key);
    const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
    const unreadLimit = Number(cfg.socialV2?.context?.unreadLimit) || 30;
    const actor = String(sender || userId || '未知');
    const target = targetIsSelf ? '你' : (String(targetId || '未知'));
    const actionText = action ? String(action) : '拍了拍';
    const suffixText = suffix ? ` ${String(suffix)}` : '';
    const text = `[拍一拍] ${actor} ${actionText} ${target}${suffixText}`.slice(0, 200);
    const msg = {
      seq: (st.lastUnreadSeq || 0) + 1,
      messageId: null,
      sender: actor,
      userId: userId != null ? String(userId) : null,
      text,
      plain: text,
      tail: text,
      kind: 'poke',
      quoteTargetIsSelf: !!targetIsSelf,
      isOwner: !!isOwner,
      ownerLabel: isOwner ? `管理员（ownerQQ ${cfg.ownerQQ ?? ''}）` : '',
      isSelf: false,
      media: [],
      hasMedia: false,
      forwardIds: [],
      hasForward: false,
      poke: { targetId: targetId != null ? String(targetId) : null, targetIsSelf: !!targetIsSelf, groupId: groupId != null ? String(groupId) : null },
      time: Date.now()
    };
    st.lastUnreadSeq = msg.seq;
    st.lastIncomingAt = Date.now();
    if (isOwnerQqSessionKey(key)) {
      onOwnerPrivateIncomingV2(key, st, text);
    }
    st.preSleepWaitSatisfiedAt = 0;
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    st.recentMessages.push(msg);
    if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
    st.unread.push(msg);
    if (st.unread.length > unreadLimit) st.unread.splice(0, st.unread.length - unreadLimit);
    saveSocialV2State();
    return msg;
  }

  function recordSentMessagesV2(key, messages) {
    const st = getSocialV2State(key);
    const now = Date.now();
    const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
    const list = Array.isArray(messages) ? messages : [];
    const msgIds = Array.isArray(messages?.messageIds) ? messages.messageIds : [];
    for (let i = 0; i < list.length; i++) {
      const text = redactKnownTokensOnly(String(list[i] ?? '')).slice(0, 200);
      const msgIdStr = msgIds[i] != null ? String(msgIds[i]) : null;
      st.recentMessages.push({
        ...(msgIdStr ? { messageId: msgIdStr } : {}),
        sender: '我',
        text,
        plain: text,
        quoteTargetIsSelf: false,
        isOwner: false,
        ownerLabel: '',
        isSelf: true,
        time: now + i * 1000
      });
    }
    if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
    // AI 实际发言/参与了，说明这轮选择“继续回复”，沉睡前观察状态作废；下次想睡需重新走 5 分钟等待。
    st.preSleepWaitSatisfiedAt = 0;
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    if (isGroupSessionKey(key) && list.length > 0) {
      recordSmartChimeReply(st, { count: list.length, now });
    }
    if (isOwnerQqSessionKey(key) && list.length > 0) {
      onOwnerPrivateSentV2(key, st, list);
    }
    // 仅针对当前待核验的「基米求真」回合写入 24h 去重缓存（命中缓存 0 Token 秒回不重复写库）
    const joinedSent = list.map((x) => String(x ?? '')).join('\n');
    const pendingFc = pendingFactCheckByKey.get(key);
    if (pendingFc && (now - pendingFc.at) < 10 * 60_000 && joinedSent.includes('【基米求真】')) {
      factCheckStore.saveRecord({
        fingerprint: pendingFc.fingerprint || '',
        sessionKey: key,
        mode: pendingFc.mode || 'manual',
        preview: pendingFc.preview || joinedSent.slice(0, 80),
        reply: joinedSent,
      });
      pendingFactCheckByKey.delete(key);
    }
    saveSocialV2State();
    if (cfg.socialV2?.memoryV2?.enabled !== false) {
      for (const m of list) {
        sqliteMemory.recordEvent({
          scope: key,
          groupId: isGroupSessionKey(key) ? (parsePlatformKey(key)?.id || '') : '',
          userId: selfUserId || '',
          nickname: selfDisplayName || '我',
          text: String(m ?? ''),
          isSelf: true,
        });
      }
    }
    if (list.length > 0 && extensionManager) {
      void extensionManager.runHook('onAfterReply', { sessionKey: key, messages: list });
    }
    // 可选后台独立 LLM 好感度复评兜底（当本轮未在 qq_send_message 内联提交 affectionDelta 且开启 autoBackgroundEval 时异步触发）
    if (
      list.length > 0
      && cfg.socialV2?.memoryV2?.enabled !== false
      && cfg.socialV2?.affection?.enabled !== false
      && cfg.socialV2?.affection?.llmEvalEnabled !== false
      && cfg.socialV2?.affection?.autoBackgroundEval === true
      && now - (Number(st.lastAffectionEvalAt) || 0) > 30_000
      && typeof semanticAux?.evaluateAffectionWithLlm === 'function'
    ) {
      const maxVisibleSeqBg = readThroughSeqV2(st);
      const visibleBgPool = (Array.isArray(st.recentMessages) ? st.recentMessages : []).filter(
        (m) => m && !m.isSelf && (m.userId || m.sender) && !(Number.isSafeInteger(m.seq) && maxVisibleSeqBg > 0 && m.seq > maxVisibleSeqBg),
      );
      const recentBgWindow = visibleBgPool.slice(-4);
      const uniqueBgUids = new Set(recentBgWindow.map((m) => String(m.userId || m.sender || '')).filter(Boolean));
      const targetMsg = (parsePlatformKey(key)?.kind === 'private' || uniqueBgUids.size === 1)
        ? recentBgWindow[recentBgWindow.length - 1]
        : null;
      if (targetMsg) {
        st.lastAffectionEvalAt = now;
        const parsedAff = parsePlatformKey(key);
        const gid = parsedAff?.kind === 'group' ? parsedAff.id : 'private';
        const uid = parsedAff?.kind === 'private' ? parsedAff.id : String(targetMsg.userId || '');
        const nick = String(targetMsg.sender || '');
        const sliceEvents = st.recentMessages.slice(-16).map((m) => ({
          userId: m.userId != null ? String(m.userId) : '',
          nickname: m.sender || '',
          text: m.plain || m.text || '',
          isSelf: Boolean(m.isSelf),
        }));
        void (async () => {
          try {
            const det = uid ? sqliteMemory.getMemberDetail({ groupId: gid, userId: uid }) : null;
            if (det?.profile?.affinityLocked) return;
            const roleName = String(resolveSessionRole(key) || '哈基米').trim() || '哈基米';
            const evalOut = await semanticAux.evaluateAffectionWithLlm({
              roleName,
              nickname: nick || uid,
              userId: uid,
              currentScore: det?.profile?.affinity ?? 0,
              currentTrust: det?.profile?.trust ?? 0,
              currentIntimacy: det?.profile?.intimacy ?? 0,
              currentStage: det?.profile?.affinityStage?.label || '正常',
              dialogueEvents: sliceEvents,
            });
            if (Math.abs(Number(evalOut?.delta) || 0) >= 0.1 || Math.abs(Number(evalOut?.trustDelta) || 0) >= 0.1 || Math.abs(Number(evalOut?.intimacyDelta) || 0) >= 0.1) {
              sqliteMemory.applyAffectionDelta({
                groupId: gid,
                userId: uid,
                nickname: nick,
                delta: evalOut.delta,
                trustDelta: evalOut.trustDelta,
                intimacyDelta: evalOut.intimacyDelta,
                emotionTag: evalOut.emotionTag,
                emotionLabel: evalOut.emotionLabel,
                milestone: evalOut.milestone,
                isFriendlyBanter: evalOut.isFriendlyBanter,
                reason: evalOut.reason,
                source: 'llm_bg',
              });
              try {
                const d = Number(evalOut.delta) || 0;
                if (d > 0) companionState.nudgeMood({ dValence: Math.min(8, d * 2), dArousal: 2, reason: `${nick || '群友'}聊天聊得很投缘`, source: 'affection' });
                else if (d < 0 && !evalOut.isFriendlyBanter) companionState.nudgeMood({ dValence: Math.max(-12, d * 2.5), dArousal: 5, reason: `${nick || '群友'}让猫猫有点不开心`, source: 'affection' });
              } catch {}
            }
          } catch {}
        })();
      }
    }
  }

  function readFeedbackEntries() {
    const data = readJsonSafe(FEEDBACK_FILE, []);
    return Array.isArray(data) ? data : [];
  }

  function appendFeedbackEntry(entry) {
    const safeEntry = {
      ...entry,
      ...(typeof entry?.message === 'string' ? { message: redactSensitiveText(entry.message) } : {})
    };
    const list = readFeedbackEntries();
    list.push(safeEntry);
    if (list.length > 500) list.splice(0, list.length - 500);
    atomicWriteJson(FEEDBACK_FILE, list);
  }

  function readToolLog(limit = 200) {
    try {
      const raw = fs.readFileSync(TOOL_LOG_FILE, 'utf8');
      const lines = raw.split('\n').filter(Boolean);
      const parsed = [];
      for (const line of lines.slice(-Math.max(1, Math.min(1000, Number(limit) || 200)))) {
        try { parsed.push(JSON.parse(line)); } catch {}
      }
      return parsed;
    } catch {
      return [];
    }
  }

  const appendToolLogFile = createCappedLogger(TOOL_LOG_FILE, 2000);

  function appendToolLog(entry) {
    try {
      const safeEntry = { ...entry };
      if (typeof safeEntry.error === 'string') safeEntry.error = redactSensitiveText(safeEntry.error);
      if (typeof safeEntry.args === 'string') {
        let parsed = safeEntry.args;
        let parsedOk = false;
        for (let i = 0; i < 4; i++) {
          try {
            const next = JSON.parse(parsed);
            parsed = next;
            parsedOk = true;
            if (typeof next !== 'string') break;
          } catch {
            break;
          }
        }
        if (parsedOk) {
          safeEntry.args = JSON.stringify(redactSensitive(parsed));
        } else {
          safeEntry.args = redactSensitiveText(safeEntry.args);
        }
      }
      // 用内存计数上限的追加器：不再「append 完再读回整个文件数行数」——
      // 那个写法在 2000 行（约 650KB）时单次要 15ms，而每次工具调用要写两条。
      appendToolLogFile(`${JSON.stringify(safeEntry)}\n`);
    } catch (error) {
      log('写入工具调用日志失败:', error?.message ?? error);
    }
  }

  const SENSITIVE_ARG_KEYS = new Set(['token', 'authorization', 'password', 'passwd', 'secret', 'apikey', 'api_key', 'accesskey', 'access_key', 'accesstoken', 'access_token', 'cookie', 'session', 'privatekey', 'private_key', 'clientsecret', 'client_secret', 'refreshtoken', 'refresh_token', 'x-agent-token', 'x_agent_token']);
  function redactSensitive(obj) {
    if (Array.isArray(obj)) return obj.map(redactSensitive);
    if (obj && typeof obj === 'object') {
      // 用无原型对象承接，避免日志脱敏时被 __proto__ 等键触发原型链污染。
      const out = Object.create(null);
      for (const [k, v] of Object.entries(obj)) {
        const key = String(k).toLowerCase();
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        out[k] = SENSITIVE_ARG_KEYS.has(key) ? '***' : redactSensitive(v);
      }
      return out;
    }
    if (typeof obj === 'string') return redactSensitiveText(obj);
    return obj;
  }

  function sanitizeToolArgs(args) {
    if (args === undefined || args === null) return null;
    let parsed = args;
    // DSH 的 tool/call arguments 经常是 JSON 字符串（甚至双层转义），逐层解析后再递归脱敏，避免 token 明文落盘。
    for (let i = 0; i < 4; i++) {
      if (typeof parsed !== 'string') break;
      try {
        const next = JSON.parse(parsed);
        parsed = next;
        if (typeof next !== 'string') break;
      } catch {
        break;
      }
    }
    const safe = redactSensitive(parsed);
    let text;
    try { text = JSON.stringify(safe); } catch { text = String(safe); }
    if (text.length > 2000) text = truncateText(text, 2000) + '…(truncated)';
    return text;
  }

  /**
   * 检测是否为管理员/群成员发送的 `@全体成员` 群公告（且未显式单独 @ 猫猫本人）：
   * 命中时禁止触发一代/二代的关键词、提问或随机插话唤醒，避免猫猫乱接群通知被禁言。
   */
  function hasAtAllWithoutExplicitSelf(segments, selfId) {
    if (!Array.isArray(segments) || !segments.length) return false;
    const sid = String(selfId || selfUserId || '').trim();
    let hasAll = false;
    let hasExplicitSelf = false;
    for (const seg of segments) {
      if (!seg || seg.type !== 'at') continue;
      const qq = String(seg.data?.qq ?? '').trim().toLowerCase();
      if (qq === 'all') hasAll = true;
      else if (sid && qq === sid) hasExplicitSelf = true;
    }
    return hasAll && !hasExplicitSelf;
  }

  const groupMutedFallback = new Map(); // groupKey -> mutedUntil timestamp (用于非 v2 模式兜底)

  function isGroupMutedNow(key) {
    if (!isGroupSessionKey(key)) return false;
    const now = Date.now();
    const stV2 = socialV2.conversations.get(key);
    if (stV2 && stV2.mutedUntil > 0) {
      if (stV2.mutedUntil > now) return true;
      stV2.mutedUntil = 0;
      saveSocialV2State();
    }
    const fb = groupMutedFallback.get(key) || 0;
    if (fb > now) return true;
    if (fb > 0) groupMutedFallback.delete(key);
    return false;
  }

  function markGroupMuted(key, durationSec, reason = 'group_ban') {
    const cKey = canonicalV2Key(key);
    if (!cKey || !isGroupSessionKey(cKey)) return;
    const durMs = Math.max(0, Number(durationSec) || 0) * 1000;
    const stV2 = getSocialV2State(cKey);
    if (durMs <= 0) {
      // 解除禁言：清除禁言倒计时，但保留 postMuteWaitExplicitAt，直到有人主动显式 @ 猫猫再恢复正常插话
      stV2.mutedUntil = 0;
      groupMutedFallback.delete(cKey);
      saveSocialV2State();
      log(`[mute-guard] 🔓 ${cKey} 已解除禁言（进入礼貌静默退避态，等待群内显式 @ 激活）`);
      appendActivity(`${cKey} 已解除禁言（等待显式 @ 激活）`);
      return;
    }
    const until = Date.now() + durMs;
    stV2.mutedUntil = until;
    stV2.postMuteWaitExplicitAt = true;
    groupMutedFallback.set(cKey, until);
    clearSocialV2Timers(cKey);
    cancelSocialTimers(cKey);
    drainPromptQueue(cKey, '群聊处于禁言期，已自动取消排队唤醒');
    saveSocialV2State();
    const mins = Math.max(1, Math.round(durMs / 60000));
    log(`[mute-guard] 🔇 ${cKey} 触发禁言自动退避（约 ${mins} 分钟，原因=${reason}），已挂起该群一切唤醒防空耗额度`);
    appendActivity(`${cKey} 禁言自动退避 ${mins} 分钟（暂停唤醒）`);
  }

  function handleGroupBanNotice(event) {
    if (!event || event.notice_type !== 'group_ban') return;
    const gid = event.group_id ?? event.groupId;
    if (gid == null) return;
    const channel = event?._channel === 'wechat' ? 'wechat' : 'qq';
    const key = convKey('group', String(gid), channel);
    if (!allowed('group', gid, cfg, channel)) return;
    const targetUid = String(event.user_id ?? '');
    const selfId = String(event.self_id ?? (channel === 'wechat' ? wechatHealth.selfId : selfUserId) ?? '');
    // user_id === '0' 为全员禁言；user_id === selfId 为机器人自身被禁言/解禁
    if (targetUid !== '0' && (!selfId || targetUid !== selfId)) return;
    const sub = String(event.sub_type || '').toLowerCase();
    const duration = Number(event.duration) || 0;
    if (sub === 'lift_ban' || (sub !== 'ban' && duration <= 0)) {
      markGroupMuted(key, 0, 'OneBot lift_ban');
    } else {
      // 全员禁言时 OneBot 部分实现传 duration=-1 或极大值，默认先挂起 12 小时或按实际秒数
      const effectiveSec = duration > 0 ? duration : 12 * 3600;
      markGroupMuted(key, effectiveSec, targetUid === '0' ? '全员禁言' : '机器人被禁言');
    }
  }

  async function handleGroupIncreaseNotice(event) {
    if (!event || event.notice_type !== 'group_increase') return;
    const gid = event.group_id ?? event.groupId;
    const uid = event.user_id ?? event.userId;
    if (gid == null || uid == null) return;
    const channel = event?._channel === 'wechat' ? 'wechat' : 'qq';
    const key = convKey('group', String(gid), channel);
    if (!allowed('group', gid, cfg, channel)) return;
    if (!modeAllowed(key, 'group', String(gid), cfg, currentMode, channel)) return;
    if (shouldBlockSilentReply(key) || isGroupMutedNow(key)) return;
    const welcomeCfg = cfg.socialV2?.groupWelcome;
    if (!welcomeCfg?.enabled) return;
    if (resolveSessionWakeOverrideV2(key)?.preset === 'at_only') return;

    let nickname = '';
    try {
      nickname = await resolveGroupMemberName(Number(gid), String(uid), channel) || '';
    } catch {}
    if (!nickname && channel === 'qq') {
      try {
        const stranger = await bot.call('get_stranger_info', { user_id: Number(uid) }, { timeoutMs: 3000 });
        nickname = sanitizeDisplayName(stranger?.nickname || '') || '';
      } catch {}
    }

    const res = groupWelcomeTracker.evaluate({
      groupId: gid,
      userId: uid,
      selfId: event.self_id ?? (channel === 'wechat' ? wechatHealth.selfId : selfUserId),
      nickname,
      rawCfg: welcomeCfg,
    });
    if (!res.shouldWelcome) return;

    if (res.mode === 'ai' && currentMode === 'reserved2' && !socialV2.paused) {
      const displayName = sanitizeDisplayName(nickname) || `QQ ${uid}`;
      const welcomeText = `[新人入群] ${displayName} (${uid}) 刚刚加入了群聊`;
      appendSocialV2Message(key, '系统', welcomeText, welcomeText, false, false, null, [], String(uid), []);
      appendActivity(`${key} 新人入群（AI 欢迎触发）：${displayName} (${uid})`);
      const st = getSocialV2State(key);
      if (!st.bootstrapSent) {
        st.bootstrapSent = true;
        saveSocialV2State();
        scheduleWakeV2(key, 'bootstrap');
      } else {
        scheduleWakeV2(key, 'group_increase');
      }
      return;
    }

    if (res.mode === 'template') {
      const assertSendAllowed = captureSendGuard(key, { ai: false, explicitAllow: true });
      try {
        assertSendAllowed();
        const segs = [
          { type: 'at', data: { qq: String(uid) } },
          text(' ' + res.text),
        ];
        const sent = await withTimeout(getBotForKey(key).sendGroupMessage(Number(gid), segs), SEND_TIMEOUT_MS, `群欢迎 ${key}`);
        rememberSelfSentMessageId(key, sent?.message_id);
        const rMsg = `@${nickname || uid} ${res.text}`;
        const rec = [rMsg];
        if (sent?.message_id != null) rec.messageIds = [String(sent.message_id)];
        recordSentMessagesV2(key, rec);
        log(`[group-welcome] 已发送入群欢迎 ${key} -> ${uid}: ${res.text}`);
        appendActivity(`${key} 新人入群欢迎（0 Token 模板）：${nickname || uid}`);
      } catch (err) {
        log(`[group-welcome] 发送入群欢迎失败 ${key}:`, err?.message ?? err);
      }
    }
  }

  function evaluateWakeTriggerV2(key, st, event, kind, textContent, plainContent, quoteTargetIsSelf) {
    if (kind === 'private') return 'private';
    if (isGroupMutedNow(key)) return null;
    const effectiveSelfId = String(event?.self_id ?? selfUserId ?? '');
    // 拦截 @全体成员 群公告（除非同时显式单独 @ 了猫猫）
    if (hasAtAllWithoutExplicitSelf(event?.message, effectiveSelfId)) {
      return null;
    }
    const explicitAtSelf = Array.isArray(event?.message)
      && event.message.some((seg) => seg?.type === 'at' && String(seg.data?.qq) === effectiveSelfId);
    // 解禁后礼貌静默期：仅响应显式 @ 猫猫本人（不响应纯引用、随机概率或泛关键词），被显式 @ 一次后恢复正常
    if (st.postMuteWaitExplicitAt) {
      if (explicitAtSelf) {
        st.postMuteWaitExplicitAt = false;
        saveSocialV2State();
        log(`[mute-guard] ✨ ${key} 收到显式 @ 提及，解除解禁静默退避态`);
        return 'atMention';
      }
      return null;
    }
    const sessionOv = resolveSessionWakeOverrideV2(key);
    if (sessionOv?.preset === 'at_only') {
      return (explicitAtSelf || quoteTargetIsSelf) ? 'atMention' : null;
    }
    const tr = st.wakeConfig?.triggers ?? {};
    if (tr.atMention) {
      if (explicitAtSelf || quoteTargetIsSelf) return 'atMention';
    }
    const scCfg = cfg.socialV2?.smartChime;
    const hasSmartChime = Boolean(scCfg && typeof scCfg === 'object' && !Array.isArray(scCfg));
    const nowMs = Date.now();
    if (hasSmartChime && isInNightQuietHours(nowMs, scCfg)) {
      return null;
    }
    if (tr.anyMessage) return 'anyMessage';
    const speakerUid = String(event?.user_id ?? event?.sender?.user_id ?? '');
    const isOwnerSpeaker = cfg.ownerQQ != null && String(cfg.ownerQQ).trim() !== '' && speakerUid === String(cfg.ownerQQ).trim();
    const rhythmGuard = hasSmartChime
      ? evaluateGroupRhythmGuardrails({ st, config: scCfg, isOwner: isOwnerSpeaker, isChimeAttempt: false, now: nowMs })
      : { allowed: true, blockedReason: null };
    const activeNicks = getSelfNickCandidates(key);
    if (tr.nameMention && activeNicks.length > 0 && rhythmGuard.blockedReason !== 'burst_cap') {
      const lower = String(plainContent ?? '').toLowerCase();
      if (activeNicks.some((nick) => lower.includes('@' + nick) || lower.includes(nick))) return 'nameMention';
    }
    if (!rhythmGuard.allowed) {
      return null;
    }
    if (Array.isArray(tr.keywords) && tr.keywords.length) {
      const lower = String(plainContent ?? '').toLowerCase();
      for (const kw of tr.keywords) {
        const kwStr = String(kw ?? '').toLowerCase();
        if (!kwStr) continue;
        if (/^[a-z0-9]+$/.test(kwStr) && kwStr.length <= 4) {
          if (new RegExp(`\\b${kwStr}\\b`, 'i').test(lower)) return `keyword:${kw}`;
        } else if (lower.includes(kwStr)) {
          return `keyword:${kw}`;
        }
      }
    }
    if (tr.question && isDirectedAtAi(plainContent)) return 'question';
    if (Array.isArray(tr.speakerIds) && tr.speakerIds.length) {
      if (speakerUid && tr.speakerIds.some((id) => String(id) === speakerUid)) {
        const senderLabel = sanitizeDisplayName(event?.sender?.card || event?.sender?.nickname) || speakerUid;
        return `speaker:${senderLabel}`;
      }
    }
    if (hasSmartChime) {
      const ecoZeroed = (sessionOv?.preset === 'eco' || cfg.socialV2?.activePreset === 'eco') && Number(tr.probability) <= 0;
      const slangTerms = typeof confirmedSlangListV2 === 'function'
        ? confirmedSlangListV2(key).map((e) => e?.content).filter(Boolean)
        : [];
      const chimeRes = evaluateGroupSmartChime({
        st,
        config: scCfg,
        isOwner: isOwnerSpeaker,
        plainContent,
        recentMessages: st.recentMessages,
        keywords: tr.keywords,
        slangTerms,
        forceDisableRandom: ecoZeroed,
        now: nowMs,
      });
      if (chimeRes.allowed) {
        saveSocialV2State();
        return 'probability';
      }
      return null;
    }
    if (Number(tr.probability) > 0 && Math.random() < Number(tr.probability)) return 'probability';
    return null;
  }

  // Only messages actually offered to the model authorize cursor-based acknowledgement.
  // Keep this receipt in memory: after a restart the model must fetch unread again.
  function readThroughSeqV2(st, additional = []) {
    const seen = new Set(st.modelSeenSeqs || []);
    for (const msg of additional) if (Number.isSafeInteger(msg?.seq) && msg.seq > 0) seen.add(msg.seq);
    const seqs = st.unread.map((m) => m.seq).filter((seq) => Number.isSafeInteger(seq) && seq > 0);
    const lowestBuffered = seqs.length ? Math.min(...seqs) : Infinity;
    const lastUnread = Number.isSafeInteger(st.lastUnreadSeq) ? st.lastUnreadSeq : 0;
    let through = Number.isSafeInteger(st.lastReadThroughSeq) ? st.lastReadThroughSeq : 0;
    // A seq may be reached only when it was offered to the model, or when the buffer
    // no longer holds it at all (evicted by unreadLimit, so it can never be displayed
    // again). Scoping the skip to the real buffer range is what keeps this from ever
    // stepping over a still-pending message.
    const reachable = (seq) => seen.has(seq) || (seq < lowestBuffered && seq <= lastUnread);
    while (through < lastUnread && reachable(through + 1)) through += 1;
    return through;
  }

  function noteModelMessagesV2(st, messages) {
    // Bound receipts by the actual unread buffer; historical/self messages need no receipt.
    const unread = new Set(st.unread.map((m) => m.seq));
    st.modelSeenSeqs = new Set([...st.modelSeenSeqs || []].filter((seq) => unread.has(seq)));
    for (const msg of messages) {
      if (Number.isSafeInteger(msg?.seq) && msg.seq > 0 && unread.has(msg.seq)) st.modelSeenSeqs.add(msg.seq);
    }
    return readThroughSeqV2(st);
  }

  function requestedReadThroughSeqV2(st, body, isAgent) {
    if (!Object.prototype.hasOwnProperty.call(body, 'throughSeq')) return null;
    const seq = body.throughSeq;
    const max = isAgent ? readThroughSeqV2(st) : st.lastUnreadSeq;
    if (!Number.isSafeInteger(seq) || seq < 0 || seq > max || seq > st.lastUnreadSeq) {
      const error = new Error('throughSeq 必须是不超过已展示连续消息水位的非负安全整数；请先读取未读消息并使用返回的 readThroughSeq');
      error.statusCode = 400;
      throw error;
    }
    return seq;
  }

  function acknowledgeMessagesV2(st, throughSeq) {
    const before = st.unread.length;
    if (throughSeq === null) {
      // Compatibility for console actions and old presets; new agents pass a cursor.
      st.unread = [];
      st.lastReadThroughSeq = st.lastUnreadSeq;
    } else {
      st.unread = st.unread.filter((m) => !Number.isSafeInteger(m.seq) || m.seq > throughSeq);
      st.lastReadThroughSeq = Math.max(st.lastReadThroughSeq || 0, throughSeq);
    }
    noteModelMessagesV2(st, []);
    return before - st.unread.length;
  }

  // ── 时间观念（沉睡后醒来最容易犯的错） ────────────────────────────────────
  //
  // 现象（操作者报告 + 会话实证）：AI 沉睡很久后被唤醒，看到一小时前的话仍然当成"刚发的"去接，
  // 甚至抢进早已散场的话题。根因有两层：
  //   ① 模型看到的时间是裸 epoch（`time: 1792294529471`），它根本算不出"这是 38 分钟前"
  //      → 已由 qq-model-view.js 换成 `at`/`ago`；
  //   ② 提示词里**没有任何一条规则**告诉它"旧消息不该按实时对话接"。
  // 这里补第二层：把「现在 / 最新一条多旧 / 唤醒原因那条多旧」算好直接写进去，并给分档规则。
  // 阈值可调（config.json 的 socialV2.wake.staleChatMinutes / staleSilentMinutes）。
  const pad2 = (n) => (n < 10 ? `0${n}` : String(n));

  /** 本地 HH:MM（与消息 at 字段同一口径）。 */
  function localClockText(ms) {
    const d = new Date(Number(ms));
    if (!Number.isFinite(d.getTime())) return '';
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function timeSenseCfg() {
    const wake = cfg.socialV2?.wake ?? {};
    const boundedMin = (value, fallback, min, max) => {
      const n = Number(value);
      return Number.isFinite(n) && n >= min ? Math.min(max, Math.round(n)) : fallback;
    };
    const chatMin = boundedMin(wake.staleChatMinutes, 10, 1, 600);
    // 「默认不回」必须不早于「不算实时对话」，否则两档规则会互相打架。
    const silentMin = Math.max(chatMin, boundedMin(wake.staleSilentMinutes, 120, 5, 2880));
    return { chatMin, silentMin };
  }

  /** 唤醒原因里带的本地 seq（形如 `atMention@seq194`），没有就 null。 */
  function wakeReasonSeq(reason) {
    const match = /@seq(\d+)$/.exec(String(reason ?? '').trim());
    if (!match) return null;
    const seq = Number(match[1]);
    return Number.isSafeInteger(seq) && seq > 0 ? seq : null;
  }

  function findV2MessageBySeq(st, seq) {
    if (!st || !Number.isSafeInteger(seq)) return null;
    for (const list of [st.unread, st.recentMessages]) {
      const hit = (Array.isArray(list) ? list : []).find((m) => m && m.seq === seq);
      if (hit) return hit;
    }
    return null;
  }

  /**
   * 【时间感】规则块。没有可判断的消息时返回空串（引导/定时唤醒不必背这段）。
   *
   * 注意阈值必须和 §timeSenseCfg 一致，否则模型会看到自相矛盾的两档。
   */
  function buildTimeSenseLine(st) {
    const now = Date.now();
    const newest = [...(Array.isArray(st.unread) ? st.unread : [])].reverse().find((m) => m && !m.isSelf)
      || [...(Array.isArray(st.recentMessages) ? st.recentMessages : [])].reverse().find((m) => m && !m.isSelf)
      || null;
    if (!newest) return '';
    const ageText = describeAge(newest.time, now);
    if (!ageText) return '';
    const { chatMin, silentMin } = timeSenseCfg();
    const sender = String(newest.sender || '未知');
    const ageMin = Math.max(0, Math.floor((now - Number(newest.time)) / 60000));
    const staleNow = ageMin >= chatMin;
    const tooOld = ageMin >= silentMin;
    const lines = [
      `【时间感：先看消息多旧，再决定怎么开口】现在 ${localClockText(now)}；最新一条来自「${sender}」，是 ${ageText} 之前发的（${localClockText(newest.time)}）。`,
      '- 消息里的 at 是本地时间、ago 是距现在多久；开口前先确认最新那条的 ago，不要凭感觉当成"刚刚"。',
      `- ${chatMin} 分钟以内：正常接，当实时对话。`
    ];
    // 中间档只在两档阈值真的分开时才写：silentMin === chatMin 时写「60～60 分钟」是自相矛盾的废话。
    if (silentMin > chatMin) {
      lines.push(`- ${chatMin}～${silentMin} 分钟：可以接，但别用"刚""哈哈哈刚看到"这类实时语气；先确认这个话题还在不在、对方还在不在。`);
    }
    lines.push(`- 超过 ${silentMin} 分钟：默认不回，直接 qq_mark_read 收尾；只有当那条明确是找你/提问你、而且回答现在仍然有用时才回，并且开头要带时间感（"这条我才看到""过了挺久才看到"）。`);
    if (staleNow) {
      lines.push(`⚠️ 本次属于「旧账」：最新消息已经是 ${ageText} 前，${tooOld ? `超过 ${silentMin} 分钟` : `超过 ${chatMin} 分钟`}。不要用秒回语气，也不要把别人的旧话题当现在的事接。`);
    }
    return `${lines.join('\n')}\n\n`;
  }

  async function preCacheWakeSnapshotImages(key, wakeSnapshot, { maxImages = 2, timeoutMs = 2200 } = {}) {
    try {
      const msgs = Array.isArray(wakeSnapshot?.messages) ? wakeSnapshot.messages : [];
      if (!msgs.length || typeof findMessageMedia !== 'function' || typeof fetchMediaData !== 'function') return [];
      const candidates = [];
      for (let i = msgs.length - 1; i >= 0 && candidates.length < maxImages; i -= 1) {
        const m = msgs[i];
        if (!m) continue;
        const msgRef = m.messageId ?? m.seq;
        if (msgRef === undefined || msgRef === null || msgRef === '') continue;
        const media = findMessageMedia(key, String(msgRef));
        if (!Array.isArray(media) || !media.length) continue;
        const imgItems = media.filter((it) => it && it.kind !== 'video' && it.kind !== 'record' && it.kind !== 'audio');
        if (!imgItems.length) continue;
        candidates.push({ messageId: m.messageId ?? m.seq, items: imgItems.slice(0, maxImages - candidates.length) });
      }
      if (!candidates.length) return [];

      const cacheDir = path.join(STATE_DIR, 'media-cache');
      fs.mkdirSync(cacheDir, { recursive: true });
      const MIME_EXT = {
        'image/png': 'png',
        'image/jpeg': 'jpg',
        'image/jpg': 'jpg',
        'image/webp': 'webp',
        'image/gif': 'gif',
      };

      const job = Promise.all(candidates.map(async (cand) => {
        const fetched = await fetchMediaData(cand.items, { sessionKey: key }).catch(() => []);
        const saved = [];
        for (const item of (Array.isArray(fetched) ? fetched : [])) {
          if (!item?.data || !item?.mimeType) continue;
          const ext = MIME_EXT[String(item.mimeType).toLowerCase()];
          if (!ext) continue;
          const buf = Buffer.from(item.data, 'base64');
          if (!buf.length || buf.length > 4 * 1024 * 1024) continue;
          const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
          const fileName = `img_${hash}.${ext}`;
          const filePath = path.join(cacheDir, fileName);
          if (!fs.existsSync(filePath)) {
            fs.writeFileSync(filePath, buf);
          }
          saved.push({ messageId: cand.messageId, filePath });
        }
        return saved;
      })).then((groups) => groups.flat().slice(0, maxImages));

      const timerPromise = new Promise((resolve) => setTimeout(() => resolve([]), Math.max(300, timeoutMs)));
      const results = await Promise.race([job, timerPromise]);

      // 仅保留最近 40 个 img_* 缓存文件，防止状态目录堆积
      try {
        const imgEntries = fs.readdirSync(cacheDir)
          .filter((n) => /^img_[0-9a-f]{12,40}\.(?:png|jpe?g|webp|gif)$/i.test(n))
          .map((n) => {
            const p = path.join(cacheDir, n);
            return { p, mtimeMs: fs.statSync(p).mtimeMs || 0 };
          })
          .sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const stale of imgEntries.slice(40)) {
          try { fs.unlinkSync(stale.p); } catch {}
        }
      } catch {}

      return Array.isArray(results) ? results : [];
    } catch {
      return [];
    }
  }

  function buildWakeSnapshotV2(key) {
    const context = cfg.socialV2?.context ?? {};
    if (context.inlineWakeMessages === false || (!v2ToolEnabled('getUnread') && !v2ToolEnabled('getRecent'))) return null;
    const st = getSocialV2State(key);
    const bounded = (name, fallback, min, max) => {
      const value = Number(context[name] ?? fallback);
      return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
    };
    const maxChars = bounded('wakeMaxChars', 6000, 500, 20000);
    const maxUnread = bounded('wakeMessageLimit', 12, 1, 100);
    const maxRecent = bounded('wakeRecentLimit', 4, 0, 20);
    // 一次快照只取一次 now：同一批消息的 ago 必须彼此可比。
    const now = Date.now();
    const newestIncoming = [...(Array.isArray(st.unread) ? st.unread : [])].reverse()
      .find((m) => m && !m.isSelf) || null;
    const newestAgo = newestIncoming ? describeAge(newestIncoming.time, now) : '';
    const packet = {
      messages: [],
      recent: [],
      // now / newestAgo 让模型不必自己换算：最新一条多旧，直接写在快照头上。
      now: localClockText(now),
      ...(newestAgo ? { newestAgo } : {}),
      unreadCount: st.unread.length,
      includedUnreadCount: 0,
      readThroughSeq: readThroughSeqV2(st),
      partial: st.unread.length > 0
    };
    const tryAdd = (field, msg) => {
      const previousThrough = packet.readThroughSeq;
      packet[field].push(compactModelMessage(msg, { now }));
      packet.includedUnreadCount = packet.messages.length;
      packet.readThroughSeq = readThroughSeqV2(st, [...packet.messages, ...packet.recent]);
      packet.partial = packet.messages.length < st.unread.length;
      if (JSON.stringify(packet).length <= maxChars) return true;
      packet[field].pop();
      packet.includedUnreadCount = packet.messages.length;
      packet.readThroughSeq = previousThrough;
      packet.partial = packet.messages.length < st.unread.length;
      return false;
    };
    if (v2ToolEnabled('getUnread')) {
      // Oldest unread first: a budget cutoff must not silently acknowledge unseen messages.
      for (const msg of st.unread.slice(0, maxUnread)) if (!tryAdd('messages', msg)) break;
    }
    if (v2ToolEnabled('getRecent') && maxRecent > 0) {
      const unread = new Set(st.unread.map((m) => m.seq));
      const recent = st.recentMessages.filter((m) => !Number.isSafeInteger(m.seq) || !unread.has(m.seq)).slice(-maxRecent);
      for (const msg of recent.reverse()) if (!tryAdd('recent', msg)) break;
      packet.recent.reverse();
    }
    return packet;
  }

  function replyTimingV2(st) {
    const minimum = Number(cfg.socialV2?.wait?.minQuietAfterNewMs);
    const minQuietMs = Number.isFinite(minimum) ? Math.max(0, minimum) : 10000;
    const maxQuietMs = Math.max(minQuietMs, Math.min(120000, Number(cfg.socialV2?.wait?.maxMs) || 600000));
    const quietMs = Math.min(maxQuietMs, Math.max(minQuietMs, Math.round(suggestQuietMsV2(st)) || 0));
    const value = Number(st.lastIncomingAt);
    const elapsedMs = Number.isFinite(value) && value > 0 ? Math.max(0, Date.now() - value) : 0;
    return { purpose: 'reply', quietMs, remainingQuietMs: Math.max(0, quietMs - elapsedMs) };
  }

  // 机器人自己的身份（昵称 + QQ 号）。**必须显式写进 prompt**：
  // agent 能看到的消息里只有 "@樰" 这串文本，没人告诉它"樰"就是它自己，于是它会把
  // @自己 当成 @别人、已读不回（issue #29）。群名片可能与昵称不同，但 at/引用段里
  // 带的是 QQ 号，所以两条都给。
  function selfIdentityTextV2() {
    const name = String(selfDisplayName || '').trim();
    const id = String(selfUserId || '').trim();
    if (!name && !id) return '';
    const label = name ? `「${name}」` : '（昵称未取到）';
    const idText = id ? `（QQ ${id}）` : '';
    const callBits = name
      ? `消息里出现「@${name}」、有人叫「${name}」、或引用你的消息，指的都是你 —— 不要当成别人`
      : '被 @、被叫到你的昵称、或引用你的消息，指的都是你 —— 不要当成别人';
    return `【你的身份】你在 QQ 上的昵称是${label}${idText}。${callBits}；群名片可能与昵称不同，at/引用段里带${id ? ` ${id} ` : '你的 QQ 号'}就是在叫你。\n\n`;
  }

  /**
   * 构造二代仿真非标准唤醒入口的目标会话与令牌头部（含 key 指引与 qq_status 无参提示）。
   */
  function buildV2TargetTokenHeader(key, agentToken) {
    if (isCliProcessIdentityBound()) {
      return `【目标会话】${key}\n（会话身份令牌已由 CLI 进程环境变量安全绑定；调用工具时 key 请填 "${key}"，无需在文本中输出 token）\n\n`;
    }
    return `【目标会话】${key}\n【会话令牌】${agentToken}（调用二代状态/发送工具如 qq_send_message、qq_reply、qq_get_prompt、qq_get_recent_messages、qq_mark_read 等时，参数 key 请填 "${key}"，token 填此令牌；qq_status 为无参工具，不要传 token 或 key）\n\n`;
  }

  /**
   * 为超长单人私聊（如管理员私聊）生成简洁的前情压缩摘要（若启用语义辅助模型则调用轻量摘要，超时或失败则静默降级为 0 Token 截断）。
   */
  async function compressPrivateSessionSummaryV2(key, st, effCg) {
    if (!st || !effCg?.isPrivateOverride || effCg.compressMode === 'zero_token') return '';
    if (!cfg.semanticAux?.enabled || typeof semanticAux?.chatJson !== 'function') return '';
    const unreadSeqs = new Set((Array.isArray(st.unread) ? st.unread : []).map((u) => u?.seq).filter(Boolean));
    const readHistory = (Array.isArray(st.recentMessages) ? st.recentMessages : []).filter((m) => m && !unreadSeqs.has(m.seq)).slice(-36);
    if (readHistory.length < 4) return '';
    const dialogLines = readHistory.map((m) => {
      const who = m.isSelf ? '猫猫' : (m.isOwner ? '管理员' : sanitizeUntrustedText(m.sender || '对方'));
      const txt = truncateText(sanitizeUntrustedText(String(m.plain || m.text || '')), 180);
      return txt ? `${who}: ${txt}` : '';
    }).filter(Boolean);
    if (dialogLines.length < 4) return '';
    try {
      const res = await semanticAux.chatJson({
        systemPrompt: '你是对话上下文压缩助手。请将下方私聊记录浓缩成简洁准确的中文前情摘要，输出 JSON：{"summary":"200字以内摘要，重点保留当前话题、双方约定/待办、对方态度与关键细节"}。禁止编造对话里没有的信息。',
        userPrompt: `会话: ${key}\n对话片段:\n${dialogLines.join('\n')}`,
        timeoutMs: 4000,
      });
      const summary = String(res?.summary || '').trim();
      return summary ? truncateText(summary, 600) : '';
    } catch {
      return '';
    }
  }

  /**
   * 构建 AstrBot 式滑动窗口前情对话接力摘要：
   * 当底层旧超长会话被定量归档换新时，从本地 recentMessages 中提取最近 N 条已读对话（自动剔除未读快照避免重复），
   * 让新会话首轮零成本承接刚刚聊过的语境，实现「砍掉 85%+ 历史包袱且完全不失忆」。
   */
  function buildCarryoverDigestV2(st, maxMessages = 14) {
    const sections = [];
    const compressed = String(st?.carryoverSummary || '').trim();
    if (compressed) {
      sections.push(`【上一段长会话自动压缩摘要（供无损衔接长对话）】\n${truncateText(compressed, 700)}`);
    }
    const count = Math.min(40, Math.max(0, Number(maxMessages) || 0));
    if (count > 0 && st && Array.isArray(st.recentMessages) && st.recentMessages.length) {
      const unreadSeqs = new Set((Array.isArray(st.unread) ? st.unread : []).map((u) => u?.seq).filter(Boolean));
      const readHistory = st.recentMessages.filter((m) => m && !unreadSeqs.has(m.seq));
      const slice = readHistory.slice(-count);
      const lines = [];
      for (const m of slice) {
        const who = m.isSelf ? '【你】' : `${m.isOwner ? '[管理员]' : ''}${sanitizeUntrustedText(m.sender || '群友')}`;
        const body = truncateText(sanitizeUntrustedText(String(m.plain || m.text || '')), 140);
        if (body) lines.push(`- ${who}：${body}`);
      }
      if (lines.length) {
        sections.push(`【前情对话接力（上一段超长上下文已自动归档瘦身，以下是最近 ${lines.length} 条已读对话供承接语境）】\n${truncateText(lines.join('\n'), 2200)}`);
      }
    }
    return sections.length ? `${sections.join('\n\n')}\n\n` : '';
  }

  function buildWakePromptV2(key, reason, { rotatedReason = '', auditSections = null, precomputedFacts = null } = {}) {
    const activeRole = resolveSessionRole(key);
    const isFreshRotation = Boolean(rotatedReason);
    if (isFreshRotation || reason === 'bootstrap') {
      selfRefShownSessions.delete(key);
    }
    // 角色卡按 injectEveryNWakes 的节奏注入：首次/换卡/定量换新瘦身后强制全量，其余只给一行提醒。
    const rolePick = roleForWake(key, { forceFull: isFreshRotation });
    if (activeRole) {
      log(`[role] 唤醒提示词：${rolePick.full ? `全量角色卡（${rolePick.text.length} 字符）` : '一行提醒'}「${activeRole}」（${key}）`);
    }
    const roleLine = activeRole
      ? (rolePick.full
        ? `【当前角色】${activeRole}\n【角色卡 —— 以下是你的设定，必须按它说话，不要复述这份卡】\n${rolePick.text || '（角色卡为空，按仿真提示词行动）'}\n【角色卡结束】\n\n`
        : `${rolePick.text}\n\n`)
      : '';
    const identityLine = selfIdentityTextV2();
    const st = getSocialV2State(key);
    const tokenLine = `【会话令牌】${st.agentToken}（调用二代状态工具时请在参数中带上此令牌）\n\n`;
    const contextQuery = extractContextQueryV2(st);
    const memoryText = formatMemoryV2(st, contextQuery);
    const memoryLine = memoryText ? `${memoryText}\n\n` : '';
    const ctxCfg = cfg.socialV2?.context ?? {};
    let crossGroupLine = '';
    if (isPrivateSessionKey(key) && ctxCfg.privateReadGroupMemory !== false) {
      const groupEntries = [];
      for (const [gKey, gState] of socialV2.conversations.entries()) {
        if (!isGroupSessionKey(gKey) || !gState) continue;
        const gParsed = parsePlatformKey(gKey);
        if (!gParsed || !allowed('group', gParsed.id, cfg, gParsed.platform)) continue;
        groupEntries.push({ key: gKey, state: gState });
      }
      const crossText = buildPrivateCrossGroupMemory({
        privateKey: key,
        isOwner: isOwnerQqSessionKey(key),
        groupEntries,
        contextQuery,
        sanitize: sanitizeUntrustedText,
        maxGroups: Number(ctxCfg.privateReadGroupMaxGroups) || 3,
        maxMessages: Number(ctxCfg.privateReadGroupMaxMessages) || 4,
        maxChars: Number(ctxCfg.privateReadGroupMaxChars) || 900,
      });
      if (crossText) crossGroupLine = `${crossText}\n\n`;
    }
    const sharedMemLine = sharedMemory.buildPromptInjection({
      isOwnerSession: isOwnerQqSessionKey(key),
      isGroupSession: isGroupSessionKey(key),
      contextQuery,
    });
    const lastIncomingMsg = [...(Array.isArray(st.recentMessages) ? st.recentMessages : [])].reverse().find((m) => m && !m.isSelf);
    const sqliteMemText = (cfg.socialV2?.memoryV2?.enabled !== false)
      ? sqliteMemory.buildPromptInjection({
        scope: key,
        query: contextQuery,
        speakerId: lastIncomingMsg ? String(lastIncomingMsg.userId ?? lastIncomingMsg.senderId ?? '') : '',
        maxChars: Number(cfg.socialV2?.memoryV2?.injectMaxChars) || 420,
        recordTrace: true,
        precomputedFacts,
      })
      : '';
    const sqliteMemLine = sqliteMemText ? `${sqliteMemText}\n\n` : '';
    const affectionGuideLine = (
      cfg.socialV2?.memoryV2?.enabled !== false
      && cfg.socialV2?.affection?.enabled !== false
      && cfg.socialV2?.affection?.llmEvalEnabled !== false
    )
      ? '【三维六级好感度(-20~100)】关系分 不喜/正常/熟悉/亲近/亲密/思慕 六级（并含信任度与亲密度），请按画像中当前关系姿态展现对应亲疏态度；若本轮对方明显暖心投缘(+1~+5)、护短守信/靠谱交心（可同时传 affectionTrustDelta +0.5~+3）、熟人善意玩梗斗嘴(0~-1且设 affectionFriendlyBanter=true)或无礼冒犯/失信(-2~-8)，可在 qq_send_message 顺带传 affectionDelta、affectionReason，且群聊务必传 affectionTarget="对方昵称或QQ号" 锁定目标防止加错人（不回文字直接潜水扣分可调 qq_adjust_affection 并传 target；普通平淡日常无需传）。\n\n'
      : '';
    // 注意：黑话表不在这里注入，deliverPromptNow 的 withSlangContext 会统一注入，
    // 避免唤醒 prompt 出现两份黑话表。
    const promptHints = resolveSessionPromptHintsV2(key);
    const participationText = promptHints.participationHintEnabled ? formatParticipationV2(st, key) : '';
    const participationLine = participationText ? `${participationText}\n\n` : '';
    const antiAiLine = '【反AI味】你不是客服：不用有求必应，可以装傻、已读乱回、拒绝推荐；少用“一绝/真管用/保证/绝对”这类词。\n\n';
    const chineseThinkingLine = cfg.socialV2?.wake?.chineseThinkingEnabled !== false
      ? '【思考语言】你的内部思考过程（thinking / reasoning）请始终使用简洁的简体中文，不要用英文长段推理。\n\n'
      : '';
    const stickerCfg = cfg.socialV2?.sticker ?? {};
    const stickerGate = stickerCfg.enabled !== false
      ? evaluateStickerTurnGate(st, stickerCfg.sendProbability, { forceNew: true })
      : { allowed: false, probability: 0 };
    const stickerLine = stickerCfg.enabled === false
      ? ''
      : (!stickerGate.allowed
        ? `【表情包频控】本轮已按控制台表情包概率设置（${Math.round(stickerGate.probability * 100)}%）设为纯文字回合，请勿调用 qq_send_sticker 或在 qq_send_message 中传 stickerId。\n\n`
        : (stickerCfg.includeInPrompt !== false
          ? `${buildStickerStrategyHint(stickerGate.probability)}\n${buildStickerContext(getVisibleStickerEntries(stickerEntries, key), stickerCfg.promptMaxStickers ?? 8, key, { contextQuery, includeBuiltin: stickerCfg.includeBuiltinStickers !== false, disabledPacks: stickerCfg.disabledPacks ?? [] })}\n\n`
          : ''));
    const kaomojiGate = evaluateKaomojiTurnGate(st, cfg.socialV2?.kaomoji, { forceNew: true });
    const kaomojiLine = `${buildKaomojiPromptLine(kaomojiGate)}\n\n`;
    const studioCfg = refImageStore.getStudioConfig({ maskSecret: false });
    const isAgyNativeStudio = studioCfg.provider === 'agy-native';
    const hasOpenAiStudio = studioCfg.provider === 'openai-compat' && Boolean(studioCfg.apiBaseUrl && studioCfg.apiKey);
    const hasComfyUiStudio = studioCfg.provider === 'comfyui' && Boolean(studioCfg.comfyuiBaseUrl);
    const hasCodexOrApi = v2ToolEnabled('codexGenerateImage') && (Boolean(resolveCodexBinary()) || hasOpenAiStudio || hasComfyUiStudio);
    const proactiveImageHint = studioCfg.proactiveStrategy === 'contextual'
      ? '；当聊到穿搭、自拍或适合配图的场景时，可主动调画图或自拍工具分享一张图（保持克制，不刷屏）'
      : '';
    const imageGenLine = (isAgyNativeStudio && v2ToolEnabled('sendGeneratedImage'))
      ? `【AI 画图与改图（AGY 原生生图）】当有人让你画图、发自拍或参考图片二创时：若当前环境提供同步 \`generate_image\` 工具请优先同步生图；若使用 \`invoke_subagent(TypeName="image-generator")\` 异步生图，可先调 \`qq_send_message\` 回一句简短等待（如“稍等我画一下～”），**收到生图路径后必须立即调用 \`qq_send_generated_image(key, imagePath, token, replyToMessageId?)\` 把图实际发到 QQ，绝对不能只口头回复“画好了”而不发图！**（命中本地参考图时把对应本地路径一并传给生图工具）${proactiveImageHint}。\n\n`
      : (hasCodexOrApi
        ? `【AI 画图与改图】当有人让你用画图/生图，或参考群内某张图改图/二创时，直接调用 qq_codex_generate_image(key, prompt, token, referenceMessageIds?, shape?, replyToMessageId?) 即可一步生成并发出（无需再调 qq_send_generated_image）${proactiveImageHint}；若用 image-generator 子代理画图，收到成图路径后必须紧接着调用 \`qq_send_generated_image\` 发出，绝对不能只说“画好了”而不发图。\n\n`
        : (v2ToolEnabled('sendGeneratedImage')
          ? `【AI 画图与改图】需要画图或生成图片时，若用同步 \`generate_image\` 或异步 \`image-generator\` 子代理画完后，收到成图路径必须立即调用 \`qq_send_generated_image(key, imagePath, token)\` 实际发到 QQ，绝对不能只说“画好了”而不发图${proactiveImageHint}。\n\n`
          : ''));
    const refImageLine = (v2ToolEnabled('sendGeneratedImage') || v2ToolEnabled('codexGenerateImage'))
      ? (() => {
          const needScheduleRef = /自拍|自设|本人|穿搭|衣服|此刻|现在|在哪|日常|照片|画|生图|cat|猫猫|哈基米/i.test(contextQuery);
          const linkText = needScheduleRef ? String(agyDailySchedule.getActiveStudioLinkText() || '') : '';
          const matchQuery = [contextQuery, linkText].filter(Boolean).join('\n');
          const matchedRefs = refImageStore.matchByText(matchQuery, { maxCount: 3 });
          const hint = buildRefImagePromptHint(matchedRefs, { provider: studioCfg.provider });
          return hint ? `${hint}\n\n` : '';
        })()
      : '';
    const canStealSticker = cfg.socialV2?.sticker?.enabled !== false && v2ToolEnabled('collectSticker');
    const unreadImgIds = canStealSticker
      ? [...new Set(
          (Array.isArray(st.unread) ? st.unread : [])
            .filter((m) => m && !m.isSelf && m.messageId && (
              (Array.isArray(m.media) && m.media.some((x) => x?.kind === 'image'))
              || /\[(?:图片|动画表情|表情)\]/.test(String(m.text || m.plain || ''))
            ))
            .map((m) => String(m.messageId)),
        )].slice(-2)
      : [];
    const collectStickerHintLine = unreadImgIds.length > 0
      ? `【偷图小提醒】本轮群友发了图片/表情（messageId=${unreadImgIds.join(', ')}）：用 qq_get_message_images 看完后，如果觉得搞笑、魔性或有梗，非常鼓励顺手调一次 qq_collect_sticker(key, messageId, token, remark, tags) 偷进本群表情库，以后聊天直接拿群友的图用 qq_send_sticker 反杀/玩梗会超像活人（挑真正好玩的偷，普通截图/二维码/广告不偷，单轮最多偷 1 张）。\n\n`
      : '';
    const ttsLine = (cfg.socialV2?.voice?.tts?.enabled === true && v2ToolEnabled('sendVoice'))
      ? '【语音条回复】你可以调用 qq_speak(key, token, text, throughSeq) 把口语短句直接念成 QQ 语音条发出去并同步收尾（适合撒娇、晚安、玩梗或对方要求发语音时偶尔使用，每次 10~45 字口语，勿写括号动作与表情符号，不要每轮刷屏）。\n\n'
      : '';
    const reminderLine = v2ToolEnabled('reminders')
      ? '【持久化闹钟/定时提醒】当对方让你「每天/工作日/某天几点叫起床或提醒某事」时，调用 `qq_reminder_add(key, token, scheduleType="daily|weekdays|once", time="HH:MM", message)`（配套 `qq_reminder_list` / `qq_reminder_remove`），写入跨会话持久化闹钟（重启、换窗均不丢失）。\n\n'
      : '';
    const musicLine = v2ToolEnabled('music')
      ? '【听歌与点歌】当消息里出现网易云音乐 / QQ 音乐链接、短链或 `[音乐分享 | ...]` 卡片时，先调 `music_listen(target, audioUrl?, token)` 获取双语歌词、封面、热评与受控音轨 `audio.filePath`，若 `audio.available` 为 true 则紧接着调 `read_file(Path=audio.filePath)` 真用耳朵听旋律、唱腔和编曲后再聊；想主动推歌/点歌时直接调 `qq_share_music(key, token, target="歌名 歌手", comment?, throughSeq?)` 一步发出音乐卡片。\n\n'
      : '';
    const preSleepEnabled = cfg.socialV2?.wake?.preSleepWaitEnabled === true && !isPrivateSessionKey(key);
    const preSleepMs = Math.max(0, Number(cfg.socialV2?.wake?.preSleepWaitMs) || 300000);
    const proactiveLine = promptHints.proactiveHintEnabled
      ? '【积极性】群里有你能接的话题就自然接一句；群友互聊、没你插嘴余地或没话可说时直接标已读潜水。\n\n'
      : '';
    const lastMsg = [...(Array.isArray(st.recentMessages) ? st.recentMessages : [])].reverse().find((m) => m && !m.isSelf);
    const lastMsgUnfinished = Boolean(lastMsg && looksLikeUnfinished(String(lastMsg.tail || lastMsg.plain || lastMsg.text || '')));
    const replyTiming = replyTimingV2(st);
    const replyLine = (replyTiming.remainingQuietMs > 2000 && (preSleepEnabled || lastMsgUnfinished))
      ? `【首回复节奏】对方话似乎没说完，如需等对方补完可调 qq_wait_for_messages(purpose="reply", quietMs=${replyTiming.quietMs})；若意思已清楚请直接处理。\n\n`
      : '【首回复节奏】无需调用 qq_wait_for_messages 等待，请直接处理消息并一步收尾！\n\n';
    const stickerStepDesc = stickerGate.allowed
      ? '与可选 `stickerId`，1 次调用同步完成「发文字 + 配表情 + 标已读收尾」'
      : '，1 次调用同步完成「发文字 + 标已读收尾」（本轮不附带表情包）';
    const preSleepDurationLabel = preSleepMs < 60000
      ? `${Math.max(1, Math.round(preSleepMs / 1000))} 秒`
      : `${Math.round((preSleepMs / 60000) * 10) / 10} 分钟`;
    const preSleepLine = preSleepEnabled
      ? `【沉睡前强制等待】这是决定潜水收尾时的步骤，不是首回复的前置条件。除非对方明确说“不聊了/晚安/下了/拜拜”等结束语，否则每次设置潜水/下一次唤醒前，必须先调用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成一次沉睡前观察；回复前 purpose="reply" 的短静默不能代替这次完整观察。若 ${preSleepDurationLabel}内没人说话，返回 preSleepWaitSatisfied=true，可以设置下一次唤醒并沉睡；若期间有人发新消息，先查看返回的 newMessages——判断不需要你参与就可以直接沉睡，若你选择参与回复，则下次想睡时需要重新等待观察窗口。\n\n`
      : `【一步极速省流协议】① 发言时必须在 \`qq_send_message\` 中直接传入 \`throughSeq\`（取下方快照的 \`readThroughSeq\`）${stickerStepDesc}，严禁发完后再单独调 \`qq_mark_read\`！② 决定不发言潜水时，直接调 1 次 \`qq_mark_read(throughSeq)\` 即可结束回合，**严禁调用 \`qq_wait_for_messages\` 长等待蹲守**！③ 工具收尾完成后立即停止输出，**严禁在普通文本中输出任何行动总结或状态汇报**！\n\n`;
    const lastAiMin = st.lastAiReplyAt ? Math.max(0, Math.round((Date.now() - Number(st.lastAiReplyAt)) / 60000)) : null;
    const statusBits = [`未读 ${(st.unread || []).length} 条`];
    if (lastMsg) {
      const lastAgo = describeAge(lastMsg.time, Date.now());
      statusBits.push(`最近一条来自 ${sanitizeUntrustedText(lastMsg.sender || '未知')}${lastAgo ? `（${lastAgo} 前）` : ''}：${truncateText(sanitizeUntrustedText(String(lastMsg.text || lastMsg.plain || '')), 30)}`);
    }
    if (lastMsgUnfinished) statusBits.push('对方可能没说完');
    if (lastAiMin != null) statusBits.push(`你上次发言 ${lastAiMin} 分钟前`);
    const statusLine = `【此刻状态】${statusBits.join('；')}\n\n`;
    const companionText = companionState.buildPromptLine();
    const companionLine = companionText ? `${companionText}\n\n` : '';
    const scheduleText = agyDailySchedule.buildPromptInjection(key);
    const scheduleLine = scheduleText ? `${scheduleText}\n\n` : '';
    const groupStyleText = isGroupSessionKey(key) ? groupStyleManager.buildPromptInjection(key) : '';
    const groupStyleLine = groupStyleText ? `${groupStyleText}\n\n` : '';
    const wc = st.wakeConfig || {};
    const wcTr = wc.triggers || {};
    const wcMode = wc.mode === 'active' ? '活跃' : '潜水';
    const wcTime = wc.infinite ? '无限' : (wc.sleepUntil && Number.isFinite(Date.parse(wc.sleepUntil)) ? `有限至 ${new Date(wc.sleepUntil).toLocaleString()}` : '未设时间');
    const wcTriggers = [];
    if (wcTr.atMention) wcTriggers.push('@');
    if (wcTr.nameMention) wcTriggers.push('名字');
    if (Array.isArray(wcTr.keywords) && wcTr.keywords.length) wcTriggers.push('关键词');
    if (wcTr.question) wcTriggers.push('提问');
    if (wcTr.poke) wcTriggers.push('拍一拍');
    if (Array.isArray(wcTr.speakerIds) && wcTr.speakerIds.length) wcTriggers.push(`指定成员(${wcTr.speakerIds.length}:${wcTr.speakerIds.join(',')})`);
    if (wcTr.anyMessage) wcTriggers.push('任意消息');
    if (Number(wcTr.probability) > 0) wcTriggers.push(`概率${wcTr.probability}`);
    const wakeLine = `【当前唤醒】${wcMode}，${wcTime}${wcTriggers.length ? `；触发：${wcTriggers.join('/')}` : ''}\n\n`;
    // 操作者预写的「初始提示词」（圈子主题/群内氛围等）：**只在首次唤醒**注入。
    // 放在最前面几段（角色/令牌之后）而不是末尾，是为了让它在长 prompt 里足够显眼；
    // 后续唤醒不再带它 —— 那时它已经在这条 DSH 会话的上下文里了。
    const initialPromptText = (reason === 'bootstrap' || isFreshRotation) ? formatInitialPromptV2(key) : '';
    const initialPromptLine = initialPromptText ? `${initialPromptText}\n\n` : '';
    const effCgForKey = resolveEffectiveContextGuard(cfg.agy?.contextGuard, key);
    const carryoverLine = isFreshRotation
      ? buildCarryoverDigestV2(st, effCgForKey.carryoverMessages ?? 14)
      : '';
    // 时间感放在 base 的最末尾：紧接着就是【唤醒】原因与行动指令，位置最显眼。
    // 管理员私聊主动搭话与事件闹钟自带精确北京时间摘要，避免原版群聊“超过 120 分钟默认不回”规则冲突。
    const skipLegacyTimeSense = isOwnerQqSessionKey(key) && (reason === 'proactiveCheck' || reason === 'ownerEventAlarm' || reason === 'ownerMorningAlarm');
    const timeSenseLine = skipLegacyTimeSense ? '' : buildTimeSenseLine(st);
    const ownerProactiveGuideLine = isOwnerQqSessionKey(key)
      ? buildOwnerProactiveToolGuide(getOwnerProactiveSchedule(), ensureOwnerProactiveState(st))
      : '';
    const base = roleLine + identityLine + tokenLine + initialPromptLine + antiAiLine + chineseThinkingLine + proactiveLine + stickerLine + collectStickerHintLine + kaomojiLine + imageGenLine + refImageLine + ttsLine + reminderLine + musicLine + replyLine + companionLine + scheduleLine + groupStyleLine + statusLine + wakeLine + sharedMemLine + sqliteMemLine + affectionGuideLine + memoryLine + crossGroupLine + carryoverLine + participationLine + preSleepLine + ownerProactiveGuideLine + timeSenseLine;
    // 唤醒原因里的那条消息本身多旧：`atMention@seq194` 这种形态能反查到原消息。
    const triggeredSeq = wakeReasonSeq(reason);
    const triggeredMsg = triggeredSeq ? findV2MessageBySeq(st, triggeredSeq) : null;
    const triggeredAgo = triggeredMsg ? describeAge(triggeredMsg.time, Date.now()) : '';
    const triggeredLine = triggeredAgo ? `（触发这条是 ${triggeredAgo} 前发的${triggeredMsg?.sender ? `，来自「${triggeredMsg.sender}」` : ''}，不是刚刚）` : '';
    let resultPrompt = '';
    if (reason === 'bootstrap') {
      if (!preSleepEnabled) {
        resultPrompt = `${base}【引导唤醒】你已接入 QQ 会话 ${key}（二代仿真模式，文本不会自动转发，所有发言与标读均通过工具一步完成）。\n上方已给出你的角色设定与状态，下方已附带【本次消息快照】：若需要回应，直接调用 qq_send_message 并带上 throughSeq 一步完成回复与收尾；若无需回应，直接调用 qq_mark_read(throughSeq) 结束回合（无需额外调用 qq_get_prompt 或 qq_set_wake_config）。`;
      } else {
        resultPrompt = `${base}【引导唤醒】你已接入 QQ 会话 ${key}。\n当前是二代仿真模式：你的文本输出不会自动发送到 QQ，所有发言必须通过工具完成。\n请先调用 qq_get_prompt 查看角色、推荐值、可用工具和状态；有待回应的消息先按首回复节奏处理，最后才用 qq_set_wake_config 设置你希望如何被唤醒。`;
      }
    } else if (reason === 'timeout') {
      resultPrompt = `${base}【唤醒】${key}\n原因：你设置的有限潜水时间已到；在你规定的时间内没有任何一项条件被触发，只是因为时间到了所以你被唤醒。\n你可以查看消息，或继续设置新的唤醒条件。`;
    } else if (reason === 'replyCheck') {
      const checkTail = preSleepEnabled
        ? `先调用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成沉睡前观察后再收尾。`
        : '直接调用 qq_mark_read(throughSeq) 一步收尾结束回合（严禁输出总结文字）。';
      resultPrompt = `${base}【回复检查】${key}\n原因：你刚刚发送过消息，现在回来检查是否有人回复。\n已有回复时直接处理；如果没人回你，不用硬补一句，${checkTail}`;
    } else if (reason === 'proactiveCheck') {
      if (isOwnerQqSessionKey(key)) {
        const sched = getOwnerProactiveSchedule();
        const op = ensureOwnerProactiveState(st);
        const nowTs = Date.now();
        const resolved = resolveOwnerProactiveSlot(sched, nowTs);
        const isTempActive = resolved.tierKey === 'sleep' && op.tempActiveUntil > nowTs;
        const effTierKey = isTempActive ? sched.daytimeUnlockTier : resolved.tierKey;
        const effTierCfg = sched.tiers[effTierKey] || sched.tiers.mid;
        const lastChatTime = Math.max(Number(op.lastChatTime) || 0, Number(st.lastIncomingAt) || 0, Number(st.lastAiReplyAt) || 0);
        const ownerDirective = buildOwnerProactivePrompt({
          nowTs,
          slotName: resolved.slot.name,
          tierLabel: effTierCfg.label,
          isTempActive,
          lastChatTime,
          lastOwnerAt: Number(st.lastIncomingAt) || 0,
          lastAiAt: Number(st.lastAiReplyAt) || 0,
          recentMessages: st.recentMessages,
        });
        resultPrompt = `${base}${ownerDirective}`;
      } else if (isPrivateSessionKey(key)) {
        resultPrompt = `${base}【主动机会】${key}\n原因：你和管理员已经有一段时间没私聊了，这是一次你可以主动发消息找他搭话的机会。\n可以自然问候近况、顺口聊聊【跨端共享记忆】里他刚忙完的事、或者分享一个刚想到的趣事/吐槽，像熟悉室友发 1~2 条简短手机消息（可配一张贴切表情包）；不要端着也不要写长文，如果确实没什么好聊也可以直接 qq_mark_read 安静收尾。`;
      } else {
        resultPrompt = `${base}【主动机会】${key}\n原因：群里已经安静了一段时间，这是一次你可以主动冒泡的机会。\n优先主动开个话题、追问上次没聊完的事、分享一个刚想到的想法；如果一时想不到，可以用 mcp__web-search-safe__web_search 搜一下当前热点/时事/网络热梗，再结合记忆里的群友兴趣挑一个自然角度。只要内容自然，就大胆开口；如果实在没话想说，再安静收尾（qq_mark_read 或 qq_set_wake_config）。`;
      }
    } else if (reason === 'ownerEventAlarm' || reason === 'ownerMorningAlarm') {
      const op = ensureOwnerProactiveState(st);
      const nowTs = Date.now();
      const targetAlarm = (op.eventAlarms || []).find((a) => a.id === op.pendingAlarmId)
        || (op.eventAlarms || []).find((a) => a.status === 'active')
        || normalizeOwnerEventAlarm({ kind: 'morning', tier: 'low', title: '早安催醒', nagCount: 1 }, getOwnerProactiveSchedule());
      const lastChatTime = Math.max(Number(op.lastChatTime) || 0, Number(st.lastIncomingAt) || 0, Number(st.lastAiReplyAt) || 0);
      const alarmDirective = buildOwnerAlarmPrompt({
        alarm: targetAlarm,
        nowTs,
        lastChatTime,
        lastOwnerAt: Number(st.lastIncomingAt) || 0,
        lastAiAt: Number(st.lastAiReplyAt) || 0,
        recentMessages: st.recentMessages,
      });
      resultPrompt = `${base}${alarmDirective}`;
    } else if (reason === 'poke') {
      resultPrompt = `${base}【唤醒】${key}\n原因：有人拍了一拍（可能拍了你，也可能拍了别人）。\n先看未读/最近消息里的 [拍一拍] 事件：如果是拍你，可以自然回应一句，也可以用 qq_send_poke 回一个拍一拍；如果是拍别人，觉得有趣也可以接梗。除了回应，偶尔也可以主动戳一下正在聊的人/熟人，像真人手贱/提醒/逗一下，但别频繁。不想接就安静收尾（qq_mark_read 或 qq_set_wake_config）。`;
    } else if (reason === 'group_increase') {
      resultPrompt = `${base}【唤醒】${key}\n原因：有新成员加入群聊。\n查看未读消息里的 [新人入群] 事件，用符合人设的简短语气欢迎一下新人（并用 throughSeq 一步收尾）；若群里刚好冷场或不想插话，也可 qq_mark_read 收尾。`;
    } else if (reason === 'fact_check' || reason === 'fact_check_auto') {
      const pendingFc = pendingFactCheckByKey.get(key);
      const recentUnread = Array.isArray(st.unread) ? st.unread.slice(-5) : [];
      const recentFwdIds = [...new Set(recentUnread.flatMap((m) => (Array.isArray(m?.forwardIds) ? m.forwardIds : [])))];
      const recentHasMedia = recentUnread.some((m) => m?.hasMedia || (Array.isArray(m?.media) && m.media.length > 0));
      const directiveText = pendingFc?.directive || buildFactCheckDirective({
        mode: reason === 'fact_check_auto' ? 'auto' : 'manual',
        sender: '群友',
        hasForward: recentFwdIds.length > 0,
        forwardIds: recentFwdIds,
        hasMedia: recentHasMedia,
      });
      resultPrompt = `${base}【唤醒 · 基米求真任务】${key}\n原因：${reason}\n${directiveText}`;
    } else if (/^(?:ncmSoloOpen|ncm_solo_open)\b/i.test(reason)) {
      const ev = pendingNcmEventByKey.get(key) || null;
      pendingNcmEventByKey.delete(key);
      const bjFmt = (ts) => (ts ? new Date(Number(ts) + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 19) : '未知');
      const trackFact = ev?.track?.title ? `；本机当前曲目：《${ev.track.title}》${ev.track.artist ? ` - ${ev.track.artist}` : ''}` : '';
      resultPrompt = `${base}【唤醒 · 网易云客观事件】${key}\n客观事实：当前北京时间 ${bjFmt(Date.now())}；上次与主人聊天时间 ${st.lastIncomingAt ? bjFmt(st.lastIncomingAt) : '无近期记录'}；主人刚刚于北京时间 ${bjFmt(ev?.openedAt || Date.now())} 打开了本机网易云音乐客户端（当前尚未在一起听房间中${trackFact}）。\n请结合当前作息时段、上次聊天语境（例如是否刚说过晚安或正在忙碌）以及你的人设自主决定是否主动发消息（或调用 ncm_room_join 创建一起听房间邀请主人）；若判断不宜打扰，直接仅输出单个句号「。」安静结束本轮。`;
    } else if (/^(?:ncmTrackChange|ncm_track_change|ncmInviteAuto|ncm_invite_auto)\b/i.test(reason)) {
      const ev = pendingNcmEventByKey.get(key) || null;
      pendingNcmEventByKey.delete(key);
      const rm = ev?.room || ncmTogether.getState()?.room || {};
      const card = ev?.cachedCard || (rm.songId ? ncmTogether.getSongCard(rm.songId) : null);
      const cacheGuide = card
        ? `该曲目已命中 Song ID(${rm.songId}) 永久听感卡片缓存（曲风：${card.style || '未知'}；氛围：${card.mood || '未知'}；摘要：${card.summary || card.highlights || '已缓存'}），无需再拉取音频（0 音频消耗），可直接用 ncm_room_status / ncm_get_lyrics 看当前秒数歌词并决定是否和主人聊两句。`
        : `该曲目 Song ID(${rm.songId || '未知'}) 尚未缓存听感卡片，可调用 ncm_analyze_track(songId="${rm.songId || ''}") 拉取高潮 30 秒试听音频并用 read_file 收听，随后用 save_card 永久保存卡片。`;
      resultPrompt = `${base}【唤醒 · 网易云一起听切歌同步】${key}\n当前房间正在播放：《${rm.name || '未知曲目'}》 - ${rm.artist || '未知歌手'}（Song ID: ${rm.songId || '未知'}）。\n${cacheGuide}\n你有真正想分享的听感再自然发消息；若只想安静陪听不打断，直接仅输出单个句号「。」结束本轮。`;
    } else {
      const finishGuide = preSleepEnabled
        ? '决定潜水前必须按上面的【沉睡前强制等待】先等够观察窗口。'
        : '发言请优先用 qq_send_message 带上 throughSeq 一步完成收尾；不发言直接调 qq_mark_read(throughSeq) 结束回合，结束后请仅输出单个句号「。」结束本轮（不要输出任何总结文字）。';
      resultPrompt = `${base}【唤醒】${key}\n原因：${reason}${triggeredLine}\n【行动前】先看下方【本次消息快照】：有没有人直接找你？你有没有真正想说的？\n【引用：只在必要时用】只有指向非最新消息时才传 replyToMessageId，其他情况不要引用。\n${finishGuide}`;
    }
    if (auditSections && typeof auditSections === 'object') {
      const tailLen = Math.max(0, resultPrompt.length - base.length);
      const guideParts = identityLine + tokenLine + initialPromptLine + antiAiLine + proactiveLine + imageGenLine + replyLine + statusLine + wakeLine + participationLine + preSleepLine + timeSenseLine + resultPrompt.slice(resultPrompt.length - tailLen);
      auditSections.role = roleLine;
      auditSections.sqliteMemory = sqliteMemLine;
      auditSections.sharedMemory = sharedMemLine;
      auditSections.legacyMemory = memoryLine + crossGroupLine + carryoverLine;
      auditSections.stickers = stickerLine + collectStickerHintLine;
      auditSections.systemGuide = guideParts;
    }
    return resultPrompt;
  }

  function buildWakeReminderPromptV2(key) {
    const activeRole = resolveSessionRole(key);
    const roleLine = activeRole
      ? `【当前角色】${activeRole}（继续按角色卡说话）\n\n`
      : '';
    const identityLine = selfIdentityTextV2();
    const st = getSocialV2State(key);
    const tokenLine = buildV2TargetTokenHeader(key, st.agentToken);
    const preSleepEnabled = cfg.socialV2?.wake?.preSleepWaitEnabled === true && !isPrivateSessionKey(key);
    const preSleepMs = Math.max(0, Number(cfg.socialV2?.wake?.preSleepWaitMs) || 300000);
    const waitNote = preSleepEnabled
      ? `注意：设置潜水前先用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成沉睡前观察。`
      : '收尾工具调用成功后请仅输出单个句号「。」结束本轮，不要输出任何总结文字。';
    return `${roleLine}${identityLine}${tokenLine}【提醒】你还没有完成回合收尾。请直接调用 qq_mark_read（传入已读水位 throughSeq）或 qq_set_wake_config 完成收尾。${waitNote}`;
  }

  async function sendWakePromptV2(key, reason) {
    if (cfg.socialV2?.enabled === false) {
      rollbackFactCheckAutoCooldown(key, reason);
      return;
    }
    if (currentMode !== 'reserved2' || socialV2.paused) {
      rollbackFactCheckAutoCooldown(key, reason);
      return;
    }
    if (!isSessionAllowedInCurrentMode(key)) {
      rollbackFactCheckAutoCooldown(key, reason);
      log(`[reserved2] 跳过唤醒 ${key}（${reason}）：会话已不在当前模式允许范围内`);
      return;
    }
    if (isGroupMutedNow(key)) {
      rollbackFactCheckAutoCooldown(key, reason);
      log(`[reserved2] 跳过唤醒 ${key}（${reason}）：该群当前处于禁言退避期`);
      return;
    }
    if ((reason === 'proactiveCheck' || reason === 'ownerEventAlarm' || reason === 'ownerMorningAlarm')
      && !proactiveTargetEnabled(key)
      && !(isOwnerQqSessionKey(key) && getSocialV2State(key)?.ownerProactive?.forceTestWake)) {
      if (isOwnerQqSessionKey(key)) {
        const stOwner = socialV2.conversations.get(key);
        if (stOwner?.ownerProactive) {
          stOwner.ownerProactive.pendingProactiveTurn = false;
          stOwner.ownerProactive.pendingProactiveTierLabel = '';
        }
      }
      rollbackFactCheckAutoCooldown(key, reason);
      return;
    }
    const st = getSocialV2State(key);
    // 防空转闸门：非定时器、非拍一拍的普通/点名消息唤醒，若此时未读列表已被上一轮顺手读空处理，直接跳过，避免 unreadCount=0 空唤醒白烧额度！
    if (!isTimerWakeReason(reason) && String(reason ?? '').split(':')[0] !== 'poke' && !(Array.isArray(st.unread) && st.unread.length > 0)) {
      rollbackFactCheckAutoCooldown(key, reason);
      log(`[reserved2] 跳过空唤醒 ${key}（${reason}）：当前无未读消息 (unreadCount=0)`);
      return;
    }
    if (extensionManager) {
      const wakeHook = await extensionManager.runHook('onBeforeWake', {
        sessionKey: key,
        reason,
        unreadCount: Array.isArray(st.unread) ? st.unread.length : 0,
      });
      if (wakeHook?.skip) {
        rollbackFactCheckAutoCooldown(key, reason);
        log(`[extensions] 扩展钩子跳过唤醒 ${key}（${reason}）`);
        return;
      }
    }
    // 防重入：如果该会话已经有一个 DSH turn 在进行中（AI 正在思考/调用工具），
    // 或已有排队/在途 prompt，则不再投递新的候选唤醒，避免“思维链进行中又塞入一个 question 唤醒”。
    if (isConversationBusyV2(key, st)) {
      if (!Array.isArray(st.pendingWakeReasons)) st.pendingWakeReasons = [];
      const seq = st.lastUnreadSeq || 0;
      if (!st.pendingWakeReasons.some((r) => r && r.reason === reason && r.seq === seq)) {
        st.pendingWakeReasons.push({ reason, seq });
        // 有界队列：最多保留 20 条，防止消息洪峰下无限增长。
        if (st.pendingWakeReasons.length > 20) {
          const evicted = st.pendingWakeReasons.splice(0, st.pendingWakeReasons.length - 20);
          if (evicted.some((e) => e?.reason === 'fact_check_auto') && !st.pendingWakeReasons.some((e) => e?.reason === 'fact_check_auto')) {
            rollbackFactCheckAutoCooldown(key, 'fact_check_auto');
          }
        }
      }
      log(`[reserved2] 会话繁忙，暂存唤醒原因 ${key}（${reason}@seq${seq}，原因=${busyReasonV2(key, st)}）`);
      return;
    }
    // 唤醒频率硬限制：超限则**延后重试**，不能直接丢弃。直接 return 的后果：
    //   · timeout 唤醒时 setupSleepTimerV2 已经清空 sleepTimer，丢弃后这个会话会停在
    //     「infinite=false、sleepUntil 已过期、没有任何定时器」的静默态，除非重启或
    //     主动机会兜底（默认 30~90 分钟）才可能恢复；
    //   · @/提问被丢弃则要等下一条消息才可能再唤醒。
    // 重试仍然遵守限频（等到窗口腾出位置），只是把「这一枪」补回来。
    const now = Date.now();
    const maxPerMinute = Number(cfg.socialV2?.wake?.maxWakePerMinute) || 0;
    const groupMaxHour = Number(st.wakeConfig?.maxWakePerHour) || 0;
    const maxPerHour = groupMaxHour > 0 ? groupMaxHour : (Number(cfg.socialV2?.wake?.maxWakePerHour) || 0);
    // 区分常规自动唤醒（随机插嘴/关键词/主动搭话）与直接点名唤醒（@/引用/叫名字/拍一拍/私聊）：
    // 即使常规自动唤醒用满了小时限额，被群友直接 @ 或叫名字时仍单独放宽通道，避免“连 @ 都哑火”。
    const isDirectWake = isPrivateSessionKey(key)
      || isDirectedWakeReason(reason)
      || /^(?:quote|bootstrap)\b/i.test(String(reason || ''));
    const effMaxPerMinute = isDirectWake
      ? (maxPerMinute > 0 ? Math.max(maxPerMinute, 2) : 0)
      : maxPerMinute;
    const effMaxPerHour = isDirectWake
      ? (maxPerHour > 0 ? Math.max(maxPerHour * 3, 60) : 0)
      : maxPerHour;
    const recentMinute = (st.wakeTimes || []).filter((t) => now - t < 60000).length;
    const recentHour = (st.wakeTimes || []).filter((t) => now - t < 3600000).length;
    if ((effMaxPerMinute > 0 && recentMinute >= effMaxPerMinute) || (effMaxPerHour > 0 && recentHour >= effMaxPerHour)) {
      let retryAfterMs = 0;
      if (effMaxPerMinute > 0 && recentMinute >= effMaxPerMinute) {
        const times = (st.wakeTimes || []).filter((t) => now - t < 60000).sort((a, b) => a - b);
        if (times.length) retryAfterMs = Math.max(retryAfterMs, 60000 - (now - times[0]) + 500);
      }
      if (effMaxPerHour > 0 && recentHour >= effMaxPerHour) {
        const times = (st.wakeTimes || []).filter((t) => now - t < 3600000).sort((a, b) => a - b);
        if (times.length) retryAfterMs = Math.max(retryAfterMs, 3600000 - (now - times[0]) + 500);
      }
      // 每次只等一小段（最长 60s）：小时级限频不会一次性睡满一小时而错过中途可用的窗口。
      const waitMs = Math.min(60000, Math.max(1000, Math.round(retryAfterMs) || 5000));
      if (!st.rateLimitRetryTimer) {
        st.rateLimitRetryTimer = setTimeout(() => {
          st.rateLimitRetryTimer = null;
          // 消息类原因在重试前再确认一次：等待窗口里消息可能已被别的回合处理掉，
          // 没必要为一条已经处理过的消息再唤醒一次（定时器类原因与未读无关，不检查）。
          if (!isTimerWakeReason(reason) && !isDirectedWakeReason(reason) && !(Array.isArray(st.unread) && st.unread.length > 0)) {
            log(`[reserved2] 限频重试前发现未读已清空，跳过 ${key}（${reason}）`);
            return;
          }
          void sendWakePromptV2(key, reason).catch((error) => log(`[reserved2] 限频重试唤醒异常 ${key}:`, error?.message ?? error));
        }, waitMs);
        st.rateLimitRetryTimer.unref?.();
      }
      log(`[reserved2] ${isDirectWake ? '直接点名唤醒触发防轰炸上限' : '常规唤醒频率超限（直接 @/引用仍可唤醒）'}，${Math.round(waitMs / 1000)}s 后重试 ${key}（${reason}）`);
      return;
    }
    // Only a real new wake resets observation; skipped/busy candidates must
    // preserve the current turn's progress through its required wait window.
    if (st.rateLimitRetryTimer) {
      clearTimeout(st.rateLimitRetryTimer);
      st.rateLimitRetryTimer = null;
    }
    st.preSleepWaitSatisfiedAt = 0;
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    cancelReplyCheckV2(key); // 本次唤醒已接管，清理仍在排队的回复检查
    const wakeTime = now;
    st.wakeTimes.push(wakeTime);
    if (st.wakeTimes.length > 200) st.wakeTimes = st.wakeTimes.slice(-200);
    // 无论提前唤醒还是超时唤醒，都清理有限潜水定时器与 sleepUntil，避免状态残留/重复唤醒
    const prevSleepUntil = st.wakeConfig.sleepUntil;
    const hadFiniteSleep = !st.wakeConfig.infinite && !!prevSleepUntil && Number.isFinite(Date.parse(prevSleepUntil));
    if (st.sleepTimer) {
      clearTimeout(st.sleepTimer);
      st.sleepTimer = null;
    }
    st.wakeConfig.sleepUntil = null;
    st.wakeConfig.lastWakeAt = now;
    st.wakeConfig.wakeCount = (st.wakeConfig.wakeCount || 0) + 1;
    st.lastWakeReason = reason;
    saveSocialV2State();
    // deliverPrompt 在检测到 opts.wakeReason 时会在完成会话创建与定量换新瘦身判断后唯一构建最新唤醒提示词，
    // 避免提前预构建消耗角色卡注入去重窗口与重复查库/打日志。
    const promptText = '';
    log(`[reserved2] 唤醒 ${key}（${reason}）`);
    const rollbackWakeTime = () => {
      const idx = st.wakeTimes.lastIndexOf(wakeTime);
      if (idx >= 0) st.wakeTimes.splice(idx, 1);
      saveSocialV2State();
    };
    try {
      pendingWakeKeys.add(key);
      armPendingWakeLease(key);
      const result = await deliverPrompt(key, promptText, { wakeReason: reason });
      const restoreFiniteSleep = () => {
        if (hadFiniteSleep) {
          st.wakeConfig.sleepUntil = prevSleepUntil;
          st.wakeConfig.infinite = false;
          saveSocialV2State();
          setupSleepTimerV2(key);
        }
      };
      if (result && (result.ok === false || result.skipped === true)) {
        pendingWakeKeys.delete(key);
        disarmPendingWakeLease(key);
        rollbackWakeTime();
        rollbackFactCheckAutoCooldown(key, reason);
        restoreFiniteSleep();
        log(`[reserved2] 唤醒${result.skipped ? '已跳过' : '投递被拒'} ${key}: ${result.error || 'skipped'}`);
      } else if (result && result.queued === true) {
        // 入队而非真正在途：保留 pendingWakeKeys，等 DSH 恢复后真正投递的 turn/end 再触发收尾保护；
        // 不能在这里删除，否则补投的唤醒回合会丢失“未设置唤醒配置”的安全兜底。
        log(`[reserved2] 唤醒已入队 ${key}（${reason}），等待 DSH 恢复后补投`);
      } else {
        clearPendingFactCheckCooldown(key, reason);
      }
    } catch (error) {
      pendingWakeKeys.delete(key);
      disarmPendingWakeLease(key);
      rollbackWakeTime();
      rollbackFactCheckAutoCooldown(key, reason);
      if (hadFiniteSleep) {
        st.wakeConfig.sleepUntil = prevSleepUntil;
        st.wakeConfig.infinite = false;
        saveSocialV2State();
        setupSleepTimerV2(key);
      }
      log(`[reserved2] 唤醒投递失败 ${key}: ${error?.message ?? error}`);
    }
  }

  function cancelReplyCheckV2(key) {
    const st = socialV2.conversations.get(key);
    if (!st || !st.replyCheckTimer) return;
    clearTimeout(st.replyCheckTimer);
    st.replyCheckTimer = null;
  }

  function scheduleReplyCheckV2(key) {
    if (cfg.socialV2?.enabled === false) return;
    if (socialV2.paused || currentMode !== 'reserved2') return;
    if (resolveSessionWakeOverrideV2(key)?.preset === 'at_only') return;
    // 省流默认（preSleepWaitEnabled=false）或私聊会话下不挂 30 秒后的空检查唤醒：有人回复自然会触发新消息唤醒，避免没人回还空跑一轮大模型！
    if (cfg.socialV2?.wake?.preSleepWaitEnabled !== true || isPrivateSessionKey(key)) return;
    const rawCheckMs = Number(cfg.socialV2?.autoReplyCheckMs);
    if (Number.isFinite(rawCheckMs) && rawCheckMs <= 0) return;
    const st = getSocialV2State(key);
    // 已有真实唤醒/有限睡眠/回复检查在排队时不再重复安排，避免 AI 被连环唤醒。
    if (st.pendingWakeTimer || st.sleepTimer || st.replyCheckTimer) return;
    let delay = boundedTimerDelay(Number(cfg.socialV2?.autoReplyCheckMs) || 30000, 30000, 1000);
    const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
    const recentSelf = recent.filter((m) => m && m.isSelf && Date.now() - Number(m.time || 0) < 15000);
    const askedQuestion = recentSelf.some((m) => /[?？吗呢怎么有没有能不能]/.test(String(m.text || m.plain || '')));
    if (askedQuestion) delay = Math.round(delay * 1.5);
    if (recentSelf.length >= 3) delay = Math.round(delay * 1.3);
    delay = boundedTimerDelay(delay, 30000, 1000);
    st.replyCheckTimer = setTimeout(() => {
      st.replyCheckTimer = null;
      void sendWakePromptV2(key, 'replyCheck').catch((error) => log(`[reserved2] replyCheck 唤醒异常 ${key}:`, error?.message ?? error));
    }, delay);
    st.replyCheckTimer.unref?.();
    log(`[reserved2] 已安排回复检查唤醒 ${key}，${Math.round(delay / 1000)}s 后检查`);
  }

  /** 会话此刻算忙的具体原因（只用于日志，避免排查时只能反复重启加猜）。 */
  function busyReasonV2(key, st) {
    if (st?.pendingWakeTimer) return 'pendingWakeTimer';
    if (pendingWakeKeys.has(key)) return 'pendingWakeKey';
    const q = promptQueues.get(key);
    if (q?.running) return 'promptRunning';
    if (q && q.queue.length > 0) return 'promptQueued';
    const sid = state.sessions[key];
    if (sid) {
      const startedAt = Number(v2TurnStartAt.get(sid));
      if (Number.isFinite(startedAt) && startedAt > 0 && Date.now() - startedAt < TURN_BUSY_LEASE_MS) return 'turn';
    }
    return 'unknown';
  }

  function isConversationBusyV2(key, st) {
    if (st && st.pendingWakeTimer) return true;
    if (pendingWakeKeys.has(key)) return true;
    const q = promptQueues.get(key);
    if (q && (q.running || q.queue.length > 0)) return true;
    const sid = state.sessions[key];
    if (!sid) return false;
    // 回合只按「起始时间 + 租约」判忙，**不再**只看 Map 里有没有键：
    //   · 有 collector 但没起始时间（杂散事件重建出来的）→ 无法证明还活着，不判忙；
    //   · 起始时间超过租约（turn/end 丢了 / DSH 重启把回合丢了）→ 不判忙；
    // collector 保留，所以万一回合其实还活着，它的回复仍会被 flush，只是允许新唤醒排队。
    const startedAt = Number(v2TurnStartAt.get(sid));
    const hasTurn = Number.isFinite(startedAt) && startedAt > 0;
    const collector = collectors.has(sid);
    if (!hasTurn) return false;
    if (Date.now() - startedAt < TURN_BUSY_LEASE_MS) return true;
    if (collector && !turnLeaseNoted.has(sid)) {
      turnLeaseNoted.add(sid);
      log(`[reserved2] 回合判忙租约已过期（${sid}，起始 ${Math.round((Date.now() - startedAt) / 60000)} 分钟前），解除忙碌；collector 保留，迟到回复仍会 flush`);
    }
    return false;
  }

  const WAKE_PRIORITY = {
    bootstrap: 120,
    admin: 120,
    reminder: 110,
    private: 100,
    fact_check: 95,
    trpg_crit: 95,
    atMention: 90,
    fact_check_auto: 90,
    question: 80,
    speaker: 75,
    nameMention: 70,
    group_increase: 65,
    keyword: 60,
    anyMessage: 50,
    replyCheck: 40,
    ncmInviteAuto: 35,
    ncm_invite_auto: 35,
    timeout: 30,
    ownerEventAlarm: 28,
    ncmSoloOpen: 27,
    ncm_solo_open: 27,
    ownerMorningAlarm: 25,
    ncmTrackChange: 22,
    ncm_track_change: 22,
    proactiveCheck: 20
  };

  // 唤醒原因可能带子类型（如 keyword:小鲸鱼、speaker:昵称），取冒号前的基名计算优先级。
  function wakePriorityV2(reason) {
    const base = String(reason ?? '').split(':')[0];
    return WAKE_PRIORITY[base] ?? 0;
  }

  // 与「未读消息」无关的唤醒原因（定时器/引导）。这些原因在会话繁忙时被暂存后，
  // 不能用「unread 里还有没有对应 seq」来判断是否还要补发 —— 那一轮很可能已经把
  // 未读全部标读了，结果就是 timeout 定时器被静默丢掉、会话停在无定时器的静默态。
  const TIMER_WAKE_REASONS = new Set(['timeout', 'replyCheck', 'proactiveCheck', 'ownerEventAlarm', 'ownerMorningAlarm', 'ncmSoloOpen', 'ncm_solo_open', 'ncmTrackChange', 'ncm_track_change', 'ncmInviteAuto', 'ncm_invite_auto', 'bootstrap', 'admin']);
  function isDirectedWakeReason(reason) {
    return ['private', 'atMention', 'nameMention', 'poke', 'fact_check', 'fact_check_auto', 'trpg_crit'].includes(String(reason ?? '').split(':')[0]);
  }

  function isTimerWakeReason(reason) {
    return TIMER_WAKE_REASONS.has(String(reason ?? '').split(':')[0]);
  }

  function armPendingWakeTimerV2(key, st, delayMs, fallbackReason) {
    if (st.pendingWakeTimer) {
      clearTimeout(st.pendingWakeTimer);
      st.pendingWakeTimer = null;
    }
    const cleanDelay = Math.max(0, delayMs);
    st.pendingWakeDeadlineAt = Date.now() + cleanDelay;
    st.pendingWakeTimer = setTimeout(() => {
      st.pendingWakeTimer = null;
      st.pendingWakeFirstAt = 0;
      st.pendingWakeDeadlineAt = 0;
      st.pendingWakeImmediateDeadlineAt = 0;
      const finalReason = st.pendingWakeReason || fallbackReason;
      st.pendingWakeReason = null;
      void sendWakePromptV2(key, finalReason).catch((error) => log(`[reserved2] 计划唤醒异常 ${key}:`, error?.message ?? error));
    }, cleanDelay);
    // 与其它 per-conversation 定时器保持一致：别让一个待唤醒定时器把进程钉住不退出。
    st.pendingWakeTimer.unref?.();
  }

  /**
   * 当对话合并处于等待期且随后收到同一对话的追加消息（即便未再次命中触发词）时，
   * 滑动顺延定时器，把等待期内的多条连发消息合并进同一次唤醒。
   */
  function resolveEffectiveMergeWaitMsV2(key, mergeCfg) {
    const isPriv = typeof isPrivateSessionKey === 'function'
      ? isPrivateSessionKey(key)
      : /^(?:(?:qq|wechat):)?private:/i.test(String(key ?? ''));
    if (!isPriv) return mergeCfg.waitMs;
    const rawPriv = cfg.socialV2?.wake?.privateMessageMergeWaitMs;
    const privNum = rawPriv !== undefined && rawPriv !== null && rawPriv !== '' ? Number(rawPriv) : 600;
    if (!Number.isFinite(privNum) || privNum <= 0) return mergeCfg.waitMs;
    const clampedPriv = Math.min(30000, Math.max(200, Math.round(privNum)));
    return Math.min(mergeCfg.waitMs, clampedPriv);
  }

  function extendPendingMessageMergeV2(key, st) {
    if (!st || !st.pendingWakeTimer || !st.pendingWakeFirstAt) return false;
    if (st.pendingWakeImmediateDeadlineAt > 0) return false;
    const mergeCfg = normalizeMessageMergeConfig(cfg.socialV2?.wake);
    if (!mergeCfg.enabled) return false;
    if (st.pendingWakeReason && !shouldApplyMessageMerge(st.pendingWakeReason)) return false;
    const effectiveWaitMs = resolveEffectiveMergeWaitMsV2(key, mergeCfg);
    const { delayMs, reset } = computeMessageMergeDelay({
      nowMs: Date.now(),
      firstMessageAt: st.pendingWakeFirstAt,
      waitMs: effectiveWaitMs,
      maxWaitMs: mergeCfg.maxWaitMs,
    });
    if (!reset) return false;
    armPendingWakeTimerV2(key, st, delayMs, st.pendingWakeReason || 'messageMerge');
    log(`[reserved2] 对话合并顺延 ${key}（补充消息），${Math.round(delayMs / 100) / 10}s 后一并唤醒`);
    return true;
  }

  function scheduleWakeV2(key, reason) {
    if (cfg.socialV2?.enabled === false) {
      rollbackFactCheckAutoCooldown(key, reason);
      return;
    }
    if (socialV2.paused) {
      rollbackFactCheckAutoCooldown(key, reason);
      return;
    }
    if (!isSessionAllowedInCurrentMode(key)) {
      rollbackFactCheckAutoCooldown(key, reason);
      log(`[reserved2] 跳过计划唤醒 ${key}（${reason}）：会话已不在当前模式允许范围内`);
      return;
    }
    const st = getSocialV2State(key);
    const isPrivWake = typeof isPrivateSessionKey === 'function'
      ? isPrivateSessionKey(key)
      : /^(?:(?:qq|wechat):)?private:/i.test(String(key ?? ''));
    const isDirectWake = isPrivWake
      || /^(?:atMention|nameMention|poke|bootstrap|admin|direct|fact_check)/i.test(String(reason || ''));
    const normalBatchMs = boundedTimerDelay(Number(st.wakeConfig?.batchWindowMs) || 2800, 2800, 1000, 3600000);
    const directBatchMs = boundedTimerDelay(
      Number(st.wakeConfig?.directBatchWindowMs ?? cfg.socialV2?.wake?.directBatchWindowMs) || 500,
      500,
      300,
      8000,
    );
    const mergeCfg = normalizeMessageMergeConfig(cfg.socialV2?.wake);
    const effectiveWaitMs = resolveEffectiveMergeWaitMsV2(key, mergeCfg);
    const useMerge = mergeCfg.enabled && shouldApplyMessageMerge(reason);
    const targetBatchMs = useMerge
      ? effectiveWaitMs
      : (isDirectWake ? Math.min(normalBatchMs, directBatchMs) : normalBatchMs);

    if (st.pendingWakeTimer) {
      // 合并窗口内已有待发送唤醒：统一由 resolveExistingWakeUpdate 基于最终胜出原因和截止时间决策
      const cur = st.pendingWakeReason || reason;
      const curWasDirect = isPrivWake || /^(?:atMention|nameMention|poke|bootstrap|admin|direct|fact_check)/i.test(String(cur || ''));
      const normalTargetMs = isDirectWake ? Math.min(normalBatchMs, directBatchMs) : normalBatchMs;
      const plan = resolveExistingWakeUpdate({
        curReason: cur,
        nextReason: reason,
        curPriority: wakePriorityV2(cur),
        nextPriority: wakePriorityV2(reason),
        nowMs: Date.now(),
        firstMessageAt: st.pendingWakeFirstAt || 0,
        deadlineAt: st.pendingWakeDeadlineAt || 0,
        immediateDeadlineAt: st.pendingWakeImmediateDeadlineAt || 0,
        mergeEnabled: mergeCfg.enabled,
        waitMs: effectiveWaitMs,
        maxWaitMs: mergeCfg.maxWaitMs,
        normalTargetMs,
        normalBatchMs,
        curIsDirect: curWasDirect,
        nextIsDirect: isDirectWake,
      });
      if (plan.finalReason !== cur) {
        st.pendingWakeReason = plan.finalReason;
        log(`[reserved2] 合并窗口内升级唤醒原因 ${key}: ${cur} -> ${plan.finalReason}`);
      }
      if ((reason === 'fact_check_auto' || cur === 'fact_check_auto') && plan.finalReason !== 'fact_check_auto') {
        rollbackFactCheckAutoCooldown(key, 'fact_check_auto');
      }
      if (plan.action === 'defer') {
        if (!st.pendingWakeFirstAt) st.pendingWakeFirstAt = Date.now();
        armPendingWakeTimerV2(key, st, plan.delayMs, plan.finalReason);
        log(`[reserved2] 对话合并顺延 ${key}（${plan.finalReason}），${Math.round(plan.delayMs / 100) / 10}s 后一并唤醒`);
      } else if (plan.action === 'shorten') {
        if (plan.resetFirstAt) st.pendingWakeFirstAt = 0;
        armPendingWakeTimerV2(key, st, plan.delayMs, plan.finalReason);
        if (plan.lockImmediate) {
          st.pendingWakeImmediateDeadlineAt = st.pendingWakeImmediateDeadlineAt > 0
            ? Math.min(st.pendingWakeImmediateDeadlineAt, st.pendingWakeDeadlineAt)
            : st.pendingWakeDeadlineAt;
        }
        log(`[reserved2] 优先唤醒提前收口 ${key}（${plan.finalReason}），缩短至 ${Math.round(plan.delayMs / 100) / 10}s`);
      } else if (plan.lockImmediate && st.pendingWakeDeadlineAt > 0) {
        st.pendingWakeImmediateDeadlineAt = st.pendingWakeImmediateDeadlineAt > 0
          ? Math.min(st.pendingWakeImmediateDeadlineAt, st.pendingWakeDeadlineAt)
          : st.pendingWakeDeadlineAt;
      }
      return;
    }
    if (isConversationBusyV2(key, st)) {
      if (!Array.isArray(st.pendingWakeReasons)) st.pendingWakeReasons = [];
      const seq = st.lastUnreadSeq || 0;
      if (!st.pendingWakeReasons.some((r) => r && r.reason === reason && r.seq === seq)) {
        st.pendingWakeReasons.push({ reason, seq });
        // 有界队列：最多保留 20 条，防止消息洪峰下无限增长。
        if (st.pendingWakeReasons.length > 20) {
          const evicted = st.pendingWakeReasons.splice(0, st.pendingWakeReasons.length - 20);
          if (evicted.some((e) => e?.reason === 'fact_check_auto') && !st.pendingWakeReasons.some((e) => e?.reason === 'fact_check_auto')) {
            rollbackFactCheckAutoCooldown(key, 'fact_check_auto');
          }
        }
      }
      log(`[reserved2] 会话繁忙，暂存唤醒原因 ${key}（${reason}@seq${seq}，原因=${busyReasonV2(key, st)}）`);
      return;
    }
    cancelReplyCheckV2(key); // 真实唤醒已接管，取消普通回复检查，避免 30s 后再补一刀
    if (st.sleepTimer) {
      clearTimeout(st.sleepTimer);
      st.sleepTimer = null;
    }
    st.pendingWakeReason = reason;
    st.pendingWakeFirstAt = useMerge ? Date.now() : 0;
    armPendingWakeTimerV2(key, st, targetBatchMs, reason);
    st.pendingWakeImmediateDeadlineAt = useMerge ? 0 : st.pendingWakeDeadlineAt;
    log(`[reserved2] 计划唤醒 ${key}（${reason}${useMerge ? '，对话合并中' : ''}），${Math.round(targetBatchMs / 100) / 10}s 后发送`);
  }

  /**
   * 回合结束后补发「繁忙期间暂存」的唤醒原因。
   *
   * 两类原因必须分开处理：
   *   · 点名类（@/名字/私聊/拍一拍）必须补发：标读只证明看过，不代表回应过；
   *     普通关键词/提问/概率类仍只在 unread 包含对应 seq 时补发；
   *   · 定时器类（timeout/replyCheck/proactiveCheck/bootstrap/admin）与未读水位无关：
   *     那一轮很可能已经把未读全部标读，用 unread 判断会让「到点唤醒」被静默吞掉 ——
   *     timeout 时 sleepTimer 已被清空，结果是会话停在「sleepUntil 已过期、无任何定时器」。
   */
  function replayPendingWakeReasonsV2(key) {
    const st = getSocialV2State(key);
    if (!Array.isArray(st.pendingWakeReasons) || !st.pendingWakeReasons.length) return null;
    const queued = st.pendingWakeReasons.splice(0, st.pendingWakeReasons.length);
    const hadFactCheckAuto = queued.some((item) => item?.reason === 'fact_check_auto');
    const relevantMsgs = [];
    const timerItems = [];

    for (const item of queued) {
      if (!item || typeof item !== 'object' || !item.reason) continue;
      if (item.reason === 'bootstrap' || item.reason === 'admin') {
        relevantMsgs.push(item);
        continue;
      }
      if (isTimerWakeReason(item.reason)) {
        timerItems.push(item);
        continue;
      }
      const stillRelevant = Array.isArray(st.unread) && st.unread.some((m) => m && Number(m.seq) >= Number(item.seq));
      if (stillRelevant) {
        relevantMsgs.push(item);
      } else {
        log(`[reserved2] ${key} 繁忙期间唤醒 ${item.reason}@seq${item.seq} 已被当前回合处理清空，跳过重复空转补发`);
      }
    }

    if (relevantMsgs.length > 0) {
      relevantMsgs.sort((a, b) => wakePriorityV2(b.reason) - wakePriorityV2(a.reason));
      const best = relevantMsgs[0];
      if (hadFactCheckAuto && best.reason !== 'fact_check_auto') {
        rollbackFactCheckAutoCooldown(key, 'fact_check_auto');
      }
      log(`[reserved2] ${key} 补发繁忙期间积压的最高优先唤醒：${best.reason}@seq${best.seq}（合并队列共 ${relevantMsgs.length} 项）`);
      scheduleWakeV2(key, best.reason);
      return { reason: best.reason, action: best.reason === 'bootstrap' || best.reason === 'admin' ? 'timer' : 'replayed' };
    }
    if (hadFactCheckAuto) {
      rollbackFactCheckAutoCooldown(key, 'fact_check_auto');
    }

    const lastTimer = timerItems[timerItems.length - 1];
    if (!lastTimer) return null;
    if (lastTimer.reason === 'timeout') {
      log(`[reserved2] ${key} 补收繁忙期间到期的潜水定时器`);
      setupSleepTimerV2(key);
    } else if (lastTimer.reason === 'replyCheck') {
      log(`[reserved2] ${key} 补排繁忙期间的回复检查`);
      scheduleReplyCheckV2(key);
    } else if (lastTimer.reason === 'proactiveCheck') {
      log(`[reserved2] ${key} 繁忙期间的主动机会已过期，跳过补发`);
    } else {
      log(`[reserved2] ${key} 补发繁忙期间积压的唤醒：${lastTimer.reason}`);
      scheduleWakeV2(key, lastTimer.reason);
    }
    return { reason: lastTimer.reason, action: 'timer' };
  }

  function setupSleepTimerV2(key) {
    if (cfg.socialV2?.enabled === false) return;
    if (!isSessionAllowedInCurrentMode(key)) return;
    const st = getSocialV2State(key);
    cancelReplyCheckV2(key);
    if (st.sleepTimer) {
      clearTimeout(st.sleepTimer);
      st.sleepTimer = null;
    }
    // 有限定时潜水闹钟已移除：统一保持无限潜水 + 条件触发，不再挂载定时空唤醒。
    if (st.wakeConfig && (!st.wakeConfig.infinite || st.wakeConfig.sleepUntil)) {
      st.wakeConfig.infinite = true;
      st.wakeConfig.sleepUntil = null;
    }
  }

  function cancelProactiveCheckV2(key) {
    const st = socialV2.conversations.get(key);
    if (!st || !st.proactiveTimer) return;
    clearTimeout(st.proactiveTimer);
    st.proactiveTimer = null;
  }

  function isGroupInProactiveSelection(parsed) {
    if (!parsed || parsed.kind !== 'group') return false;
    const list = Array.isArray(cfg.proactiveGroupIds) ? cfg.proactiveGroupIds : [];
    const scoped = `${parsed.platform}:group:${parsed.id}`;
    return list.some((entry) => {
      const s = String(entry ?? '').trim().toLowerCase();
      if (s === scoped) return true;
      return parsed.platform === 'qq' && s === parsed.id;
    });
  }

  function proactiveTargetEnabled(key) {
    const p = cfg.socialV2?.proactive;
    const parsed = parsePlatformKey(key);
    if (!parsed) return false;
    if (parsed.kind === 'private') {
      return p?.ownerPrivateEnabled === true && isOwnerQqSessionKey(key);
    }
    if (parsed.kind !== 'group' || p?.enabled !== true) return false;
    if (resolveSessionWakeOverrideV2(key)?.proactiveDisabled) return false;
    if (!isGroupInProactiveSelection(parsed)) return false;
    return isSessionAllowedInCurrentMode(key);
  }

  function syncProactiveTimersV2() {
    if (cfg.socialV2?.proactive?.enabled === true) {
      for (const rawEntry of (Array.isArray(cfg.proactiveGroupIds) ? cfg.proactiveGroupIds : [])) {
        const s = String(rawEntry ?? '').trim();
        if (!s) continue;
        const targetKey = /^\d+$/.test(s) ? convKey('group', s, 'qq') : s;
        scheduleProactiveCheckV2(targetKey);
      }
    }
    if (cfg.socialV2?.proactive?.ownerPrivateEnabled === true && cfg.ownerQQ) {
      scheduleProactiveCheckV2(convKey('private', cfg.ownerQQ, 'qq'));
    }
  }

  function getOwnerProactiveSchedule() {
    return normalizeOwnerProactiveSchedule(cfg.socialV2?.proactive?.ownerSchedule);
  }

  function ensureOwnerProactiveState(st) {
    if (!st.ownerProactive || typeof st.ownerProactive !== 'object') {
      st.ownerProactive = normalizeOwnerProactiveState();
    }
    if (!Array.isArray(st.ownerProactive.logs)) st.ownerProactive.logs = [];
    if (!Array.isArray(st.ownerProactive.eventAlarms)) st.ownerProactive.eventAlarms = [];
    if (!(st.ownerAlarmTimers instanceof Map)) st.ownerAlarmTimers = new Map();
    return st.ownerProactive;
  }

  function pushOwnerProactiveLog(st, message) {
    const op = ensureOwnerProactiveState(st);
    const bj = getBeijingTimeParts(Date.now());
    const line = `[${bj.hhmm}] ${String(message || '').trim()}`;
    op.logs.push({ ts: Date.now(), time: bj.hhmm, text: line });
    if (op.logs.length > 60) op.logs.splice(0, op.logs.length - 60);
    log(`[ownerProactive] ${line}`);
    saveSocialV2State();
    return line;
  }

  function clearOwnerWakeUpTimer(st) {
    if (st && st.ownerWakeUpTimer) {
      clearTimeout(st.ownerWakeUpTimer);
      st.ownerWakeUpTimer = null;
    }
  }

  function clearOwnerAlarmTimers(st) {
    if (st?.ownerAlarmTimers instanceof Map) {
      for (const timer of st.ownerAlarmTimers.values()) clearTimeout(timer);
      st.ownerAlarmTimers.clear();
    }
  }

  function clearOwnerProactiveTimerOnly(st) {
    if (st && st.proactiveTimer) {
      clearTimeout(st.proactiveTimer);
      st.proactiveTimer = null;
    }
    if (st?.ownerProactive) st.ownerProactive.proactiveNextAt = 0;
  }

  function getOwnerPrivateSessionKey() {
    if (!cfg.ownerQQ) return '';
    return convKey('private', cfg.ownerQQ, 'qq');
  }

  /** 解析北京时间 HH:MM 或 YYYY-MM-DD HH:MM 为目标时间戳 */
  function parseBeijingTargetTime(rawStr, now = Date.now()) {
    const s = String(rawStr || '').trim();
    if (!s) return 0;
    const fullM = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{1,2})$/.exec(s);
    if (fullM) {
      const ts = Date.UTC(Number(fullM[1]), Number(fullM[2]) - 1, Number(fullM[3]), Number(fullM[4]) - 8, Number(fullM[5]), 0);
      return Number.isFinite(ts) ? ts : 0;
    }
    const hm = /^(\d{1,2}):(\d{1,2})$/.exec(s);
    if (hm) {
      const h = Math.min(23, Math.max(0, Number(hm[1])));
      const m = Math.min(59, Math.max(0, Number(hm[2])));
      const bj = getBeijingTimeParts(now);
      let ts = Date.UTC(bj.year, bj.month - 1, bj.day, h - 8, m, 0);
      if (ts <= now + 30 * 1000) ts += 24 * 3600 * 1000;
      return ts;
    }
    return 0;
  }

  function scheduleSingleOwnerAlarmTimerV2(key, alarm) {
    const st = getSocialV2State(key);
    const op = ensureOwnerProactiveState(st);
    const prev = st.ownerAlarmTimers.get(alarm.id);
    if (prev) {
      clearTimeout(prev);
      st.ownerAlarmTimers.delete(alarm.id);
    }
    if (!alarm || alarm.status !== 'active') return;
    if (!proactiveTargetEnabled(key) || cfg.socialV2?.enabled === false) return;
    if (socialV2.paused || currentMode !== 'reserved2') return;

    const now = Date.now();
    if (alarm.nextFireAt > 0 && now - alarm.nextFireAt > 4 * 3600 * 1000) {
      alarm.status = 'cancelled';
      if (alarm.kind === 'morning' && op.isSleeping) {
        op.isSleeping = false;
        op.wakeUpAt = 0;
      }
      pushOwnerProactiveLog(st, `闹钟「${alarm.title}」已过期超过 4 小时，自动结束并恢复正常作息`);
      saveSocialV2State();
      return;
    }

    const delay = Math.max(2000, (alarm.nextFireAt || now) - now);
    const timer = setTimeout(() => {
      st.ownerAlarmTimers.delete(alarm.id);
      fireOwnerEventAlarmNowV2(key, alarm.id);
    }, Math.min(delay, 2147483647));
    timer.unref?.();
    st.ownerAlarmTimers.set(alarm.id, timer);
  }

  function syncOwnerEventAlarmsV2(key) {
    const targetKey = key || getOwnerPrivateSessionKey();
    if (!targetKey) return;
    const st = getSocialV2State(targetKey);
    const op = ensureOwnerProactiveState(st);
    clearOwnerAlarmTimers(st);
    clearOwnerWakeUpTimer(st);
    if (!proactiveTargetEnabled(targetKey) || cfg.socialV2?.enabled === false) return;
    const sched = getOwnerProactiveSchedule();
    const now = Date.now();

    const hasMorning = op.eventAlarms.some((a) => a.status === 'active' && a.kind === 'morning');
    if (op.isSleeping && !hasMorning) {
      if (op.wakeUpAt > 0 && now - op.wakeUpAt > 4 * 3600 * 1000) {
        op.isSleeping = false;
        op.wakeUpAt = 0;
        pushOwnerProactiveLog(st, '重启检测到休眠早安闹钟已过期超过 4 小时 -> 自动解除休眠，恢复正常作息');
      } else {
        const fireAt = op.wakeUpAt > 0 ? op.wakeUpAt : (now + Math.round(sched.sleepAlarmHours * 3600 * 1000));
        const migrated = normalizeOwnerEventAlarm({
          kind: 'morning',
          tier: 'low',
          title: '早安催醒',
          nextFireAt: fireAt,
          repeatMin: sched.alarms.lowRepeatMin,
          maxNagCount: sched.alarms.maxNagCount,
        }, sched);
        op.eventAlarms.push(migrated);
        op.wakeUpAt = fireAt;
      }
    }

    op.eventAlarms = op.eventAlarms.filter((a) => a && a.status === 'active').slice(-20);
    for (const alarm of op.eventAlarms) {
      scheduleSingleOwnerAlarmTimerV2(targetKey, alarm);
    }
    saveSocialV2State();
  }

  function fireOwnerEventAlarmNowV2(key, alarmId) {
    const targetKey = key || getOwnerPrivateSessionKey();
    if (!targetKey) return { ok: false, error: '未配置 ownerQQ' };
    const st = getSocialV2State(targetKey);
    const op = ensureOwnerProactiveState(st);
    const alarm = op.eventAlarms.find((a) => a.id === alarmId && a.status === 'active');
    if (!alarm) return { ok: false, error: '闹钟不存在或已结束' };
    if (!proactiveTargetEnabled(targetKey) || cfg.socialV2?.enabled === false) {
      return { ok: false, skipped: true, reason: '总开关未开启' };
    }
    const now = Date.now();
    if (!onebotHealth.connected && !bot?.isConnected) {
      alarm.nextFireAt = now + 60 * 1000;
      if (alarm.kind === 'morning') op.wakeUpAt = alarm.nextFireAt;
      scheduleSingleOwnerAlarmTimerV2(targetKey, alarm);
      pushOwnerProactiveLog(st, `闹钟「${alarm.title}」到点但 OneBot 当前离线 -> 不扣追催次数，顺延 1 分钟后重试`);
      saveSocialV2State();
      return { ok: true, deferred: true, alarm };
    }

    alarm.nagCount = (alarm.nagCount || 0) + 1;
    alarm.lastFiredAt = now;
    if (alarm.kind === 'morning') {
      op.morningAlarmSent = true;
    }

    const tierName = alarm.tier === 'high' ? '高档' : (alarm.tier === 'mid' ? '中档' : '低档');
    const reachedMax = alarm.nagCount >= alarm.maxNagCount;
    if (reachedMax) {
      alarm.status = 'done';
      alarm.nextFireAt = 0;
      if (alarm.kind === 'morning') op.wakeUpAt = 0;
      pushOwnerProactiveLog(st, `闹钟触发 [${tierName}]「${alarm.title}」（第 ${alarm.nagCount}/${alarm.maxNagCount} 次，已达追催上限，发完后结束）`);
    } else {
      alarm.nextFireAt = now + Math.max(1, alarm.repeatMin) * 60 * 1000;
      if (alarm.kind === 'morning') op.wakeUpAt = alarm.nextFireAt;
      const nextBj = getBeijingTimeParts(alarm.nextFireAt);
      pushOwnerProactiveLog(st, `闹钟触发 [${tierName}]「${alarm.title}」（第 ${alarm.nagCount}/${alarm.maxNagCount} 次）-> 若未回复，将于 ${nextBj.hhmm}（${alarm.repeatMin}分钟后）再次提醒`);
      scheduleSingleOwnerAlarmTimerV2(targetKey, alarm);
    }

    op.pendingAlarmId = alarm.id;
    ensureWakeableV2(st, { key: targetKey });
    void sendWakePromptV2(targetKey, 'ownerEventAlarm').catch((error) => {
      log(`[ownerProactive] 事件闹钟唤醒异常 ${targetKey}:`, error?.message ?? error);
    });
    saveSocialV2State();
    return { ok: true, alarm };
  }

  function createOwnerEventAlarmV2(key, { title = '', tier = 'low', delayMin = 0, targetTime = '', kind = 'event' } = {}) {
    const targetKey = key || getOwnerPrivateSessionKey();
    if (!targetKey) return { ok: false, error: '未配置 ownerQQ' };
    const st = getSocialV2State(targetKey);
    const op = ensureOwnerProactiveState(st);
    const sched = getOwnerProactiveSchedule();
    const now = Date.now();

    const cleanTier = VALID_ALARM_TIERS.includes(tier) ? tier : 'low';
    const cleanTitle = String(title || (cleanTier === 'high' ? '约定来陪你' : '提醒事项')).trim().slice(0, 120);
    let fireAt = parseBeijingTargetTime(targetTime, now);
    if (!fireAt) {
      const dMin = Number(delayMin);
      if (Number.isFinite(dMin) && dMin > 0) {
        fireAt = now + Math.round(dMin * 60 * 1000);
      } else if (cleanTier === 'high') {
        fireAt = now + Math.round(sched.alarms.highDelayMin * 60 * 1000);
      } else if (cleanTier === 'mid') {
        fireAt = now + Math.round(sched.alarms.midRepeatMin * 60 * 1000);
      } else {
        fireAt = now + Math.round(sched.alarms.lowRepeatMin * 60 * 1000);
      }
    }
    const repeatMin = cleanTier === 'high'
      ? sched.alarms.highRepeatMin
      : (cleanTier === 'mid' ? sched.alarms.midRepeatMin : sched.alarms.lowRepeatMin);

    const alarm = normalizeOwnerEventAlarm({
      kind: kind === 'morning' ? 'morning' : 'event',
      tier: cleanTier,
      title: cleanTitle,
      createdAt: now,
      nextFireAt: fireAt,
      repeatMin,
      nagCount: 0,
      maxNagCount: sched.alarms.maxNagCount,
      status: 'active',
    }, sched);

    op.eventAlarms = op.eventAlarms.filter((a) => a && a.status === 'active');
    op.eventAlarms.push(alarm);
    if (op.eventAlarms.length > 20) op.eventAlarms.splice(0, op.eventAlarms.length - 20);
    scheduleSingleOwnerAlarmTimerV2(targetKey, alarm);

    const fireBj = getBeijingTimeParts(fireAt);
    const tierName = cleanTier === 'high' ? '高档' : (cleanTier === 'mid' ? '中档' : '低档');
    pushOwnerProactiveLog(st, `已创建 [${tierName}] 闹钟「${cleanTitle}」-> 预计 ${fireBj.hhmm} 首次提醒，未回则每 ${repeatMin} 分钟追催（上限 ${alarm.maxNagCount} 次）`);
    saveSocialV2State();
    return { ok: true, alarm };
  }

  function cancelOwnerEventAlarmV2(key, alarmId, reason = '已取消/完成') {
    const targetKey = key || getOwnerPrivateSessionKey();
    if (!targetKey) return { ok: false, error: '未配置 ownerQQ' };
    const st = getSocialV2State(targetKey);
    const op = ensureOwnerProactiveState(st);
    const idx = op.eventAlarms.findIndex((a) => a.id === alarmId);
    if (idx < 0) return { ok: false, error: '未找到对应闹钟' };
    const [removed] = op.eventAlarms.splice(idx, 1);
    const t = st.ownerAlarmTimers.get(alarmId);
    if (t) {
      clearTimeout(t);
      st.ownerAlarmTimers.delete(alarmId);
    }
    if (removed.kind === 'morning') op.wakeUpAt = 0;
    pushOwnerProactiveLog(st, `闹钟「${removed.title}」已结束（${reason}）`);
    saveSocialV2State();
    return { ok: true, removed };
  }

  function enterOwnerSleepModeV2(key, reason = '开启休眠', { alarmDelayMin = 0, targetTime = '', tier = 'low', title = '早安催醒' } = {}) {
    const targetKey = key || getOwnerPrivateSessionKey();
    if (!targetKey) return { ok: false, error: '未配置 ownerQQ' };
    const st = getSocialV2State(targetKey);
    const op = ensureOwnerProactiveState(st);
    const sched = getOwnerProactiveSchedule();
    clearOwnerProactiveTimerOnly(st);
    clearOwnerWakeUpTimer(st);
    for (const a of op.eventAlarms.filter((x) => x.kind === 'morning')) {
      const t = st.ownerAlarmTimers.get(a.id);
      if (t) { clearTimeout(t); st.ownerAlarmTimers.delete(a.id); }
    }
    op.eventAlarms = op.eventAlarms.filter((x) => x.kind !== 'morning');

    op.isSleeping = true;
    op.morningAlarmSent = false;
    op.tempActiveUntil = 0;
    op.pendingProactiveTurn = false;

    const delayMin = Number(alarmDelayMin) > 0 ? Number(alarmDelayMin) : Math.round(sched.sleepAlarmHours * 60);
    const created = createOwnerEventAlarmV2(targetKey, {
      kind: 'morning',
      tier: VALID_ALARM_TIERS.includes(tier) ? tier : 'low',
      title: title || '早安催醒',
      delayMin: targetTime ? 0 : delayMin,
      targetTime,
    });
    op.wakeUpAt = created?.alarm?.nextFireAt || 0;
    const wakeBj = op.wakeUpAt ? getBeijingTimeParts(op.wakeUpAt).hhmm : '--';
    pushOwnerProactiveLog(st, `${reason} -> 进入休眠模式 -> 早安催醒闹钟已定在 ${wakeBj}`);
    saveSocialV2State();
    return { ok: true, wakeUpAt: op.wakeUpAt, alarm: created?.alarm };
  }

  function cancelOwnerSleepModeV2(key, reason = '模型判断取消休眠') {
    const targetKey = key || getOwnerPrivateSessionKey();
    if (!targetKey) return { ok: false, error: '未配置 ownerQQ' };
    const st = getSocialV2State(targetKey);
    const op = ensureOwnerProactiveState(st);
    clearOwnerWakeUpTimer(st);
    for (const a of op.eventAlarms.filter((x) => x.kind === 'morning')) {
      const t = st.ownerAlarmTimers.get(a.id);
      if (t) { clearTimeout(t); st.ownerAlarmTimers.delete(a.id); }
    }
    op.eventAlarms = op.eventAlarms.filter((x) => x.kind !== 'morning');
    op.isSleeping = false;
    op.wakeUpAt = 0;
    op.morningAlarmSent = false;
    pushOwnerProactiveLog(st, `${reason} -> 已关闭休眠，恢复 6 时段作息循环`);
    scheduleOwnerProactiveV2(targetKey, { reschedule: true });
    saveSocialV2State();
    return { ok: true };
  }

  function wakeResetOwnerProactiveV2(key, reason = '手动解除休眠/重置状态') {
    const targetKey = key || getOwnerPrivateSessionKey();
    if (!targetKey) return { ok: false, error: '未配置 ownerQQ' };
    const st = getSocialV2State(targetKey);
    const op = ensureOwnerProactiveState(st);
    clearOwnerWakeUpTimer(st);
    clearOwnerProactiveTimerOnly(st);
    for (const a of op.eventAlarms.filter((x) => x.kind === 'morning')) {
      const t = st.ownerAlarmTimers.get(a.id);
      if (t) { clearTimeout(t); st.ownerAlarmTimers.delete(a.id); }
    }
    op.eventAlarms = op.eventAlarms.filter((x) => x.kind !== 'morning');
    op.isSleeping = false;
    op.wakeUpAt = 0;
    op.morningAlarmSent = false;
    op.unansweredProactiveCount = 0;
    op.consecutiveSilentCount = 0;
    op.pendingProactiveTurn = false;
    pushOwnerProactiveLog(st, `${reason} -> 恢复正常 6 时段作息循环`);
    scheduleOwnerProactiveV2(targetKey, { reschedule: true });
    saveSocialV2State();
    return { ok: true };
  }

  function adjustOwnerSlotByBotV2(key, { slotIndex, tier, name, reason = '' } = {}) {
    const targetKey = key || getOwnerPrivateSessionKey();
    if (!targetKey) return { ok: false, error: '未配置 ownerQQ' };
    const sched = getOwnerProactiveSchedule();
    if (!sched.allowBotAdjustSlots) {
      return { ok: false, error: '控制台已关闭「允许 Bot 自动调整作息权重」' };
    }
    const idx = Math.round(Number(slotIndex));
    if (!Number.isFinite(idx) || idx < 0 || idx >= sched.slots.length) {
      return { ok: false, error: `slotIndex 必须为 0 ~ ${sched.slots.length - 1}` };
    }
    if (!VALID_OWNER_PROACTIVE_TIERS.includes(tier)) {
      return { ok: false, error: 'tier 必须为 sleep / low / mid / high' };
    }
    const nextSlots = sched.slots.map((s, i) => (i === idx
      ? { ...s, tier, ...(name ? { name: String(name).trim().slice(0, 20) } : {}) }
      : { ...s }));
    if (!nextSlots.some((s) => s.tier !== 'sleep')) {
      return { ok: false, error: '不能将全部 6 个时段均设为休眠，请至少保留 1 个非休眠活跃时段' };
    }
    const nextSched = normalizeOwnerProactiveSchedule({ ...sched, slots: nextSlots });
    try {
      const configFile = path.join(ROOT, 'config.json');
      const file = readConfigObject(configFile);
      const fileV2 = (file.socialV2 && typeof file.socialV2 === 'object' && !Array.isArray(file.socialV2)) ? file.socialV2 : {};
      file.socialV2 = {
        ...fileV2,
        proactive: {
          ...(fileV2.proactive ?? cfg.socialV2?.proactive ?? {}),
          ownerSchedule: nextSched,
        },
      };
      atomicWriteJson(configFile, file);
    } catch (err) {
      log(`[ownerProactive] 写入 Bot 作息调整失败: ${err?.message ?? err}`);
    }
    if (!cfg.socialV2 || typeof cfg.socialV2 !== 'object') cfg.socialV2 = {};
    if (!cfg.socialV2.proactive || typeof cfg.socialV2.proactive !== 'object') cfg.socialV2.proactive = {};
    cfg.socialV2.proactive.ownerSchedule = nextSched;

    const st = getSocialV2State(targetKey);
    const op = ensureOwnerProactiveState(st);
    const slot = nextSched.slots[idx];
    const tierLabel = nextSched.tiers[tier]?.label || tier;
    const note = `Bot 将「${slot.name} (${slot.startHour}:00-${slot.endHour}:00)」调整为 ${tierLabel}${reason ? `（原因：${String(reason).slice(0, 60)}）` : ''}`;
    op.lastBotSlotAdjustNote = `[${getBeijingTimeParts(Date.now()).full}] ${note}`;
    pushOwnerProactiveLog(st, note);
    scheduleOwnerProactiveV2(targetKey, { reschedule: true });
    return { ok: true, slot, schedule: nextSched };
  }

  function clearOwnerProactiveLogsV2(key) {
    const targetKey = key || getOwnerPrivateSessionKey();
    if (!targetKey) return { ok: false, error: '未配置 ownerQQ' };
    const st = getSocialV2State(targetKey);
    const op = ensureOwnerProactiveState(st);
    op.logs = [];
    saveSocialV2State();
    return { ok: true };
  }

  function onOwnerRawSleepTagV2(key) {
    if (!isOwnerQqSessionKey(key)) return;
    enterOwnerSleepModeV2(key, '模型触发隐藏休眠标记 [SLEEP]');
  }

  function onOwnerPrivateIncomingV2(key, st, msgText) {
    const op = ensureOwnerProactiveState(st);
    const sched = getOwnerProactiveSchedule();
    const now = Date.now();
    op.lastChatTime = now;
    op.pendingProactiveTurn = false;
    const wasPausedByUnanswered = op.unansweredProactiveCount >= sched.maxUnanswered;
    op.unansweredProactiveCount = 0;
    op.consecutiveSilentCount = 0;

    if (containsGoodnightKeyword(msgText, sched.goodnightKeywords)) {
      op.ownerGoodnightAt = now;
    }

    const respondedAlarms = op.eventAlarms.filter((a) => a.status === 'active' && (a.nagCount || 0) > 0);
    for (const a of respondedAlarms) {
      cancelOwnerEventAlarmV2(key, a.id, '主人已回复，自动结束追催');
    }

    let needReschedule = false;
    if (op.morningAlarmSent) {
      op.isSleeping = false;
      op.wakeUpAt = 0;
      op.morningAlarmSent = false;
      pushOwnerProactiveLog(st, '早安提醒后主人已回复 -> 确认醒来，恢复正常 6 时段作息循环');
      needReschedule = true;
    } else if (wasPausedByUnanswered) {
      pushOwnerProactiveLog(st, '主人主动回复 -> 解除读空气暂停，恢复主动搭话');
      needReschedule = true;
    }

    const resolved = resolveOwnerProactiveSlot(sched, now);
    if (resolved.tierKey === 'sleep' && !op.isSleeping) {
      const unlockMs = Math.max(30 * 60 * 1000, Math.round(sched.daytimeUnlockHours * 3600 * 1000));
      const wasTemp = op.tempActiveUntil > now;
      op.tempActiveUntil = now + unlockMs;
      const tierLabel = sched.tiers[sched.daytimeUnlockTier]?.label || '中档';
      if (!wasTemp) {
        pushOwnerProactiveLog(st, `休眠时段检测到主人开口 -> 开启 ${sched.daytimeUnlockHours} 小时临时活跃模式（${tierLabel}）`);
        needReschedule = true;
      }
    }

    if (needReschedule && proactiveTargetEnabled(key)) {
      scheduleOwnerProactiveV2(key, { reschedule: true });
    }
  }

  function onOwnerPrivateSentV2(key, st, sentList) {
    const op = ensureOwnerProactiveState(st);
    const sched = getOwnerProactiveSchedule();
    const now = Date.now();
    op.lastChatTime = now;
    const joined = (Array.isArray(sentList) ? sentList : []).map((x) => String(x ?? '')).join('\n');

    const hasSleepTag = /\[sleep\]/i.test(joined);
    const aiSaidGoodnight = containsGoodnightKeyword(joined, sched.goodnightKeywords);
    const ownerRecentlyGoodnight = op.ownerGoodnightAt > 0 && (now - op.ownerGoodnightAt) <= 20 * 60 * 1000;
    if (!op.isSleeping && (hasSleepTag || (aiSaidGoodnight && ownerRecentlyGoodnight))) {
      op.ownerGoodnightAt = 0;
      enterOwnerSleepModeV2(key, hasSleepTag ? '模型触发休眠标记' : '检测到互道晚安');
      return;
    }

    if (op.pendingProactiveTurn) {
      op.pendingProactiveTurn = false;
      op.consecutiveSilentCount = 0;
      op.unansweredProactiveCount += 1;
      const tierLabel = op.pendingProactiveTierLabel || '当前档位';
      op.pendingProactiveTierLabel = '';
      pushOwnerProactiveLog(st, `${tierLabel} -> 模型决定主动搭话并已发送（连续未回复 ${op.unansweredProactiveCount}/${sched.maxUnanswered}）`);
      if (op.unansweredProactiveCount >= sched.maxUnanswered) {
        clearOwnerProactiveTimerOnly(st);
        pushOwnerProactiveLog(st, `连续 ${op.unansweredProactiveCount} 条主动消息未获回复 -> 读空气自动暂停，等待主人主动开口`);
      }
    }
  }

  /** 仅在真实回合 turn/end 结束后结算“模型保持沉默” */
  function onOwnerProactiveTurnEndedV2(key, turnReplied) {
    if (!isOwnerQqSessionKey(key)) return;
    const st = socialV2.conversations.get(key);
    if (!st?.ownerProactive) return;
    const op = st.ownerProactive;
    op.forceTestWake = false;
    if (op.pendingProactiveTurn) {
      const tierLabel = op.pendingProactiveTierLabel || '当前档位';
      op.pendingProactiveTurn = false;
      op.pendingProactiveTierLabel = '';
      if (!turnReplied) {
        op.consecutiveSilentCount = (op.consecutiveSilentCount || 0) + 1;
        if (op.consecutiveSilentCount >= 2) {
          pushOwnerProactiveLog(st, `${tierLabel} -> 模型思考后决定保持沉默（连续沉默 ${op.consecutiveSilentCount} 次，自动拉长下次检查间隔省流）`);
          scheduleOwnerProactiveV2(key, { reschedule: true, silent: true });
        } else {
          pushOwnerProactiveLog(st, `${tierLabel} -> 模型思考后决定保持沉默（跳过打扰）`);
        }
      }
    }
    if (op.pendingAlarmId) {
      op.pendingAlarmId = '';
    }
  }

  function computeOwnerProactiveEffectiveState(st, sched, now = Date.now()) {
    const op = ensureOwnerProactiveState(st);
    const resolved = resolveOwnerProactiveSlot(sched, now);
    const isTempActive = resolved.tierKey === 'sleep' && op.tempActiveUntil > now;
    const effectiveTierKey = isTempActive ? sched.daytimeUnlockTier : resolved.tierKey;
    const effectiveTierCfg = sched.tiers[effectiveTierKey] || sched.tiers.mid;
    const lastChat = Math.max(Number(op.lastChatTime) || 0, Number(st.lastIncomingAt) || 0, Number(st.lastAiReplyAt) || 0);
    const cooldownUntil = lastChat > 0 ? lastChat + sched.cooldownMs : 0;
    let statusMode = 'active';
    if (cfg.socialV2?.proactive?.ownerPrivateEnabled !== true) statusMode = 'disabled';
    else if (op.isSleeping) statusMode = 'sleeping';
    else if (op.unansweredProactiveCount >= sched.maxUnanswered) statusMode = 'paused_unanswered';
    else if (isTempActive) statusMode = 'temp_active';
    else if (resolved.tierKey === 'sleep') statusMode = 'slot_sleep';
    return {
      op,
      resolved,
      isTempActive,
      effectiveTierKey,
      effectiveTierCfg,
      lastChat,
      cooldownUntil,
      statusMode,
    };
  }

  let ownerStartupCheckDone = false;

  /** 每次打开 AGY 且 QQ 连上后，自动结合当前时间段与上次聊天时间让模型思考一次该不该主动联系（单次进程仅触发一次） */
  function triggerOwnerStartupProactiveCheckV2(source = 'startup') {
    if (ownerStartupCheckDone) return;
    if (!dshReady || currentMode !== 'reserved2' || socialV2.paused || cfg.socialV2?.enabled === false) return;
    if (!onebotHealth.connected && !bot?.isConnected) return;
    const targetKey = getOwnerPrivateSessionKey();
    if (!targetKey || !proactiveTargetEnabled(targetKey)) return;

    ownerStartupCheckDone = true;
    const timer = setTimeout(() => {
      if (!proactiveTargetEnabled(targetKey) || socialV2.paused || currentMode !== 'reserved2') return;
      if (!onebotHealth.connected && !bot?.isConnected) return;
      const st = getSocialV2State(targetKey);
      const sched = getOwnerProactiveSchedule();
      const now = Date.now();
      const info = computeOwnerProactiveEffectiveState(st, sched, now);
      const { op, resolved, isTempActive, effectiveTierCfg, cooldownUntil } = info;
      const periodLabel = isTempActive
        ? `${resolved.slot.name}·临时活跃(${effectiveTierCfg.label})`
        : `${resolved.slot.name}·${effectiveTierCfg.label}`;

      if (op.isSleeping) {
        pushOwnerProactiveLog(st, `启动连上 QQ（${periodLabel}）-> 当前处于晚安休眠中，暂不打扰`);
        return;
      }
      if (op.unansweredProactiveCount >= sched.maxUnanswered) {
        pushOwnerProactiveLog(st, `启动连上 QQ（${periodLabel}）-> 读空气暂停中（连续 ${op.unansweredProactiveCount} 条未回），等待主人先开口`);
        return;
      }
      if (cooldownUntil > now) {
        const remainMin = Math.max(1, Math.ceil((cooldownUntil - now) / 60000));
        pushOwnerProactiveLog(st, `启动连上 QQ（${periodLabel}）-> 距上次聊天未满冷却期（剩约 ${remainMin} 分钟），暂不打扰`);
        return;
      }
      if (isConversationBusyV2(targetKey, st)) {
        pushOwnerProactiveLog(st, `启动连上 QQ（${periodLabel}）-> 当前对话繁忙，跳过本次启动检查`);
        return;
      }

      pushOwnerProactiveLog(st, `启动连上 QQ（${periodLabel}）-> 结合当前时段与上次聊天时间，唤醒模型思考一次是否主动联系`);
      ensureWakeableV2(st, { key: targetKey });
      op.pendingProactiveTurn = true;
      op.pendingProactiveTierLabel = `启动检查(${periodLabel})`;
      void sendWakePromptV2(targetKey, 'proactiveCheck').catch((error) => {
        op.pendingProactiveTurn = false;
        op.pendingProactiveTierLabel = '';
        log(`[ownerProactive] 启动主动思考唤醒异常 (${source}):`, error?.message ?? error);
      });
    }, 3000);
    timer.unref?.();
  }

  function runOwnerProactiveCheckNowV2(key, { force = false, ignoreCooldown = false } = {}) {
    const targetKey = key || getOwnerPrivateSessionKey();
    if (!targetKey) return { ok: false, error: '未配置 ownerQQ' };
    const st = getSocialV2State(targetKey);
    const sched = getOwnerProactiveSchedule();
    const now = Date.now();
    const info = computeOwnerProactiveEffectiveState(st, sched, now);
    const { op, resolved, isTempActive, effectiveTierKey, effectiveTierCfg, cooldownUntil } = info;
    const tierName = isTempActive ? `临时活跃(${effectiveTierCfg.label})` : `${effectiveTierCfg.label}时段`;

    if (!force) {
      if (!proactiveTargetEnabled(targetKey)) return { ok: false, skipped: true, reason: '管理员私聊主动搭话未开启' };
      if (op.isSleeping) return { ok: true, triggered: false, reason: '晚安休眠中' };
      if (op.unansweredProactiveCount >= sched.maxUnanswered) {
        pushOwnerProactiveLog(st, `${tierName} -> 读空气暂停中（连续 ${op.unansweredProactiveCount} 条未回复）`);
        return { ok: true, triggered: false, reason: '读空气暂停中' };
      }
      if (effectiveTierKey === 'sleep') {
        pushOwnerProactiveLog(st, `${resolved.slot.name}（休眠）-> 跳过唤醒`);
        scheduleOwnerProactiveV2(targetKey, { reschedule: true });
        return { ok: true, triggered: false, reason: '当前为休眠时段' };
      }
      if (!ignoreCooldown && cooldownUntil > now) {
        const remainMin = Math.max(1, Math.ceil((cooldownUntil - now) / 60000));
        pushOwnerProactiveLog(st, `${tierName} -> 距上次聊天未满冷却期，${remainMin} 分钟后再检查`);
        scheduleOwnerProactiveV2(targetKey, { reschedule: true });
        return { ok: true, triggered: false, reason: `冷却期剩余约 ${remainMin} 分钟` };
      }
      if (isConversationBusyV2(targetKey, st)) {
        pushOwnerProactiveLog(st, `${tierName} -> 当前对话正在处理中，顺延至下一轮`);
        scheduleOwnerProactiveV2(targetKey, { reschedule: true });
        return { ok: true, triggered: false, reason: '对话繁忙' };
      }
      pushOwnerProactiveLog(st, `${tierName} -> 到达检查时间，唤醒模型自主思考是否搭话`);
    } else {
      op.forceTestWake = true;
      pushOwnerProactiveLog(st, `${tierName} -> 手动立即唤醒模型思考是否搭话`);
    }

    ensureWakeableV2(st, { key: targetKey });
    op.pendingProactiveTurn = true;
    op.pendingProactiveTierLabel = tierName;
    void sendWakePromptV2(targetKey, 'proactiveCheck').catch((error) => {
      op.forceTestWake = false;
      op.pendingProactiveTurn = false;
      op.pendingProactiveTierLabel = '';
      log(`[ownerProactive] proactive 唤醒异常 ${targetKey}:`, error?.message ?? error);
    });
    scheduleOwnerProactiveV2(targetKey, { reschedule: true, silent: true });
    return { ok: true, triggered: true };
  }

  function scheduleOwnerProactiveV2(key, { reschedule = false, silent = false } = {}) {
    const targetKey = key || getOwnerPrivateSessionKey();
    if (!targetKey) return 0;
    const st = getSocialV2State(targetKey);
    const op = ensureOwnerProactiveState(st);
    if (!proactiveTargetEnabled(targetKey) || cfg.socialV2?.enabled === false) {
      clearOwnerProactiveTimerOnly(st);
      clearOwnerWakeUpTimer(st);
      clearOwnerAlarmTimers(st);
      return 0;
    }
    if (socialV2.paused || currentMode !== 'reserved2') return 0;
    syncOwnerEventAlarmsV2(targetKey);

    if (st.proactiveTimer && !reschedule) return Math.max(0, (op.proactiveNextAt || 0) - Date.now());
    clearOwnerProactiveTimerOnly(st);

    const sched = getOwnerProactiveSchedule();
    const now = Date.now();
    if (op.isSleeping || op.unansweredProactiveCount >= sched.maxUnanswered) {
      return 0;
    }

    const info = computeOwnerProactiveEffectiveState(st, sched, now);
    let delay = 0;
    if (info.effectiveTierKey === 'sleep') {
      const wakeTs = computeNextNonSleepStartAt(sched, now);
      delay = Math.max(60 * 1000, wakeTs - now);
      op.proactiveNextAt = now + delay;
      st.proactiveTimer = setTimeout(() => {
        st.proactiveTimer = null;
        op.proactiveNextAt = 0;
        if (!proactiveTargetEnabled(targetKey)) return;
        scheduleOwnerProactiveV2(targetKey, { reschedule: true });
      }, Math.min(delay, 2147483647));
      st.proactiveTimer.unref?.();
      if (!silent) {
        const wakeBj = getBeijingTimeParts(op.proactiveNextAt);
        pushOwnerProactiveLog(st, `${info.resolved.slot.name}（休眠）-> 暂不唤醒，将于 ${wakeBj.hhmm} 恢复作息循环`);
      }
      saveSocialV2State();
      return delay;
    }

    const minMs = Math.max(60 * 1000, Number(info.effectiveTierCfg.minMs) || 20 * 60 * 1000);
    const maxMs = Math.max(minMs, Number(info.effectiveTierCfg.maxMs) || minMs);
    delay = Math.floor(minMs + Math.random() * (maxMs - minMs));
    if ((op.consecutiveSilentCount || 0) >= 2) {
      const mult = Math.min(4, op.consecutiveSilentCount);
      delay = Math.min(3 * 3600 * 1000, Math.round(delay * mult));
    }
    if (info.cooldownUntil > now + delay) {
      delay = (info.cooldownUntil - now) + 5000;
    }
    op.proactiveNextAt = now + delay;
    st.proactiveTimer = setTimeout(() => {
      st.proactiveTimer = null;
      op.proactiveNextAt = 0;
      if (!proactiveTargetEnabled(targetKey)) return;
      runOwnerProactiveCheckNowV2(targetKey);
    }, Math.min(delay, 2147483647));
    st.proactiveTimer.unref?.();
    if (!silent) {
      const nextMin = Math.max(1, Math.round(delay / 60000));
      const nextBj = getBeijingTimeParts(op.proactiveNextAt);
      const tierLabel = info.isTempActive ? `临时活跃(${info.effectiveTierCfg.label})` : `${info.effectiveTierCfg.label}时段`;
      pushOwnerProactiveLog(st, `${tierLabel} -> 已安排下次唤醒思考：约 ${nextMin} 分钟后（${nextBj.hhmm}）`);
    }
    saveSocialV2State();
    return delay;
  }

  function getOwnerProactiveStatusV2() {
    const key = getOwnerPrivateSessionKey();
    const sched = getOwnerProactiveSchedule();
    const now = Date.now();
    const bj = getBeijingTimeParts(now);
    if (!key) {
      return {
        ok: true,
        configured: false,
        enabled: cfg.socialV2?.proactive?.ownerPrivateEnabled === true,
        ownerQQ: '',
        sessionKey: '',
        nowTs: now,
        nowBj: bj.full,
        schedule: sched,
        eventAlarms: [],
        logs: [],
      };
    }
    const st = getSocialV2State(key);
    const info = computeOwnerProactiveEffectiveState(st, sched, now);
    const activeAlarms = (info.op.eventAlarms || []).filter((a) => a.status === 'active');
    return {
      ok: true,
      configured: true,
      enabled: cfg.socialV2?.proactive?.ownerPrivateEnabled === true,
      ownerQQ: String(cfg.ownerQQ || ''),
      sessionKey: key,
      nowTs: now,
      nowBj: bj.full,
      statusMode: info.statusMode,
      currentSlotIndex: info.resolved.slotIndex,
      currentSlot: info.resolved.slot,
      currentTierKey: info.resolved.tierKey,
      effectiveTierKey: info.effectiveTierKey,
      effectiveTierLabel: info.effectiveTierCfg.label,
      isTempActive: info.isTempActive,
      nextCheckAt: info.op.proactiveNextAt || 0,
      lastChatTime: info.lastChat,
      lastOwnerAt: Number(st.lastIncomingAt) || 0,
      lastAiAt: Number(st.lastAiReplyAt) || 0,
      cooldownUntil: info.cooldownUntil,
      isSleeping: info.op.isSleeping === true,
      wakeUpAt: info.op.wakeUpAt || 0,
      morningAlarmSent: info.op.morningAlarmSent === true,
      tempActiveUntil: info.op.tempActiveUntil || 0,
      unansweredProactiveCount: info.op.unansweredProactiveCount || 0,
      consecutiveSilentCount: info.op.consecutiveSilentCount || 0,
      maxUnanswered: sched.maxUnanswered,
      lastBotSlotAdjustNote: info.op.lastBotSlotAdjustNote || '',
      coverage: validateOwnerScheduleCoverage(sched.slots),
      eventAlarms: activeAlarms,
      schedule: sched,
      logs: Array.isArray(info.op.logs) ? info.op.logs.slice(-60).reverse() : [],
    };
  }

  function scheduleProactiveCheckV2(key) {
    if (isOwnerQqSessionKey(key)) {
      scheduleOwnerProactiveV2(key);
      return;
    }
    if (!proactiveTargetEnabled(key) || cfg.socialV2?.enabled === false) return;
    if (socialV2.paused || currentMode !== 'reserved2') return;
    const st = getSocialV2State(key);
    if (st.notInGroup || st.proactiveTimer) return;
    const p = cfg.socialV2?.proactive ?? {};
    const min = boundedTimerDelay(Number(p.checkIntervalMinMs) || 1800000, 1800000, 60000);
    const max = boundedTimerDelay(Number(p.checkIntervalMaxMs) || 5400000, 5400000, min);
    const delay = boundedTimerDelay(Math.floor(min + Math.random() * (max - min)), min, 60000);
    st.proactiveTimer = setTimeout(() => {
      st.proactiveTimer = null;
      if (!proactiveTargetEnabled(key)) return;
      const isGrpKey = typeof isGroupSessionKey === 'function'
        ? isGroupSessionKey(key)
        : /^(?:(?:qq|wechat):)?group:/.test(String(key));
      if (isGrpKey && typeof isInNightQuietHours === 'function' && isInNightQuietHours(Date.now(), cfg.socialV2?.smartChime)) {
        scheduleProactiveCheckV2(key);
        return;
      }
      ensureWakeableV2(st, { key });
      const idleThreshold = Number(p.idleThresholdMs) || 15 * 60 * 1000;
      const idle = Date.now() - (st.lastIncomingAt || 0);
      const probBase = Number(p.probability);
      let prob = Math.min(1, Math.max(0, Number.isFinite(probBase) ? probBase : 0.4));
      const pendingThoughts = Array.isArray(st.pendingThoughts) ? st.pendingThoughts.filter((t) => t && (!t.expiresAt || Date.now() < Number(t.expiresAt))).length : 0;
      if (pendingThoughts > 0) prob = Math.min(1, prob * 1.4);
      if (st.lastAiReplyAt && Date.now() - Number(st.lastAiReplyAt) < 30 * 60 * 1000) prob *= 0.5;
      const hour = new Date().getHours();
      if (hour >= 23 || hour < 8) prob *= 0.3;
      const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
      const aiCount = recent.filter((m) => m && m.isSelf && Date.now() - Number(m.time || 0) < 60 * 60 * 1000).length;
      if (aiCount >= 5) prob *= 0.3;
      if (idle >= idleThreshold && Math.random() < prob && !isConversationBusyV2(key, st)) {
        void sendWakePromptV2(key, 'proactiveCheck').catch((error) => log(`[reserved2] proactive 唤醒异常 ${key}:`, error?.message ?? error));
      }
      scheduleProactiveCheckV2(key);
    }, delay);
    st.proactiveTimer.unref?.();
    log(`[reserved2] 已安排主动机会检查 ${key}，约 ${Math.round(delay / 60000)}min 后`);
  }

  function clearSocialV2Timers(key) {
    const st = socialV2.conversations.get(key);
    if (!st) return;
    if (st.pendingWakeTimer) {
      clearTimeout(st.pendingWakeTimer);
      st.pendingWakeTimer = null;
    }
    st.pendingWakeFirstAt = 0;
    st.pendingWakeDeadlineAt = 0;
    st.pendingWakeImmediateDeadlineAt = 0;
    st.pendingWakeReason = null;
    if (st.sleepTimer) {
      clearTimeout(st.sleepTimer);
      st.sleepTimer = null;
    }
    if (st.replyCheckTimer) {
      clearTimeout(st.replyCheckTimer);
      st.replyCheckTimer = null;
    }
    if (st.proactiveTimer) {
      clearTimeout(st.proactiveTimer);
      st.proactiveTimer = null;
    }
    if (st.ownerWakeUpTimer) {
      clearTimeout(st.ownerWakeUpTimer);
      st.ownerWakeUpTimer = null;
    }
    clearOwnerAlarmTimers(st);
    if (st.rateLimitRetryTimer) {
      clearTimeout(st.rateLimitRetryTimer);
      st.rateLimitRetryTimer = null;
    }
    if (Array.isArray(st.pendingWakeReasons)) st.pendingWakeReasons.length = 0;
  }

  function clearAllSocialV2Timers() {
    for (const key of socialV2.conversations.keys()) clearSocialV2Timers(key);
    clearAllPendingWakeLeases();
    pendingWakeKeys.clear();
    wakeConfigUpdatedKeys.clear();
    markReadCalledKeys.clear();
    wakeConfigMissCount.clear();
    messageMediaStore.clear();
  }

  function drainPromptQueue(key, errorMsg) {
    const entry = promptQueues.get(key);
    if (!entry) return;
    for (const item of entry.queue) item.reject(new Error(errorMsg));
    entry.queue = [];
    promptQueues.delete(key);
  }

  function drainAllPromptQueues(errorMsg) {
    for (const [, entry] of promptQueues) {
      for (const item of entry.queue) item.reject(new Error(errorMsg));
    }
    promptQueues.clear();
  }

  // QQ/微信消息 → DSH prompt
  async function handleIncoming(kind, id, event, cfg) {
    const incomingChannel = event?._channel === 'wechat' ? 'wechat' : 'qq';
    const key = convKey(kind, id, incomingChannel);
    sessionTransportMap.set(key, incomingChannel);
    if (incomingChannel === 'wechat') {
      if (kind === 'group') wechatEntityIds.groups.add(String(id));
      else wechatEntityIds.friends.add(String(id));
    } else {
      if (kind === 'group') qqEntityIds.groups.add(String(id));
      else qqEntityIds.friends.add(String(id));
    }
    const isOwnerPre = incomingChannel === 'qq' && cfg.ownerQQ != null && String(cfg.ownerQQ).trim() !== '' && String(event?.user_id ?? '') === String(cfg.ownerQQ).trim();
    // 拦截非好友的群临时会话 / 陌生人私聊试探（管理员 ownerQQ 与显式列入 allow.private 的好友除外）
    if (kind === 'private' && !isOwnerPre) {
      const subType = String(event?.sub_type ?? '').trim().toLowerCase();
      const explicitAllowPriv = (cfg.allow?.private ?? cfg.allow?.privates ?? []).map(String);
      if (['group', 'group_self', 'stranger', 'other'].includes(subType) && !matchesPlatformScopedList(explicitAllowPriv, 'private', String(id), incomingChannel)) {
        log(`[guard] 忽略非好友临时会话私聊 ${key} (sub_type=${subType})`);
        return;
      }
    }
    if (!modeAllowed(key, kind, id, cfg, currentMode, incomingChannel)) {
      log(`忽略未授权会话 ${key}（当前模式 ${currentMode}，来自 ${event.user_id}）`);
      return;
    }
    if (ignoredSender(event.user_id, cfg)) {
      log(`忽略名单中的发送者消息 ${key}`);
      return;
    }
    const resolveAtName = async (qq) => {
      // 只有群聊才需要把 @QQ号 解析成群名片/昵称；若 @ 的就是机器人自己且昵称已知，直接返回零延迟免 RPC
      if (kind !== 'group') return null;
      const activeNick = incomingChannel === 'wechat'
        ? (wechatHealth.nickname || cfg.wechat?.selfName || '')
        : selfDisplayName;
      const activeSelfId = incomingChannel === 'wechat'
        ? (wechatHealth.selfId || '')
        : selfUserId;
      if (activeNick && String(qq) === String(event.self_id ?? activeSelfId ?? '')) {
        return activeNick;
      }
      return resolveGroupMemberName(event.group_id, qq, incomingChannel);
    };
    const quotedForwardIds = [];
    const quotedMediaList = [];
    const resolveReply = async (messageId) => {
      const info = await resolveReplyInfo(kind, id, messageId, event.self_id, incomingChannel);
      if (info?.forwardIds?.length) {
        for (const fid of info.forwardIds) {
          if (!quotedForwardIds.includes(fid)) quotedForwardIds.push(fid);
        }
      }
      if (info?.media?.length) {
        for (const m of info.media) {
          if (quotedMediaList.length < MAX_MEDIA_COUNT) quotedMediaList.push(m);
        }
      }
      return info;
    };
    // textContent 带引用对象信息，供 DSH 判断“这句话在对谁说”；
    // plainContent 只保留当前消息自己的文字，用于命令/指向性判断，避免被引用原文干扰。
    let textContent = await segmentsToText(event.message ?? [], { resolveAtName, resolveReply });
    let plainContent = await segmentsToText(event.message ?? [], { resolveAtName, includeReply: false });
    const mediaList = [...extractMediaFromSegments(event.message ?? []), ...quotedMediaList].slice(0, MAX_MEDIA_COUNT);
    const messageRef = String(event.message_id ?? event.msg_id ?? event.message_seq ?? '');
    const seqRef = event.message_seq != null ? String(event.message_seq) : '';
    const refsToStore = [...new Set([messageRef, seqRef].filter(Boolean))];
    if (refsToStore.length > 0 && mediaList.length > 0) {
      let mediaByRef = messageMediaStore.get(key);
      if (!mediaByRef) {
        mediaByRef = new Map();
        messageMediaStore.set(key, mediaByRef);
      }
      for (const ref of refsToStore) mediaByRef.set(ref, mediaList);
      // 防止无限增长：超过上限时删除最旧一条（Map 保持插入序）
      while (mediaByRef.size > MAX_MEDIA_STORE_PER_KEY) {
        const oldestKey = mediaByRef.keys().next().value;
        if (oldestKey === undefined) break;
        mediaByRef.delete(oldestKey);
      }
    }
    // 引用对象是机器人自己时，视为直接对 AI 说（即使当前文字没有 @/关键词）。
    // 因此必须先解析 quoteTargetIsSelf 再做空文本过滤，避免“只引用不附文”被漏掉。
    const quoteTargetIsSelf = await isQuoteTargetSelf(event.message ?? [], kind, id, event.self_id, incomingChannel);
    if (!isSessionAllowedInCurrentMode(key)) return;
    if (!plainContent && !quoteTargetIsSelf) return;
    const isOwner = incomingChannel === 'qq' && cfg.ownerQQ != null && String(cfg.ownerQQ).trim() !== '' && String(event.user_id) === String(cfg.ownerQQ).trim();
    if (cfg.socialV2?.smartChime?.autoAsrEnabled !== false && mediaList.some((m) => m && m.kind === 'audio')) {
      try {
        const asrRes = await transcribeIncomingVoiceSegments({
          segments: event.message ?? [],
          mediaList,
          plainContent,
          textContent,
          messageId: event.message_id ?? event.msg_id ?? null,
          sessionKey: key,
          channel: incomingChannel,
          bot: incomingChannel === 'wechat' ? wechatBot : bot,
          config: cfg.socialV2?.smartChime,
          resolveAudioPayload: async (media, idx) => {
            const av = await fetchOneBotAvBuffer(media, { messageId: messageRef, sessionKey: key });
            if (!av?.buffer?.length) return null;
            const ext = detectAudioFormat(av.buffer) || '.mp3';
            const mimeType = ext === '.wav' ? 'audio/wav' : (ext === '.ogg' ? 'audio/ogg' : (ext === '.m4a' ? 'audio/mp4' : 'audio/mpeg'));
            return { buffer: av.buffer, fileName: `qq_voice_${idx}${ext}`, mimeType };
          },
          log,
        });
        if (asrRes.transcribed) {
          plainContent = asrRes.plainContent;
          textContent = asrRes.textContent;
        }
      } catch (asrErr) {
        log(`[asr] ${key} 语音自动转文字处理异常: ${asrErr?.message ?? asrErr}`);
      }
    }
    if (kind === 'private' && isOwner && cfg.ncm?.enabled !== false && cfg.ncm?.autoReactOnLink !== false && plainContent && /(?:listen-together|一起听|roomId=|163cn\.tv\/)/i.test(plainContent)) {
      void (async () => {
        try {
          const info = await ncmTogether.resolveLinkFromText(plainContent);
          if (info?.type === 'room' && info.roomId) {
            const jr = await ncmTogether.createOrJoinRoom({ input: plainContent });
            if (jr?.ok) log(`[ncm] 已自动识别主人私聊一起听链接并加入房间 ${jr.roomId || info.roomId}`);
          }
        } catch {}
      })();
    }
    const roleState = readRoleState();

    // 若该会话有挂起的提问/审批，先当作回答处理（用当前消息自己的文字，不含引用原文）。
    //
    // 只有管理员消息能被消费 —— 提问与审批都是这样：
    //   · 审批天然是 owner 的权限（`handlePendingAnswer` 里对非 owner 直接拒绝）；
    //   · 提问原来**没有**这道门：任何群友的一句话都会被当成 agent 提问的权威答案
    //     回执给 agent loop，而那条消息既不会进聊天流、群友也收不到任何回应。
    //     群友因此可以（有意或无意）替 agent 回答它向管理员问的问题。
    // 群友消息不能因为「有挂起」而被吞掉，应继续走正常处理。
    const p = pending.get(key);
    if (p && isOwner) {
      await handlePendingAnswer(p, plainContent, key, isOwner);
      return;
    }

    // 静默模式：群友消息不投递给 agent（只记录）；管理员消息照常
    if (roleState.mode === 'silent' && !isOwner) {
      appendActivity(`${key}（静默模式）群友 ${event.user_id}：${textContent.slice(0, 80)}`);
      log(`静默模式，忽略群友消息 ${key}`);
      return;
    }

    // 控制类话语：仅管理员（ownerQQ）可下达；群友触发直接拦截
    if (!isOwner && /进入角色扮演|退出角色扮演|切换角色|设置角色|改角色|换角色|关闭角色扮演|开启角色扮演/.test(plainContent)) {
      await sendToQQ(key, '角色切换仅管理员可在管理端操作，群内不支持。');
      return;
    }

    // 管理命令：仅管理员（ownerQQ）可用，且由桥接直接执行（硬性，不经过模型）
    if (plainContent.startsWith('/')) {
      if (!isOwner) {
        log(`忽略非管理员斜杠命令 ${key}`);
        return;
      }
      if (plainContent === '/reset' || plainContent === '/new') {
        const old = state.sessions[key];
        if (old) {
          sessionEpoch++;
          delete state.sessions[key];
          modelAppliedSessions.delete(old);
          delete state.sessionPolicies[key];
          reverse.delete(old);
          forgetDeliveryCursor(old);
          collectors.delete(old);
          sendToolSucceededSessions.delete(old);
          pendingSendToolCalls.delete(old);
          v2TurnStartAt.delete(old);
          turnLeaseNoted.delete(old);
          toolCallNames.delete(old);
          social.silentTurns.delete(old);
          social.exitingSessions.delete(old);
          const pe = pending.get(key);
          if (pe) {
            clearTimeout(pe.timer);
            cancelPendingEntry(pe).catch(() => {});
          }
          pending.delete(key);
          queued.delete(key);
          queuedHintAt.delete(key);
          sessionPromises.delete(key);
          drainPromptQueue(key, '会话已重置');
          social.recentMessages.delete(key);
          messageMediaStore.delete(key);
          social.pendingSummaries.delete(key);
          social.states.delete(key);
          social.silentContext.delete(key);
          slangWindows.delete(key);
          slangExtractionCooldowns.delete(key);
          slangSubmitTimes.delete(key);
          cancelSocialTimers(key);
          clearSocialV2Timers(key);
          disarmPendingWakeLease(key);
          selfRefShownSessions.delete(key);
          pendingWakeKeys.delete(key);
          wakeConfigUpdatedKeys.delete(key);
          markReadCalledKeys.delete(key);
          wakeConfigMissCount.delete(key);
          forgetAgentToken(key);
          socialV2.conversations.delete(key);
          seenForwardIds.delete(key);
          saveSocialV2State();
          saveState();
          // 与 retireSession 一致：先终止 DSH 侧排队的工作，再归档（归档只隐藏会话）。
          try { await withTimeout(api.stopSessionWork(old), DSH_CONTROL_TIMEOUT_MS, 'stopSessionWork'); }
          catch (error) { log(`⚠️ 停止旧会话失败 ${key}：${error?.message ?? error}；请在 DSH 检查旧任务`); }
          try { await withTimeout(api.workspace.archiveSession({ sessionId: old }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession'); } catch {}
          await sendToQQ(key, '已重置会话，下次消息将开新上下文');
        }
        return;
      }
      if (plainContent === '/status') {
        const rs = readRoleState();
        const effRole = resolveSessionRole(key);
        await sendToQQ(key, `会话 ${state.sessions[key] ?? '未创建'}；白名单 ${allowed(kind, id, cfg, incomingChannel) ? '通过' : '拦截'}；角色 ${effRole ?? '无'}；模式 ${rs.mode}`);
        return;
      }
      if (plainContent === '/role' || plainContent.startsWith('/role ')) {
        const name = sanitizeRoleName(plainContent.slice(5).trim());
        if (!name || name === 'off' || name === 'clear') {
          writeRoleState(null, roleState.mode);
          await sendToQQ(key, '已清除角色，恢复正常人格。');
        } else {
          const roleFile = path.join(ROOT, 'roles', name + '.md');
          if (!fs.existsSync(roleFile)) {
            await sendToQQ(key, `角色「${name}」不存在。请将角色文件放入数据目录 roles/ 下。`);
          } else {
            writeRoleState(name, roleState.mode);
            await sendToQQ(key, `已切换角色：${name}。`);
          }
        }
        return;
      }
      if (plainContent === '/silent' || plainContent === '/quiet') {
        writeRoleState(roleState.role, 'silent');
        await sendToQQ(key, '已进入静默模式：群友消息不再回复，仅管理员可对话。');
        return;
      }
      if (plainContent === '/active' || plainContent === '/speak') {
        writeRoleState(roleState.role, 'active');
        await sendToQQ(key, '已退出静默模式，恢复正常回复。');
        return;
      }
      if (plainContent === '/life' || plainContent === '/life on' || plainContent === '/life off') {
        if (plainContent === '/life on') {
          agyDailySchedule.setSessionEnabled(key, true);
          await sendToQQ(key, '✅ 已在本会话开启「AGY 每日日程」生活注入');
        } else if (plainContent === '/life off') {
          agyDailySchedule.setSessionEnabled(key, false);
          await sendToQQ(key, '⏸ 已在本会话关闭「AGY 每日日程」注入（其他会话不受影响）');
        } else {
          const on = agyDailySchedule.isSessionEnabled(key);
          const snap = agyDailySchedule.getCurrentSlot();
          const curTxt = snap.current ? `${snap.current.start}-${snap.current.end} ${snap.current.activity}` : '暂无';
          await sendToQQ(key, `📅 本会话 AGY 每日日程：${on ? '已开启' : '已关闭'}\n当前安排：${curTxt}\n可用 /life on 或 /life off 切换`);
        }
        return;
      }
      // 其余 / 开头内容照常发给 DSH（DSH 的斜杠命令原样执行，如 /model）
    }

    if (extensionManager) {
      const extCtx = { sessionKey: key, kind, id, userId: event.user_id, isOwner, text: plainContent, rawText: textContent };
      if (plainContent.startsWith('/')) {
        const cmdRes = await extensionManager.runCommand(plainContent, extCtx);
        if (cmdRes?.handled) {
          if (cmdRes.reply) await sendToQQ(key, cmdRes.reply);
          return;
        }
      }
      const msgHook = await extensionManager.runHook('onMessage', extCtx);
      if (Array.isArray(msgHook?.replies)) {
        for (const r of msgHook.replies) {
          if (r?.reply) await sendToQQ(key, r.reply);
        }
      }
      if (msgHook?.blocked || msgHook?.block) {
        log(`[extensions] 消息已被扩展钩子拦截 ${key}`);
        return;
      }
    }

    // 零 Token TRPG 跑团骰娘指令引擎（命中则即刻加密真随机掷骰；大成功/大失败可放行唤醒人设吐槽）
    let trpgCritEvent = null;
    if (plainContent && (plainContent[0] === '.' || plainContent[0] === '。')) {
      const trpgSender = kind === 'group'
        ? (sanitizeDisplayName(event.sender?.card || event.sender?.nickname) || String(event.user_id))
        : (sanitizeDisplayName(event.sender?.nickname || event.sender?.card) || String(event.user_id));
      const trpgRes = handleTrpgCommand({
        text: plainContent,
        sessionKey: key,
        userId: event.user_id,
        senderName: trpgSender,
        store: trpgStore,
        config: cfg.socialV2?.trpg,
      });
      if (trpgRes.handled) {
        if (trpgRes.privateReply && event.user_id) {
          const privTarget = convKey('private', event.user_id, incomingChannel);
          if (privTarget === key) {
            await sendToQQ(key, trpgRes.privateReply, { ai: false }).catch(() => {});
            if (currentMode === 'reserved2') recordSentMessagesV2(key, [trpgRes.privateReply]);
          } else {
            if (trpgRes.publicReply) {
              await sendToQQ(key, trpgRes.publicReply, { ai: false }).catch(() => {});
              if (currentMode === 'reserved2') recordSentMessagesV2(key, [trpgRes.publicReply]);
            }
            await sendToQQ(privTarget, trpgRes.privateReply, { ai: false }).catch(() => {});
          }
        } else if (trpgRes.publicReply) {
          await sendToQQ(key, trpgRes.publicReply, { ai: false }).catch(() => {});
          if (currentMode === 'reserved2') recordSentMessagesV2(key, [trpgRes.publicReply]);
        }
        appendActivity(`${key} [trpg] ${trpgSender} 执行骰娘指令：${plainContent.slice(0, 60)}`);
        if (currentMode === 'reserved2' && trpgRes.critEvent && cfg.socialV2?.trpg?.personaRoastOnCrit !== false && !socialV2.paused && !isGroupMutedNow(key)) {
          trpgCritEvent = trpgRes;
        } else {
          if (currentMode === 'reserved2') {
            appendSocialV2Message(key, trpgSender, textContent, plainContent, quoteTargetIsSelf, isOwner, event.message_id ?? event.msg_id ?? null, mediaList, event.user_id ?? null, []);
            if (trpgRes.publicReply) {
              appendSocialV2Message(key, '骰娘', trpgRes.publicReply, trpgRes.publicReply, false, false, null, [], selfUserId, []);
            }
          }
          return;
        }
      }
    }

    // 二代仿真模式（reserved2）：唤醒调度
    if (currentMode === 'reserved2') {
      const sender = kind === 'group'
        ? (sanitizeDisplayName(event.sender?.card || event.sender?.nickname) || String(event.user_id))
        : (sanitizeDisplayName(event.sender?.nickname || event.sender?.card) || '私聊');
      const allForwardIds = [...new Set([...extractForwardIds(event.message ?? []), ...quotedForwardIds])];
      appendSocialV2Message(key, sender, textContent, plainContent, quoteTargetIsSelf, isOwner, event.message_id ?? event.msg_id ?? null, mediaList, event.user_id ?? null, allForwardIds);
      if (kind === 'group') {
        observeSmartChimeIncoming(getSocialV2State(key), { isOwner, now: Date.now() });
      }
      if (trpgCritEvent && !(kind === 'group' && resolveSessionWakeOverrideV2(key)?.preset === 'at_only')) {
        const critSummary = `[骰娘刚播报结果] ${trpgCritEvent.publicReply}（玩家刚刚触发了大成功/大失败，你可以用自己的角色口吻简短吐槽或接茬一句）`;
        appendSocialV2Message(key, '系统', critSummary, critSummary, false, false, null, [], null, []);
        const critSt = getSocialV2State(key);
        critSt.bootstrapSent = true;
        saveSocialV2State();
        scheduleWakeV2(key, 'trpg_crit');
        appendActivity(`${key} [trpg] 大成功/大失败触发 AI 人设吐槽唤醒`);
        return;
      }
      // 二代同样收集群聊黑话学习素材（AI 自主提交之外，桥接仍自动提取高频陌生词）
      if (kind === 'group') feedSlangWindow(key, sender, plainContent);
      if (isGroupMutedNow(key)) {
        appendActivity(`${key} [reserved2] 群禁言退避中，消息仅记录不唤醒：${textContent.slice(0, 60)}`);
        return;
      }
      if (socialV2.paused) {
        appendActivity(`${key} [reserved2] AI 已暂停，消息仅入库不唤醒：${textContent.slice(0, 80)}`);
        return;
      }
      const st = getSocialV2State(key);

      // 🔍 基米求真：主动召唤（基米求真/求真）与可选自动嗅探转发新闻/疑似谣言，统一由全局基米求真配置控制（仅 @ 唤醒群禁用自动嗅探）
      const fcCfg = cfg.socialV2?.factCheck ?? {};
      const isAtOnlyForFc = kind === 'group' && resolveSessionWakeOverrideV2(key)?.preset === 'at_only';
      const fcTrigger = detectFactCheckTrigger({
        plainContent,
        textContent,
        hasForward: allForwardIds.length > 0,
        hasMedia: mediaList.length > 0,
        sessionKey: key,
        config: isAtOnlyForFc ? { ...fcCfg, autoSniff: false } : fcCfg,
        now: Date.now(),
        lastAutoAt: factCheckAutoCooldown.get(key) || 0,
      });
      if (fcTrigger.triggered) {
        const cachedFc = fcTrigger.fingerprint
          ? factCheckStore.lookupCache(fcTrigger.fingerprint, fcCfg.cacheHours)
          : null;
        if (cachedFc) {
          if (fcTrigger.mode === 'auto' && !isDebunkVerdict(cachedFc.verdict)) {
            appendActivity(`${key} [fact_check] 命中历史真/未定论缓存（自动模式静默跳过）`);
          } else {
            const snapSeq = readThroughSeqV2(st);
            let sentOk = false;
            try {
              sentOk = Boolean(await sendToQQ(key, cachedFc.reply, { ai: false }));
            } catch {
              sentOk = false;
            }
            if (sentOk && lastSendSucceeded(key)) {
              recordSentMessagesV2(key, [cachedFc.reply]);
              acknowledgeMessagesV2(st, snapSeq);
              saveSocialV2State();
              appendActivity(`${key} [fact_check] 命中 24h 缓存，0 Token 秒回辟谣卡`);
              log(`[fact_check] ${key} 命中 24h 缓存 (${fcTrigger.mode})，0 Token 秒回`);
            } else {
              appendActivity(`${key} [fact_check] 24h 缓存辟谣卡发送失败，保留未读水位`);
              log(`[fact_check] ${key} 24h 缓存辟谣卡发送失败，未推进已读水位`);
            }
            return;
          }
        } else {
          const recentUnread = Array.isArray(st.unread) ? st.unread.slice(-5) : [];
          const mergedForwardIds = [...new Set([
            ...allForwardIds,
            ...recentUnread.flatMap((m) => (Array.isArray(m?.forwardIds) ? m.forwardIds : [])),
          ])];
          const anyMedia = mediaList.length > 0
            || recentUnread.some((m) => m?.hasMedia || (Array.isArray(m?.media) && m.media.length > 0));
          const directive = buildFactCheckDirective({
            mode: fcTrigger.mode,
            sender,
            hasForward: mergedForwardIds.length > 0,
            forwardIds: mergedForwardIds,
            hasMedia: anyMedia,
          });
          pendingFactCheckByKey.set(key, {
            fingerprint: fcTrigger.fingerprint,
            mode: fcTrigger.mode,
            preview: plainContent.slice(0, 80),
            directive,
            at: Date.now(),
          });
          if (fcTrigger.mode === 'auto') {
            pendingFactCheckPrevCooldown.set(key, factCheckAutoCooldown.get(key) || 0);
            factCheckAutoCooldown.set(key, Date.now());
          }
          st.bootstrapSent = true;
          saveSocialV2State();
          scheduleWakeV2(key, fcTrigger.mode === 'manual' ? 'fact_check' : 'fact_check_auto');
          appendActivity(`${key} [fact_check] 触发${fcTrigger.mode === 'manual' ? '主动求真' : '自动嗅探'}（${(fcTrigger.matchedSignals || []).join(', ')}）`);
          return;
        }
      }
      // 0 Token 网关层跟风复读（repeat_chain）：群友连续刷相同短句时直接复读，零大模型开销（仅 @ 唤醒群跳过）
      const isAtOnlyGroup = kind === 'group' && resolveSessionWakeOverrideV2(key)?.preset === 'at_only';
      const effectiveSelfIdForRepeat = String(event?.self_id ?? selfUserId ?? '').trim();
      const explicitAtSelfForRepeat = Array.isArray(event?.message)
        && event.message.some((seg) => seg?.type === 'at' && String(seg.data?.qq) === effectiveSelfIdForRepeat);
      if (
        kind === 'group'
        && !isAtOnlyGroup
        && !quoteTargetIsSelf
        && !explicitAtSelfForRepeat
        && !hasAtAllWithoutExplicitSelf(event?.message, event?.self_id ?? selfUserId)
      ) {
        const hit = repeatChain.observe(key, event.user_id, plainContent, cfg.socialV2?.repeatChain, Date.now(), event.message);
        if (hit.shouldRepeat && hit.text) {
          void sendToQQ(key, hit.text, { ai: false, segments: hit.segments }).catch(() => {});
          recordSentMessagesV2(key, [hit.text]);
          appendActivity(`${key} [repeat_chain] 0 Token 跟风复读：${hit.text}`);
          log(`[repeat_chain] ${key} 触发 0 Token 跟风复读: ${hit.text}`);
          return;
        }
      }
      if (!st.bootstrapSent && !isAtOnlyGroup) {
        if (kind === 'group' && hasAtAllWithoutExplicitSelf(event?.message, event?.self_id ?? selfUserId)) {
          appendActivity(`${key} [reserved2] 忽略 @全体成员 群公告首次唤醒`);
          return;
        }
        st.bootstrapSent = true;
        saveSocialV2State();
        scheduleWakeV2(key, 'bootstrap');
      } else {
        const reason = evaluateWakeTriggerV2(key, st, event, kind, textContent, plainContent, quoteTargetIsSelf);
        if (reason) {
          if (!st.bootstrapSent) {
            st.bootstrapSent = true;
            saveSocialV2State();
          }
          const isDirect = isPrivateSessionKey(key)
            || explicitAtSelfForRepeat
            || Boolean(quoteTargetIsSelf)
            || isDirectedWakeReason(reason);
          const useLlmSilence = Boolean(cfg.semanticAux?.enabled && cfg.semanticAux?.llmSilenceJudgeEnabled);
          const judge = await silenceJudge.evaluateAsync({
            key,
            reason,
            text: plainContent,
            recentMessages: st.recentMessages,
            isDirect,
            llmJudge: useLlmSilence ? (args) => semanticAux.judgeSilenceWithLlm(args) : null,
          });
          if (judge.blocked) {
            appendActivity(`${key} [silence_judge] 旁路拦截低价值唤醒 (score=${judge.score}, ${judge.reason})`);
            log(`[silence_judge] ${key} 0 Token 拦截唤醒 (${reason}, score=${judge.score}, ${judge.reason})`);
          } else {
            scheduleWakeV2(key, reason);
          }
        } else {
          extendPendingMessageMergeV2(key, st);
        }
      }
      appendActivity(`${key} [reserved2] 消息已入未读：${textContent.slice(0, 80)}`);
      return;
    }

    // 黑话学习素材：只从群聊普通消息进入滚动窗口（命令/角色控制语不学；只学当前消息自己的文字，不学引用原文）
    if (kind === 'group') {
      feedSlangWindow(key, sanitizeDisplayName(event.sender?.card || event.sender?.nickname) || String(event.user_id), plainContent);
    }

    // 角色扮演提示注入（仅注入给 agent，不影响群友之间的正常对话语义）
    const roleHint = currentRoleHint(key);

    // 群聊里带发送者信息，私聊不用；角色提示注入到消息开头（agent 可见）；
    // 管理员消息带身份标记（供 agent 识别，但其权限仍受工具面硬限制）
    const modelContent = currentMode === 'closed-agent' && isOwner ? textContent : sanitizeUntrustedText(textContent);
    const senderDisplay = sanitizeDisplayName(event.sender?.card || event.sender?.nickname) || String(event.user_id);
    const promptText = (roleHint ? roleHint + '\n\n' : '')
      + (isOwner ? '【管理员】' : '')
      + (kind === 'group'
        ? `${sanitizeUntrustedText(senderDisplay)}：${modelContent}`
        : modelContent)
      + mediaHintFor(key, messageRef, mediaList);

    appendActivity(`${key} ${isOwner ? '管理员' : '群友'} ${sanitizeDisplayName(event.sender?.nickname) || event.user_id}：${textContent.slice(0, 80)}`);

    if (kind === 'group' && isGroupMutedNow(key)) {
      log(`[mute-guard] ${key} 处于禁言退避期，跳过非二代模式投递`);
      return;
    }
    if (kind === 'group' && hasAtAllWithoutExplicitSelf(event?.message, event?.self_id ?? selfUserId)) {
      log(`[guard] ${key} 忽略 @全体成员 群公告`);
      return;
    }

    // 仿真群友模式：reserved 走状态机（观望/活跃/试探/退场）
    if (isSocialEnabled()) {
      const sender = kind === 'group' ? senderDisplay : '私聊';
      appendRecentMessage(key, sender, textContent, plainContent, quoteTargetIsSelf, isOwner, mediaList, messageRef); // AI 始终感知
      const st = socialState(key);

      // 退场中：收尾发言发出前不再接话，新消息进入摘要
      if (st.phase === 'exiting') {
        appendSummary(key, sender, textContent, plainContent, isOwner, mediaList, messageRef);
        log(`社交模式：${key} 退场中，新消息转入摘要`);
        return;
      }

      // 活跃超时：即使群里一直有人说话，到达随机上限后也主动收尾退场
      if (st.phase === 'active' && triggerActiveDurationExit(key, st, Date.now())) {
        appendSummary(key, sender, textContent, plainContent, isOwner, mediaList, messageRef);
        log(`社交模式：${key} 活跃超时退场中，新消息转入摘要`);
        return;
      }

      // 活跃 / 试探中：有新消息 → 保持活跃（或从试探回到活跃）
      if (st.phase === 'active' || st.phase === 'probing') {
        st.phase = 'active';
        st.lastActiveMessageAt = Date.now();
        st.probeDeadline = 0;
        // 私聊：发给你就是叫你，直接即时投递，不等轮询、不参与沉默
        if (kind === 'private') {
          const promptText = `${roleHint ? roleHint + '\n\n' : ''}${isOwner ? '【管理员】' : ''}${textContent}${mediaHintFor(key, messageRef, mediaList)}`;
          scheduleSocialReply(
            key, promptText,
            Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
            Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
            '私聊即时回应',
            false,
            mediaList
          );
          log(`社交模式：${key} 私聊活跃中收到消息，即时投递`);
          return;
        }
        log(`社交模式：${key} 活跃中收到消息，等待批量检测`);
        return;
      }

      // 启动阶段（观望）：触发条件 ① 明确对 AI 说（含引用机器人自己） ② 普通消息小概率
      // 指向性判断只基于当前消息自己的文字，不把引用原文算作“在叫 AI”
      const direct = isDirectAddress(plainContent, event, kind, key) || quoteTargetIsSelf;
      const randomTrigger = Math.random() < Number(cfg.social?.triggerProbability ?? 0.15);
      if (!direct && !randomTrigger) {
        appendSummary(key, sender, textContent, plainContent, isOwner, mediaList, messageRef);
        log(`社交模式：观望中未触发 ${key}（${sender}：${plainContent.slice(0, 40)}）`);
        return;
      }

      // 触发成功：进入活跃，贴最近上下文 + 当前消息 + 人格（仅此一次），让 AI 回复
      enterActive(key);
      const currentLine = (isOwner && kind === 'private') ? `【管理员】${sanitizeUntrustedText(sender)}：${sanitizeUntrustedText(textContent)}` : `${sanitizeUntrustedText(sender)}：${sanitizeUntrustedText(textContent)}`;
      const directionHint = textContent.includes('[引用') ? DIRECTION_HINT + '\n' : '';
      const replyInstruction = direct
        ? `请回复消息。\n${directionHint}${SPACE_SPLIT_HINT}`
        : `请根据情况决定是否回复。如果不需要回应、想潜水/不接话，请只输出 ${SILENT_MARKER}；否则正常回复。\n${directionHint}${SPACE_SPLIT_HINT}`;
      const promptText = `${roleHint ? roleHint + '\n\n' : ''}【群聊上下文】\n${buildContextBlock(key)}\n【当前消息】${currentLine}${mediaHintFor(key, messageRef, mediaList)}\n\n${replyInstruction}`;
      if (isOwner && kind === 'private') {
        log(`社交模式：管理员私聊触发，立即投递 ${key}`);
        await deliverPrompt(key, promptText, { media: mediaList });
      } else {
        scheduleSocialReply(
          key, promptText,
          Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
          Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
          '触发进入活跃',
          false,
          mediaList
        );
      }
      return;
    }

    // 普通聊天（chat / closed-agent）也走**同一个按会话 FIFO**（promptQueues）。
    //
    // 旧实现把 ensureSession → resolveMediaList → api.sessions.prompt 全写在这个函数里：
    // 先发的图片要等下载/压缩，后到的纯文本没有这段 await，于是先提交给 DSH ——
    // 模型看到的顺序变成「文本 B 在前、图片 A 在后」，QQ 上的回复顺序/上下文也跟着颠倒。
    // 把「媒体解析 + prompt 提交」一起放进同一条队列项，才能在会话内严格按到达顺序提交。
    if (!dshReady) await sendQueueHintOnce(key);
    const result = await deliverPrompt(key, promptText, { media: mediaList });
    if (result?.queued) {
      await sendQueueHintOnce(key);
      log(`DSH 不可用，消息入队 (${key})`);
      return;
    }
    if (result?.retried) return;
    if (result?.ok && !result.command && cfg.ackMessage && currentMode !== 'reserved2') {
      await sendToQQ(key, cfg.ackMessage);
    }
    if (result?.ok) log(`已投递 ${key}: ${promptText.slice(0, 80)}${promptText.length > 80 ? '…' : ''}`);
  }

  // 取消/拒绝一个挂起的提问或审批，并给 DSH 回执（超时、被新请求覆盖时使用）
  async function cancelPendingEntry(entry) {
    if (!entry) return;
    try {
      if (entry.kind === 'approval') {
        await withTimeout(api.respond({
          clientId: entry.clientId,
          eventId: entry.eventId,
          outcome: { kind: 'result', value: 'rejected' }
        }), 5000, '取消挂起回执');
        log(`已取消挂起审批（拒绝回执）: ${entry.eventId ?? entry.rpcId}`);
      } else if (entry.kind === 'question') {
        await withTimeout(api.respond({
          clientId: entry.clientId,
          eventId: entry.eventId,
          outcome: { kind: 'result', value: { answers: [] } }
        }), 5000, '取消挂起回执');
        log(`已取消挂起提问（空答案回执）: ${entry.eventId ?? entry.rpcId}`);
      }
    } catch (error) {
      log('取消挂起请求回执失败:', error?.message ?? error);
    }
  }

  // 回答挂起的提问/审批。返回 true 表示这次消息被消费掉了（不再进聊天流）。
  async function handlePendingAnswer(p, answerText, key, isOwner = false) {
    if (p.kind === 'question') {
      // 提问的答案会作为 agent 提问的权威回执发回 agent loop，因此与审批同级：只认 owner。
      // 非 owner 的回复既不该被当成答案，也不该被吞掉（调用方已按 isOwner 过滤，这里兜底）。
      if (!isOwner) return false;
      const answers = [];
      for (const q of p.questions) {
        const opts = q.options ?? [];
        const hit = opts.find((o) => o.label.trim().toLowerCase() === answerText.trim().toLowerCase());
        if (hit) answers.push({ id: q.id, selected: [hit.label] });
        else answers.push({ id: q.id, selected: [], custom: answerText });
      }
      try {
        const receipt = await api.respond({
          clientId: p.clientId,
          eventId: p.eventId,
          outcome: { kind: 'result', value: { answers } }
        });
        log(`已回答提问 (${key}):`, receipt);
        // 只有回执成功才移除挂起，且必须仍是同一个挂起（防止期间被新请求覆盖）
        if (pending.get(key) === p) pending.delete(key);
      } catch (error) {
        log('回答问题失败（保留挂起以便重试）:', error.message);
        await sendToQQ(key, '⚠️ 回答提交失败，请再回复一次。');
      }
      return;
    }
    if (p.kind === 'approval') {
      if (!isOwner) {
        await sendToQQ(key, '审批仅管理员可操作');
        return;
      }
      const t = answerText.trim().toLowerCase();
      let outcome = null;
      for (const w of APPROVE_WORDS) if (t === w) outcome = 'allowed-once';
      for (const w of REJECT_WORDS) if (t === w) outcome = 'rejected';
      if (!outcome) {
        await sendToQQ(key, '请回复「通过」或「拒绝」来决定这个审批');
        return;
      }
      try {
        const receipt = await api.respond({
          clientId: p.clientId,
          eventId: p.eventId,
          outcome: { kind: 'result', value: outcome }
        });
        log(`已处理审批 (${key}): ${outcome}`, receipt);
        await sendToQQ(key, outcome === 'allowed-once' ? '✅ 已通过审批' : '❌ 已拒绝审批');
        // 只有回执成功才移除挂起，且必须仍是同一个挂起（防止期间被新请求覆盖）
        if (pending.get(key) === p) pending.delete(key);
      } catch (error) {
        log('处理审批失败（保留挂起以便重试）:', error.message);
        await sendToQQ(key, '⚠️ 审批回执提交失败，请再回复一次「通过」或「拒绝」。');
      }
      return;
    }
  }

  // 二代拍一拍（notify/poke）事件处理：写入消息流并按需唤醒。
  // ── 撤回事件（group_recall / friend_recall）──────────────────────────────────
  //
  // 上游只挂了 `notify`（拍一拍），**完全没有**撤回分支。后果：
  //
  //   ① 被撤回的消息仍然留在 recentMessages / unread 里，模型还能读到它 ——
  //      "撤回"在用户认知里是"这句话不算数了"，但在模型上下文里它照旧生效；
  //   ② 模型可能引用一条**已经不存在**的消息（引用/看图/复述都会指向空气）；
  //   ③ 群友可以"发敏感内容 → 撤回"来规避，而桥接这边什么都没发生。
  //
  // 这里把撤回落到存储层：命中 messageId 的条目替换成占位（保留 seq/时间，不删条目
  // —— 删掉会让 seq 出现空洞，而已读水位是按 seq 走的）。同时清掉派生缓存
  // （引用解析缓存 / 媒体缓存 / 转发 id / 黑话窗口），否则它们还会把原文吐出来。
  function handleRecallNotice(event) {
    const type = event?.notice_type;
    if (type !== 'group_recall' && type !== 'friend_recall') return false;
    const channel = event?._channel === 'wechat' ? 'wechat' : 'qq';
    const groupId = event?.group_id ?? event?.groupId ?? null;
    const key = groupId != null ? convKey('group', String(groupId), channel) : convKey('private', String(event?.user_id ?? ''), channel);
    const canonical = canonicalV2Key(key);
    const messageId = event?.message_id != null ? String(event.message_id) : '';
    if (!canonical || !messageId) return false;
    const st = socialV2.conversations.get(canonical);
    if (!st) return false;

    const originals = [...(st.recentMessages || []), ...(st.unread || [])]
      .filter((m) => m && String(m.messageId ?? '') === messageId);
    if (!originals.length) return false;

    // 占位：保留 seq 与时间（水位与排序都依赖它们），正文换成明确标记。
    const placeholder = (m) => ({
      ...m,
      text: '[该消息已被撤回]',
      plain: '[该消息已被撤回]',
      tail: '',
      media: [],
      hasMedia: false,
      forwardIds: [],
      hasForward: false,
      recalled: true
    });
    for (const field of ['recentMessages', 'unread']) {
      st[field] = (st[field] || []).map((m) => (String(m?.messageId ?? '') === messageId ? placeholder(m) : m));
    }
    // 派生缓存必须一起清，否则它们还会把原文吐回去。
    for (const cached of replyInfoCache.keys()) {
      if (String(cached).startsWith(`${canonical}:`)) replyInfoCache.delete(cached);
    }
    const media = messageMediaStore.get(canonical);
    if (media) {
      media.delete(messageId);
      for (const m of originals) if (m.seq != null) media.delete(String(m.seq));
    }
    for (const m of originals) {
      for (const fid of m.forwardIds || []) seenForwardIds.get(canonical)?.delete(String(fid));
    }
    saveSocialV2State();
    log(`已处理撤回：${canonical} messageId=${messageId}`);
    return true;
  }

  async function handlePokeNotice(event) {
    if (!event || event.sub_type !== 'poke') return;
    const selfId = event.self_id;
    const groupId = event.group_id ?? event.groupId ?? null;
    const senderIdRaw = event.sender_id ?? event.user_id ?? event.sender?.user_id ?? null;
    const targetIdRaw = event.target_id ?? event.targetId ?? null;
    const senderId = senderIdRaw != null ? String(senderIdRaw) : '';
    if (ignoredSender(senderId, cfg)) return;
    const targetId = targetIdRaw != null ? String(targetIdRaw) : '';
    // 自己发出的拍一拍不回灌给 AI（避免把“我拍了别人”当成群友事件）。
    if (senderId && selfId != null && String(senderId) === String(selfId)) return;
    const pokeChannel = event?._channel === 'wechat' ? 'wechat' : 'qq';
    let key;
    let kind;
    let id;
    if (groupId != null) {
      kind = 'group';
      id = String(groupId);
      key = convKey('group', id, pokeChannel);
    } else {
      kind = 'private';
      const peer = event.user_id ?? senderId;
      if (!peer) return;
      id = String(peer);
      key = convKey('private', id, pokeChannel);
    }
    if (!modeAllowed(key, kind, id, cfg, currentMode, pokeChannel)) return;
    if (currentMode !== 'reserved2') {
      appendActivity(`${key} 收到拍一拍事件（非 reserved2，仅记录）：${senderId} -> ${targetId}`);
      return;
    }
    let sender = senderId;
    if (kind === 'group' && senderId) {
      try {
        sender = await resolveGroupMemberName(Number(id), senderId, pokeChannel) || senderId;
      } catch {}
    }
    const targetIsSelf = !!targetId && selfId != null && String(targetId) === String(selfId);
    const isOwner = pokeChannel === 'qq' && cfg.ownerQQ != null && String(cfg.ownerQQ).trim() !== '' && String(senderId) === String(cfg.ownerQQ).trim();
    const msg = appendSocialV2Poke(key, {
      sender,
      userId: senderId || null,
      targetId: targetId || null,
      targetIsSelf,
      isOwner,
      groupId: groupId != null ? String(groupId) : null,
      action: event.action,
      suffix: event.suffix
    });
    appendActivity(`${key} 拍一拍事件：${msg.text.slice(0, 80)}`);
    if (currentMode !== 'reserved2') return;
    if (socialV2.paused) return;
    if (kind === 'group' && resolveSessionWakeOverrideV2(key)?.preset === 'at_only') return;
    const st = getSocialV2State(key);
    if (!st.bootstrapSent) {
      st.bootstrapSent = true;
      saveSocialV2State();
      scheduleWakeV2(key, 'bootstrap');
    } else if (st.wakeConfig?.triggers?.poke) {
      scheduleWakeV2(key, 'poke');
    }
  }

  async function registerPending(key, entry) {
    const existing = pending.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      pending.delete(key);
      log(`新挂起请求覆盖旧请求 (${key})`);
      cancelPendingEntry(existing).catch(() => {});
    }
    const timer = setTimeout(() => {
      if (pending.get(key) === entry) {
        pending.delete(key);
        log(`挂起请求超时 (${key})`);
        cancelPendingEntry(entry).catch(() => {});
        sendToQQ(key, '⏰ 等待回答超时，已取消该请求');
      }
    }, cfg.questionTimeoutMs);
    entry.timer = timer;
    pending.set(key, entry);
  }

  // DSH 事件流 → QQ

  /**
   * 把一条 session/event 喂给该会话的 turn collector，并维护 collectors 的生命周期。
   *
   * 两条不变量（都曾被真实故障踩过）：
   *   ① 只为 turn/start 建 collector —— 任何事件都建的话，一条重连后补发的
   *      assistant/message 就会留下永不结束的空 collector，而「会话是否繁忙」正是按
   *      collectors.has() 判断的 ⇒ 这个会话从此再也收不到唤醒；
   *   ② turn/end 即使没有匹配的 turn/start（重连快照没带上）也要清掉已成空壳的
   *      collector，否则同样会永久繁忙。
   */
  function trackTurnEvent(sessionId, event) {
    // 交付游标：live turn/start 记录“已开始”，live turn/end 记录“已交付”。
    // 必须在 `if (ended)` 的发送分支之前推进：ended 分支有大量 continue（静默、工具已发、
    // 安全拦截、空回复……），无论哪种都说明这个回合已经被 live 通道消费过，不能再补发。
    if (event?.type === 'turn/start') markTurnStarted(sessionId, event.data?.turn, event.seq);
    let collector = collectors.get(sessionId);
    if (!collector && event?.type === 'turn/start') {
      collector = createTurnCollector();
      collectors.set(sessionId, collector);
    }
    const ended = collector ? collector.push(event) : null;
    if (ended) {
      // 回合正常收尾：collector 立刻释放。v2TurnStartAt 留给调用方（无行动判定要用它），
      // 调用方在 `if (ended)` 分支里用完再删。
      markTurnDelivered(sessionId, ended.turn, event?.seq);
      collectors.delete(sessionId);
    } else if (event?.type === 'turn/end' && (!collector || collector.size?.() === 0)) {
      collectors.delete(sessionId);
      v2TurnStartAt.delete(sessionId);
      turnLeaseNoted.delete(sessionId);
    }
    return { collector, ended };
  }

  async function* sessionEvents() {
    // follow(activate:true) 会在快照到达前恢复冷 Agent，不能先订阅再等后台探活撤权。
    // 每次连接都重新读 DSH：断线期间模式/管理员/preset 也可能已变，旧缓存不足以授权。
    await withTimeout(refreshMode({ requireOnline: true }), DSH_CONTROL_TIMEOUT_MS, '恢复会话模式校验');
    await withTimeout(refreshPresetList({ requireOnline: true }), DSH_CONTROL_TIMEOUT_MS, '恢复会话 preset 校验');
    reconcileSessionPolicies();
    for (const sessionId of Object.values(state.sessions)) api.events.follow(sessionId);
    yield* api.events.mux({});
  }

  async function pumpMux() {
    // 事件流重连退避：DSH 侧流被立刻关闭时（例如版本不兼容，见 issue #34），
    // 固定 3 秒重连会以每分钟 20 行的速度刷屏，真正有用的错误反而被淹没。
    let retryMs = 3000;
    let failureStreak = 0;
    for (;;) {
      let framesThisStream = 0;
      try {
        log(isAgyBackend ? '连接 AGY CLI 事件流…' : '连接 DSH 事件流…');
        for await (const envelope of sessionEvents()) {
          framesThisStream += 1;
          const frame = envelope.payload;
          // 会话开场快照：喂 token 账本 + 重建未结束回合；其中的**历史** turn/end 绝不能
          // 走 session/event 通道（那会把早已结束的回合当成新回合去发 QQ 回复）。
          // 断线窗口内完成的回合由 replayCompletedTurns 按持久化游标补发并去重。
          if (frame.type === 'session/snapshot') {
            await handleSessionSnapshot(frame.sessionId, frame.snapshot);
            continue;
          }
          if (frame.type === 'session/event') {
            // Token 记账放在最前面：无论会话是否仍属当前模式/是否学习会话，
            // 花掉的钱都是真的，都必须入账（归属由 resolveKey 决定）。
            recordSessionUsage(frame.sessionId, frame.event);
            if (biliRuntime.activeTurns.has(frame.sessionId) && frame.event?.type === 'turn/end') {
              const cur = biliRuntime.activeTurns.get(frame.sessionId);
              const nextCount = (typeof cur === 'object' ? (Number(cur?.count) || 0) : 1) - 1;
              if (nextCount <= 0) biliRuntime.activeTurns.delete(frame.sessionId);
              else biliRuntime.activeTurns.set(frame.sessionId, { count: nextCount, updatedAt: Date.now() });
            }
            const key = reverse.get(frame.sessionId);
            if (!key) {
              // 黑话学习会话：只收集 turn，不发送 QQ，并唤醒等待中的学习任务。
              if (learnerSessions.has(frame.sessionId)) {
                // 与主 collector 同样的道理（issue #26 的补充）：**只有 turn/start 才建** collector。
                // 迟到事件（session/end-seed、session/title、model/selection…）不会有 turn/end，
                // 若在这里顺手建一个，它会永远留在 learnerCollectors 里并吞掉后续 turn 事件，
                // 等待者要么拿不到结果、要么拿到错位的文本。
                let learnerCollector = learnerCollectors.get(frame.sessionId) ?? null;
                if (!learnerCollector && frame.event.type === 'turn/start') {
                  learnerCollector = createTurnCollector();
                  learnerCollectors.set(frame.sessionId, learnerCollector);
                }
                const learnerEnded = learnerCollector ? learnerCollector.push(frame.event) : null;
                if (learnerEnded) {
                  learnerCollectors.delete(frame.sessionId);
                  const waiters = learnerWaiters.get(frame.sessionId) ?? [];
                  const waiter = waiters.shift();
                  if (waiters.length === 0) learnerWaiters.delete(frame.sessionId);
                  if (waiter) {
                    clearTimeout(waiter.timer);
                    if (learnerEnded.reason.kind === 'completed') {
                      if (learnerEnded.text.trim()) {
                        waiter.resolve(learnerEnded.text);
                      } else {
                        waiter.reject(new Error('学习会话已完成但返回空文本'));
                      }
                    } else {
                      const errDetail = learnerEnded.reason?.error?.message || learnerEnded.reason.kind;
                      waiter.reject(new Error(`学习会话 turn 未正常完成：${errDetail}`));
                    }
                  }
                  // 旧学习会话 turn 结束后仅在无挂起等待者时移除监听，避免迟到 turn/end 破坏后续请求
                  if (frame.sessionId !== slangLearnerSessionId && !(learnerWaiters.get(frame.sessionId)?.length > 0)) {
                    learnerSessions.delete(frame.sessionId);
                    api.events.forget?.(frame.sessionId);
                    modelAppliedSessions.delete(frame.sessionId);
                  }
                }
              }
              continue;
            }
            // 追踪当前 turn 是否成功调用过 MCP 发送类工具：
            if (!isCurrentSession(key, frame.sessionId)) continue;
            // 只有“发送成功”才跳过自动转发；如果工具调用失败，仍允许 AI 的文本正常发出。
            if (frame.event.type === 'turn/start') {
              sendToolSucceededSessions.delete(frame.sessionId);
              pendingSendToolCalls.delete(frame.sessionId);
              v2TurnStartAt.set(frame.sessionId, Date.now());
              turnLeaseNoted.delete(frame.sessionId);
            }
            if (frame.event.type === 'tool/call') {
              const toolName = String(frame.event.data?.name ?? '');
              const callId = frame.event.data?.callId;
              const args = sanitizeToolArgs(frame.event.data?.arguments ?? frame.event.data?.input ?? frame.event.data);
              appendToolLog({ type: 'call', time: new Date().toISOString(), key, sessionId: frame.sessionId, tool: toolName, args });
              if (callId != null) {
                if (isSendToolName(toolName)) {
                  let pending = pendingSendToolCalls.get(frame.sessionId);
                  if (!pending) {
                    pending = new Set();
                    pendingSendToolCalls.set(frame.sessionId, pending);
                  }
                  pending.add(callId);
                }
                let nameMap = toolCallNames.get(frame.sessionId);
                if (!nameMap) {
                  nameMap = new Map();
                  toolCallNames.set(frame.sessionId, nameMap);
                }
                nameMap.set(String(callId), toolName);
              }
            }
            if (frame.event.type === 'tool/result') {
              const callId = frame.event.data?.message?.source?.callId;
              const toolName = callId != null ? (toolCallNames.get(frame.sessionId)?.get(String(callId)) ?? '') : '';
              const resultBlock = frame.event.data?.message?.content?.[0];
              const resultError = frame.event.data?.message?.isError === true || resultBlock?.isError === true;
              const errorText = resultError ? String(resultBlock?.text ?? resultBlock?.error ?? frame.event.data?.message?.error ?? '') : '';
              appendToolLog({
                type: 'result',
                time: new Date().toISOString(),
                key,
                sessionId: frame.sessionId,
                tool: toolName,
                ok: !resultError,
                error: errorText ? sanitizeToolArgs(errorText) : null
              });
              if (callId != null) {
                toolCallNames.get(frame.sessionId)?.delete(String(callId));
                const pending = pendingSendToolCalls.get(frame.sessionId);
                if (pending?.has(callId)) {
                  pending.delete(callId);
                  if (pending.size === 0) pendingSendToolCalls.delete(frame.sessionId);
                  if (!resultError) {
                    sendToolSucceededSessions.add(frame.sessionId);
                  }
                }
              }
            }
            // collector 生命周期见 trackTurnEvent()：只为 turn/start 建、空壳 turn/end 即清。
            const { ended } = trackTurnEvent(frame.sessionId, frame.event);
            if (ended) {
              // reserved2 无行动兜底：普通唤醒回合若既没发消息、也没 mark_read / set_wake_config，
              // 则累计 noActionCount；达到阈值后自动重置 WakeConfig，避免 AI 卡死。
              const silentQueueNow = social.silentTurns.get(frame.sessionId) ?? [];
              const isSilentTurn = silentQueueNow.length > 0;
              if (currentMode === 'reserved2' && key && !isSilentTurn) {
          const st = getSocialV2State(key);
                const turnStart = v2TurnStartAt.get(frame.sessionId) ?? 0;
                const sendToolHit = sendToolSucceededSessions.has(frame.sessionId);
                // turn/start 丢了（重连后由快照补发的回合）就无从判断「这一轮有没有行动」：
                // 此时记 miss 会冤枉 AI，连续 3 次就把 AI 自己设的唤醒配置重置成默认值。
                if (turnStart > 0 || sendToolHit) {
                  const actionTaken = sendToolHit || (turnStart > 0 && st.lastActionAt >= turnStart);
                  if (actionTaken) {
                    st.wakeConfig.noActionCount = 0;
                  } else {
                    st.wakeConfig.noActionCount = (st.wakeConfig.noActionCount || 0) + 1;
                    const limit = Number(cfg.socialV2?.wake?.noActionLimit) || 3;
                    if (st.wakeConfig.noActionCount >= limit) {
                      log(`[reserved2] ${key} 连续 ${st.wakeConfig.noActionCount} 次唤醒无行动，重置唤醒配置`);
                      st.wakeConfig = defaultWakeConfigV2(key);
                      st.bootstrapSent = true;
                      st.wakeConfig.noActionCount = 0;
                    }
                  }
                  saveSocialV2State();
                } else {
                  log(`[reserved2] ${key} 回合结束但缺少 turn/start（重连补发），跳过无行动计数`);
                }
                const turnReplied = Boolean(sendToolHit || (turnStart > 0 && st.lastAiReplyAt >= turnStart));
                const turnLatencyMs = turnStart > 0 ? Math.max(0, Date.now() - turnStart) : 0;
                runtimeMetrics.recordTurnOutcome({ replied: turnReplied, latencyMs: turnLatencyMs, key });
              }
              v2TurnStartAt.delete(frame.sessionId);
              collectors.delete(frame.sessionId);
              turnLeaseNoted.delete(frame.sessionId);
              if (key) botPermissions.resetTurnCounters(key);
              const sendToolSucceeded = sendToolSucceededSessions.has(frame.sessionId);
              sendToolSucceededSessions.delete(frame.sessionId);
              pendingSendToolCalls.delete(frame.sessionId);
              toolCallNames.delete(frame.sessionId);
              // 标记本次 turn 是否为“活跃超时退场”发言（用于准确回到观望，避免把旧回复误判为退场）
              const isFarewell = social.exitingSessions.has(frame.sessionId);
              if (isFarewell) social.exitingSessions.delete(frame.sessionId);
              // 摘要投喂触发的 turn：回复静默（不发送到 QQ）。
              // 用 FIFO 时间戳队列 + 超时回收，避免计数残留吞掉后续正常回复。
              const silentQueue = social.silentTurns.get(frame.sessionId) ?? [];
              const silentNow = Date.now();
              while (silentQueue.length && silentNow - silentQueue[0].ts > SILENT_TURN_TIMEOUT_MS) silentQueue.shift();
              if (silentQueue.length > 0) {
                silentQueue.shift();
                if (silentQueue.length > 0) social.silentTurns.set(frame.sessionId, silentQueue);
                else social.silentTurns.delete(frame.sessionId);
                log(`摘要投喂 turn 结束，静默 (${key})`);
                continue;
              }
              // reserved2 防遗忘：每次唤醒回合结束时，若 AI 没有调用 qq_set_wake_config 设置下一次唤醒条件，
              // 则发送提醒；连续未设置达到上限后重置为默认唤醒配置。静默/后台提醒回合已在上方 continue，不触发。
              const hadExplicitMarkRead = markReadCalledKeys.has(key);
              const hadExplicitWakeConfig = wakeConfigUpdatedKeys.has(key);
              if (pendingWakeKeys.has(key)) {
                pendingWakeKeys.delete(key);
                disarmPendingWakeLease(key);
                if (isPrivateSessionKey(key)) {
                  // 私聊每条新消息都会 100% 触发唤醒，无需强制追问唤醒条件或阻塞 5 分钟沉睡观察窗口
                  const ownerTurnStartAt = v2TurnStartAt.get(frame.sessionId) ?? 0;
                  const ownerActuallyReplied = sendToolSucceeded && (Number(socialV2.conversations.get(key)?.lastAiReplyAt) || 0) >= ownerTurnStartAt;
                  onOwnerProactiveTurnEndedV2(key, ownerActuallyReplied);
                  wakeConfigUpdatedKeys.delete(key);
                  markReadCalledKeys.delete(key);
                  wakeConfigMissCount.delete(key);
                  replayPendingWakeReasonsV2(key);
                } else if (hadExplicitWakeConfig || hadExplicitMarkRead) {
                  ensureWakeableV2(getSocialV2State(key), { key });
                  wakeConfigUpdatedKeys.delete(key);
                  markReadCalledKeys.delete(key);
                  wakeConfigMissCount.delete(key);
                  replayPendingWakeReasonsV2(key);
                } else if (sendToolSucceeded && cfg.socialV2?.wake?.preSleepWaitEnabled !== true) {
                  // 省流模式自动收尾：模型本轮已成功发出消息但漏传 throughSeq / 漏调 mark_read 时，
                  // 自动将已展示快照推进标读并完成收尾，绝不再额外补发一轮提醒 Turn 白烧额度！
                  const stAuto = getSocialV2State(key);
                  acknowledgeMessagesV2(stAuto, readThroughSeqV2(stAuto));
                  ensureWakeableV2(stAuto, { key });
                  wakeConfigMissCount.delete(key);
                  saveSocialV2State();
                  log(`[reserved2] ${key} 本轮已发送消息，省流模式自动确认已读收尾（免除追问提醒）`);
                  replayPendingWakeReasonsV2(key);
                } else {
                  const currentMiss = (wakeConfigMissCount.get(key) ?? 0) + 1;
                  const maxReminders = Number(cfg.socialV2?.wake?.maxWakeConfigReminders) || 1;
                  if (currentMiss < maxReminders) {
                    wakeConfigMissCount.set(key, currentMiss);
                    pendingWakeKeys.add(key);
                    armPendingWakeLease(key);
                    deliverPrompt(key, buildWakeReminderPromptV2(key)).then((result) => {
                      if (result && result.ok === false) {
                        pendingWakeKeys.delete(key);
                        disarmPendingWakeLease(key);
                      }
                    }).catch((error) => {
                      pendingWakeKeys.delete(key);
                      disarmPendingWakeLease(key);
                      log(`[reserved2] ${key} 唤醒提醒投递失败: ${error?.message ?? error}`);
                    });
                    log(`[reserved2] ${key} 未设置唤醒条件，发送提醒 (${currentMiss}/${maxReminders})`);
                  } else {
                    const st = getSocialV2State(key);
                    acknowledgeMessagesV2(st, readThroughSeqV2(st));
                    st.wakeConfig = defaultWakeConfigV2(key);
                    wakeConfigMissCount.delete(key);
                    saveSocialV2State();
                    log(`[reserved2] ${key} 未显式收尾，已自动标读并重置为默认潜水唤醒配置`);
                    replayPendingWakeReasonsV2(key);
                  }
                }
              } else {
                // 繁忙期间被暂存的唤醒原因：仅在非追问提醒分支下当前 turn 结束后补发
                replayPendingWakeReasonsV2(key);
              }
              if (ended.reason.kind === 'completed' && ended.text.trim()) {
                const plain = mdToPlain(ended.text);
                // 纯 Markdown/空白输出按“无文本”处理，避免后续 planSocialTimeline 拿空串崩溃。
                if (!plain.trim()) {
                  log(`agent 回复为空（仅格式/空白）(${key})`);
                  if (isFarewell) {
                    const st = socialState(key);
                    if (st.phase === 'exiting') {
                      st.phase = 'idle';
                      st.activeDeadlineAt = 0;
                      st.activeExitAt = 0;
                      log(`社交模式：${key} 空退场回合，回到观望`);
                    }
                  }
                  continue;
                }
                // 社交模式静默标记：AI 主动选择“潜水/不接话”，不发送到 QQ
                if (isSilentMarker(plain)) {
                  log(`社交模式：AI 选择静默（${SILENT_MARKER}）(${key})`);
                  if (isFarewell) {
                    const st = socialState(key);
                    if (st.phase === 'exiting') {
                      st.phase = 'idle';
                      st.activeDeadlineAt = 0;
                      st.activeExitAt = 0;
                      log(`社交模式：${key} 退场选择静默，回到观望`);
                    }
                  }
                  continue;
                }
                // 本回合已经通过 MCP 发送工具成功发出消息：跳过自动转发，避免重复发送。
                if (sendToolSucceeded) {
                  log(`工具已发送消息，跳过自动转发 (${key})`);
                  if (isFarewell) {
                    const st = socialState(key);
                    if (st.phase === 'exiting') {
                      st.phase = 'idle';
                      st.activeDeadlineAt = 0;
                      st.activeExitAt = 0;
                      log(`社交模式：${key} 工具发送后退场完成，回到观望`);
                    }
                  }
                  continue;
                }
                // 审计（对完整文本执行，避免截断漏判；这里只判断，不发送，避免双重发送）
                const hasKnownToken = hasKnownTokenFragment(plain);
                if (shouldAuditKey(key) && (SENSITIVE_RE.test(plain) || hasKnownToken)) {
                  log(`⚠️ 回复被安全策略拦截 (${key})，疑似包含敏感信息${hasKnownToken ? '（含会话令牌）' : ''}`);
                  appendActivity(`${key} agent 回复被拦截（疑似敏感信息${hasKnownToken ? '/会话令牌' : ''}）`);
                  if (cfg.security?.interceptNotify !== false) {
                    await sendToQQ(key, '⚠️ 本条回复因疑似包含敏感信息（路径/凭据/会话令牌）被安全策略拦截，已记录并通知管理员。');
                  }
                  if (isFarewell) {
                    const st = socialState(key);
                    if (st.phase === 'exiting') {
                      st.phase = 'idle';
                      st.activeDeadlineAt = 0;
                      st.activeExitAt = 0;
                      log(`社交模式：${key} 退场发言被拦截，回到观望`);
                    }
                  }
                  continue;
                }
                // 仿真群友模式：时间线多段发送（主回复 + 可选二次补刀）
                if (isSocialEnabled()) {
                  if (shouldBlockSilentReply(key)) {
                    log(`静默模式，拦截在途回复 (${key})`);
                    appendActivity(`${key} 静默模式，拦截在途回复`);
                    if (isFarewell) {
                      const st = socialState(key);
                      if (st.phase === 'exiting') {
                        st.phase = 'idle';
                        st.activeDeadlineAt = 0;
                        st.activeExitAt = 0;
                        log(`社交模式：${key} 静默模式下退场回合被拦截，回到观望`);
                      }
                    }
                    continue;
                  }
                  const timeline = planSocialTimeline(plain, cfg.social);
                  const messages = timeline.main;
                  log(`agent 回复 (${key}) ${plain.length} 字 → ${messages.length} 条`);
                  appendActivity(`${key} agent 回复：${messages[0].slice(0, 80)}${messages.length > 1 ? '（分' + messages.length + '条）' : ''}${messages[0].length > 80 ? '…' : ''}`);
                  if (messages.length > 1) {
                    await sendBurstToQQ(key, messages, cfg.social);
                  } else {
                    await sendToQQ(key, messages[0], { ai: true });
                  }
                  // 发言后刷新活跃时间，并调度可能的二次补刀
                  const st = socialState(key);
                  if (isFarewell) {
                    // 确认为退场发言：不再刷新活跃时间、不调度补刀，直接进入观望
                    st.phase = 'idle';
                    st.activeDeadlineAt = 0;
                    st.activeExitAt = 0;
                    log(`社交模式：${key} 退场发言完成，进入观望`);
                  } else if (st.phase === 'exiting') {
                    // 退场期间有旧回复恰好完成：照常发出，但不把它当作退场，也不调度补刀
                    log(`社交模式：${key} 退场期间旧回复完成，保持退场状态`);
                  } else {
                    if (lastSendSucceeded(key)) {
                      st.lastActiveMessageAt = Date.now();
                      st.lastAiReplyAt = Date.now();
                      log(`社交模式：发言完成，刷新活跃时间 (${key})`);
                    } else {
                      // 发送其实失败了（网关报错/超时/被限流）。旧代码照样刷新时间戳，
                      // 于是「我说过话了」这个判断被写进状态：主动发言概率被压低、
                      // 活跃调度往前走，而群里根本没收到消息。这里不刷新，让下一轮照常补上。
                      log(`社交模式：${key} 本轮发言未送达（QQ 发送失败），不刷新活跃时间`);
                    }
                  }
                } else if (currentMode === 'reserved2') {
                  const cleanedPrivate = plain.replace(/^\[abuse\|gpt\]\s*/i, '').trim();
                  const pst = isPrivateSessionKey(key) ? getSocialV2State(key) : null;
                  const isPureFinishPunctuation = /^[。\.…·\s]+$/.test(cleanedPrivate);
                  const looksLikeInternalSummary = isPureFinishPunctuation || /(?:^(?:已收尾|进入潜水|本轮唤醒|发送失败|调用失败|操作失败)|unreadCount|throughSeq|preSleepWait|qq_wait_for_messages|qq_set_wake_config|qq_mark_read|qq_send_message|私聊会话\s*(?:qq:|wechat:)?private:|保持不打扰|无需回复|agent\s*token|会话令牌|token\s*无效|未授权|Encountered error|403\s*Forbidden)/i.test(cleanedPrivate);
                  if (
                    isPrivateSessionKey(key)
                    && !hadExplicitMarkRead
                    && !hadExplicitWakeConfig
                    && !isTimerWakeReason(pst?.lastWakeReason)
                    && (Array.isArray(pst?.unread) && pst.unread.length > 0)
                    && cleanedPrivate
                    && !looksLikeInternalSummary
                  ) {
                    if (!shouldBlockSilentReply(key)) {
                      const snapSeq = readThroughSeqV2(pst);
                      log(`[reserved2] 私聊未调发送工具，自动兜底转发文本回复 (${key}) ${cleanedPrivate.length} 字`);
                      appendActivity(`${key} [reserved2] 私聊兜底回复：${cleanedPrivate.slice(0, 80)}${cleanedPrivate.length > 80 ? '…' : ''}`);
                      await sendToQQ(key, cleanedPrivate, { ai: true });
                      if (lastSendSucceeded(key)) {
                        acknowledgeMessagesV2(pst, snapSeq);
                        recordSentMessagesV2(key, [cleanedPrivate]);
                        saveSocialV2State();
                      }
                    }
                  } else {
                    log(`[reserved2] AI 内部输出（不自动转发）(${key}): ${plain.slice(0, 80)}`);
                    appendActivity(`${key} [reserved2] AI 内部输出：${plain.slice(0, 80)}${plain.length > 80 ? '…' : ''}`);
                  }
                } else {
                  if (shouldBlockSilentReply(key)) {
                    log(`静默模式，拦截在途回复 (${key})`);
                    appendActivity(`${key} 静默模式，拦截在途回复`);
                    continue;
                  }
                  log(`agent 回复 (${key}) ${plain.length} 字`);
                  appendActivity(`${key} agent 回复：${plain.slice(0, 80)}${plain.length > 80 ? '…' : ''}`);
                  await sendToQQ(key, plain, { ai: true });
                }
              } else if (ended.reason.kind === 'error') {
                const isThinkingGuard = Boolean(ended.reason?.thinkingGuardTripped || ended.reason?.error?.thinkingGuardTripped)
                  || /单步思考超过防卡死上限/.test(String(ended.reason?.message || ended.reason?.error?.message || ''));
                if (isThinkingGuard) {
                  log(`🛡️ 触发防长思考熔断 (${key})：${ended.reason?.message || ended.reason?.error?.message || ''}`);
                  appendActivity(`${key} 🛡️ 防长思考熔断：思考过长已中止，自动脱身`);
                  if (currentMode === 'reserved2') {
                    const guardSt = getSocialV2State(key);
                    acknowledgeMessagesV2(guardSt, readThroughSeqV2(guardSt));
                    guardSt.wakeConfig = defaultWakeConfigV2(key);
                    saveSocialV2State();
                    if (!sendToolSucceeded && !shouldBlockSilentReply(key) && !socialV2.paused) {
                      const bailoutMsg = '差点被这道难题把 CPU 想冒烟了…这种硬核证明还是交给人类科学家吧，本猫不推了！';
                      await sendToQQ(key, bailoutMsg, { ai: true }).catch(() => {});
                      recordSentMessagesV2(key, [bailoutMsg]);
                    }
                  } else if (!sendToolSucceeded && !shouldBlockSilentReply(key)) {
                    await sendToQQ(key, '差点把脑子想冒烟了，这道硬核证明本猫不硬推啦～', { ai: true }).catch(() => {});
                  }
                } else {
                  await reportTurnFailure(key, 'error', ended.reason.error);
                }
                if (isFarewell) {
                  const st = socialState(key);
                  if (st.phase === 'exiting') {
                    st.phase = 'idle';
                    st.activeDeadlineAt = 0;
                    st.activeExitAt = 0;
                    log(`社交模式：${key} 退场发言出错，回到观望`);
                  }
                }
              } else if (ended.reason.kind === 'aborted') {
                await reportTurnFailure(key, 'aborted');
                if (isFarewell) {
                  const st = socialState(key);
                  if (st.phase === 'exiting') {
                    st.phase = 'idle';
                    st.activeDeadlineAt = 0;
                    st.activeExitAt = 0;
                    log(`社交模式：${key} 退场发言中止，回到观望`);
                  }
                }
              } else if (!ended.text.trim()) {
                // completed 但没文本（纯工具调用回合）
                log(`回合完成但无文本 (${key})`);
                if (isFarewell) {
                  const st = socialState(key);
                  if (st.phase === 'exiting') {
                    st.phase = 'idle';
                    st.activeDeadlineAt = 0;
                    st.activeExitAt = 0;
                    log(`社交模式：${key} 退场回合无文本，回到观望`);
                  }
                }
              }
            }
          } else if ((frame.type === 'question/requested' || frame.type === 'approval/requested') && learnerSessions.has(frame.sessionId)) {
            // 黑话学习会话不应向用户提问/请求审批；自动跳过，避免阻塞学习任务。
            try {
              if (frame.type === 'question/requested') {
                await api.respond({
                  clientId: frame.clientId,
                  eventId: frame.eventId,
                  outcome: { kind: 'result', value: { answers: frame.questions.map((q) => ({ id: q.id, selected: [], custom: '' })) } }
                });
              } else {
                await api.respond({
                  clientId: frame.clientId,
                  eventId: frame.eventId,
                  outcome: { kind: 'result', value: 'rejected' }
                });
              }
              log('黑话学习会话自动跳过提问/审批');
            } catch (error) {
              log('自动响应学习会话提问/审批失败:', error?.message ?? error);
            }
          } else if (frame.type === 'question/requested') {
            const key = reverse.get(frame.sessionId);
            if (!key) continue;
            if (!isCurrentSession(key, frame.sessionId)) { await cancelPendingEntry({ ...frame, kind: 'question' }); continue; }
            const lines = frame.questions.map((q, i) => {
              const qText = String(q.question ?? '');
              const sensitive = shouldAuditKey(key) && SENSITIVE_RE.test(qText);
              if (sensitive) log(`⚠️ 提问文本含敏感信息，已隐藏 (${key})`);
              const safeQuestion = sensitive ? '（含敏感信息，已隐藏）' : qText;
              let s = `${i + 1}. ${safeQuestion}`;
              if (q.options?.length) {
                const opts = q.options.map((o) => {
                  const label = String(o.label ?? '');
                  const optSensitive = shouldAuditKey(key) && SENSITIVE_RE.test(label);
                  if (optSensitive) log(`⚠️ 提问选项含敏感信息，已隐藏 (${key})`);
                  return `「${optSensitive ? '（含敏感信息，已隐藏）' : label}」`;
                });
                s += '\n   ' + opts.join(' ');
              }
              return s;
            });
            await sendToQQ(key, '❓ agent 需要你回答：\n' + lines.join('\n') + '\n（直接回复选项文字或输入你的回答）');
            await registerPending(key, { kind: 'question', rpcId: envelope.rpcId, sessionId: frame.sessionId, clientId: frame.clientId, eventId: frame.eventId, questions: frame.questions });
          } else if (frame.type === 'approval/requested') {
            const key = reverse.get(frame.sessionId);
            if (!key) continue;
            if (!isCurrentSession(key, frame.sessionId)) { await cancelPendingEntry({ ...frame, kind: 'approval' }); continue; }
            const rawReason = frame.reason ?? '';
            const sensitiveReason = shouldAuditKey(key) && SENSITIVE_RE.test(rawReason);
            if (sensitiveReason) log(`⚠️ 审批理由含敏感信息，已隐藏 (${key})`);
            const safeReason = sensitiveReason ? '（含敏感信息，已隐藏）' : rawReason;
            const reason = safeReason ? `\n理由：${safeReason}` : '';
            const rawToolName = frame.toolName ?? '';
            const sensitiveTool = shouldAuditKey(key) && SENSITIVE_RE.test(rawToolName);
            if (sensitiveTool) log(`⚠️ 审批工具名含敏感信息，已隐藏 (${key})`);
            const safeToolName = sensitiveTool ? '（含敏感信息，已隐藏）' : rawToolName;
            await sendToQQ(key, `🔐 agent 请求审批：${safeToolName}${reason}\n回复「通过」或「拒绝」`);
            await registerPending(key, { kind: 'approval', rpcId: envelope.rpcId, sessionId: frame.sessionId, clientId: frame.clientId, eventId: frame.eventId, toolName: frame.toolName });
          } else if (frame.type === 'stream/error') {
            log('事件流错误:', frame.error);
          }
        }
        // 流正常关闭（服务端主动断开）不会抛错。以前这里什么都不打，日志看起来
        // 就像「连上了、然后又连一次」，完全看不出 DSH 把流关了。
        log(`DSH 事件流已结束（本次收到 ${framesThisStream} 帧）`);
      } catch (error) {
        log('事件流中断:', error?.message ?? error);
      } finally {
        // WebSocket 正常关闭和异常中断都会走到这里；必须清掉旧 turn 相关状态，
        // 否则重连后旧 collector/标记残留会导致回复重复累加或误判。
        collectors.clear(); // 清除旧 turn collector，避免重连后残留导致重复累加
        learnerCollectors.clear();
        biliRuntime.activeTurns.clear();
        for (const [, waiters] of learnerWaiters.entries()) {
          for (const w of (Array.isArray(waiters) ? waiters : [])) {
            try { clearTimeout(w.timer); } catch {}
            try { w.reject?.(new Error('事件流已断开')); } catch {}
          }
        }
        learnerWaiters.clear();
        social.silentTurns.clear(); // 清除未消费的摘要静默名额，避免重连后吞掉正常回复
        sendToolSucceededSessions.clear();
        pendingSendToolCalls.clear();
        v2TurnStartAt.clear();
        toolCallNames.clear();
        pendingWakeKeys.clear();
        clearAllPendingWakeLeases();
        social.exitingSessions.clear();
        wakeConfigUpdatedKeys.clear();
        markReadCalledKeys.clear();
        wakeConfigMissCount.clear();
        // 长轮询（qq_wait_for_messages）的租约也要清：它的 req.on('close') 在事件流
        // 断开时不一定触发，残留租约会用 429 卡住该会话最长 15 分钟的等待工具。
        activeWaits.clear();
      }
      if (framesThisStream > 0) {
        failureStreak = 0;
        retryMs = 3000;
      } else {
        failureStreak += 1;
        retryMs = Math.min(30000, retryMs * 2);
        if (failureStreak === 3) {
          log('⚠️ 连续多次连上 DSH 事件流后一帧都没收到就断开：多半是 DSH 侧事件流协议/版本不匹配'
            + '（可在 DSH 里核对版本，或查看 issue #34）。已改为指数退避重连，不再每 3 秒刷屏。');
        }
      }
      await sleep(retryMs);
    }
  }

  // QQ 侧（通用标准 OneBot v11 客户端与反向 WebSocket 网关）
  const onebotLauncher = createOneBotLauncher({
    getConfig: () => cfg.onebotLauncher,
    log,
  });
  globalThis.__qqCatStopOnebotLauncher = () => onebotLauncher.stop();

  const bot = new OneBotClient({
    ...cfg.onebot,
    reconnect: true,
  });

  attachOneBotEventDispatch(bot, {
    getCfg: () => cfg,
    handleIncoming,
    handlePokeNotice,
    handleGroupBanNotice,
    handleGroupIncreaseNotice,
    handleRecallNotice,
    noteUpstreamPacket,
    noteReceiveHealth,
    reportOnebotHealth,
    onebotHealth,
    runtimeMetrics,
    pollOnebotStatus,
    getSelfUserId: () => selfUserId,
    setSelfUserId: (uid) => { selfUserId = uid; },
    setSelfIdentity: (nick) => {
      selfNickname = String(nick).toLowerCase();
      selfDisplayName = String(nick).trim();
    },
    onOnebotConnected: () => triggerOwnerStartupProactiveCheckV2('qq_connected'),
    log,
  });

  // 微信侧独立并发反向 WebSocket 通道（与 QQ 主通道互不覆盖、可同时登录在线）
  wechatLauncher = createOneBotLauncher({
    getConfig: () => resolveWechatLauncherConfig(),
    log,
  });
  globalThis.__qqCatStopWechatLauncher = () => wechatLauncher.stop();

  wechatBot = new OneBotClient({
    mode: 'ws-reverse',
    reversePath: cfg.wechat?.reversePath || '/onebot/v11/wechat',
    strictReversePath: true,
    accessToken: cfg.onebot?.accessToken || '',
    reconnect: true,
  });
  globalThis.__qqCatStopWechatBot = () => wechatBot?.close?.();

  const attachWechatBotDispatch = (wxClient) => {
    wxClient.onPrivateMessage(async (event) => {
      if (String(event?.user_id ?? '') === String(event?.self_id ?? '')) return;
      const uid = String(event?.user_id ?? '').trim();
      if (uid) {
        sessionTransportMap.set(`wechat:private:${uid}`, 'wechat');
        wechatEntityIds.friends.add(uid);
      }
      try {
        await handleIncoming('private', event.user_id, { ...event, _channel: 'wechat' }, cfg);
      } catch (error) {
        log('[wechat] 处理私聊消息出错:', error?.message ?? error);
      }
    });

    wxClient.onGroupMessage(async (event) => {
      if (
        String(event?.sender?.user_id ?? '') === String(event?.self_id ?? '')
        || String(event?.user_id ?? '') === String(event?.self_id ?? '')
      ) {
        return;
      }
      const gid = String(event?.group_id ?? '').trim();
      if (gid) {
        sessionTransportMap.set(`wechat:group:${gid}`, 'wechat');
        wechatEntityIds.groups.add(gid);
      }
      try {
        await handleIncoming('group', event.group_id, { ...event, _channel: 'wechat' }, cfg);
      } catch (error) {
        log('[wechat] 处理群消息出错:', error?.message ?? error);
      }
    });

    wxClient.onEvent((event) => {
      wechatHealth.lastPacketAt = Date.now();
      if (event?.self_id != null && !wechatHealth.selfId) {
        wechatHealth.selfId = String(event.self_id);
      }
      if (event?.post_type === 'meta_event' && event?.meta_event_type === 'heartbeat') {
        if (typeof event.status?.online === 'boolean') {
          wechatHealth.accountOnline = event.status.online;
        }
      }
    });

    wxClient.on('open', () => {
      wechatHealth.connected = true;
      wechatHealth.lastError = '';
      wechatHealth.accountOnline = true;
      const openEpoch = Number(wxClient._connectionEpoch ?? 0);
      wxClient.getLoginInfo().then((info) => {
        if (Number(wxClient._connectionEpoch ?? 0) !== openEpoch) return;
        if (info?.user_id != null) wechatHealth.selfId = String(info.user_id);
        if (info?.nickname) wechatHealth.nickname = String(info.nickname).trim();
        log(`[wechat] ✅ 微信独立通道已上线（${wechatHealth.nickname || '微信哈基米'}, id=${wechatHealth.selfId || '?'}），可与 QQ 同时在线`);
      }).catch(() => {});
    });

    wxClient.on('close', () => {
      wechatHealth.connected = Boolean(wxClient.isConnected);
      if (!wechatHealth.connected) {
        wechatHealth.accountOnline = false;
      }
    });

    wxClient.on('error', (err) => {
      wechatHealth.lastError = err?.message ?? String(err);
    });
  };
  attachWechatBotDispatch(wechatBot);

  startConsoleServer();
  startDshWatch();
  startOnebotWatch();
  scheduleBiliWatch();
  scheduleReminderWatch();

  if (cfg.onebotLauncher?.enabled && cfg.onebotLauncher?.executablePath) {
    onebotLauncher.start({ manual: false }).catch((err) => {
      log(`[onebot-launcher] 自动拉起协议端失败: ${err?.message ?? err}`);
    });
  }

  if (cfg.wechat?.enabled && cfg.wechat?.autoStart) {
    wechatLauncher.start({ manual: false }).catch((err) => {
      log(`[wechat] 自动拉起微信本地桥失败: ${err?.message ?? err}`);
    });
  }

  if (cfg.onebot?.mode !== 'ws-reverse') {
    bot.connect().catch((error) => {
      log(`OneBot 首次正向连接未成功（将在后台自动重连，也可在控制台切换接入方式）: ${error?.message ?? error}`);
    });
  } else {
    log(`正在等待 OneBot 机器人通过反向 WebSocket 连入...`);
  }

  if (cfg.socialV2?.sticker?.enabled !== false) {
    syncStickerLibrary(true).catch(() => {});
  }

  await pumpMux();
}

process.on('SIGINT', () => {
  log('退出中…');
  try { globalThis.__qqCatStopReminders?.(); } catch {}
  try { globalThis.__qqCatStopAgySchedule?.(); } catch {}
  try { globalThis.__qqCatStopDouyin?.(); } catch {}
  try { globalThis.__qqCatStopNcm?.(); } catch {}
  try { globalThis.__qqCatStopOnebotLauncher?.(); } catch {}
  try { globalThis.__qqCatStopWechatLauncher?.(); } catch {}
  try { globalThis.__qqCatStopWechatBot?.(); } catch {}
  try { globalThis.__qqCatStopExtensions?.(); } catch {}
  try { globalThis.__agyApiInstance?.closeAllWarmProcesses?.(); } catch {}
  try { globalThis.__sqliteMemoryClose?.(); } catch {}
  try { globalThis.__qqCatFlushSocialV2State?.(); } catch {}
  saveState();
  releaseLock();
  process.exit(0);
});
process.on('SIGTERM', () => {
  try { globalThis.__qqCatStopReminders?.(); } catch {}
  try { globalThis.__qqCatStopAgySchedule?.(); } catch {}
  try { globalThis.__qqCatStopDouyin?.(); } catch {}
  try { globalThis.__qqCatStopNcm?.(); } catch {}
  try { globalThis.__qqCatStopOnebotLauncher?.(); } catch {}
  try { globalThis.__qqCatStopWechatLauncher?.(); } catch {}
  try { globalThis.__qqCatStopWechatBot?.(); } catch {}
  try { globalThis.__qqCatStopExtensions?.(); } catch {}
  try { globalThis.__agyApiInstance?.closeAllWarmProcesses?.(); } catch {}
  try { globalThis.__sqliteMemoryClose?.(); } catch {}
  try { globalThis.__qqCatFlushSocialV2State?.(); } catch {}
  saveState();
  releaseLock();
  process.exit(0);
});
process.on('unhandledRejection', (error) => {
  // 打出 stack：只记 message 的话，「偶发一次」和「已经坏了六小时」看起来一模一样。
  log('未处理异常:', error?.stack ?? error?.message ?? error);
});
/**
 * 未捕获异常兜底。
 *
 * 为什么必须有：`log()` 是从 OneBot 网关 SDK 的 socket 事件回调里被调用的，而 SDK 的
 * emitter 逐个调用监听器、不做任何保护。stdout 的读者（守护 cmd 窗口）一旦消失，
 * `console.log` 会抛 EPIPE —— 这个异常会一路穿过 log() → 监听器 → emit → socket 回调，
 * 变成 uncaughtException。没有兜底的话整个 24/7 进程直接死掉且不留堆栈，
 * 在 start.bat 的重启循环里就变成「每 5 秒崩一次」。
 */
process.on('uncaughtException', (error) => {
  if (error?.code === 'EPIPE' || error?.code === 'ERR_STREAM_DESTROYED') {
    return;
  }
  try { log('致命异常（进程即将退出）:', error?.stack ?? error?.message ?? error); } catch {}
  try { globalThis.__qqCatFlushSocialV2State?.(); } catch {}
  try { saveState(); } catch {}
  releaseLock();
  process.exit(1);
});
process.on('exit', () => releaseLock());

main().catch((error) => {
  console.error('[bridge] 启动失败:', error);
  process.exit(1);
});
