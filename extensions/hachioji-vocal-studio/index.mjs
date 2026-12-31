import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  EXTENSION_META,
  DEFAULT_SETTINGS,
  resolveRuntimePaths,
  normalizeConfig,
} from './src/config.mjs';
import {
  readHostHakimiVoice,
  getHostVoiceSyncState,
  saveVoiceCard,
  setVoiceLock,
} from './src/voice-cards.mjs';
import {
  inspectFluidsynthRuntime,
  generateSongPlan,
} from './src/composer.mjs';
import {
  createJob,
  getJob,
  updateJob,
  listJobs,
  getActiveJob,
  cancelJob,
  deleteJob,
  readJobAudioDataUrl,
} from './src/job-store.mjs';
import {
  resolveOneBotConfig,
  deliverCoverAudio,
  listHostQqTargets,
} from './src/onebot-http.mjs';
import { renderPanelHtml } from './src/panel.mjs';

const ACAPELLA_RE = /(?:清唱|无伴奏|纯人声|acapella)/i;
const HOST_VOICE_CARD_ID = 'zs-hakimi-host-voice';
const FULL_CLIP_RE = /(?:完整版|完整|全曲|整首|整曲|full)/i;
const PITCH_TOKEN_RE = /^[+-]\d{1,2}$/;

const PENDING_LEARN_TTL_MS = 60_000;
const pendingLearnNotes = new Map();

function setPendingLearnNote(sessionKey, note) {
  if (!sessionKey) return;
  const now = Date.now();
  for (const [k, v] of pendingLearnNotes.entries()) {
    if (!v || now - v.createdAt > PENDING_LEARN_TTL_MS) pendingLearnNotes.delete(k);
  }
  pendingLearnNotes.set(sessionKey, { ...note, createdAt: now });
}

function consumePendingLearnNote(sessionKey) {
  if (!sessionKey || !pendingLearnNotes.has(sessionKey)) return null;
  const item = pendingLearnNotes.get(sessionKey);
  pendingLearnNotes.delete(sessionKey);
  if (!item || Date.now() - item.createdAt > PENDING_LEARN_TTL_MS) return null;
  return item;
}

function runPythonJson(venvPython, scriptPath, args = [], timeoutMs = 45_000) {
  return new Promise((resolve) => {
    if (!venvPython || !fs.existsSync(venvPython)) {
      resolve({ ok: false, error: `Python 环境不存在：${venvPython}` });
      return;
    }
    if (!scriptPath || !fs.existsSync(scriptPath)) {
      resolve({ ok: false, error: `Python 脚本不存在：${scriptPath}` });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const child = spawn(venvPython, [scriptPath, ...args], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    });
    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      finish({ ok: false, error: `脚本执行超时 (${timeoutMs}ms)` });
    }, timeoutMs);

    child.stdout.on('data', (c) => { stdout += c.toString('utf8'); });
    child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
    child.on('error', (err) => finish({ ok: false, error: err?.message || String(err) }));
    child.on('close', (code) => {
      const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        if (lines[i].startsWith('{') && lines[i].endsWith('}')) {
          try {
            finish(JSON.parse(lines[i]));
            return;
          } catch {}
        }
      }
      finish({
        ok: false,
        error: (stderr || stdout || `退出码 ${code}`).trim().slice(-260),
      });
    });
  });
}

async function ensureHostVoiceSynced(paths, cfg, force = false) {
  const syncState = getHostVoiceSyncState(paths);
  if (!force && syncState.synced && syncState.refAudioPath) {
    return { ok: true, ...syncState };
  }
  const hostVoice = syncState.hostVoice || readHostHakimiVoice(paths);
  const syncPy = path.join(paths.pythonDir, 'sync_host_voice.py');
  fs.mkdirSync(paths.refVoicesDir, { recursive: true });
  const outWav = path.join(paths.refVoicesDir, 'hakimi-host-voice.wav');
  const outJson = path.join(paths.refVoicesDir, 'hakimi-host-voice.json');
  const cliArgs = [
    `--voice=${hostVoice.voice}`,
    `--rate=${hostVoice.rate}`,
    `--pitch=${hostVoice.pitch}`,
    `--engine=${hostVoice.engine}`,
    `--ref-audio=${hostVoice.gptsovitsRefAudio || ''}`,
    `--ref-text=${hostVoice.gptsovitsPromptText || ''}`,
    `--voice-sig=${hostVoice.voiceSig}`,
    `--out-wav=${outWav}`,
    `--out-json=${outJson}`,
  ];
  const pyRes = await runPythonJson(paths.venvPython, syncPy, cliArgs, 25_000);
  if (!pyRes.ok) {
    return { ok: false, error: pyRes.error || '同步哈基米猫猫原声失败', hostVoice };
  }
  const hostCardPayload = {
    name: `哈基米猫猫原声 (${hostVoice.voice})`,
    description: `自动同步自 AGY 哈基米控制台：${hostVoice.label}`,
    vcEngine: 'seed_vc',
    ttsEngine: 'f5_tts',
    refAudioPath: pyRes.refAudioPath || outWav,
    refText: pyRes.refText || '',
    seedVcSteps: cfg.seedVcSteps,
    seedVcCfg: cfg.seedVcCfg,
    comfortPitchMode: 'auto_high',
    targetF0Hz: 500,
    tags: ['hakimi-host', 'zero-shot', 'seed-vc'],
  };
  hostCardPayload.id = HOST_VOICE_CARD_ID;
  const saved = saveVoiceCard(paths, hostCardPayload);
  setVoiceLock(paths, {
    locked: true,
    cardId: saved.id,
    modelId: '',
    note: `自动跟随哈基米原声：${hostVoice.label}`,
  });
  return {
    ok: true,
    ...getHostVoiceSyncState(paths),
    card: saved,
    message: `已同步哈基米控制台猫猫原声：${hostVoice.label}`,
  };
}

function spawnCoverWorker(paths, jobFile, onebotToken = '') {
  const workerPath = path.join(paths.extensionDir, 'src', 'cover-worker.mjs');
  const env = { ...process.env };
  if (onebotToken) env.HACHIOJI_ONEBOT_ACCESS_TOKEN = onebotToken;
  const child = spawn(process.execPath, [workerPath, '--job-file', jobFile], {
    cwd: paths.extensionDir,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env,
  });
  child.unref();
}

async function launchCoverTask({ config, query, singMode, clipMode, stemMode, manualPitch, sessionKey, requestedBy }) {
  const cfg = normalizeConfig(config);
  const paths = resolveRuntimePaths(cfg);
  const active = getActiveJob(paths);
  if (active) {
    return {
      ok: false,
      busy: true,
      error: `猫猫正在学唱《${active.title || active.query || active.id}》（${active.progress || 0}%），请等这首唱完或先取消哦~`,
    };
  }

  const syncRes = await ensureHostVoiceSynced(paths, cfg, false);
  if (!syncRes.ok || !syncRes.refAudioPath) {
    return { ok: false, error: syncRes.error || '未能获取到哈基米控制台猫猫原声' };
  }

  const finalSingMode = singMode === 'acapella' ? 'acapella' : 'with_inst';
  const finalClipMode = clipMode === 'full' ? 'full' : 'chorus';
  const hasManualPitch = Number.isFinite(Number(manualPitch)) && Number(manualPitch) !== 0;

  let job;
  try {
    job = createJob(paths, {
      jobType: 'cover',
      query: String(query || '').trim(),
      title: String(query || '').trim().slice(0, 120),
      cardId: 'zs-hakimi-host-voice',
      cardName: syncRes.hostVoice?.label || '哈基米猫猫原声',
      vcEngine: 'seed_vc',
      refAudioPath: syncRes.refAudioPath,
      refText: syncRes.refText || '',
      seedVcSteps: cfg.seedVcSteps,
      seedVcCfg: cfg.seedVcCfg,
      seedVcDir: paths.seedVcDir,
      singMode: finalSingMode,
      clipMode: finalClipMode,
      stemMode: stemMode === '6stem' ? '6stem' : '2stem',
      clipDurationSec: cfg.clipDurationSec,
      comfortPitchMode: 'manual',
      targetF0Hz: 0,
      manualPitch: hasManualPitch ? Number(manualPitch) : 0,
      pitch: hasManualPitch ? Number(manualPitch) : 0,
      pitchOverride: true,
      separatorModel: cfg.separatorModel,
      enableDereverb: cfg.enableDereverb,
      enableAutoMaster: cfg.enableAutoMaster,
      vst3PluginPath: cfg.vst3PluginPath,
      searchSource: cfg.searchSource,
      cookiesFromBrowser: cfg.cookiesFromBrowser,
      vocalGainDb: cfg.vocalGainDb,
      instGainDb: cfg.instGainDb,
      deliveryMode: cfg.defaultDeliveryMode,
      fallbackToVoice: cfg.fallbackToVoice,
      onebotHttpUrl: cfg.onebotHttpUrl,
      sessionKey: sessionKey || '',
      requestedBy: requestedBy || '',
      runtimeDir: paths.runtimeDir,
      pythonPath: paths.venvPython,
    });
  } catch (err) {
    return { ok: false, busy: err?.code === 'JOB_BUSY', error: err?.message || String(err) };
  }

  spawnCoverWorker(paths, job.jobFile, cfg.onebotAccessToken);
  return {
    ok: true,
    job,
    message: `已开始学唱《${job.title}》（${finalSingMode === 'acapella' ? '纯清唱' : '带伴奏'} · ${finalClipMode === 'full' ? '完整版' : '智能唱一段'}），完成后自动入库上方文件管理！`,
  };
}

async function launchOriginalTask({ config, prompt, sessionKey, requestedBy }) {
  const cfg = normalizeConfig(config);
  const paths = resolveRuntimePaths(cfg);
  const active = getActiveJob(paths);
  if (active) {
    return {
      ok: false,
      busy: true,
      error: `猫猫正在忙着处理《${active.title || active.query || active.id}》（${active.progress || 0}%），请稍候~`,
    };
  }

  const syncRes = await ensureHostVoiceSynced(paths, cfg, false);
  if (!syncRes.ok || !syncRes.refAudioPath) {
    return { ok: false, error: syncRes.error || '未能获取到哈基米控制台猫猫原声' };
  }

  const cleanPrompt = String(prompt || '').trim() || '夏夜微风与楼下打盹的小猫';
  const isAcapella = ACAPELLA_RE.test(cleanPrompt);
  const isFull = FULL_CLIP_RE.test(cleanPrompt);

  const gen = await generateSongPlan({
    theme: cleanPrompt,
    style: 'jpop',
    mode: 'agy',
    clipMode: isFull ? 'full' : 'chorus',
    config: cfg,
    paths,
  });
  if (!gen.ok || !gen.songPlan) {
    return { ok: false, error: gen.error || '生成原创词曲失败' };
  }
  const songPlan = gen.songPlan;

  let job;
  try {
    job = createJob(paths, {
      jobType: 'original',
      query: cleanPrompt,
      title: songPlan.title || cleanPrompt.slice(0, 40),
      songPlan,
      lyrics: songPlan.lyrics || '',
      style: songPlan.style || 'jpop',
      bpm: songPlan.bpm || 120,
      cardId: 'zs-hakimi-host-voice',
      cardName: syncRes.hostVoice?.label || '哈基米猫猫原声',
      vcEngine: 'seed_vc',
      refAudioPath: syncRes.refAudioPath,
      refText: syncRes.refText || '',
      seedVcSteps: cfg.seedVcSteps,
      seedVcCfg: cfg.seedVcCfg,
      seedVcDir: paths.seedVcDir,
      originalEngine: cfg.defaultOriginalEngine || 'fluidsynth',
      aceStepPython: paths.aceStepPython,
      singMode: isAcapella ? 'acapella' : 'with_inst',
      clipMode: isFull ? 'full' : 'chorus',
      clipDurationSec: cfg.clipDurationSec,
      comfortPitchMode: 'manual',
      targetF0Hz: 0,
      manualPitch: 0,
      pitch: 0,
      pitchOverride: true,
      enableAutoMaster: cfg.enableAutoMaster,
      vst3PluginPath: cfg.vst3PluginPath,
      vocalGainDb: cfg.vocalGainDb,
      instGainDb: cfg.instGainDb,
      deliveryMode: cfg.defaultDeliveryMode,
      fallbackToVoice: cfg.fallbackToVoice,
      onebotHttpUrl: cfg.onebotHttpUrl,
      sessionKey: sessionKey || '',
      requestedBy: requestedBy || '',
      runtimeDir: paths.runtimeDir,
      pythonPath: paths.venvPython,
    });
  } catch (err) {
    return { ok: false, busy: err?.code === 'JOB_BUSY', error: err?.message || String(err) };
  }

  spawnCoverWorker(paths, job.jobFile, cfg.onebotAccessToken);
  return {
    ok: true,
    job,
    message: `已开始创作原创歌《${job.title}》，完成后将自动入库上方文件管理并展示全部音轨！`,
  };
}

function parseSingCommandArgs(rawArgs, defaultSingMode) {
  const text = String(rawArgs || '').trim();
  const tokens = text.split(/\s+/).filter(Boolean);
  let singMode = defaultSingMode;
  let clipMode = 'chorus';
  let manualPitch = 0;
  const queryParts = [];
  for (const tok of tokens) {
    if (ACAPELLA_RE.test(tok)) { singMode = 'acapella'; continue; }
    if (FULL_CLIP_RE.test(tok)) { clipMode = 'full'; continue; }
    if (PITCH_TOKEN_RE.test(tok)) { manualPitch = Number(tok); continue; }
    queryParts.push(tok);
  }
  return { query: queryParts.join(' ').trim(), singMode, clipMode, manualPitch };
}

function makeSingCommand(defaultSingMode) {
  return async ({ sessionKey, args, isOwner, senderId, userId, config }) => {
    const cfg = normalizeConfig(config);
    if (cfg.ownerOnly && !isOwner) {
      return { handled: true, reply: '当前已开启仅主人点歌模式。', recordToHistory: false };
    }
    const parsed = parseSingCommandArgs(args, defaultSingMode);
    if (!parsed.query) {
      return {
        handled: true,
        reply: '用法：/唱歌 <歌名或链接> [清唱] [全曲]，例如：/唱歌 千本樱 或 /清唱 晴天',
        recordToHistory: false,
      };
    }
    const res = await launchCoverTask({
      config: cfg,
      query: parsed.query,
      singMode: parsed.singMode,
      clipMode: parsed.clipMode,
      manualPitch: parsed.manualPitch,
      sessionKey,
      requestedBy: String(senderId || userId || ''),
    });
    return {
      handled: true,
      reply: res.ok ? res.message : `没能开始翻唱：${res.error}`,
      recordToHistory: true,
      historySummary: res.ok ? `已开始学唱《${parsed.query}》` : `点歌失败`,
    };
  };
}

function detectNaturalIntent(text) {
  const s = String(text || '').trim();
  if (!s || s.startsWith('/') || s.length > 90) return null;
  const origMatch = s.match(/(?:帮我|给我|来|自己)?(?:写一首|写首|原创一首|创作一首|编一首)(?:关于)?[《「『"]?([^》」』"\n，。！？!?]{2,28})[》」』"]?/);
  if (origMatch && origMatch[1]) {
    return { type: 'original', query: origMatch[1].trim() };
  }
  const singMatch = s.match(/(?:给我|帮我|来|唱一下|清唱一下|翻唱一下|唱一首|唱首|清唱一首|清唱首|清唱一段|翻唱一首|翻唱首)[《「『"]?([^》」』"\n，。！？!?]{2,32})[》」』"]?/);
  if (singMatch && singMatch[1]) {
    const cleaned = singMatch[1].replace(/(?:给我听|听听|吧|好不好|可以吗|完整版|全曲|清唱)$/g, '').trim();
    if (cleaned.length >= 2) {
      return {
        type: 'cover',
        query: cleaned,
        singMode: ACAPELLA_RE.test(s) ? 'acapella' : 'with_inst',
        clipMode: FULL_CLIP_RE.test(s) ? 'full' : 'chorus',
      };
    }
  }
  return null;
}

export default {
  id: 'hachioji-vocal-studio',
  name: 'Hachioji Vocal Studio · 猫猫歌姬工坊',
  version: '3.2.1',
  ...EXTENSION_META,

  settings: [
    { key: 'runtimeDir', label: '本地运行时目录（留空自动定位）', type: 'text', default: DEFAULT_SETTINGS.runtimeDir },
    { key: 'naturalTriggerEnabled', label: '启用 QQ 自然聊天「现学现唱」无感触发', type: 'boolean', default: DEFAULT_SETTINGS.naturalTriggerEnabled },
    {
      key: 'defaultOriginalEngine',
      label: '本地原创编曲引擎',
      type: 'select',
      default: DEFAULT_SETTINGS.defaultOriginalEngine,
      options: [
        { label: 'FluidSynth 6 轨分轨编曲（推荐 · 轻量极速）', value: 'fluidsynth' },
        { label: 'ACE-Step 端到端写歌大模型（6GB 本地约 3 分钟）', value: 'ace_step' },
      ],
    },
    { key: 'clipDurationSec', label: '唱一段时长（0 = 智能自适应 20~38s 自然收尾）', type: 'number', default: DEFAULT_SETTINGS.clipDurationSec, min: 0, max: 180, step: 5 },
    { key: 'enableDereverb', label: '启用 AI 去混响提纯', type: 'boolean', default: DEFAULT_SETTINGS.enableDereverb },
    { key: 'enableAutoMaster', label: '启用 Spotify pedalboard 录音棚母带精修', type: 'boolean', default: DEFAULT_SETTINGS.enableAutoMaster },
    { key: 'ownerOnly', label: '仅主人可使用 QQ 点歌指令', type: 'boolean', default: DEFAULT_SETTINGS.ownerOnly },
    { key: 'onebotHttpUrl', label: 'OneBot HTTP 地址（留空自动探测本机 NapCat/Lagrange）', type: 'text', default: DEFAULT_SETTINGS.onebotHttpUrl },
    { key: 'onebotAccessToken', label: 'OneBot Access Token（脱敏保存）', type: 'password', secret: true, default: DEFAULT_SETTINGS.onebotAccessToken },
    {
      key: 'defaultDeliveryMode',
      label: 'QQ 默认投递方式',
      type: 'select',
      default: DEFAULT_SETTINGS.defaultDeliveryMode,
      options: [
        { label: '智能匹配（唱一段发语音条 / 全曲发 MP3）', value: 'auto' },
        { label: '优先发 QQ 语音条', value: 'voice' },
        { label: '优先发 MP3 文件', value: 'file' },
      ],
    },
  ],

  commands: {
    '/唱歌': makeSingCommand('with_inst'),
    '/翻唱': makeSingCommand('with_inst'),
    '/sing': makeSingCommand('with_inst'),
    '/清唱': makeSingCommand('acapella'),
    '/写歌': async ({ sessionKey, args, isOwner, senderId, userId, config }) => {
      const cfg = normalizeConfig(config);
      if (cfg.ownerOnly && !isOwner) return { handled: true, reply: '当前已开启仅主人模式。', recordToHistory: false };
      const res = await launchOriginalTask({ config: cfg, prompt: args, sessionKey, requestedBy: String(senderId || userId || '') });
      return { handled: true, reply: res.ok ? res.message : `原创写歌启动失败：${res.error}`, recordToHistory: true, historySummary: res.ok ? `已开始写歌《${res.job.title}》` : '写歌失败' };
    },
    '/编曲': async (ctx) => {
      const cfg = normalizeConfig(ctx.config);
      if (cfg.ownerOnly && !ctx.isOwner) return { handled: true, reply: '当前已开启仅主人模式。', recordToHistory: false };
      const res = await launchOriginalTask({ config: cfg, prompt: ctx.args, sessionKey: ctx.sessionKey, requestedBy: String(ctx.senderId || ctx.userId || '') });
      return { handled: true, reply: res.ok ? res.message : `原创编曲启动失败：${res.error}`, recordToHistory: true, historySummary: res.ok ? `已开始编曲《${res.job.title}》` : '编曲失败' };
    },
    '/学歌进度': async ({ config }) => {
      const paths = resolveRuntimePaths(normalizeConfig(config));
      const jobs = listJobs(paths, 5);
      if (!jobs.length) return { handled: true, reply: '还没有翻唱或写歌记录哦，发 `/唱歌 千本樱` 试试吧！', recordToHistory: false };
      const lines = jobs.slice(0, 3).map((j) => {
        const st = j.status === 'running' ? `⏳ ${j.progress || 0}% (${j.message || '处理中'})` : (j.status === 'completed' ? '✅ 已完成' : `⚠️ ${j.status}`);
        return `• 《${j.title || j.query || j.id}》 ${st}`;
      });
      return { handled: true, reply: `当前歌姬工坊进度：\n${lines.join('\n')}`, recordToHistory: false };
    },
    '/翻唱状态': async (ctx) => {
      const paths = resolveRuntimePaths(normalizeConfig(ctx.config));
      const jobs = listJobs(paths, 3);
      if (!jobs.length) return { handled: true, reply: '暂无任务记录。', recordToHistory: false };
      return { handled: true, reply: jobs.map((j) => `• 《${j.title || j.id}》 ${j.status} (${j.progress || 0}%)`).join('\n'), recordToHistory: false };
    },
    '/翻唱取消': async ({ config }) => {
      const paths = resolveRuntimePaths(normalizeConfig(config));
      const cancelled = cancelJob(paths);
      return { handled: true, reply: cancelled ? `已取消任务《${cancelled.title || cancelled.id}》。` : '当前没有进行中的任务。', recordToHistory: false };
    },
    '/翻唱重发': async ({ sessionKey, args, config }) => {
      const cfg = normalizeConfig(config);
      const paths = resolveRuntimePaths(cfg);
      const done = listJobs(paths, 20).find((j) => j.status === 'completed' && j.outputMp3 && fs.existsSync(j.outputMp3));
      if (!done) return { handled: true, reply: '暂无可重发的已完成音频。', recordToHistory: false };
      const obCfg = resolveOneBotConfig(cfg, paths);
      if (!obCfg.ok) return { handled: true, reply: `未检测到 OneBot：${obCfg.error}`, recordToHistory: false };
      const mode = /文件|mp3/i.test(String(args || '')) ? 'file' : (/语音/i.test(String(args || '')) ? 'voice' : 'auto');
      const res = await deliverCoverAudio(obCfg, sessionKey, done.outputMp3, `${done.title || done.id}.mp3`, { deliveryMode: mode, clipMode: done.clipMode || 'chorus', fallback: true });
      return { handled: true, reply: res.ok ? `已重新发送《${done.title || done.id}》！` : `发送失败：${res.error}`, recordToHistory: false };
    },
  },

  hooks: {
    onMessage: async ({ sessionKey, text, isOwner, senderId, userId, config }) => {
      const cfg = normalizeConfig(config);
      if (!cfg.naturalTriggerEnabled || (cfg.ownerOnly && !isOwner)) return { block: false };
      const intent = detectNaturalIntent(text);
      if (!intent) return { block: false };
      const res = intent.type === 'original'
        ? await launchOriginalTask({ config: cfg, prompt: intent.query, sessionKey, requestedBy: String(senderId || userId || '') })
        : await launchCoverTask({ config: cfg, query: intent.query, singMode: intent.singMode, clipMode: intent.clipMode, sessionKey, requestedBy: String(senderId || userId || '') });
      if (res.ok) {
        setPendingLearnNote(sessionKey, { type: intent.type, title: res.job.title || intent.query, singMode: res.job.singMode });
      }
      return { block: false };
    },
    onBeforeWake: async ({ sessionKey }) => {
      const note = consumePendingLearnNote(sessionKey);
      if (!note) return {};
      const actionWord = note.type === 'original' ? '写词编曲并学唱原创歌' : (note.singMode === 'acapella' ? '扒谱学清唱' : '扒谱学唱');
      return {
        extraPrompt: `[猫猫歌姬后台提示] 你正在后台${actionWord}《${note.title}》，请用你平时自然可爱的角色口吻回复主人你先听一听/学一下怎么唱，唱好马上发过去（不要提任何技术术语）。`,
      };
    },
  },

  setupGuide: async ({ config }) => {
    const cfg = normalizeConfig(config);
    const paths = resolveRuntimePaths(cfg);
    const hostSync = getHostVoiceSyncState(paths);
    const ob = resolveOneBotConfig(cfg, paths);
    return {
      title: 'Hachioji Vocal Studio · 猫猫歌姬工坊',
      summary: '纯本地猫猫歌姬：自动跟随 AGY 哈基米控制台猫猫原声，统一可视化多轨舞台 + 文件管理 + 极简翻唱与原创写歌。',
      panelAction: 'renderPanel',
      panelTitle: 'Hachioji Vocal Studio · 猫猫歌姬',
      panelHeight: 820,
      checks: [
        { id: 'venv', label: '本地 Python 推理环境', status: fs.existsSync(paths.venvPython) ? 'ok' : 'missing', detail: paths.venvPython },
        { id: 'host-voice', label: '哈基米猫猫原声同步', status: hostSync.synced ? 'ok' : 'warn', detail: hostSync.hostVoice.label },
        { id: 'onebot', label: 'OneBot QQ 投递通道', status: ob.ok ? 'ok' : 'warn', detail: ob.ok ? ob.httpUrl : ob.error },
      ],
    };
  },

  actions: {
    envCheck: {
      label: '检测本地引擎与哈基米猫猫原声',
      timeoutMs: 60_000,
      run: async ({ config }) => {
        const cfg = normalizeConfig(config);
        const paths = resolveRuntimePaths(cfg);
        const envPy = path.join(paths.pythonDir, 'env_check.py');
        const pyRes = await runPythonJson(
          paths.venvPython,
          envPy,
          [
            '--models-dir', paths.modelsDir,
            '--fluidsynth-dir', paths.fluidsynthRuntimeDir,
            '--ref-voices-dir', paths.refVoicesDir,
            '--seed-vc-dir', paths.seedVcDir,
            '--ace-step-python', paths.aceStepPython,
          ],
          55_000,
        );
        return {
          ok: Boolean(pyRes.ok),
          env: pyRes,
          fluidsynth: inspectFluidsynthRuntime(paths),
          hostVoiceSync: getHostVoiceSyncState(paths),
          qqTargets: listHostQqTargets(paths),
          error: pyRes.error || '',
        };
      },
    },

    syncHostVoice: {
      label: '同步 AGY 哈基米控制台猫猫原声',
      timeoutMs: 30_000,
      run: async ({ config }) => {
        const cfg = normalizeConfig(config);
        const paths = resolveRuntimePaths(cfg);
        return ensureHostVoiceSynced(paths, cfg, true);
      },
    },

    listJobs: {
      label: '获取音频文件与任务列表',
      run: async ({ config, payload }) => {
        const paths = resolveRuntimePaths(normalizeConfig(config));
        const limit = Math.max(1, Math.min(50, Number(payload?.limit) || 25));
        return { ok: true, jobs: listJobs(paths, limit) };
      },
    },

    getJobAudio: {
      label: '读取音频/分轨或导出多轨混音',
      timeoutMs: 30_000,
      run: async ({ config, payload }) => {
        const cfg = normalizeConfig(config);
        const paths = resolveRuntimePaths(cfg);
        const jobId = String(payload?.jobId || '').trim();
        const job = getJob(paths, jobId);
        if (!job) return { ok: false, error: '未找到指定音频任务' };

        if (String(payload?.op || '') === 'mixStems') {
          const trackStates = Array.isArray(payload?.trackStates) ? payload.trackStates : [];
          const stemMap = new Map((job.stems || []).map((s) => [s.id, s]));
          const stemsToMix = trackStates
            .map((t) => {
              const s = stemMap.get(String(t.id || ''));
              if (!s?.filePath || !fs.existsSync(s.filePath)) return null;
              return { filePath: s.filePath, gain: Number(t.gain ?? 1.0), muted: Boolean(t.muted) };
            })
            .filter(Boolean);
          if (!stemsToMix.length) return { ok: false, error: '没有可混音的有效分轨' };
          const mixDir = path.join(paths.jobsDir, 'mix-tmp');
          fs.mkdirSync(mixDir, { recursive: true });
          const mixJson = path.join(mixDir, `${jobId}_${Date.now()}.json`);
          const outMp3 = path.join(paths.outputDir, `${jobId}_mix_${Date.now().toString().slice(-4)}.mp3`);
          fs.writeFileSync(mixJson, JSON.stringify({ stems: stemsToMix, outputMp3, targetLufs: -14.0 }), 'utf8');
          const origPy = path.join(paths.pythonDir, 'original_song.py');
          const res = await runPythonJson(paths.venvPython, origPy, ['--mix-stems', mixJson], 25_000);
          try { fs.unlinkSync(mixJson); } catch {}
          if (!res.ok || !fs.existsSync(outMp3)) return { ok: false, error: res.error || '多轨混音导出失败' };
          updateJob(paths, jobId, { outputMp3, outputSizeBytes: fs.statSync(outMp3).size });
          return { ok: true, outputMp3, message: '已按当前音轨比例导出新成品 MP3！' };
        }

        if (payload?.stemId) {
          const stem = (job.stems || []).find((s) => s.id === String(payload.stemId));
          if (!stem?.filePath || !fs.existsSync(stem.filePath)) return { ok: false, error: '分轨文件不存在' };
          const abs = path.resolve(stem.filePath);
          const root = path.resolve(paths.jobsDir);
          if (!abs.toLowerCase().startsWith(root.toLowerCase())) return { ok: false, error: '分轨路径越界' };
          const buf = fs.readFileSync(abs);
          return { ok: true, stemId: stem.id, sizeBytes: buf.length, dataUrl: `data:audio/mpeg;base64,${buf.toString('base64')}` };
        }

        return readJobAudioDataUrl(paths, jobId);
      },
    },

    startCover: {
      label: '发起本地翻唱任务',
      timeoutMs: 30_000,
      run: async ({ config, payload }) => {
        return launchCoverTask({
          config,
          query: payload?.query,
          singMode: payload?.singMode,
          clipMode: payload?.clipMode,
          stemMode: payload?.stemMode,
          manualPitch: payload?.pitch,
          sessionKey: payload?.sessionKey,
          requestedBy: 'console',
        });
      },
    },

    startOriginalSong: {
      label: '一键生成原创歌曲',
      timeoutMs: 45_000,
      run: async ({ config, payload }) => {
        return launchOriginalTask({
          config,
          prompt: payload?.prompt || payload?.theme,
          sessionKey: payload?.sessionKey,
          requestedBy: 'console',
        });
      },
    },

    cancelJob: {
      label: '取消或删除音频任务',
      run: async ({ config, payload }) => {
        const paths = resolveRuntimePaths(normalizeConfig(config));
        if (String(payload?.op || '') === 'delete') {
          return deleteJob(paths, String(payload?.jobId || ''));
        }
        const cancelled = cancelJob(paths, String(payload?.jobId || ''));
        return cancelled
          ? { ok: true, job: cancelled, message: `已取消任务《${cancelled.title || cancelled.id}》` }
          : { ok: false, error: '未找到可取消的活跃任务' };
      },
    },

    resendJob: {
      label: '将音频投递到 QQ',
      timeoutMs: 30_000,
      run: async ({ config, payload }) => {
        const cfg = normalizeConfig(config);
        const paths = resolveRuntimePaths(cfg);
        const job = getJob(paths, String(payload?.jobId || ''));
        if (!job || !job.outputMp3 || !fs.existsSync(job.outputMp3)) {
          return { ok: false, error: '成品音频文件不存在' };
        }
        const targets = listHostQqTargets(paths);
        const defaultTarget = targets[0]?.key || '';
        const sessionKey = String(payload?.sessionKey || job.sessionKey || defaultTarget).trim();
        if (!sessionKey) return { ok: false, error: '未检测到可用的 QQ 推送目标，请先在哈基米控制台配置 ownerQQ 或白名单' };
        const obCfg = resolveOneBotConfig(cfg, paths);
        if (!obCfg.ok) return { ok: false, error: obCfg.error };
        const res = await deliverCoverAudio(obCfg, sessionKey, job.outputMp3, `${job.title || job.id}.mp3`, {
          deliveryMode: payload?.deliveryMode || cfg.defaultDeliveryMode,
          clipMode: job.clipMode || 'chorus',
          fallback: true,
        });
        return res.ok
          ? { ok: true, method: res.method, message: `已通过 ${res.method === 'voice' ? 'QQ 语音条' : 'MP3 文件'} 发送《${job.title || job.id}》！` }
          : { ok: false, error: res.error || '发送 QQ 失败' };
      },
    },

    renderPanel: {
      label: '渲染极简液态玻璃沙箱面板',
      hidden: true,
      run: async () => ({ ok: true, html: renderPanelHtml() }),
    },
  },
};
