import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const here = import.meta.dirname;
const root = path.basename(path.dirname(here)) === '.hakimi-cache' ? path.resolve(here, '../..') : here;
const data = path.join(os.homedir(), '.hakimi-qq-call');
const downloadsDir = path.join(data, 'downloads');
const python = path.join(data, 'venv', 'Scripts', 'python.exe');
const waiting = path.join(data, 'waiting.json');
const job = path.join(data, 'request.json');
const phrases = new Set(['/打电话', '给我打个电话', '现在打给我']);
const stop = { handled: true, block: true, recordToHistory: false };
const answer = (reply) => ({ ...stop, reply });
const ready = () => fs.existsSync(python) && fs.existsSync(path.join(data, 'ready-020'));

const PYTHON_313_INSTALLER_URL = 'https://www.python.org/ftp/python/3.13.2/python-3.13.2-amd64.exe';
const VBCABLE_ZIP_URL = 'https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack45.zip';
const HIFICABLE_ZIP_URL = 'https://download.vb-audio.com/Download_CABLE/HiFiCableAsioBridgeSetup_v1007.zip';
const VBAUDIO_PAGE_URL = 'https://vb-audio.com/Cable/';

async function hasPython313() {
  try {
    const { stdout } = await execFileAsync('py.exe', ['-3.13', '--version'], { windowsHide: true, timeout: 5000 });
    return { ok: true, version: String(stdout || '').trim() };
  } catch {
    return { ok: false, version: '' };
  }
}

async function hasWinget() {
  try {
    await execFileAsync('winget.exe', ['--version'], { windowsHide: true, timeout: 4000 });
    return true;
  } catch {
    return false;
  }
}

async function downloadToFile(url, destFile, timeoutMs = 45000) {
  fs.mkdirSync(path.dirname(destFile), { recursive: true });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { redirect: 'follow', signal: controller.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length < 1024) throw new Error('下载内容异常偏小');
    const tmp = `${destFile}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, destFile);
    return buf.length;
  } finally {
    clearTimeout(timer);
  }
}

function openWithExplorer(targetPath) {
  try {
    const child = spawn('explorer.exe', [targetPath], { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

async function installPython313Action() {
  if (process.platform !== 'win32') return { ok: false, message: '仅支持 Windows' };
  const check = await hasPython313();
  if (check.ok) {
    return { ok: true, message: `本机已安装 ${check.version}，请直接点击「安装电话组件」。` };
  }
  if (await hasWinget()) {
    try {
      const child = spawn(
        'cmd.exe',
        [
          '/c',
          'start',
          '安装 Python 3.13 x64',
          'cmd.exe',
          '/k',
          'winget install --id Python.Python.3.13 --architecture x64 --accept-package-agreements --accept-source-agreements && echo. && echo 安装完成后请回到控制台点击「安装电话组件」',
        ],
        { detached: true, stdio: 'ignore', windowsHide: false },
      );
      child.unref();
      return {
        ok: true,
        message: '已打开终端窗口通过 winget 自动下载安装 Python 3.13 x64，安装完成后请回到本页点击「安装电话组件」。',
      };
    } catch {
      // winget 拉起失败时回退下载官方安装包
    }
  }
  const installerPath = path.join(downloadsDir, 'python-3.13.2-amd64.exe');
  try {
    const bytes = await downloadToFile(PYTHON_313_INSTALLER_URL, installerPath, 90000);
    const child = spawn(installerPath, [], { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    return {
      ok: true,
      message: `已下载官方 Python 3.13.2 x64 安装包（${(bytes / 1024 / 1024).toFixed(1)} MB）并拉起安装向导，请勾选「py launcher / tcl/tk」完成安装后再点击「安装电话组件」。`,
    };
  } catch (err) {
    openWithExplorer('https://www.python.org/downloads/windows/');
    return {
      ok: false,
      message: `自动下载 Python 3.13 失败（${err?.message || err}），已为你打开 Python 官方下载页，请手动下载安装 Python 3.13 x64。`,
    };
  }
}

async function downloadAudioCablesAction() {
  if (process.platform !== 'win32') return { ok: false, message: '仅支持 Windows' };
  fs.mkdirSync(downloadsDir, { recursive: true });
  const vbZip = path.join(downloadsDir, 'VBCABLE_Driver_Pack45.zip');
  const hifiZip = path.join(downloadsDir, 'HiFiCableAsioBridgeSetup_v1007.zip');
  const results = [];
  for (const [label, url, dest] of [
    ['VB-CABLE', VBCABLE_ZIP_URL, vbZip],
    ['Hi-Fi Cable', HIFICABLE_ZIP_URL, hifiZip],
  ]) {
    try {
      const bytes = await downloadToFile(url, dest, 60000);
      results.push(`${label} 下载成功 (${(bytes / 1024).toFixed(0)} KB)`);
    } catch (err) {
      results.push(`${label} 下载失败 (${err?.message || err})`);
    }
  }
  const anyOk = fs.existsSync(vbZip) || fs.existsSync(hifiZip);
  if (anyOk) {
    openWithExplorer(downloadsDir);
    return {
      ok: true,
      message: `${results.join('；')}。已打开下载目录 ${downloadsDir}：请分别解压后以管理员身份运行安装程序并重启电脑，再把机器人 QQ 扬声器设为 CABLE Input、麦克风设为 Hi-Fi Cable Output。`,
    };
  }
  openWithExplorer(VBAUDIO_PAGE_URL);
  return {
    ok: false,
    message: `${results.join('；')}。已为你打开 VB-Audio 官网（${VBAUDIO_PAGE_URL}），请手动下载安装 VB-CABLE 与 Hi-Fi Cable 后重启。`,
  };
}

async function dial(ctx) {
  const text = String(ctx.command ? ctx.rawText : ctx.text).trim().replace(/[。！!]$/, '');
  if (!phrases.has(text)) return ctx.command ? stop : {};
  const id = String(ctx.userId);
  if (ctx.isOwner !== true || ctx.kind !== 'private' || ctx.sessionKey !== 'qq:private:' + id
    || !/^[1-9]\d{4,12}$/.test(id) || String(ctx.id) !== id) return stop;
  try {
    const state = JSON.parse(fs.readFileSync(waiting, 'utf8'));
    if (state.id !== id) return stop;
    if (Math.abs(Date.now() - state.time) > 7000) return answer('电话未待机，请在电脑上开启。');
    if (state.busy || fs.existsSync(job)) return answer('当前忙线，请稍后再试。');
    const tmp = job + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ id, time: Date.now(), session: state.session }), { mode: 0o600 });
    fs.renameSync(tmp, job);
    return answer('已请求回拨，请留意 QQ 来电。');
  } catch { return answer('请先在电脑上打开电话并开启待机。'); }
}

async function launch(install) {
  if (process.platform !== 'win32') return { ok: false, message: '仅支持 Windows' };
  if (!install && !ready()) return { ok: false, message: '请先安装电话组件' };
  const args = install ? ['-3.13', '-B', path.join(root, 'setup_call.py'), data] : ['-B', path.join(root, 'panel.py'), data];
  try {
    if (install) await execFileAsync('py.exe', ['-3.13', '--version'], { windowsHide: true, timeout: 5000 });
    const child = spawn(install ? 'py.exe' : python, args, { cwd: root, windowsHide: true, detached: true, stdio: 'ignore' });
    await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject));
    child.unref();
    return { ok: true, message: '请查看 Windows 桌面窗口。' };
  } catch {
    return { ok: false, message: '未检测到 Python 3.13 x64：请先点击「一键安装 Python 3.13」，安装完成后再点「安装电话组件」。' };
  }
}

export default {
  id: 'hakimi-qq-call',
  name: '哈基米·QQ 语音电话',
  version: '0.2.1',
  author: 'seele',
  menuCommands: [{ cmd: '/打电话', desc: '请求 QQ 语音回拨', scope: 'private', ownerOnly: true }],
  commands: { '/打电话': dial },
  hooks: { onMessage: dial },
  actions: {
    installPython: { label: '一键安装 Python 3.13', timeoutMs: 95000, run: () => installPython313Action() },
    downloadCables: { label: '下载双虚拟声卡 (VB-CABLE)', timeoutMs: 95000, run: () => downloadAudioCablesAction() },
    install: { label: '安装电话组件', timeoutMs: 8000, run: () => launch(true) },
    open: { label: '打开电话', run: () => launch(false) },
    check: {
      label: '检测线路',
      timeoutMs: 12000,
      async run() {
        const pyCheck = await hasPython313();
        if (!pyCheck.ok) return { ok: false, message: '缺少前置环境：请先点击「一键安装 Python 3.13」。' };
        if (!ready()) return { ok: true, message: `已就绪 ${pyCheck.version}，请点击「安装电话组件」。` };
        const { stdout } = await execFileAsync(python, ['-B', path.join(root, 'panel.py'), data, '--check'], { windowsHide: true, timeout: 10000 });
        return { ok: true, message: /UI OK [1-9]/.test(stdout) ? '检测到双向虚拟线路' : '未检测到双虚拟声卡，请先点击「下载双虚拟声卡 (VB-CABLE)」安装并重启' };
      },
    },
  },
};
