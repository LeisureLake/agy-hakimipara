import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const WEAPI_PRESET_KEY = Buffer.from('0CoJUm6Qyw8W8jud', 'utf8');
const WEAPI_IV = Buffer.from('0102030405060708', 'utf8');
const WEAPI_BASE62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const WEAPI_RSA_PUBKEY = [
  '-----BEGIN PUBLIC KEY-----',
  'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ3',
  '7BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvakl',
  'V8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44o',
  'ncaTWz7OBGLbCiK45wIDAQAB',
  '-----END PUBLIC KEY-----',
].join('\n');

const NCM_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const MUSIC_APP_RE =
  /cloudmusic|netease|qqmusic|kugou|kuwo|spotify|applemusic|apple music|itunes|soda|qishui|lx-music|lxmusic|musicfree|musicplayer2|foobar|aimp|yesplaymusic|cider|tidal|deezer|groove|zunemusic|music\.ui/i;

const KNOWN_WINDOW_PROCS = [
  'cloudmusic', 'QQMusic', 'KuGou', 'kwmusic', 'Spotify',
  'AppleMusic', 'SodaMusic', 'lx-music-desktop', 'YesPlayMusic',
  'MusicFree', 'MusicPlayer2', 'foobar2000', 'AIMP', 'chrome', 'msedge', 'firefox', 'brave',
];

const IGNORED_TITLES = new Set([
  '网易云音乐',
  'netease cloud music',
  'cloudmusic',
  'qq音乐',
  '酷狗音乐',
  '酷我音乐',
  'spotify',
  'apple music',
  '汽水音乐',
  'musicplayer2',
  '迷你播放器',
  '桌面歌词',
  '歌词',
]);

export function formatSourceAppLabel(rawId = '') {
  const s = String(rawId || '').trim();
  if (!s) return '未知音源';
  const low = s.toLowerCase();
  if (/cloudmusic|netease/.test(low)) return '网易云音乐';
  if (/qqmusic/.test(low)) return 'QQ音乐';
  if (/kugou/.test(low)) return '酷狗音乐';
  if (/kuwo|kwmusic/.test(low)) return '酷我音乐';
  if (/spotify/.test(low)) return 'Spotify';
  if (/applemusic|apple music|itunes/.test(low)) return 'Apple Music';
  if (/soda|qishui/.test(low)) return '汽水音乐';
  if (/lx-music|lxmusic/.test(low)) return 'LX Music';
  if (/yesplaymusic/.test(low)) return 'YesPlayMusic';
  if (/musicfree/.test(low)) return 'MusicFree';
  if (/musicplayer2/.test(low)) return 'MusicPlayer2';
  if (/foobar/.test(low)) return 'foobar2000';
  if (/aimp/.test(low)) return 'AIMP';
  if (/cider/.test(low)) return 'Cider';
  if (/tidal/.test(low)) return 'TIDAL';
  if (/deezer/.test(low)) return 'Deezer';
  if (/chrome/.test(low)) return 'Chrome 浏览器';
  if (/msedge|edge/.test(low)) return 'Edge 浏览器';
  if (/firefox/.test(low)) return 'Firefox 浏览器';
  if (/brave/.test(low)) return 'Brave 浏览器';
  return s.replace(/\.exe$/i, '').split('!')[0].slice(0, 32);
}

export function isKnownMusicApp(rawId = '') {
  return MUSIC_APP_RE.test(String(rawId || ''));
}

function encryptWeapi(payloadObj = {}) {
  const text = JSON.stringify(payloadObj);
  const randBytes = crypto.randomBytes(16);
  let secretKey = '';
  for (let i = 0; i < 16; i++) secretKey += WEAPI_BASE62[randBytes[i] % 62];
  const keyBuf = Buffer.from(secretKey, 'utf8');

  const aesEncrypt = (plain, key) => {
    const cipher = crypto.createCipheriv('aes-128-cbc', key, WEAPI_IV);
    return Buffer.concat([cipher.update(Buffer.from(plain, 'utf8')), cipher.final()]).toString('base64');
  };

  const first = aesEncrypt(text, WEAPI_PRESET_KEY);
  const params = aesEncrypt(first, keyBuf);
  const reversed = Buffer.from(secretKey.split('').reverse().join(''), 'utf8');
  const padded = Buffer.concat([Buffer.alloc(128 - reversed.length, 0), reversed]);
  const encSecKey = crypto
    .publicEncrypt({ key: WEAPI_RSA_PUBKEY, padding: crypto.constants.RSA_NO_PADDING }, padded)
    .toString('hex');
  return { params, encSecKey };
}

async function weapiPost(endpoint, payloadObj = {}, timeoutMs = 6000) {
  const { params, encSecKey } = encryptWeapi(payloadObj);
  const body = new URLSearchParams({ params, encSecKey }).toString();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetch(`https://music.163.com${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': NCM_UA,
        Referer: 'https://music.163.com/',
        Origin: 'https://music.163.com',
      },
      body,
      signal: ac.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function parseWindowTitle(rawTitle = '') {
  const cleaned = String(rawTitle || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s*-\s*MusicPlayer2(?:\s*\([^)]*\))?\s*$/i, '')
    .trim();
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  if (IGNORED_TITLES.has(lower)) return null;

  // 网易云桌面端窗口标题通常为 "歌名 - 歌手"（多歌手以 / 分隔）
  const sepIdx = cleaned.lastIndexOf(' - ');
  if (sepIdx > 0 && sepIdx < cleaned.length - 3) {
    const title = cleaned.slice(0, sepIdx).trim();
    const artist = cleaned.slice(sepIdx + 3).trim();
    if (title && !IGNORED_TITLES.has(title.toLowerCase())) {
      return { title, artist, rawTitle: cleaned };
    }
  }
  return { title: cleaned, artist: '', rawTitle: cleaned };
}

export function listMediaSources({ timeoutMs = 5500 } = {}) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve([]);
      return;
    }

    const procListExpr = KNOWN_WINDOW_PROCS.map((p) => `'${p}'`).join(',');
    const ps = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
      '$smtcItems = @();',
      'try {',
      '  Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null;',
      "  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0];",
      '  function AwaitRT($WinRtTask, $ResultType) {',
      '    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType);',
      '    $netTask = $asTask.Invoke($null, @($WinRtTask));',
      '    $netTask.Wait(1500) | Out-Null;',
      '    if ($netTask.IsCompleted) { return $netTask.Result } else { return $null }',
      '  }',
      '  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime] | Out-Null;',
      '  $mgr = AwaitRT ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]);',
      '  if ($mgr) {',
      '    foreach ($s in @($mgr.GetSessions())) {',
      '      try {',
      '        $props = AwaitRT ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]);',
      '        $pb = $s.GetPlaybackInfo();',
      '        $appId = [string]$s.SourceAppUserModelId;',
      '        $t = if ($props -and $props.Title) { [string]$props.Title } else { "" };',
      '        $a = if ($props -and $props.Artist) { [string]$props.Artist } else { "" };',
      '        $playing = ($pb -and $pb.PlaybackStatus -eq 4);',
      '        if ($appId) { $smtcItems += @{ appId=$appId; title=$t; artist=$a; playing=$playing } }',
      '      } catch {}',
      '    }',
      '  }',
      '} catch {}',
      `$winItems = @(); $known = @(${procListExpr});`,
      'Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.Trim().Length -gt 0 -and ($known -contains $_.ProcessName) } | ForEach-Object {',
      '  $winItems += @{ procName=[string]$_.ProcessName; title=[string]$_.MainWindowTitle.Trim() }',
      '};',
      '@{ smtc=$smtcItems; windows=$winItems } | ConvertTo-Json -Depth 4 -Compress',
    ].join(' ');

    let out = '';
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });

    const timer = setTimeout(() => {
      try { proc.kill(); } catch {}
      finish([]);
    }, timeoutMs);
    timer.unref?.();

    proc.stdout?.on('data', (chunk) => { out += chunk.toString('utf8'); });
    proc.on('error', () => { clearTimeout(timer); finish([]); });
    proc.on('exit', () => {
      clearTimeout(timer);
      const raw = out.trim();
      if (!raw) { finish([]); return; }
      try {
        const parsed = JSON.parse(raw);
        const result = [];
        const seen = new Set();
        const smtcList = Array.isArray(parsed?.smtc) ? parsed.smtc : (parsed?.smtc ? [parsed.smtc] : []);
        for (const s of smtcList) {
          const appId = String(s?.appId || '').trim();
          if (!appId) continue;
          const id = `smtc:${appId}`;
          if (seen.has(id.toLowerCase())) continue;
          seen.add(id.toLowerCase());
          const label = formatSourceAppLabel(appId);
          const title = String(s?.title || '').trim();
          const artist = String(s?.artist || '').trim();
          const playing = Boolean(s?.playing);
          result.push({
            id,
            kind: 'smtc',
            appId,
            label,
            isMusicApp: isKnownMusicApp(appId),
            playing,
            title,
            artist,
          });
        }
        result.sort((a, b) => {
          if (a.playing !== b.playing) return a.playing ? -1 : 1;
          if (a.isMusicApp !== b.isMusicApp) return a.isMusicApp ? -1 : 1;
          return a.label.localeCompare(b.label, 'zh-CN');
        });
        const winList = Array.isArray(parsed?.windows) ? parsed.windows : (parsed?.windows ? [parsed.windows] : []);
        for (const w of winList) {
          const procName = String(w?.procName || '').trim();
          if (!procName) continue;
          const id = `win:${procName}`;
          if (seen.has(id.toLowerCase())) continue;
          seen.add(id.toLowerCase());
          result.push({
            id,
            kind: 'window',
            appId: procName,
            label: `${formatSourceAppLabel(procName)}（窗口标题）`,
            isMusicApp: isKnownMusicApp(procName),
            playing: false,
            title: String(w?.title || '').trim(),
            artist: '',
          });
        }
        finish(result);
      } catch {
        finish([]);
      }
    });
  });
}

export function detectLocalNcm({ processName = 'cloudmusic', sourceTarget = 'auto', timeoutMs = 5500 } = {}) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ running: false, source: 'unsupported', track: null, error: '仅支持 Windows 系统' });
      return;
    }

    const rawTarget = String(sourceTarget || 'auto').trim() || 'auto';
    const isWinTarget = rawTarget.toLowerCase().startsWith('win:');
    const targetProcRaw = isWinTarget ? rawTarget.slice(4) : processName;
    const safeProc = String(targetProcRaw || 'cloudmusic')
      .replace(/\.exe$/i, '')
      .replace(/[^a-zA-Z0-9._-]/g, '') || 'cloudmusic';

    const ps = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
      `$procs = @(Get-Process -Name '${safeProc}' -ErrorAction SilentlyContinue);`,
      '$procRunning = ($procs.Count -gt 0);',
      '$titles = @($procs | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.Trim().Length -gt 0 } | ForEach-Object { $_.MainWindowTitle.Trim() });',
      '$smtcSessions = @();',
      'try {',
      '  Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null;',
      "  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0];",
      '  function AwaitRT($WinRtTask, $ResultType) {',
      '    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType);',
      '    $netTask = $asTask.Invoke($null, @($WinRtTask));',
      '    $netTask.Wait(1500) | Out-Null;',
      '    if ($netTask.IsCompleted) { return $netTask.Result } else { return $null }',
      '  }',
      '  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime] | Out-Null;',
      '  $mgr = AwaitRT ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]);',
      '  if ($mgr) {',
      '    foreach ($s in @($mgr.GetSessions())) {',
      '      try {',
      '        $props = AwaitRT ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]);',
      '        $pb = $s.GetPlaybackInfo();',
      '        $tl = $s.GetTimelineProperties();',
      '        $appId = [string]$s.SourceAppUserModelId;',
      '        if ($props -and $props.Title) {',
      '          $smtcSessions += @{',
      '            appId = $appId;',
      '            title = [string]$props.Title;',
      '            artist = [string]$props.Artist;',
      '            album = [string]$props.AlbumTitle;',
      '            playing = ($pb -and $pb.PlaybackStatus -eq 4);',
      '            pos = [math]::Round($tl.Position.TotalSeconds, 1);',
      '            dur = [math]::Round($tl.EndTime.TotalSeconds, 1);',
      '          };',
      '        }',
      '      } catch {}',
      '    }',
      '  }',
      '} catch {}',
      '@{ procRunning=$procRunning; titles=$titles; smtcSessions=$smtcSessions } | ConvertTo-Json -Depth 4 -Compress',
    ].join(' ');

    let out = '';
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });

    const timer = setTimeout(() => {
      try { proc.kill(); } catch {}
      finish({ running: false, source: 'timeout', track: null, error: '探测超时' });
    }, timeoutMs);
    timer.unref?.();

    proc.stdout?.on('data', (chunk) => {
      out += chunk.toString('utf8');
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      finish({ running: false, source: 'error', track: null, error: err?.message || '启动 PowerShell 失败' });
    });
    proc.on('exit', () => {
      clearTimeout(timer);
      const raw = out.trim();
      if (!raw) {
        finish({ running: false, source: 'empty', track: null });
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        const procRunning = Boolean(parsed?.procRunning);
        const sessions = Array.isArray(parsed?.smtcSessions)
          ? parsed.smtcSessions
          : (parsed?.smtcSessions ? [parsed.smtcSessions] : []);

        const pickFromSmtc = (s) => ({
          running: true,
          source: 'smtc',
          sourceApp: String(s.appId || ''),
          sourceLabel: formatSourceAppLabel(s.appId || ''),
          track: {
            title: String(s.title).trim(),
            artist: String(s.artist || '').trim(),
            album: String(s.album || '').trim(),
            playing: Boolean(s.playing),
            positionSec: Number(s.pos) || 0,
            durationSec: Number(s.dur) || 0,
          },
        });

        // 1) 如果用户指定了某个 SMTC 音源
        if (rawTarget.toLowerCase().startsWith('smtc:')) {
          const wantId = rawTarget.slice(5).toLowerCase();
          const hit = sessions.find((s) => String(s?.appId || '').toLowerCase() === wantId);
          if (hit) {
            finish(pickFromSmtc(hit));
            return;
          }
          finish({
            running: sessions.length > 0 || procRunning,
            source: 'idle',
            sourceApp: rawTarget.slice(5),
            sourceLabel: formatSourceAppLabel(rawTarget.slice(5)),
            track: null,
          });
          return;
        }

        // 2) 自动模式：优先 正在播放的音乐播放器 > 正在播放的任意 SMTC > 暂停中的音乐播放器
        if (!isWinTarget && sessions.length > 0) {
          const playingMusic = sessions.find((s) => s.playing && isKnownMusicApp(s.appId));
          const playingAny = sessions.find((s) => s.playing);
          const pausedMusic = sessions.find((s) => isKnownMusicApp(s.appId));
          const chosen = playingMusic || playingAny || pausedMusic;
          if (chosen) {
            finish(pickFromSmtc(chosen));
            return;
          }
        }

        // 3) 窗口标题兜底（支持指定 win:<processName> 或默认的 processName）
        if (!procRunning) {
          finish({
            running: sessions.length > 0,
            source: sessions.length > 0 ? 'idle' : 'stopped',
            sourceApp: isWinTarget ? safeProc : '',
            sourceLabel: isWinTarget ? formatSourceAppLabel(safeProc) : '',
            track: null,
          });
          return;
        }

        const titles = Array.isArray(parsed?.titles)
          ? parsed.titles
          : (typeof parsed?.titles === 'string' && parsed.titles ? [parsed.titles] : []);
        for (const t of titles) {
          const item = parseWindowTitle(t);
          if (item) {
            finish({
              running: true,
              source: 'window-title',
              sourceApp: safeProc,
              sourceLabel: formatSourceAppLabel(safeProc),
              track: {
                title: item.title,
                artist: item.artist,
                album: '',
                playing: true,
                positionSec: 0,
                durationSec: 0,
                rawTitle: item.rawTitle,
              },
            });
            return;
          }
        }
        finish({
          running: true,
          source: 'idle',
          sourceApp: safeProc,
          sourceLabel: formatSourceAppLabel(safeProc),
          track: null,
        });
      } catch {
        finish({ running: false, source: 'parse-error', track: null });
      }
    });
  });
}

function normText(s) {
  return String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\-_/\\()（）【】《》「」"'“”‘’·,，.。!?！？:：;；]+/g, '');
}

function parseTimedLrc(lrcText = '') {
  const timed = [];
  const plain = [];
  const creditRe =
    /^(?:作词|作曲|编曲|制作人|监制|混音|母带|录音|吉他|贝斯|鼓|弦乐|和声|统筹|出品|发行|OP|SP)\s*[:：]/i;
  for (const rawLine of String(lrcText || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const tags = [...trimmed.matchAll(/\[(\d{1,3}):(\d{1,2})(?:\.(\d{1,3}))?\]/g)];
    const text = trimmed.replace(/\[(?:\d{1,3}:)?\d{1,2}(?:\.\d{1,3})?\]/g, '').trim();
    if (!text || creditRe.test(text)) continue;
    plain.push(text);
    if (tags.length) {
      for (const m of tags) {
        const min = Number(m[1]) || 0;
        const sec = Number(m[2]) || 0;
        const fracRaw = m[3] || '';
        const frac = fracRaw ? Number(fracRaw) / (fracRaw.length === 2 ? 100 : Math.pow(10, fracRaw.length)) : 0;
        timed.push({ timeSec: Math.round((min * 60 + sec + frac) * 10) / 10, text });
      }
    }
  }
  timed.sort((a, b) => a.timeSec - b.timeSec);
  return { timed: timed.slice(0, 220), plain: plain.slice(0, 120) };
}

export function getLyricsWindowAt(timedLyrics = [], posSec = 0, radius = 2) {
  if (!Array.isArray(timedLyrics) || !timedLyrics.length) {
    return { currentIndex: -1, lines: [] };
  }
  const p = Math.max(0, Number(posSec) || 0);
  let idx = 0;
  for (let i = 0; i < timedLyrics.length; i++) {
    if (Number(timedLyrics[i].timeSec) <= p + 0.4) idx = i;
    else break;
  }
  const start = Math.max(0, idx - radius);
  const end = Math.min(timedLyrics.length, idx + radius + 1);
  return {
    currentIndex: idx,
    lines: timedLyrics.slice(start, end).map((item, offset) => ({
      timeSec: item.timeSec,
      text: item.text,
      isCurrent: start + offset === idx,
    })),
  };
}

export function sendWindowsMediaKey(action = 'playpause') {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, error: '仅支持 Windows 系统' });
      return;
    }
    const vkMap = {
      next: 0xB0,
      prev: 0xB1,
      stop: 0xB2,
      playpause: 0xB3,
    };
    const vk = vkMap[String(action || '').toLowerCase()];
    if (!vk) {
      resolve({ ok: false, error: '不支持的媒体键操作' });
      return;
    }
    const ps = [
      `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class NcmMediaKey { [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); }';`,
      `[NcmMediaKey]::keybd_event(${vk}, 0, 1, [UIntPtr]::Zero);`,
      `Start-Sleep -Milliseconds 40;`,
      `[NcmMediaKey]::keybd_event(${vk}, 0, 3, [UIntPtr]::Zero);`,
    ].join('\n');
    const encoded = Buffer.from(ps, 'utf16le').toString('base64');
    let errOut = '';
    const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    proc.stderr?.on('data', (d) => {
      errOut += d.toString('utf8');
    });
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      resolve(val);
    };
    const timer = setTimeout(() => {
      try { proc.kill(); } catch {}
      finish({ ok: false, error: '发送媒体键超时' });
    }, 4000);
    timer.unref?.();
    proc.on('error', (err) => {
      clearTimeout(timer);
      finish({ ok: false, error: err?.message || '发送失败' });
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      finish(code === 0 ? { ok: true } : { ok: false, error: (errOut.trim() || `退出码 ${code}`).slice(0, 160) });
    });
  });
}

async function fetchCoverDataUrl(picUrl) {
  const raw = String(picUrl || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw.startsWith('http://') ? raw.replace(/^http:\/\//i, 'https://') : raw);
    if (!/\.music\.126\.net$/i.test(u.hostname)) return '';
    const sized = `${u.origin}${u.pathname}?param=240y240`;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 4500);
    timer.unref?.();
    try {
      const res = await fetch(sized, {
        headers: { 'User-Agent': NCM_UA, Referer: 'https://music.163.com/' },
        signal: ac.signal,
      });
      if (!res.ok) return '';
      const ct = res.headers.get('content-type') || 'image/jpeg';
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 400_000) return '';
      return `data:${ct};base64,${buf.toString('base64')}`;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return '';
  }
}

function splitArtistTokens(artistStr = '') {
  return String(artistStr || '')
    .split(/[\/,&、，]+/)
    .map((s) => normText(s))
    .filter(Boolean);
}

async function fetchJsonWithTimeout(url, timeoutMs = 6000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': NCM_UA,
        Referer: 'https://music.163.com/',
        Cookie: 'os=pc; appver=2.9.7',
      },
      signal: ac.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function enrichTrackWithNetease(title, artist = '') {
  const cleanArtistForQuery = String(artist || '')
    .split(/[\/,&、，]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(' ');
  const query = [title, cleanArtistForQuery].filter(Boolean).join(' ').trim();
  if (!query) return null;

  const pcUrl = `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(query)}&type=1&limit=8`;
  let searchRes = await fetchJsonWithTimeout(pcUrl);
  let songs = Array.isArray(searchRes?.result?.songs) ? searchRes.result.songs : [];
  if (!songs.length) {
    searchRes = await weapiPost('/weapi/cloudsearch/get/web', {
      s: query,
      type: 1,
      limit: 8,
      offset: 0,
      total: true,
      csrf_token: '',
    });
    songs = Array.isArray(searchRes?.result?.songs) ? searchRes.result.songs : [];
  }
  if (!songs.length) return null;

  const targetTitle = normText(title);
  const targetArtists = splitArtistTokens(artist);

  let best = null;
  let bestScore = -1;
  for (const s of songs) {
    const sName = String(s?.name || '');
    const arList = Array.isArray(s?.ar) ? s.ar : (Array.isArray(s?.artists) ? s.artists : []);
    const sArtists = arList.map((a) => a?.name || '').filter(Boolean).join(' / ');
    const nTitle = normText(sName);
    const candArtists = arList.map((a) => normText(a?.name || '')).filter(Boolean);
    let score = 0;
    if (nTitle && targetTitle) {
      if (nTitle === targetTitle) score += 100;
      else if (nTitle.includes(targetTitle) || targetTitle.includes(nTitle)) score += 60;
    }
    if (targetArtists.length && candArtists.length) {
      let matchedArtists = 0;
      for (const ta of targetArtists) {
        if (candArtists.some((ca) => ca === ta || ca.includes(ta) || ta.includes(ca))) {
          matchedArtists += 1;
        }
      }
      if (matchedArtists > 0) {
        score += 50 + Math.min(40, matchedArtists * 20);
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = {
        songId: String(s.id),
        matchedName: sName,
        matchedArtist: sArtists,
        album: String(s?.al?.name || s?.album?.name || ''),
        picUrl: String(s?.al?.picUrl || s?.album?.picUrl || ''),
        durationSec: Math.round((Number(s?.dt || s?.duration) || 0) / 1000),
      };
    }
  }
  if (!best || bestScore < 40) return null;

  const [lyricRes, coverDataUrl] = await Promise.all([
    fetchJsonWithTimeout(`https://music.163.com/api/song/lyric?id=${encodeURIComponent(best.songId)}&lv=-1&tv=-1`),
    fetchCoverDataUrl(best.picUrl),
  ]);

  const parsedLrc = parseTimedLrc(lyricRes?.lrc?.lyric || '');
  const parsedTLrc = parseTimedLrc(lyricRes?.tlyric?.lyric || '');

  return {
    songId: best.songId,
    matchedName: best.matchedName,
    matchedArtist: best.matchedArtist,
    album: best.album,
    durationSec: best.durationSec,
    coverDataUrl,
    lyrics: parsedLrc.plain,
    timedLyrics: parsedLrc.timed,
    tLyrics: parsedTLrc.plain,
    songUrl: `https://music.163.com/#/song?id=${best.songId}`,
  };
}
