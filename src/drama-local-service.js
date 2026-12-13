// Local audio.cpp only. Never accept an executable, host or reference path from HTTP.
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

export const DRAMA_URL = 'http://127.0.0.1:8035';

function trustedHome() {
  const home = process.env.AGY_DRAMA3_HOME?.trim();
  if (!home) return '';
  if (!path.isAbsolute(home)) throw new Error('AGY_DRAMA3_HOME 必须是绝对路径');
  return home;
}

// A paired reference is optional. Without one, use the server's default voice.
export async function localReference() {
  const home = trustedHome();
  if (!home) return {};
  const base = path.join(home, 'voices', 'agy-upgrade', 'reference');
  const wav = base + '.wav';
  const txt = base + '.txt';
  const [audio, transcript] = await Promise.all([wav, txt].map(async file => {
    try { return await fs.stat(file); } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }));
  if (!audio && !transcript) return {};
  if (!audio?.isFile() || !audio.size || !transcript?.isFile() || transcript.size > 16384) {
    throw new Error('请检查本地 Drama 3 参考音频 reference.wav 与配套的 reference.txt');
  }
  const text = (await fs.readFile(txt, 'utf8')).trim();
  if (!text) throw new Error('Drama 3 参考文本不能为空');
  return { voice_ref: { type: 'path', path: wav.replaceAll('\\', '/') }, reference_text: text };
}

async function probe(request) {
  let res;
  try {
    res = await request(DRAMA_URL + '/v1/models', {
      redirect: 'error', signal: AbortSignal.timeout(3000),
    });
  } catch (err) {
    if (err.cause?.code === 'ECONNREFUSED') return false;
    throw new Error('无法确认 8035 服务状态，暂不重复启动', { cause: err });
  }
  if (!res.ok || !(await res.json()).data?.some(m => m.id === 'drama-3' && (!m.task || m.task === 'tts'))) {
    throw new Error('8035 端口未提供 drama-3 语音模型');
  }
  return true;
}

async function startServer(home) {
  const file = path.join(home, 'server.json');
  const cfg = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  if (cfg.host !== '127.0.0.1' || cfg.port !== 8035 || !cfg.models?.some(m => m.id === 'drama-3' && m.task === 'tts')) {
    throw new Error('请检查 server.json 的本机地址、8035 端口和 drama-3 模型');
  }
  const name = process.platform === 'win32' ? 'audiocpp_server.exe' : 'audiocpp_server';
  const child = spawn(path.join(home, 'bin', name), ['--config', file], {
    cwd: home, detached: true, windowsHide: true, stdio: 'ignore',
  });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
  child.unref();
  return child;
}

export function createDramaService({ request = globalThis.fetch, launch = startServer } = {}) {
  let pending;
  async function connect() {
    if (await probe(request)) return '已连接本地 Drama 3';
    const home = trustedHome();
    if (!home) throw new Error('请先启动本地 Drama 3，或设置 AGY_DRAMA3_HOME 后重启插件');
    const lock = path.join(home, '.agy-drama-start.lock');
    let owner = false;
    let child;
    try {
      try {
        await fs.writeFile(lock, String(process.pid), { flag: 'wx' });
        owner = true;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        const stat = await fs.stat(lock).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs > 90000) {
          await fs.rm(lock, { force: true });
          return connect();
        }
      }
      if (owner && !(await probe(request))) child = await launch(home);
      for (let i = 0; i < 60; i++) {
        if (await probe(request)) return '本地 Drama 3 已就绪';
        if (child && (child.exitCode !== null || child.signalCode)) throw new Error('Drama 3 服务启动后退出，请检查本地模型配置');
        await sleep(500);
      }
      throw new Error('Drama 3 启动超时');
    } finally {
      if (owner) await fs.rm(lock, { force: true });
    }
  }
  return () => pending ??= connect().finally(() => { pending = null; });
}

export const ensureDramaLocal = createDramaService();
