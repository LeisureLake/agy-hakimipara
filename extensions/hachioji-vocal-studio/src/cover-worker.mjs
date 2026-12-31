#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { resolveRuntimePaths } from './config.mjs';
import { compileAccompanimentMidi, compileTrackMidis, inspectFluidsynthRuntime } from './composer.mjs';
import { getJob, updateJob } from './job-store.mjs';
import { deliverCoverAudio, resolveOneBotConfig, sendText } from './onebot-http.mjs';

const MAX_OUTPUT_BYTES = 20 * 1024 * 1024;

function parseArgs(argv) {
  let jobFile = '';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--job-file' && argv[i + 1]) {
      jobFile = path.resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { jobFile };
}

function readJobFromFile(jobFile) {
  const raw = fs.readFileSync(jobFile, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}

function buildPathsForJob(job, jobFile) {
  const jobsDir = path.dirname(jobFile);
  const runtimeDir = job.runtimeDir || path.dirname(jobsDir);
  return resolveRuntimePaths({
    runtimeDir,
    pythonPath: job.pythonPath || '',
  });
}

function buildCompletionNote(job, audioRes) {
  const title = job.title || job.query || '这首歌';
  const singTag = job.singMode === 'acapella' ? '纯清唱' : '带伴奏';
  const clipTag = job.clipMode === 'full' ? '完整版' : `${job.clipDurationSec || 45}秒副歌精华`;
  const isOriginal = job.jobType === 'original';

  if (!audioRes.ok) {
    const lead = isOriginal
      ? `我刚写完并唱好的原创歌《${title}》（${singTag} · ${clipTag}）已经做好啦`
      : `《${title}》已经唱好啦（${singTag} · ${clipTag}）`;
    return `${lead}，但刚才没能顺利发到 QQ（${audioRes.error}），可以点一下「重发」或去控制台试听哦。`;
  }

  let modeLead;
  if (isOriginal) {
    modeLead = job.singMode === 'acapella'
      ? `我刚写完并清唱好的原创歌《${title}》（${clipTag}）新鲜出炉啦`
      : `我刚写完并唱好的原创歌《${title}》（${singTag} · ${clipTag}）新鲜出炉啦`;
  } else {
    modeLead = job.singMode === 'acapella'
      ? `清唱完啦~ 给你唱了《${title}》的${clipTag}`
      : `唱好啦~ 刚录完《${title}》（${singTag} · ${clipTag}）`;
  }
  const deliveryHint = audioRes.method === 'voice'
    ? '，语音条已经发过去咯，快听听看！'
    : '，高清 MP3 文件已经传上去啦，快听听看！';

  return `${modeLead}${deliveryHint}`;
}

async function notifyFailure(paths, job, errMsg) {
  if (!job?.sessionKey) return;
  const obCfg = resolveOneBotConfig({ onebotHttpUrl: job.onebotHttpUrl }, paths);
  if (!obCfg.ok) return;
  const label = job.title || job.query || job.id;
  const brief = String(errMsg || '未知错误').slice(0, 180);
  await sendText(obCfg, job.sessionKey, `呜呜，《${label}》这次没能顺利唱完：${brief}`);
}

async function deliverSuccess(paths, job) {
  if (!job?.sessionKey) {
    return { sent: false, method: 'none', error: '' };
  }

  const obCfg = resolveOneBotConfig({ onebotHttpUrl: job.onebotHttpUrl }, paths);
  if (!obCfg.ok) {
    return { sent: false, method: '', error: obCfg.error };
  }

  const title = job.title || job.query || job.id;
  const voiceLabel = job.cardName || job.modelName || job.modelId || 'Vocal';
  const modeSuffix = job.singMode === 'acapella' ? '清唱' : 'AI翻唱';
  const displayName = `${title} (${voiceLabel} ${modeSuffix}).mp3`;

  const audioRes = await deliverCoverAudio(obCfg, job.sessionKey, job.outputMp3, displayName, {
    deliveryMode: job.deliveryMode || 'auto',
    clipMode: job.clipMode || 'chorus',
    fallback: job.fallbackToVoice !== false,
  });

  await sendText(obCfg, job.sessionKey, buildCompletionNote(job, audioRes));

  return {
    sent: audioRes.ok,
    method: audioRes.method || '',
    error: audioRes.error || '',
  };
}

function applyStructuredLine(paths, jobId, line) {
  const trimmed = line.trim();
  const isProgress = trimmed.startsWith('PROGRESS:');
  const isResult = trimmed.startsWith('RESULT:');
  if (!isProgress && !isResult) return false;

  const prefix = isProgress ? 'PROGRESS:' : 'RESULT:';
  let payload;
  try {
    payload = JSON.parse(trimmed.slice(prefix.length).trim());
  } catch {
    return true;
  }
  if (!payload || typeof payload !== 'object') return true;

  const current = getJob(paths, jobId);
  if (!current || current.cancelRequested || current.status === 'cancelled') return true;

  const patch = {};
  if (typeof payload.stage === 'string' && payload.stage.trim()) {
    patch.stage = payload.stage.trim();
  }
  const rawPct = payload.progress ?? payload.percent;
  if (Number.isFinite(Number(rawPct))) {
    patch.progress = Math.max(0, Math.min(99, Math.round(Number(rawPct))));
  }
  if (typeof payload.message === 'string' && payload.message.trim()) {
    patch.message = payload.message.trim().slice(0, 200);
  }
  const songTitle = payload.title || payload.songTitle;
  if (typeof songTitle === 'string' && songTitle.trim()) {
    patch.title = songTitle.trim().slice(0, 120);
  }
  if (typeof payload.outputMp3 === 'string' && payload.outputMp3.trim()) {
    patch.outputMp3 = path.resolve(payload.outputMp3.trim());
  }
  if (Number.isFinite(Number(payload.actualPitch))) {
    patch.actualPitch = Math.round(Number(payload.actualPitch));
  }
  if (Number.isFinite(Number(payload.durationSec))) {
    patch.durationSec = Number(Number(payload.durationSec).toFixed(1));
  }
  if (Number.isFinite(Number(payload.lufs))) {
    patch.lufs = Number(Number(payload.lufs).toFixed(1));
  }
  if (Number.isFinite(Number(payload.clipStartSec))) {
    patch.clipStartSec = Number(Number(payload.clipStartSec).toFixed(1));
  }
  if (Number.isFinite(Number(payload.clipEndSec))) {
    patch.clipEndSec = Number(Number(payload.clipEndSec).toFixed(1));
  }
  if (Array.isArray(payload.stems) && payload.stems.length > 0) {
    patch.stems = payload.stems;
  }

  if (Object.keys(patch).length > 0) {
    updateJob(paths, jobId, patch);
  }
  return true;
}

async function run() {
  const { jobFile } = parseArgs(process.argv.slice(2));
  if (!jobFile || !fs.existsSync(jobFile)) {
    process.stderr.write('Missing or invalid --job-file argument\n');
    process.exit(1);
  }

  let job;
  try {
    job = readJobFromFile(jobFile);
  } catch (err) {
    process.stderr.write(`Failed to parse job file: ${err?.message || err}\n`);
    process.exit(1);
  }

  const paths = buildPathsForJob(job, jobFile);
  const jobId = job.id;

  if (job.cancelRequested || job.status === 'cancelled') {
    process.exit(0);
  }

  const isOriginal = job.jobType === 'original';

  job = updateJob(paths, jobId, {
    status: 'running',
    stage: 'starting',
    progress: 5,
    pid: process.pid,
    startedAt: new Date().toISOString(),
    message: isOriginal
      ? '猫猫原创工坊已启动，正在编译伴奏乐谱并准备唱词...'
      : '猫猫歌姬工坊已启动，正在初始化 6 步精修流水线...',
  }) || job;

  const enginePatch = {
    seedVcDir: job.seedVcDir || paths.seedVcDir || '',
    aceStepPython: job.aceStepPython || paths.aceStepPython || paths.venvPython,
  };

  if (isOriginal) {
    const fsInfo = inspectFluidsynthRuntime(paths);
    Object.assign(enginePatch, {
      fluidsynthRuntimeDir: fsInfo.runtimeDir || paths.fluidsynthRuntimeDir,
      fluidsynthBin: job.fluidsynthBin || fsInfo.fluidsynthBin || '',
      soundfontPath: job.soundfontPath || fsInfo.soundfontPath || '',
    });

    if (!job.accompanimentPath && job.singMode !== 'acapella' && job.songPlan) {
      try {
        const midiOut = job.midiPath || path.join(job.workDir, 'accompaniment.mid');
        const compiled = compileAccompanimentMidi(job.songPlan, midiOut);
        enginePatch.midiPath = compiled.midiPath;
        const stemsMidiRes = compileTrackMidis(job.songPlan, path.join(job.workDir, 'track-midis'));
        enginePatch.trackMidis = stemsMidiRes.trackMidis;
      } catch (err) {
        if (job.originalEngine !== 'ace_step') {
          const errMsg = `编译原创伴奏 MIDI 失败：${err?.message || err}`;
          updateJob(paths, jobId, {
            status: 'failed',
            stage: 'failed',
            error: errMsg,
            message: errMsg,
            finishedAt: new Date().toISOString(),
          });
          await notifyFailure(paths, job, errMsg);
          process.exit(1);
        }
      }
    }
  }

  job = updateJob(paths, jobId, enginePatch) || job;

  {
    const pipelineScriptName = isOriginal ? 'original_song.py' : 'pipeline.py';
    const pipelinePy = path.join(paths.pythonDir, pipelineScriptName);
    if (!fs.existsSync(pipelinePy)) {
      const errMsg = `缺少推理脚本：${pipelinePy}`;
      updateJob(paths, jobId, {
        status: 'failed',
        stage: 'failed',
        error: errMsg,
        message: errMsg,
        finishedAt: new Date().toISOString(),
      });
      await notifyFailure(paths, job, errMsg);
      process.exit(1);
    }

    if (!fs.existsSync(paths.venvPython)) {
      const errMsg = `Python 虚拟环境不存在：${paths.venvPython}`;
      updateJob(paths, jobId, {
        status: 'failed',
        stage: 'failed',
        error: errMsg,
        message: errMsg,
        finishedAt: new Date().toISOString(),
      });
      await notifyFailure(paths, job, errMsg);
      process.exit(1);
    }

    const tailLines = [];
    const pushTail = (line) => {
      const clean = String(line || '').trim();
      if (!clean) return;
      tailLines.push(clean.slice(0, 300));
      if (tailLines.length > 20) tailLines.shift();
    };

    const exitResult = await new Promise((resolve) => {
      const child = spawn(paths.venvPython, [pipelinePy, '--job-json', jobFile], {
        cwd: paths.extensionDir,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          PYTHONUTF8: '1',
        },
      });

      updateJob(paths, jobId, { childPid: child.pid || null });

      let stdoutBuf = '';
      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() || '';
        for (const line of lines) {
          if (!applyStructuredLine(paths, jobId, line)) {
            pushTail(line);
          }
        }
      });

      let stderrBuf = '';
      child.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString('utf8');
        const lines = stderrBuf.split(/\r?\n/);
        stderrBuf = lines.pop() || '';
        for (const line of lines) {
          pushTail(line);
        }
      });

      child.on('error', (err) => {
        resolve({ code: -1, signal: null, spawnError: err?.message || String(err) });
      });

      child.on('close', (code, signal) => {
        if (stdoutBuf.trim() && !applyStructuredLine(paths, jobId, stdoutBuf)) {
          pushTail(stdoutBuf);
        }
        if (stderrBuf.trim()) {
          pushTail(stderrBuf);
        }
        resolve({ code, signal, spawnError: '' });
      });
    });

    const latestAfterLocal = getJob(paths, jobId) || job;
    if (latestAfterLocal.cancelRequested || latestAfterLocal.status === 'cancelled') {
      process.exit(0);
    }

    if (exitResult.spawnError || exitResult.code !== 0) {
      const lastLine = tailLines[tailLines.length - 1] || '';
      const errMsg = exitResult.spawnError
        || lastLine
        || `推理流水线异常退出 (code=${exitResult.code}, signal=${exitResult.signal || 'none'})`;
      const failedJob = updateJob(paths, jobId, {
        status: 'failed',
        stage: 'failed',
        error: errMsg,
        message: errMsg,
        finishedAt: new Date().toISOString(),
      }) || latestAfterLocal;
      await notifyFailure(paths, failedJob, errMsg);
      process.exit(1);
    }
  }

  const latest = getJob(paths, jobId) || job;
  if (latest.cancelRequested || latest.status === 'cancelled') {
    process.exit(0);
  }

  const outputPath = latest.outputMp3;
  if (!outputPath || !fs.existsSync(outputPath)) {
    const errMsg = '流水线执行完成，但未找到输出 MP3 文件';
    const failedJob = updateJob(paths, jobId, {
      status: 'failed',
      stage: 'failed',
      error: errMsg,
      message: errMsg,
      finishedAt: new Date().toISOString(),
    }) || latest;
    await notifyFailure(paths, failedJob, errMsg);
    process.exit(1);
  }

  const stat = fs.statSync(outputPath);
  if (!stat.isFile() || stat.size <= 0) {
    const errMsg = '输出 MP3 文件为空';
    const failedJob = updateJob(paths, jobId, {
      status: 'failed',
      stage: 'failed',
      error: errMsg,
      message: errMsg,
      finishedAt: new Date().toISOString(),
    }) || latest;
    await notifyFailure(paths, failedJob, errMsg);
    process.exit(1);
  }

  if (stat.size > MAX_OUTPUT_BYTES) {
    const errMsg = `输出 MP3 体积 ${(stat.size / (1024 * 1024)).toFixed(1)} MB 超过 20 MB 上限`;
    const failedJob = updateJob(paths, jobId, {
      status: 'failed',
      stage: 'failed',
      outputSizeBytes: stat.size,
      error: errMsg,
      message: errMsg,
      finishedAt: new Date().toISOString(),
    }) || latest;
    await notifyFailure(paths, failedJob, errMsg);
    process.exit(1);
  }

  let completedJob = updateJob(paths, jobId, {
    status: 'completed',
    stage: 'done',
    progress: 100,
    outputSizeBytes: stat.size,
    message: '录音棚精修完成',
    error: '',
    finishedAt: new Date().toISOString(),
  }) || latest;

  const delivery = await deliverSuccess(paths, completedJob);
  completedJob = updateJob(paths, jobId, { delivery }) || completedJob;
}

run().catch(async (err) => {
  process.stderr.write(`cover-worker fatal: ${err?.message || err}\n`);
  process.exit(1);
});
