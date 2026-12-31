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
const configFile = path.join(data, 'config.json');
const phrases = new Set(['/打电话', '给我打个电话', '现在打给我']);
const stop = { handled: true, block: true, recordToHistory: false };
const answer = (reply) => ({ ...stop, reply });
const ready = () => fs.existsSync(python) && fs.existsSync(path.join(data, 'ready-020'));

const PYTHON_313_INSTALLER_URL = 'https://www.python.org/ftp/python/3.13.2/python-3.13.2-amd64.exe';
const VBCABLE_ZIP_URL = 'https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack45.zip';
const HIFICABLE_ZIP_URL = 'https://download.vb-audio.com/Download_CABLE/HiFiCableAsioBridgeSetup_v1007.zip';
const VBAUDIO_PAGE_URL = 'https://vb-audio.com/Cable/';

const DEFAULT_CONFIG = {
  consolePort: 3120,
  consoleToken: '',
  apiBaseUrl: '',
  apiModel: '',
  apiKey: '',
  allowLanHttp: false,
  requestTimeoutSec: 60,
  preferredInput: '',
  preferredOutput: '',
  ownerDisplayName: '',
};

const SETTINGS = [
  { key: 'consolePort', label: '控制台端口', type: 'number', default: 3120, description: '哈基米控制台监听端口（默认 3120）' },
  { key: 'consoleToken', label: '控制台令牌', type: 'password', default: '', description: '哈基米控制台访问令牌（x-console-token）' },
  { key: 'apiBaseUrl', label: '独立模型 API 基址（可选）', type: 'text', default: '', description: '留空则使用桌宠通道（仅主人）；填写如 http://127.0.0.1:11434/v1 后支持私聊白名单好友' },
  { key: 'apiModel', label: '独立模型名称（可选）', type: 'text', default: '', description: '填写独立 API 基址时必填，例如 qwen2.5:7b 或 gpt-4o-mini' },
  { key: 'apiKey', label: '独立模型 API 密钥（可选）', type: 'password', default: '', description: '本地模型可留空，远程模型按需填写' },
  { key: 'allowLanHttp', label: '允许局域网 HTTP 模型地址', type: 'boolean', default: false, description: '仅在独立模型部署于局域网内网 HTTP 服务时开启' },
  { key: 'requestTimeoutSec', label: '模型与语音请求超时（秒）', type: 'number', default: 60, description: '默认 60 秒，避免慢模型或长回复触发 ReadTimeout' },
  { key: 'preferredInput', label: '指定录音虚拟声卡关键字（可选）', type: 'text', default: '', description: '多套虚拟声卡或改名时填写录音设备名片段，留空自动匹配 CABLE Output' },
  { key: 'preferredOutput', label: '指定播放虚拟声卡关键字（可选）', type: 'text', default: '', description: '多套虚拟声卡或改名时填写播放设备名片段，留空自动匹配 Hi-Fi Cable Input' },
  { key: 'ownerDisplayName', label: '主人 QQ 窗口显示名（可选）', type: 'text', default: '', description: 'QQ NT 仅展示备注/昵称；默认自动拉取联系人，如拉取失败可在此手动补充' },
];

function readLocalConfig() {
  try {
    if (!fs.existsSync(configFile)) return {};
    const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalConfig(nextObj) {
  fs.mkdirSync(data, { recursive: true });
  const tmp = `${configFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(nextObj, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, configFile);
}

function syncConfigToDisk(rawCfg, { overwriteEmpty = false } = {}) {
  if (!rawCfg || typeof rawCfg !== 'object') return;
  const existing = readLocalConfig();
  const merged = { ...DEFAULT_CONFIG, ...existing };
  for (const key of Object.keys(DEFAULT_CONFIG)) {
    if (!Object.hasOwn(rawCfg, key)) continue;
    const val = rawCfg[key];
    if (typeof DEFAULT_CONFIG[key] === 'boolean') {
      if (typeof val === 'boolean') merged[key] = val;
    } else if (typeof DEFAULT_CONFIG[key] === 'number') {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) merged[key] = Math.round(n);
    } else {
      const s = String(val ?? '').trim();
      if (overwriteEmpty || s !== '') merged[key] = s;
    }
  }
  try {
    writeLocalConfig(merged);
  } catch {
    // 目录权限异常时不阻断主流程
  }
}

async function hasPython313() {
  const probeCode = 'import sys,struct; assert sys.version_info[:2]==(3,13) and struct.calcsize("P")*8==64; print(f"Python {sys.version.split()[0]} (64-bit) {sys.executable}")';
  for (const args of [['-3.13-64', '-c', probeCode], ['-3.13', '-c', probeCode]]) {
    try {
      const { stdout } = await execFileAsync('py.exe', args, { windowsHide: true, timeout: 5000 });
      const ver = String(stdout || '').trim();
      if (ver) return { ok: true, version: ver };
    } catch {
      // 继续尝试下一个启动器参数
    }
  }
  return { ok: false, version: '' };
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
  const isCmd = Boolean(ctx?.command);
  const text = String(isCmd ? ctx.rawText : ctx.text).trim().replace(/[。！!]$/, '');
  if (!phrases.has(text)) return isCmd ? stop : {};
  const id = String(ctx.userId ?? '').trim();
  if (ctx.isOwner !== true || ctx.kind !== 'private' || ctx.sessionKey !== 'qq:private:' + id
    || !/^[1-9]\d{4,12}$/.test(id) || String(ctx.id) !== id) {
    // 仅拦截显式 /打电话 指令；普通聊天文本（如群友说“给我打个电话”）放行给正常对话，不静默吞消息。
    return isCmd ? stop : {};
  }
  try {
    const state = JSON.parse(fs.readFileSync(waiting, 'utf8'));
    if (state.id !== id) return answer('电话当前绑定的主人 QQ 与当前账号不一致，请在电脑上重新开始待机。');
    const ageMs = Math.abs(Date.now() - Number(state.time || 0));
    if (ageMs > 12000) return answer('电话未待机或心跳已断开，请在电脑上重新开启。');
    if (state.busy || fs.existsSync(job)) return answer('当前忙线，请稍后再试。');
    const tmp = job + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ id, time: Date.now(), session: state.session }), { mode: 0o600 });
    fs.renameSync(tmp, job);
    return answer('已请求回拨，请留意 QQ 来电。');
  } catch {
    return answer('请先在电脑上打开电话并开启待机。');
  }
}

async function launch(install, ctx) {
  if (process.platform !== 'win32') return { ok: false, message: '仅支持 Windows' };
  if (ctx?.config) syncConfigToDisk(ctx.config, { overwriteEmpty: false });
  if (!install && !ready()) return { ok: false, message: '请先安装电话组件' };
  if (install) {
    const pyCheck = await hasPython313();
    if (!pyCheck.ok) {
      return { ok: false, message: '未检测到 Python 3.13 x64：请先点击「一键安装 Python 3.13」，安装完成后再点「安装电话组件」。' };
    }
  }
  const args = install ? ['-3.13', '-B', path.join(root, 'setup_call.py'), data] : ['-B', path.join(root, 'panel.py'), data];
  try {
    const child = spawn(install ? 'py.exe' : python, args, { cwd: root, windowsHide: true, detached: true, stdio: 'ignore' });
    await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject));
    child.unref();
    return { ok: true, message: '请查看 Windows 桌面窗口。' };
  } catch (err) {
    return {
      ok: false,
      message: install
        ? `启动安装程序失败（${err?.message || err}），请检查 Python 3.13 安装状态。`
        : `启动电话面板失败（${err?.message || err}），虚拟环境可能损坏，请重新点击「安装电话组件」。`,
    };
  }
}

export default {
  id: 'hakimi-qq-call',
  name: '哈基米·QQ 语音电话',
  version: '0.2.2',
  author: 'seele',
  defaultConfig: DEFAULT_CONFIG,
  settings: SETTINGS,
  menuCommands: [{ cmd: '/打电话', desc: '请求 QQ 语音回拨', scope: 'private', ownerOnly: true }],
  commands: { '/打电话': dial },
  hooks: { onMessage: dial },
  onConfigChange(ctx) {
    syncConfigToDisk(ctx?.config, { overwriteEmpty: true });
  },
  actions: {
    installPython: { label: '一键安装 Python 3.13', timeoutMs: 95000, run: () => installPython313Action() },
    downloadCables: { label: '下载双虚拟声卡 (VB-CABLE)', timeoutMs: 95000, run: () => downloadAudioCablesAction() },
    install: { label: '安装电话组件', timeoutMs: 12000, run: (ctx) => launch(true, ctx) },
    open: { label: '打开电话', run: (ctx) => launch(false, ctx) },
    check: {
      label: '检测线路',
      timeoutMs: 25000,
      async run(ctx) {
        if (ctx?.config) syncConfigToDisk(ctx.config, { overwriteEmpty: false });
        const pyCheck = await hasPython313();
        if (!pyCheck.ok) return { ok: false, message: '缺少前置环境：请先点击「一键安装 Python 3.13」。' };
        if (!ready()) return { ok: true, message: `已就绪 ${pyCheck.version}，请点击「安装电话组件」。` };
        try {
          const { stdout } = await execFileAsync(python, ['-B', path.join(root, 'panel.py'), data, '--check'], { windowsHide: true, timeout: 20000 });
          const line = String(stdout || '').trim().split(/\r?\n/).pop() || '';
          try {
            const info = JSON.parse(line);
            if (!info.modelOk) return { ok: false, message: `中文识别模型异常：${info.modelError || '未找到模型'}，请重新点击「安装电话组件」。` };
            if (info.selected) {
              return { ok: true, message: `已匹配双向线路：收音 [${info.selected.input}] / 放音 [${info.selected.output}]` };
            }
            if (info.pairCount === 0) {
              return { ok: false, message: '未检测到双虚拟声卡，请先点击「下载双虚拟声卡 (VB-CABLE)」安装并重启，或在面板中手动指定声卡。' };
            }
            return {
              ok: true,
              message: `检测到 ${info.pairCount} 对候选虚拟线路，请在电话面板或插件设置中手动指定录音/播放设备（否则将默认无法唯一定位）。`,
            };
          } catch {
            const m = /UI OK (\d+)/.exec(stdout || '');
            const count = m ? Number(m[1]) : 0;
            if (count === 1) return { ok: true, message: '检测到唯一双向虚拟线路' };
            if (count > 1) return { ok: true, message: `检测到 ${count} 对候选虚拟线路，请在电话面板中手动指定收放音设备` };
            return { ok: false, message: '未检测到双虚拟声卡，请先点击「下载双虚拟声卡 (VB-CABLE)」安装并重启' };
          }
        } catch (err) {
          const detail = String(err?.stderr || err?.message || err).trim().slice(0, 220);
          return { ok: false, message: `线路检测失败：${detail}` };
        }
      },
    },
    inspectQQ: {
      label: '诊断 QQ 窗口',
      timeoutMs: 15000,
      async run(ctx) {
        if (ctx?.config) syncConfigToDisk(ctx.config, { overwriteEmpty: false });
        if (!ready()) return { ok: false, message: '请先安装电话组件' };
        try {
          const { stdout } = await execFileAsync(python, ['-B', path.join(root, 'panel.py'), data, '--inspect-qq'], { windowsHide: true, timeout: 12000 });
          const text = String(stdout || '').trim();
          return { ok: true, message: text || '未检测到可见的 QQ 窗口' };
        } catch (err) {
          const detail = String(err?.stderr || err?.message || err).trim().slice(0, 240);
          return { ok: false, message: `诊断失败：${detail}` };
        }
      },
    },
  },
};
