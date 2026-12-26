import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_SCRIPT = path.join(__dirname, 'replay_engine.py');

function resolveReplayDirs() {
  const base = process.env.HOME || process.env.USERPROFILE || os.tmpdir();
  const root = path.join(path.resolve(base), '.hakimi-trpg-replay');
  const scriptsDir = path.join(root, 'scripts');
  const assetsDir = path.join(root, 'assets');
  const outputDir = path.join(root, 'output');
  for (const d of [root, scriptsDir, assetsDir, outputDir]) fs.mkdirSync(d, { recursive: true });
  return { root, scriptsDir, assetsDir, outputDir };
}

function sanitizeJsonName(raw) {
  const base = path.basename(String(raw || '').trim()).replace(/[^\w.\-\u4e00-\u9fa5]/g, '_');
  if (!base || base === '.' || base === '..') return '';
  return base.toLowerCase().endsWith('.json') ? base : `${base}.json`;
}

function resolveContainedPath(dir, name) {
  const full = path.resolve(dir, name);
  const rel = path.relative(dir, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('安全拦截：禁止越界访问工作目录外的路径');
  }
  return full;
}

async function probeBin(candidates, args = ['--version']) {
  for (const bin of candidates) {
    if (!bin || !/^[a-zA-Z0-9_.:/\\ -]+$/.test(bin)) continue;
    try {
      const { stdout, stderr } = await execFileAsync(bin, args, { timeout: 3000, windowsHide: true });
      const line = String(stdout || stderr || '').split(/\r?\n/)[0].trim();
      if (line) return { ok: true, bin, version: line.slice(0, 80) };
    } catch {}
  }
  return { ok: false, bin: '', version: '' };
}

async function checkEnvironment(config = {}) {
  const pyCustom = String(config?.pythonBin || '').trim();
  const pyList = [...new Set([pyCustom, ...(process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'])].filter(Boolean))];
  const ffCustom = String(config?.ffmpegBin || '').trim();
  const ffList = [...new Set([ffCustom, 'ffmpeg'].filter(Boolean))];
  const [python, ffmpeg] = await Promise.all([
    probeBin(pyList, ['--version']),
    probeBin(ffList, ['-version']),
  ]);
  return { python, ffmpeg };
}

function createSampleScript() {
  const { scriptsDir } = resolveReplayDirs();
  const fileName = 'sample_trpg_replay.json';
  const fullPath = resolveContainedPath(scriptsDir, fileName);
  const sample = {
    title: '深渊酒馆 · 跑团剧场示例',
    subtitle: 'TRPG Replay Studio',
    resolution: [1280, 720],
    fps: 24,
    characters: {
      kp: { name: '守秘人 KP', color: '#f59e0b', voice: 'zh-CN-YunyangNeural', side: 'left' },
      pc1: { name: '调查员阿凛', color: '#38bdf8', voice: 'zh-CN-XiaoxiaoNeural', side: 'right' },
    },
    scenes: [
      {
        speaker: 'kp',
        text: '午夜钟声敲响，酒馆木门吱呀推开。请进行一次侦查检定。',
      },
      {
        speaker: 'pc1',
        text: '我压低帽檐仔细扫视吧台角落的旧日记本！',
        dice: { label: '侦查检定', roll: 12, target: 65, outcome: '极难成功' },
      },
    ],
  };
  fs.writeFileSync(fullPath, `${JSON.stringify(sample, null, 2)}\n`, 'utf8');
  return { fileName, fullPath };
}

async function renderReplayScript(rawFileName, config = {}) {
  const dirs = resolveReplayDirs();
  const safeName = sanitizeJsonName(rawFileName);
  if (!safeName) throw new Error('台本文件名非法');
  const scriptPath = resolveContainedPath(dirs.scriptsDir, safeName);
  if (!fs.existsSync(scriptPath)) throw new Error(`未找到台本文件：${safeName}`);
  const env = await checkEnvironment(config);
  if (!env.python.ok) throw new Error('未检测到 Python 3 环境');
  if (!env.ffmpeg.ok) throw new Error('未检测到 ffmpeg 环境');
  const outName = safeName.replace(/\.json$/i, '.mp4');
  const outputPath = resolveContainedPath(dirs.outputDir, outName);
  const { stdout } = await execFileAsync(
    env.python.bin,
    [ENGINE_SCRIPT, scriptPath, outputPath],
    {
      cwd: dirs.root,
      timeout: 180_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    },
  );
  return {
    ok: fs.existsSync(outputPath),
    scriptName: safeName,
    outputName: outName,
    outputPath,
    logTail: String(stdout || '').trim().slice(-300),
  };
}

export default {
  id: 'trpg-replay-studio',
  name: 'TRPG 剧场 · AVG Replay 视频渲染工坊',
  version: '1.0.0',
  description: '将跑团记录或 AVG 台本渲染为三栏立绘 + 骰点音效 + 配音 + BGM 剧场视频（需本机 Python 3.10+ 与 ffmpeg）。',
  module: 'daily',
  capsuleId: 'trpg-replay-studio',
  capsuleLabel: '跑团剧场',
  author: 'HAKIMI☆PARA Community',
  license: 'MIT',
  api: 1,
  minPluginVersion: '4.1.6',
  capabilities: ['filesystem', 'process'],

  settings: [
    {
      key: 'pythonBin',
      label: 'Python 可执行路径（留空自动探测）',
      type: 'string',
      default: '',
      description: '已安装 pillow 与 edge-tts 的 Python 解释器路径。',
    },
    {
      key: 'ffmpegBin',
      label: 'ffmpeg 路径（留空自动探测）',
      type: 'string',
      default: '',
      description: '用于视频与音频合成的 ffmpeg 可执行路径。',
    },
  ],

  commands: [
    {
      trigger: '/剧场状态',
      description: '检查 TRPG 剧场环境依赖（Python / ffmpeg）与沙箱文件（仅主人）',
      async handler(ctx) {
        if (!ctx.isOwner) return { handled: true, reply: '该命令仅限主人使用。' };
        const dirs = resolveReplayDirs();
        const env = await checkEnvironment(ctx.config);
        const scripts = fs.readdirSync(dirs.scriptsDir).filter((f) => f.endsWith('.json'));
        const videos = fs.readdirSync(dirs.outputDir).filter((f) => f.endsWith('.mp4'));
        return {
          handled: true,
          reply: [
            '🎬 TRPG Replay 剧场工坊状态',
            `Python：${env.python.ok ? `${env.python.bin} (${env.python.version})` : '❌ 未检测到'}`,
            `ffmpeg：${env.ffmpeg.ok ? env.ffmpeg.bin : '❌ 未检测到'}`,
            `台本数：${scripts.length}（${scripts.slice(0, 5).join(', ') || '无'}）`,
            `成片数：${videos.length}（${videos.slice(0, 5).join(', ') || '无'}）`,
            `目录：${dirs.root}`,
          ].join('\n'),
        };
      },
    },
    {
      trigger: '/剧场模板',
      description: '生成一份标准 TRPG Replay 示例台本 JSON（仅主人）',
      async handler(ctx) {
        if (!ctx.isOwner) return { handled: true, reply: '该命令仅限主人使用。' };
        const res = createSampleScript();
        return { handled: true, reply: `✅ 已生成示例台本：${res.fileName}\n路径：${res.fullPath}\n发送 /剧场渲染 ${res.fileName} 即可测试渲染。` };
      },
    },
    {
      trigger: '/剧场渲染',
      description: '渲染沙箱 scripts/ 中的台本为 MP4 视频（仅主人）',
      async handler(ctx) {
        if (!ctx.isOwner) return { handled: true, reply: '该命令仅限主人使用。' };
        const name = String(ctx.argsText || '').trim();
        if (!name) return { handled: true, reply: '用法：/剧场渲染 <台本文件名.json>' };
        try {
          const res = await renderReplayScript(name, ctx.config);
          return { handled: true, reply: `🎬 渲染完成：${res.outputName}\n位置：${res.outputPath}` };
        } catch (err) {
          return { handled: true, reply: `渲染失败：${err?.message || err}` };
        }
      },
    },
  ],

  actions: {
    status: {
      label: '自检渲染环境',
      description: '检查 Python、ffmpeg 与沙箱台本/成片目录',
      async run({ config }) {
        const dirs = resolveReplayDirs();
        const env = await checkEnvironment(config);
        return {
          root: dirs.root,
          env,
          scripts: fs.readdirSync(dirs.scriptsDir).filter((f) => f.endsWith('.json')),
          outputs: fs.readdirSync(dirs.outputDir).filter((f) => f.endsWith('.mp4')),
        };
      },
    },
    createSample: {
      label: '生成示例台本',
      description: '创建标准 TRPG Replay JSON 模板',
      async run() {
        return createSampleScript();
      },
    },
    render: {
      label: '渲染剧场视频',
      description: '将指定台本 JSON 渲染为 MP4 视频',
      timeoutMs: 180_000,
      async run({ config, payload }) {
        return renderReplayScript(payload?.fileName || 'sample_trpg_replay.json', config);
      },
    },
  },
};
