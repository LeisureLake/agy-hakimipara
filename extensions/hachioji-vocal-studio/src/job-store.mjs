import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const JOB_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;
const QUEUED_STALE_MS = 90_000;
const DEFAULT_MAX_PREVIEW_BYTES = 12 * 1024 * 1024;

function ensureDir(dirPath) {
  if (!dirPath) return;
  fs.mkdirSync(dirPath, { recursive: true });
}

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function atomicWriteJson(filePath, data) {
  ensureDir(path.dirname(filePath));
  const nonce = crypto.randomBytes(4).toString('hex');
  const tmpPath = `${filePath}.${process.pid}.${nonce}.tmp`;
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  fs.writeFileSync(tmpPath, payload, 'utf8');
  try {
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    if (err && (err.code === 'EPERM' || err.code === 'EBUSY')) {
      fs.writeFileSync(filePath, payload, 'utf8');
    } else {
      throw err;
    }
  }
}

function generateJobId() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    '_',
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join('');
  const rand = crypto.randomBytes(2).toString('hex');
  return `job_${stamp}_${rand}`;
}

function resolveJobFilePath(paths, jobId) {
  const cleanId = String(jobId || '').trim();
  if (!JOB_ID_RE.test(cleanId)) return '';
  return path.join(paths.jobsDir, `${cleanId}.json`);
}

export function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    if (err && err.code === 'EPERM') return true;
    return false;
  }
}

function terminatePidTree(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  if (!isPidAlive(num)) return false;

  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(num), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 5000,
      });
      return true;
    } catch {
      return false;
    }
  }

  try {
    process.kill(num, 'SIGTERM');
    return true;
  } catch {
    return false;
  }
}

export function getJob(paths, jobId) {
  const filePath = resolveJobFilePath(paths, jobId);
  if (!filePath) return null;
  return readJsonSafe(filePath);
}

export function updateJob(paths, jobId, patch) {
  const filePath = resolveJobFilePath(paths, jobId);
  if (!filePath) return null;
  const current = readJsonSafe(filePath);
  if (!current || typeof current !== 'object') return null;

  const updated = {
    ...current,
    ...(patch && typeof patch === 'object' ? patch : {}),
    id: current.id,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(filePath, updated);
  return updated;
}

export function listJobs(paths, limit = 20) {
  const jobsDir = paths?.jobsDir;
  if (!jobsDir || !fs.existsSync(jobsDir)) return [];

  const maxItems = Math.max(1, Math.min(200, Number(limit) || 20));
  const entries = fs.readdirSync(jobsDir, { withFileTypes: true });
  const jobs = [];

  for (const ent of entries) {
    if (!ent.isFile()) continue;
    if (!ent.name.endsWith('.json') || ent.name.endsWith('.tmp')) continue;
    const job = readJsonSafe(path.join(jobsDir, ent.name));
    if (job && typeof job === 'object' && job.id) {
      jobs.push(job);
    }
  }

  jobs.sort((a, b) => {
    const ta = Date.parse(a.createdAt || '') || 0;
    const tb = Date.parse(b.createdAt || '') || 0;
    return tb - ta;
  });

  return jobs.slice(0, maxItems);
}

export function getActiveJob(paths) {
  const jobs = listJobs(paths, 50);
  const nowMs = Date.now();

  for (const job of jobs) {
    if (job.status !== 'queued' && job.status !== 'running') continue;

    if (job.status === 'running') {
      if (job.pid && !isPidAlive(job.pid)) {
        updateJob(paths, job.id, {
          status: 'failed',
          stage: 'failed',
          error: '后台翻唱进程已意外退出',
          message: '后台翻唱进程已意外退出',
          finishedAt: new Date().toISOString(),
        });
        continue;
      }
      return job;
    }

    const createdMs = Date.parse(job.createdAt || '') || 0;
    if (job.pid && !isPidAlive(job.pid)) {
      updateJob(paths, job.id, {
        status: 'failed',
        stage: 'failed',
        error: '后台启动进程已退出',
        message: '后台启动进程已退出',
        finishedAt: new Date().toISOString(),
      });
      continue;
    }
    if (!job.pid && createdMs > 0 && nowMs - createdMs > QUEUED_STALE_MS) {
      updateJob(paths, job.id, {
        status: 'failed',
        stage: 'failed',
        error: '后台任务启动超时',
        message: '后台任务启动超时',
        finishedAt: new Date().toISOString(),
      });
      continue;
    }
    return job;
  }

  return null;
}

export function createJob(paths, params = {}) {
  const active = getActiveJob(paths);
  if (active && !params.allowConcurrent) {
    const err = new Error(
      `已有进行中的翻唱任务 (${active.id}，进度 ${active.progress ?? 0}%)，为防止显存溢出请等待完成或先取消。`,
    );
    err.code = 'JOB_BUSY';
    err.activeJob = active;
    throw err;
  }

  ensureDir(paths.jobsDir);
  ensureDir(paths.outputDir);

  const id = generateJobId();
  const workDir = path.join(paths.jobsDir, id);
  ensureDir(workDir);

  const jobFile = path.join(paths.jobsDir, `${id}.json`);
  const progressFile = path.join(workDir, 'progress.json');
  const outputMp3 = params.outputMp3
    ? path.resolve(params.outputMp3)
    : path.join(paths.outputDir, `${id}.mp3`);

  const nowIso = new Date().toISOString();
  const jobType = params.jobType === 'original' ? 'original' : 'cover';
  const singMode = params.singMode === 'acapella' ? 'acapella' : 'with_inst';
  const clipMode = params.clipMode === 'full' ? 'full' : 'chorus';
  const deliveryMode = ['voice', 'file', 'auto'].includes(params.deliveryMode)
    ? params.deliveryMode
    : 'auto';

  const job = {
    id,
    jobType,
    status: 'queued',
    stage: 'queued',
    progress: 0,
    message: jobType === 'original'
      ? '原创歌曲已入队，正在准备编曲与唱词...'
      : '任务已入队，正在唤醒猫猫歌姬工坊...',
    createdAt: nowIso,
    updatedAt: nowIso,
    startedAt: null,
    finishedAt: null,
    pid: null,
    childPid: null,
    cancelRequested: false,
    query: String(params.query || '').trim(),
    title: String(params.title || '').trim(),
    sessionKey: String(params.sessionKey || '').trim(),
    requestedBy: String(params.requestedBy || '').trim(),
    style: String(params.style || '').trim(),
    bpm: Number.isFinite(Number(params.bpm)) ? Math.round(Number(params.bpm)) : 0,
    lyrics: String(params.lyrics || '').trim(),
    songPlan: params.songPlan && typeof params.songPlan === 'object' ? params.songPlan : null,
    midiPath: String(params.midiPath || '').trim(),
    accompanimentPath: String(params.accompanimentPath || '').trim(),
    guideVocalPath: String(params.guideVocalPath || '').trim(),
    fluidsynthRuntimeDir: String(params.fluidsynthRuntimeDir || paths.fluidsynthRuntimeDir || '').trim(),
    fluidsynthBin: String(params.fluidsynthBin || '').trim(),
    soundfontPath: String(params.soundfontPath || '').trim(),
    cardId: String(params.cardId || '').trim(),
    cardName: String(params.cardName || '').trim(),
    modelId: String(params.modelId || '').trim(),
    modelName: String(params.modelName || params.modelId || '').trim(),
    modelPth: String(params.modelPth || '').trim(),
    modelIndex: String(params.modelIndex || '').trim(),
    vcEngine: params.vcEngine === 'rvc' ? 'rvc' : (params.vcEngine === 'seed_vc' ? 'seed_vc' : (params.refAudioPath ? 'seed_vc' : 'rvc')),
    ttsEngine: params.ttsEngine === 'edge_rvc' ? 'edge_rvc' : (params.ttsEngine === 'f5_tts' ? 'f5_tts' : (params.refAudioPath ? 'f5_tts' : 'edge_rvc')),
    originalEngine: params.originalEngine === 'fluidsynth' ? 'fluidsynth' : 'ace_step',
    refAudioPath: String(params.refAudioPath || '').trim(),
    refText: String(params.refText || '').trim().slice(0, 300),
    seedVcSteps: Number.isFinite(Number(params.seedVcSteps))
      ? Math.max(10, Math.min(60, Math.round(Number(params.seedVcSteps))))
      : 35,
    seedVcCfg: Number.isFinite(Number(params.seedVcCfg))
      ? Math.max(0.1, Math.min(1.5, Number(params.seedVcCfg)))
      : 0.7,
    seedVcDir: String(params.seedVcDir || paths.seedVcDir || '').trim(),
    aceStepPython: String(params.aceStepPython || paths.aceStepPython || '').trim(),
    singMode,
    clipMode,
    stemMode: params.stemMode === '6stem' ? '6stem' : '2stem',
    clipDurationSec: Number(params.clipDurationSec) === 0 || params.clipDurationSec === undefined
      ? 0
      : (Number.isFinite(Number(params.clipDurationSec))
        ? Math.max(15, Math.min(180, Math.round(Number(params.clipDurationSec))))
        : 0),
    deliveryMode,
    colabAutoRoute: params.colabAutoRoute === undefined ? true : Boolean(params.colabAutoRoute),
    trackMidis: params.trackMidis && typeof params.trackMidis === 'object' ? params.trackMidis : {},
    stems: Array.isArray(params.stems) ? params.stems : [],
    comfortPitchMode: String(params.comfortPitchMode || 'auto_high').trim(),
    targetF0Hz: Number.isFinite(Number(params.targetF0Hz)) ? Number(params.targetF0Hz) : 520,
    manualPitch: Number.isFinite(Number(params.manualPitch))
      ? Math.round(Number(params.manualPitch))
      : 0,
    pitch: Number.isFinite(Number(params.pitch)) ? Math.round(Number(params.pitch)) : 0,
    pitchOverride: Boolean(params.pitchOverride),
    separatorModel: String(params.separatorModel || 'UVR-MDX-NET-Inst_HQ_3.onnx').trim(),
    enableDereverb: params.enableDereverb !== false,
    enableAutoMaster: params.enableAutoMaster !== false,
    vst3PluginPath: String(params.vst3PluginPath || '').trim(),
    deEssStrength: Number.isFinite(Number(params.deEssStrength))
      ? Number(params.deEssStrength)
      : 0.45,
    airBoostDb: Number.isFinite(Number(params.airBoostDb)) ? Number(params.airBoostDb) : 2.0,
    roomReverb: Number.isFinite(Number(params.roomReverb)) ? Number(params.roomReverb) : 0.18,
    warmthDb: Number.isFinite(Number(params.warmthDb)) ? Number(params.warmthDb) : 0.0,
    targetLufs: Number.isFinite(Number(params.targetLufs)) ? Number(params.targetLufs) : -14.0,
    vocalGainDb: Number.isFinite(Number(params.vocalGainDb)) ? Number(params.vocalGainDb) : 1.5,
    instGainDb: Number.isFinite(Number(params.instGainDb)) ? Number(params.instGainDb) : -1.5,
    indexRate: Number.isFinite(Number(params.indexRate)) ? Number(params.indexRate) : 0.65,
    protect: Number.isFinite(Number(params.protect)) ? Number(params.protect) : 0.33,
    searchSource: String(params.searchSource || 'bilibili_first').trim(),
    cookiesFromBrowser: String(params.cookiesFromBrowser || '').trim(),
    fallbackToVoice: params.fallbackToVoice !== false,
    onebotHttpUrl: String(params.onebotHttpUrl || '').trim(),
    pythonPath: String(params.pythonPath || '').trim(),
    runtimeDir: paths.runtimeDir,
    workDir,
    jobFile,
    progressFile,
    outputMp3,
    outputSizeBytes: 0,
    actualPitch: null,
    durationSec: null,
    lufs: null,
    delivery: {
      sent: false,
      method: '',
      error: '',
    },
    error: '',
  };

  atomicWriteJson(jobFile, job);
  return job;
}

export function cancelJob(paths, jobId) {
  const target = jobId ? getJob(paths, jobId) : getActiveJob(paths);
  if (!target) return null;

  if (
    target.status === 'completed'
    || target.status === 'failed'
    || target.status === 'cancelled'
  ) {
    return target;
  }

  const updated = updateJob(paths, target.id, {
    cancelRequested: true,
    status: 'cancelled',
    stage: 'cancelled',
    message: '任务已取消',
    error: '用户已取消任务',
    finishedAt: new Date().toISOString(),
  });

  if (target.childPid) {
    terminatePidTree(target.childPid);
  }
  if (target.pid) {
    terminatePidTree(target.pid);
  }

  return updated;
}

function isPathInsideDir(targetPath, parentDir) {
  const resolvedParent = path.resolve(parentDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedParent, resolvedTarget);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

export function readJobAudioDataUrl(paths, jobId, maxBytes = DEFAULT_MAX_PREVIEW_BYTES) {
  const job = getJob(paths, jobId);
  if (!job) {
    return { ok: false, dataUrl: '', sizeBytes: 0, fileName: '', error: '未找到指定翻唱任务' };
  }
  if (!job.outputMp3) {
    return { ok: false, dataUrl: '', sizeBytes: 0, fileName: '', error: '任务尚未生成输出音频' };
  }

  const outputDir = paths?.outputDir ? path.resolve(paths.outputDir) : '';
  const targetPath = path.resolve(job.outputMp3);
  if (!outputDir || !isPathInsideDir(targetPath, outputDir)) {
    return {
      ok: false,
      dataUrl: '',
      sizeBytes: 0,
      fileName: '',
      error: '安全限制：仅允许读取输出目录内的音频文件',
    };
  }

  if (!fs.existsSync(targetPath)) {
    return { ok: false, dataUrl: '', sizeBytes: 0, fileName: '', error: '输出 MP3 文件已不存在' };
  }

  const stat = fs.statSync(targetPath);
  if (!stat.isFile() || stat.size <= 0) {
    return { ok: false, dataUrl: '', sizeBytes: 0, fileName: '', error: '输出音频文件无效或为空' };
  }

  const limit = Math.max(1024 * 1024, Math.min(20 * 1024 * 1024, Number(maxBytes) || DEFAULT_MAX_PREVIEW_BYTES));
  if (stat.size > limit) {
    return {
      ok: false,
      dataUrl: '',
      sizeBytes: stat.size,
      fileName: path.basename(targetPath),
      error: `音频体积 ${(stat.size / (1024 * 1024)).toFixed(1)} MB 超过在线试听上限 (${(limit / (1024 * 1024)).toFixed(0)} MB)`,
    };
  }

  const b64 = fs.readFileSync(targetPath).toString('base64');
  return {
    ok: true,
    dataUrl: `data:audio/mpeg;base64,${b64}`,
    sizeBytes: stat.size,
    fileName: path.basename(targetPath),
    error: '',
  };
}

export function deleteJob(paths, jobId) {
  const cleanId = String(jobId || '').trim();
  const jobFile = resolveJobFilePath(paths, cleanId);
  if (!jobFile) {
    return { ok: false, deleted: false, id: cleanId, error: '非法的任务 ID' };
  }

  const job = readJsonSafe(jobFile);
  if (!job) {
    return { ok: false, deleted: false, id: cleanId, error: '未找到指定翻唱任务' };
  }

  // 若任务仍在活跃运行，先终止进程树
  if (job.status === 'queued' || job.status === 'running') {
    if (job.childPid) terminatePidTree(job.childPid);
    if (job.pid) terminatePidTree(job.pid);
  }

  // 删除任务 JSON
  try {
    if (fs.existsSync(jobFile)) fs.unlinkSync(jobFile);
  } catch (err) {
    return {
      ok: false,
      deleted: false,
      id: cleanId,
      error: `删除任务记录失败：${err?.message || err}`,
    };
  }

  // 删除输出 MP3（严格校验位于 outputDir 内）
  if (job.outputMp3 && paths?.outputDir) {
    const targetMp3 = path.resolve(job.outputMp3);
    if (isPathInsideDir(targetMp3, paths.outputDir) && fs.existsSync(targetMp3)) {
      try {
        fs.unlinkSync(targetMp3);
      } catch {
        // ignore best-effort cleanup
      }
    }
  }

  // 删除工作目录（严格校验位于 jobsDir 内）
  const workDir = job.workDir || (paths?.jobsDir ? path.join(paths.jobsDir, cleanId) : '');
  if (workDir && paths?.jobsDir) {
    const resolvedWork = path.resolve(workDir);
    if (isPathInsideDir(resolvedWork, paths.jobsDir) && fs.existsSync(resolvedWork)) {
      try {
        fs.rmSync(resolvedWork, { recursive: true, force: true });
      } catch {
        // ignore best-effort cleanup
      }
    }
  }

  return { ok: true, deleted: true, id: cleanId };
}
