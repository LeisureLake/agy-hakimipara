import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const EXTENSION_META = Object.freeze({
  id: 'hachioji-vocal-studio',
  name: 'Hachioji Vocal Studio · 猫猫歌姬工坊',
  version: '3.2.1',
  description:
    '极简纯本地 AI 猫猫歌姬翻唱与原创工坊：自动同步 AGY 哈基米控制台猫猫原声，内置 6 步录音棚级防破音翻唱流水线（Seed-VC 44.1kHz F0 + 去混响 + 舒适音域适配 + Spotify pedalboard 母带精修）、一键原创写歌、统一可视化多轨舞台与分类音频文件管理，支持 QQ 语音条与 MP3 自动投递。',
  author: 'hachioji-vocal-studio',
  license: 'MIT',
  api: 1,
  minPluginVersion: '4.1.6',
  module: 'daily',
  capabilities: ['process', 'filesystem', 'network', 'onebot'],
  capsuleId: 'hachioji-vocal-studio',
  capsuleLabel: '猫猫歌姬',
  tags: ['music', 'ai-cover', 'vocal', 'seed-vc', 'mastering'],
  menuGroup: '音乐创作',
  menuAliases: ['唱歌', '清唱', '翻唱', '写歌', '编曲', '歌姬', 'hachioji'],
  menuCommands: [
    {
      cmd: '/唱歌',
      usage: '/唱歌 <歌名或链接> [全曲] [清唱]',
      desc: '点歌开唱，默认用猫猫原声智能唱一段副歌并带原曲伴奏',
      scope: 'all',
      ownerOnly: false,
    },
    {
      cmd: '/清唱',
      usage: '/清唱 <歌名或链接> [全曲]',
      desc: '无伴奏纯人声清唱模式，附自然房间空间感',
      scope: 'all',
      ownerOnly: false,
    },
    {
      cmd: '/翻唱',
      usage: '/翻唱 <歌名或链接> [参数]',
      desc: '/唱歌 的经典别名指令',
      scope: 'all',
      ownerOnly: false,
    },
    {
      cmd: '/写歌',
      usage: '/写歌 <主题或提示词>',
      desc: '一键生成原创词曲与分轨编曲，并用猫猫原声亲自演唱',
      scope: 'all',
      ownerOnly: false,
    },
    {
      cmd: '/编曲',
      usage: '/编曲 <主题或提示词>',
      desc: '/写歌 的编曲别名指令',
      scope: 'all',
      ownerOnly: false,
    },
    {
      cmd: '/学歌进度',
      usage: '/学歌进度',
      desc: '查看当前翻唱/写歌进度与最近生成的作品',
      scope: 'all',
      ownerOnly: false,
    },
    {
      cmd: '/翻唱取消',
      usage: '/翻唱取消',
      desc: '取消当前正在进行的翻唱或写歌任务',
      scope: 'all',
      ownerOnly: false,
    },
    {
      cmd: '/翻唱重发',
      usage: '/翻唱重发 [语音|文件]',
      desc: '将最近一首已完成作品重新投递到当前 QQ 会话',
      scope: 'all',
      ownerOnly: false,
    },
  ],
});

export const DEFAULT_SETTINGS = Object.freeze({
  runtimeDir: '',
  pythonPath: '',
  modelsDir: '',
  defaultModel: '',
  defaultVcEngine: 'seed_vc',
  defaultTtsEngine: 'f5_tts',
  defaultOriginalEngine: 'fluidsynth',
  seedVcSteps: 35,
  seedVcCfg: 0.7,
  lockVoice: true,
  lockedCardId: '',
  lockedModel: '',
  defaultSingMode: 'auto',
  defaultClipMode: 'chorus',
  clipDurationSec: 0,
  naturalTriggerEnabled: true,
  separatorModel: 'UVR-MDX-NET-Inst_HQ_3.onnx',
  enableDereverb: true,
  enableAutoMaster: true,
  vst3PluginPath: '',
  pitch: 0,
  vocalGainDb: 1.5,
  instGainDb: -1.5,
  indexRate: 0.65,
  protect: 0.33,
  searchSource: 'bilibili_first',
  cookiesFromBrowser: '',
  aiTuneMode: 'agy',
  aiApiBaseUrl: '',
  aiApiKey: '',
  aiApiModel: 'gpt-4o-mini',
  communityCardsUrl: '',
  ownerOnly: false,
  onebotHttpUrl: '',
  onebotAccessToken: '',
  defaultDeliveryMode: 'auto',
  fallbackToVoice: true,
});

const ALLOWED_SING_MODES = new Set(['auto', 'with_inst', 'acapella']);
const ALLOWED_CLIP_MODES = new Set(['chorus', 'full']);
const ALLOWED_SEARCH_SOURCES = new Set(['bilibili_first', 'youtube_first', 'url_only']);
const ALLOWED_COOKIES_BROWSERS = new Set(['', 'edge', 'chrome', 'firefox']);
const ALLOWED_AI_TUNE_MODES = new Set(['rule', 'agy', 'api']);
const ALLOWED_DELIVERY_MODES = new Set(['auto', 'voice', 'file']);
const ALLOWED_VC_ENGINES = new Set(['seed_vc', 'rvc']);
const ALLOWED_TTS_ENGINES = new Set(['f5_tts', 'edge_rvc']);
const ALLOWED_ORIGINAL_ENGINES = new Set(['ace_step', 'fluidsynth']);
const ALLOWED_COLAB_GPUS = new Set(['L4', 'T4']);

function clampNumber(value, fallback, min, max, integer = false) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.min(max, Math.max(min, num));
  return integer ? Math.round(clamped) : clamped;
}

function cleanString(value, fallback = '') {
  if (typeof value !== 'string') return fallback;
  return value.trim();
}

export function normalizeConfig(rawConfig) {
  const cfg = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  const defaultSingMode = cleanString(cfg.defaultSingMode, DEFAULT_SETTINGS.defaultSingMode);
  const defaultClipMode = cleanString(cfg.defaultClipMode, DEFAULT_SETTINGS.defaultClipMode);
  const searchSource = cleanString(cfg.searchSource, DEFAULT_SETTINGS.searchSource);
  const cookiesFromBrowser = cleanString(
    cfg.cookiesFromBrowser,
    DEFAULT_SETTINGS.cookiesFromBrowser,
  ).toLowerCase();
  const aiTuneMode = cleanString(cfg.aiTuneMode, DEFAULT_SETTINGS.aiTuneMode).toLowerCase();
  const defaultDeliveryMode = cleanString(
    cfg.defaultDeliveryMode,
    DEFAULT_SETTINGS.defaultDeliveryMode,
  ).toLowerCase();
  const defaultVcEngine = cleanString(
    cfg.defaultVcEngine,
    DEFAULT_SETTINGS.defaultVcEngine,
  ).toLowerCase();
  const defaultTtsEngine = cleanString(
    cfg.defaultTtsEngine,
    DEFAULT_SETTINGS.defaultTtsEngine,
  ).toLowerCase();
  const defaultOriginalEngine = cleanString(
    cfg.defaultOriginalEngine,
    DEFAULT_SETTINGS.defaultOriginalEngine,
  ).toLowerCase();
  const colabGpu = cleanString(cfg.colabGpu, DEFAULT_SETTINGS.colabGpu).toUpperCase();

  return {
    runtimeDir: cleanString(cfg.runtimeDir, DEFAULT_SETTINGS.runtimeDir),
    pythonPath: cleanString(cfg.pythonPath, DEFAULT_SETTINGS.pythonPath),
    modelsDir: cleanString(cfg.modelsDir, DEFAULT_SETTINGS.modelsDir),
    defaultModel: cleanString(cfg.defaultModel, DEFAULT_SETTINGS.defaultModel),
    defaultVcEngine: ALLOWED_VC_ENGINES.has(defaultVcEngine)
      ? defaultVcEngine
      : DEFAULT_SETTINGS.defaultVcEngine,
    defaultTtsEngine: ALLOWED_TTS_ENGINES.has(defaultTtsEngine)
      ? defaultTtsEngine
      : DEFAULT_SETTINGS.defaultTtsEngine,
    defaultOriginalEngine: ALLOWED_ORIGINAL_ENGINES.has(defaultOriginalEngine)
      ? defaultOriginalEngine
      : DEFAULT_SETTINGS.defaultOriginalEngine,
    seedVcSteps: clampNumber(cfg.seedVcSteps, DEFAULT_SETTINGS.seedVcSteps, 10, 60, true),
    seedVcCfg: clampNumber(cfg.seedVcCfg, DEFAULT_SETTINGS.seedVcCfg, 0.1, 1.5, false),
    colabGpu: ALLOWED_COLAB_GPUS.has(colabGpu) ? colabGpu : DEFAULT_SETTINGS.colabGpu,
    colabIdleMinutes: clampNumber(
      cfg.colabIdleMinutes,
      DEFAULT_SETTINGS.colabIdleMinutes,
      5,
      120,
      true,
    ),
    colabSessionName: cleanString(cfg.colabSessionName, DEFAULT_SETTINGS.colabSessionName)
      .replace(/[^a-zA-Z0-9_-]/g, '-')
      .slice(0, 48) || DEFAULT_SETTINGS.colabSessionName,
    colabAutoRoute: cfg.colabAutoRoute === undefined
      ? DEFAULT_SETTINGS.colabAutoRoute
      : Boolean(cfg.colabAutoRoute),
    lockVoice: cfg.lockVoice === undefined
      ? DEFAULT_SETTINGS.lockVoice
      : Boolean(cfg.lockVoice),
    lockedCardId: cleanString(cfg.lockedCardId, DEFAULT_SETTINGS.lockedCardId),
    lockedModel: cleanString(cfg.lockedModel, DEFAULT_SETTINGS.lockedModel),
    defaultSingMode: ALLOWED_SING_MODES.has(defaultSingMode)
      ? defaultSingMode
      : DEFAULT_SETTINGS.defaultSingMode,
    defaultClipMode: ALLOWED_CLIP_MODES.has(defaultClipMode)
      ? defaultClipMode
      : DEFAULT_SETTINGS.defaultClipMode,
    clipDurationSec: Number(cfg.clipDurationSec) === 0 || cfg.clipDurationSec === undefined
      ? 0
      : clampNumber(
          cfg.clipDurationSec,
          DEFAULT_SETTINGS.clipDurationSec,
          15,
          180,
          true,
        ),
    naturalTriggerEnabled: cfg.naturalTriggerEnabled === undefined
      ? DEFAULT_SETTINGS.naturalTriggerEnabled
      : Boolean(cfg.naturalTriggerEnabled),
    separatorModel: cleanString(cfg.separatorModel, DEFAULT_SETTINGS.separatorModel)
      || DEFAULT_SETTINGS.separatorModel,
    enableDereverb: cfg.enableDereverb === undefined
      ? DEFAULT_SETTINGS.enableDereverb
      : Boolean(cfg.enableDereverb),
    enableAutoMaster: cfg.enableAutoMaster === undefined
      ? DEFAULT_SETTINGS.enableAutoMaster
      : Boolean(cfg.enableAutoMaster),
    vst3PluginPath: cleanString(cfg.vst3PluginPath, DEFAULT_SETTINGS.vst3PluginPath),
    pitch: clampNumber(cfg.pitch, DEFAULT_SETTINGS.pitch, -12, 12, true),
    vocalGainDb: clampNumber(cfg.vocalGainDb, DEFAULT_SETTINGS.vocalGainDb, -12, 12, false),
    instGainDb: clampNumber(cfg.instGainDb, DEFAULT_SETTINGS.instGainDb, -12, 12, false),
    indexRate: clampNumber(cfg.indexRate, DEFAULT_SETTINGS.indexRate, 0, 1, false),
    protect: clampNumber(cfg.protect, DEFAULT_SETTINGS.protect, 0, 0.5, false),
    searchSource: ALLOWED_SEARCH_SOURCES.has(searchSource)
      ? searchSource
      : DEFAULT_SETTINGS.searchSource,
    cookiesFromBrowser: ALLOWED_COOKIES_BROWSERS.has(cookiesFromBrowser)
      ? cookiesFromBrowser
      : DEFAULT_SETTINGS.cookiesFromBrowser,
    aiTuneMode: ALLOWED_AI_TUNE_MODES.has(aiTuneMode)
      ? aiTuneMode
      : DEFAULT_SETTINGS.aiTuneMode,
    aiApiBaseUrl: cleanString(cfg.aiApiBaseUrl, DEFAULT_SETTINGS.aiApiBaseUrl),
    aiApiKey: cleanString(cfg.aiApiKey, DEFAULT_SETTINGS.aiApiKey),
    aiApiModel: cleanString(cfg.aiApiModel, DEFAULT_SETTINGS.aiApiModel)
      || DEFAULT_SETTINGS.aiApiModel,
    communityCardsUrl: cleanString(cfg.communityCardsUrl, DEFAULT_SETTINGS.communityCardsUrl),
    ownerOnly: Boolean(cfg.ownerOnly ?? DEFAULT_SETTINGS.ownerOnly),
    onebotHttpUrl: cleanString(cfg.onebotHttpUrl, DEFAULT_SETTINGS.onebotHttpUrl),
    onebotAccessToken: cleanString(cfg.onebotAccessToken, DEFAULT_SETTINGS.onebotAccessToken),
    defaultDeliveryMode: ALLOWED_DELIVERY_MODES.has(defaultDeliveryMode)
      ? defaultDeliveryMode
      : DEFAULT_SETTINGS.defaultDeliveryMode,
    fallbackToVoice: cfg.fallbackToVoice === undefined
      ? DEFAULT_SETTINGS.fallbackToVoice
      : Boolean(cfg.fallbackToVoice),
  };
}

function resolveExtensionDir() {
  const rawExtDir = path.resolve(__dirname, '..');
  const normalized = rawExtDir.replace(/\\/g, '/');
  const cacheMarker = '/.hakimi-cache/';
  const idx = normalized.indexOf(cacheMarker);
  if (idx !== -1) {
    const stripped = path.resolve(normalized.slice(0, idx));
    if (fs.existsSync(stripped)) {
      return stripped;
    }
  }
  return rawExtDir;
}

function findAncestorGeminiDir(startDir) {
  let current = path.resolve(startDir);
  for (let depth = 0; depth < 12; depth += 1) {
    if (path.basename(current).toLowerCase() === '.gemini') {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return '';
}

function pickRuntimeUnderDataDir(dataDir) {
  const legacyMikuRuntime = path.join(dataDir, 'miku-cover-runtime');
  if (fs.existsSync(legacyMikuRuntime)) {
    return legacyMikuRuntime;
  }
  return path.join(dataDir, 'hachioji-vocal-runtime');
}

function resolveDefaultDataAndRuntime(extensionDir) {
  const parentDir = path.dirname(extensionDir);
  const grandParentDir = path.dirname(parentDir);

  if (path.basename(parentDir).toLowerCase() === 'extensions') {
    return {
      dataDir: grandParentDir,
      runtimeDir: pickRuntimeUnderDataDir(grandParentDir),
    };
  }

  const geminiDir = findAncestorGeminiDir(extensionDir);
  if (geminiDir) {
    const hostDataDir = path.join(geminiDir, 'agy-hakimipara');
    if (fs.existsSync(hostDataDir)) {
      return {
        dataDir: hostDataDir,
        runtimeDir: pickRuntimeUnderDataDir(hostDataDir),
      };
    }
  }

  const siblingRuntime = path.join(parentDir, 'runtime');
  if (fs.existsSync(siblingRuntime)) {
    return {
      dataDir: parentDir,
      runtimeDir: siblingRuntime,
    };
  }

  return {
    dataDir: parentDir,
    runtimeDir: path.join(parentDir, 'hachioji-vocal-runtime'),
  };
}

function resolveVenvPythonPath(runtimeDir, configuredPython) {
  if (configuredPython) {
    return path.resolve(configuredPython);
  }
  const winCandidate = path.join(runtimeDir, 'venv', 'Scripts', 'python.exe');
  const posixCandidate = path.join(runtimeDir, 'venv', 'bin', 'python');
  if (process.platform === 'win32') {
    if (fs.existsSync(winCandidate)) return winCandidate;
    if (fs.existsSync(posixCandidate)) return posixCandidate;
    return winCandidate;
  }
  if (fs.existsSync(posixCandidate)) return posixCandidate;
  if (fs.existsSync(winCandidate)) return winCandidate;
  return posixCandidate;
}

export function resolveRuntimePaths(rawConfig) {
  const cfg = normalizeConfig(rawConfig);
  const extensionDir = resolveExtensionDir();
  const discovered = resolveDefaultDataAndRuntime(extensionDir);

  const runtimeDir = cfg.runtimeDir
    ? path.resolve(cfg.runtimeDir)
    : discovered.runtimeDir;

  const modelsDir = cfg.modelsDir
    ? path.resolve(cfg.modelsDir)
    : path.join(runtimeDir, 'models');

  const voiceCardsDir = path.join(runtimeDir, 'voice-cards');
  const refVoicesDir = path.join(runtimeDir, 'ref-voices');
  const enginesDir = path.join(runtimeDir, 'engines');
  const seedVcDir = path.join(enginesDir, 'seed-vc');
  const communityCacheFile = path.join(runtimeDir, 'community-voice-cards.json');
  const jobsDir = path.join(runtimeDir, 'jobs');
  const colabStateFile = path.join(jobsDir, 'colab-state.json');
  const tuneSessionsDir = path.join(jobsDir, 'tune-sessions');
  const previewDaemonFile = path.join(jobsDir, 'preview', 'daemon.json');
  const outputDir = path.join(runtimeDir, 'outputs');
  const voiceLockFile = path.join(runtimeDir, 'voice-lock.json');
  const directFluidsynthDir = path.join(discovered.dataDir, 'fluidsynth-runtime');
  const sandboxFluidsynthDir = path.join(
    discovered.dataDir,
    'state',
    'plugin-sandbox-home',
    'fluidsynth-composer',
    '.gemini',
    'agy-hakimipara',
    'fluidsynth-runtime',
  );
  const fluidsynthRuntimeDir = fs.existsSync(directFluidsynthDir)
    ? directFluidsynthDir
    : (fs.existsSync(sandboxFluidsynthDir) ? sandboxFluidsynthDir : directFluidsynthDir);
  const pythonDir = path.join(extensionDir, 'python');
  const venvPython = resolveVenvPythonPath(runtimeDir, cfg.pythonPath);
  const aceWin = path.join(runtimeDir, 'venv-acestep', 'Scripts', 'python.exe');
  const acePosix = path.join(runtimeDir, 'venv-acestep', 'bin', 'python');
  const aceStepPython = fs.existsSync(aceWin)
    ? aceWin
    : (fs.existsSync(acePosix) ? acePosix : venvPython);

  return {
    runtimeDir,
    dataDir: discovered.dataDir,
    fluidsynthRuntimeDir,
    venvPython,
    aceStepPython,
    modelsDir,
    voiceCardsDir,
    refVoicesDir,
    enginesDir,
    seedVcDir,
    communityCacheFile,
    jobsDir,
    colabStateFile,
    tuneSessionsDir,
    previewDaemonFile,
    outputDir,
    voiceLockFile,
    extensionDir,
    pythonDir,
  };
}

/**
 * 只读解析哈基米控制台 <DATA_DIR>/config.json 当前配置的 Antigravity 模型与思考策略（绝不读取/返回任何 token）。
 */
export function readHostAgyPreferences(paths = {}) {
  const candidates = [];
  if (paths?.dataDir) {
    candidates.push(path.join(path.resolve(paths.dataDir), 'config.json'));
  }
  if (paths?.runtimeDir) {
    candidates.push(path.join(path.dirname(path.resolve(paths.runtimeDir)), 'config.json'));
  }

  for (const cfgPath of candidates) {
    try {
      if (!fs.existsSync(cfgPath)) continue;
      const raw = fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      const agy = parsed?.agy && typeof parsed.agy === 'object' ? parsed.agy : {};
      return {
        model: typeof agy.model === 'string' ? agy.model.trim() : '',
        effort: typeof agy.effort === 'string' ? agy.effort.trim() : '',
      };
    } catch {
      // ignore unreadable host config
    }
  }
  return { model: '', effort: '' };
}
