import { fallbackChannel } from './runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { isData, message } from './v5/ncm-types.js';
import { createNcmLibrary, normalizeMusicQueryTokens, isNeteaseDecoySongList, scoreMusicCandidateRelevance, filterAndRankMusicCandidates, parseNcmLyrics, getLyricsWindow, extractNcmLinkInfo, } from './v5/ncm-library.js';
import { createProcessMonitor } from './v5/ncm-playback.js';
import { createListeningRoom } from './v5/ncm-room.js';
import { createTrackReader } from './v5/ncm-track.js';
import { createQueue } from './v5/ncm-queue.js';
export { normalizeMusicQueryTokens, isNeteaseDecoySongList, scoreMusicCandidateRelevance, filterAndRankMusicCandidates, parseNcmLyrics, getLyricsWindow, extractNcmLinkInfo, };
/**
 * 网易云音乐「一起听」+ 歌曲链接高潮试听 + Windows 进程启动钩子核心模块 (src/ncm-together.js)
 *
 * 1. 纯 Node.js 原生 crypto 实现网易云 weapi 加密，零外部依赖
 * 2. 独立小号二维码扫码登录 + Cookie 持久化（严禁使用主号）
 * 3. 一起听建房 / 粘贴链接进房 / 25s 心跳保活 / 毫秒级进度本地平滑推算 / 推歌切歌
 * 4. Song ID 永久「听感卡片」缓存：听过的歌只读当前秒数与对应歌词，绝不重复听音频烧 Token
 * 5. 网易云歌曲链接（含 163cn.tv 短链）自动解析 -> 未缓存则拉取高潮附近 30 秒音频供模型 read_file 听
 * 6. Windows 网易云客户端轻量低频探测（基于 Get-Process，不创建 WMI 事件订阅，避免 WmiPrvSE.exe 高占用与僵尸订阅泄漏）：
 *    空闲期按低频间隔检测 cloudmusic.exe 启动，检测到运行后切换为 10 秒存活与 SMTC 曲目监控（进程关闭即停，支持联动自动停止听歌）
 */
/**
 * @deprecated startProcessHook() 已不再使用 WMI ManagementEventWatcher 订阅（避免 WmiPrvSE.exe 高占用与强杀导致僵尸订阅泄漏）。
 * 保留导出仅用于向后兼容。
 */
export function buildNcmWmiWatcherScript({ exeName = 'cloudmusic.exe', dirLower = '' } = {}) {
    const safeExe = String(exeName || '').replace(/[^a-zA-Z0-9._-]/g, '') || 'cloudmusic.exe';
    const safeDir = String(dirLower || '').replace(/'/g, "''");
    const emitStmt = safeDir
        ? `$ep = [string]$ev.TargetInstance.ExecutablePath; if (-not $ep -or $ep.ToLower().StartsWith('${safeDir}')) { [Console]::Out.WriteLine("NCM_STARTED"); [Console]::Out.Flush(); }`
        : '[Console]::Out.WriteLine("NCM_STARTED"); [Console]::Out.Flush();';
    return [
        '$ErrorActionPreference = "Stop";',
        '$w = $null;',
        '$failCount = 0;',
        'try {',
        `  $q = New-Object System.Management.WqlEventQuery("SELECT * FROM __InstanceCreationEvent WITHIN 3 WHERE TargetInstance ISA 'Win32_Process' AND TargetInstance.Name = '${safeExe}'");`,
        '  $w = New-Object System.Management.ManagementEventWatcher($q);',
        '  while ($true) {',
        '    try {',
        '      $ev = $w.WaitForNextEvent();',
        '      $failCount = 0;',
        `      if ($ev) { ${emitStmt} }`,
        '    } catch {',
        '      $failCount++;',
        '      $msg = [string]$_.Exception.Message;',
        '      [Console]::Error.WriteLine("NCM_WMI_ERR:" + $msg);',
        '      [Console]::Error.Flush();',
        "      if ($failCount -ge 3 -or $msg -match 'Quota violation|0x80041032|Access denied|Invalid namespace|Initialization failure') {",
        '        exit 22;',
        '      }',
        '      Start-Sleep -Seconds (5 * $failCount);',
        '    }',
        '  }',
        '} catch {',
        '  [Console]::Error.WriteLine("NCM_WMI_ERR:" + [string]$_.Exception.Message);',
        '  [Console]::Error.Flush();',
        '  exit 22;',
        '} finally {',
        '  if ($w -ne $null) {',
        '    try { $w.Stop() } catch {}',
        '    try { $w.Dispose() } catch {}',
        '  }',
        '}',
    ].join(' ');
}
function getBeijingTimeParts(ts = Date.now()) {
    const bj = new Date(Number(ts) + 8 * 3600 * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    const h = pad(bj.getUTCHours());
    const m = pad(bj.getUTCMinutes());
    return {
        hhmm: `${h}:${m}`,
        full: `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())} ${h}:${m}`,
    };
}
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
const NCM_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
export const DEFAULT_NCM_CONFIG = {
    enabled: true,
    clientPath: '',
    processHookEnabled: true,
    autoStopOnClientExit: true,
    autoReactOnLink: true,
    notifyOnSoloOpen: true,
    soloOpenCooldownMin: 30,
    trackChangeDebounceSec: 15,
    listenClipSec: 0,
};
function normalizeListenClipSec(val, fallback = 0) {
    if (val === '' || val === null || val === undefined)
        return fallback;
    const n = Number(val);
    if (!Number.isFinite(n))
        return fallback;
    const rounded = Math.round(n);
    if (rounded <= 0)
        return 0;
    return Math.min(1800, Math.max(15, rounded));
}
export function normalizeNcmConfig(raw = {}, fallback = DEFAULT_NCM_CONFIG) {
    const base = isData(fallback) ? fallback : DEFAULT_NCM_CONFIG;
    const src = isData(raw) ? raw : {};
    const clamp = (v, fb, lo, hi) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fb;
    };
    const clientPath = src.clientPath !== undefined
        ? String(src.clientPath ?? '')
            .trim()
            .slice(0, 260)
        : String(base.clientPath ?? '')
            .trim()
            .slice(0, 260);
    return {
        enabled: src.enabled !== undefined ? src.enabled === true : base.enabled !== false,
        clientPath,
        processHookEnabled: src.processHookEnabled !== undefined
            ? src.processHookEnabled === true
            : base.processHookEnabled !== false,
        autoStopOnClientExit: src.autoStopOnClientExit !== undefined
            ? src.autoStopOnClientExit === true
            : base.autoStopOnClientExit !== false,
        autoReactOnLink: src.autoReactOnLink !== undefined ? src.autoReactOnLink === true : base.autoReactOnLink !== false,
        notifyOnSoloOpen: src.notifyOnSoloOpen !== undefined ? src.notifyOnSoloOpen === true : base.notifyOnSoloOpen !== false,
        soloOpenCooldownMin: clamp(src.soloOpenCooldownMin, base.soloOpenCooldownMin ?? 30, 1, 720),
        trackChangeDebounceSec: clamp(src.trackChangeDebounceSec, base.trackChangeDebounceSec ?? 15, 3, 120),
        listenClipSec: normalizeListenClipSec(src.listenClipSec, normalizeListenClipSec(base.listenClipSec, 0)),
    };
}
function aesEncryptCbcBase64(text, keyBuf) {
    const cipher = crypto.createCipheriv('aes-128-cbc', keyBuf, WEAPI_IV);
    return Buffer.concat([cipher.update(Buffer.from(text, 'utf8')), cipher.final()]).toString('base64');
}
function rsaEncryptNoPaddingHex(reversedKeyBuf) {
    const padded = Buffer.concat([Buffer.alloc(128 - reversedKeyBuf.length, 0), reversedKeyBuf]);
    return crypto
        .publicEncrypt({ key: WEAPI_RSA_PUBKEY, padding: crypto.constants.RSA_NO_PADDING }, padded)
        .toString('hex');
}
export function encryptWeapi(payloadObj = {}) {
    const text = JSON.stringify(payloadObj);
    const randBytes = crypto.randomBytes(16);
    let secretKey = '';
    for (let i = 0; i < 16; i++)
        secretKey += WEAPI_BASE62[randBytes[i] % 62];
    const keyBuf = Buffer.from(secretKey, 'utf8');
    const first = aesEncryptCbcBase64(text, WEAPI_PRESET_KEY);
    const params = aesEncryptCbcBase64(first, keyBuf);
    const encSecKey = rsaEncryptNoPaddingHex(Buffer.from(secretKey.split('').reverse().join(''), 'utf8'));
    return { params, encSecKey };
}
function createStore({ state, getConfig, log, stateFile }) {
    function cfg() {
        return normalizeNcmConfig(typeof getConfig === 'function' ? getConfig() : DEFAULT_NCM_CONFIG);
    }
    function pushLog(msg) {
        const bj = getBeijingTimeParts(Date.now());
        const line = `[${bj.hhmm}] ${String(msg || '').trim()}`;
        state.logs.push({ ts: Date.now(), time: bj.hhmm, text: line });
        if (state.logs.length > 60)
            state.logs.splice(0, state.logs.length - 60);
        log(`[ncm] ${line}`);
        saveState();
    }
    function loadState() {
        if (!stateFile)
            return;
        try {
            if (!fs.existsSync(stateFile))
                return;
            const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
            if (raw && typeof raw === 'object') {
                state.cookie = String(raw.cookie || '');
                state.account = raw.account && typeof raw.account === 'object' ? raw.account : null;
                state.songCards = raw.songCards && typeof raw.songCards === 'object' ? raw.songCards : {};
                state.logs = Array.isArray(raw.logs) ? raw.logs.slice(-60) : [];
                state.lastSoloNotifyAt = Number(raw.lastSoloNotifyAt) || 0;
                if (raw.room && raw.room.roomId) {
                    state.room = { ...raw.room };
                }
            }
        }
        catch (err) {
            log(`[ncm] 读取状态失败: ${message(err)}`);
        }
    }
    function saveState() {
        if (!stateFile)
            return;
        try {
            const dir = path.dirname(stateFile);
            if (!fs.existsSync(dir))
                fs.mkdirSync(dir, { recursive: true });
            const snap = {
                cookie: state.cookie,
                account: state.account,
                room: state.room,
                songCards: state.songCards,
                logs: state.logs.slice(-60),
                lastSoloNotifyAt: state.lastSoloNotifyAt,
            };
            const tmpFile = `${stateFile}.tmp`;
            fs.writeFileSync(tmpFile, JSON.stringify(snap, null, 2), { encoding: 'utf8', mode: 0o600 });
            fs.renameSync(tmpFile, stateFile);
        }
        catch (err) {
            log(`[ncm] 保存状态失败: ${message(err)}`);
        }
    }
    return { cfg, pushLog, loadState, saveState };
}
function createAccountApi({ state, fetchImpl, saveState, }) {
    function extractCsrf(cookieStr) {
        const m = /(?:^|;\s*)__csrf=([^;]+)/.exec(String(cookieStr || ''));
        return m ? m[1] : '';
    }
    function mergeCookies(prevCookie, setCookieList = []) {
        const map = new Map();
        for (const part of String(prevCookie || '').split(';')) {
            const idx = part.indexOf('=');
            if (idx > 0)
                map.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
        }
        for (const sc of setCookieList) {
            const first = String(sc || '').split(';')[0];
            const idx = first.indexOf('=');
            if (idx > 0)
                map.set(first.slice(0, idx).trim(), first.slice(idx + 1).trim());
        }
        return [...map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    }
    function ensureDesktopCookie(rawCookie = '') {
        const base = 'os=pc; appver=3.0.18.203152; channel=netease';
        if (!rawCookie)
            return base;
        return mergeCookies(base, String(rawCookie)
            .split(';')
            .map((s) => s.trim())
            .filter(Boolean));
    }
    async function weapiPost(endpoint, payload = {}, { cookieOverride = null, timeoutMs = 15000, retries = 1 } = {}) {
        const rawCookie = cookieOverride !== null ? cookieOverride : state.cookie;
        const activeCookie = ensureDesktopCookie(rawCookie);
        const csrf = extractCsrf(activeCookie);
        const enc = encryptWeapi({ ...payload, csrf_token: csrf });
        const body = new URLSearchParams(enc).toString();
        const url = `https://music.163.com${endpoint}${endpoint.includes('?') ? '&' : '?'}csrf_token=${encodeURIComponent(csrf)}`;
        let lastErr = null;
        const maxAttempts = Math.max(1, Number(retries) + 1);
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), timeoutMs);
            try {
                const res = await fetchImpl(url, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                        'User-Agent': NCM_UA,
                        Referer: 'https://music.163.com/',
                        Cookie: activeCookie,
                    },
                    body,
                    signal: ctrl.signal,
                });
                const setCookies = typeof res.headers?.getSetCookie === 'function'
                    ? res.headers.getSetCookie()
                    : res.headers?.get?.('set-cookie')
                        ? [res.headers.get('set-cookie')]
                        : [];
                const rawText = typeof res.text === 'function' ? await res.text() : JSON.stringify(await res.json());
                const trimmed = String(rawText ?? '').trim();
                if (!trimmed) {
                    if (res.ok) {
                        return { ok: true, status: res.status, data: { code: 200, _emptyBody: true }, setCookies };
                    }
                    throw new Error(`网易云接口返回空响应 (HTTP ${res.status})`);
                }
                let data;
                try {
                    data = JSON.parse(trimmed);
                }
                catch {
                    throw new Error(`网易云接口返回非 JSON 响应 (HTTP ${res.status ?? 'unknown'})`);
                }
                return { ok: Boolean(res.ok), status: res.status, data, setCookies };
            }
            catch (err) {
                lastErr = err;
                const isTimeoutAbort = ctrl.signal.aborted || (err instanceof Error && err.name === 'AbortError');
                const isJsonSyntax = /返回(?:空|非 JSON)响应/.test(String(message(err)));
                if (attempt + 1 < maxAttempts && !isTimeoutAbort && !isJsonSyntax) {
                    await new Promise((r) => setTimeout(r, 220));
                    continue;
                }
                throw err;
            }
            finally {
                clearTimeout(timer);
            }
        }
        throw lastErr || new Error('网易云请求失败');
    }
    async function refreshAccount() {
        if (!state.cookie) {
            state.account = null;
            saveState();
            return null;
        }
        const { data } = await weapiPost('/weapi/nuser/account/get', {});
        const profile = data?.profile;
        if (profile && profile.userId) {
            state.account = {
                userId: String(profile.userId),
                nickname: String(profile.nickname || '网易云小号'),
                avatarUrl: String(profile.avatarUrl || ''),
                vipType: Number(profile.vipType || data?.account?.vipType || 0),
            };
            saveState();
            return state.account;
        }
        return null;
    }
    return { mergeCookies, weapiPost, refreshAccount };
}
function createRuntime({ stateFile, cacheDir, getConfig, fetchImpl = globalThis.fetch, spawnImpl = spawn, platformOverride = process.platform, idleFallbackPollMs = 30 * 1000, log = () => { }, onTrackChanged = null, onSoloClientOpened = null, onClientStopped = null, } = {}) {
    const state = {
        cookie: '',
        account: null, // { userId, nickname, avatarUrl, vipType }
        room: null, // { roomId, inviteUrl, active, songId, name, artist, album, coverUrl, durationSec, positionSec, positionSyncedAt, playing, userCount, soloEmptySince, playMode }
        songCards: {}, // { [songId]: { songId, name, artist, album, coverUrl, durationSec, mood, style, vocals, rhythm, highlight, summary, listenedAt } }
        lyricsCache: {}, // 内存为主，少量热缓存
        logs: [],
        lastSoloNotifyAt: 0,
        clientRunning: false,
        clientStartedAt: 0,
        localTrack: null, // { title, artist, playing } from SMTC
    };
    const lyricsMemCache = new Map();
    const coverMemCache = new Map(); // songId -> data:image/jpeg;base64,...
    const detailMemCache = new Map(); // songId -> detail object
    const store = createStore({ state, getConfig, log, stateFile });
    const account = createAccountApi({ state, fetchImpl, saveState: store.saveState });
    return {
        state,
        ...store,
        ...account,
        lyricsMemCache,
        coverMemCache,
        detailMemCache,
        cacheDir,
        getConfig,
        fetchImpl,
        spawnImpl,
        platformOverride,
        idleFallbackPollMs,
        log,
        onTrackChanged,
        onSoloClientOpened,
        onClientStopped,
        NCM_UA,
        normalizeListenClipSec,
        normalizeNcmConfig,
    };
}
function createProcessQuery({ cfg, platformOverride, spawnImpl, state }) {
    // ── Windows 网易云客户端轻量低频探测（基于 Get-Process，不创建 WMI 事件订阅） ──
    function resolveNcmTargetProcess() {
        const raw = String(cfg().clientPath || '')
            .trim()
            .replace(/^["']|["']$/g, '');
        if (!raw)
            return { exeName: 'cloudmusic.exe', procName: 'cloudmusic', dirLower: '' };
        const normalized = path.win32.normalize(raw);
        if (/\.exe$/i.test(normalized)) {
            const exeName = path.win32.basename(normalized);
            return {
                exeName,
                procName: exeName.replace(/\.exe$/i, ''),
                dirLower: path.win32.dirname(normalized).toLowerCase(),
            };
        }
        return resolveDirectory(normalized);
    }
    async function resolveDirectory(normalized) {
        let exeName = 'cloudmusic.exe';
        try {
            const files = await fs.promises.readdir(normalized);
            exeName = files.find(f => /^cloudmusic\.exe$/i.test(f)) ||
                files.find(f => /netease.*music.*\.exe$/i.test(f)) || exeName;
        }
        catch (cause) {
            if (cause.code !== 'ENOENT')
                fallbackChannel.publish('ncm-together:lookup:resolveDirectory', cause);
        }
        return {
            exeName,
            procName: exeName.replace(/\.exe$/i, ''),
            dirLower: normalized.replace(/[\\/]+$/, '').toLowerCase(),
        };
    }
    async function queryWindowsClientAndSmtc(isCurrent) {
        if (platformOverride !== 'win32')
            return { running: false, track: null };
        const resolved = resolveNcmTargetProcess();
        const target = resolved instanceof Promise ? await resolved : resolved;
        if (!isCurrent())
            return { running: false, track: null };
        return new Promise((resolve) => {
            const safeProc = target.procName.replace(/[^a-zA-Z0-9._-]/g, '') || 'cloudmusic';
            const safeDir = target.dirLower.replace(/'/g, "''");
            const ps = [
                `$procs = @(Get-Process -Name '${safeProc}' -ErrorAction SilentlyContinue);`,
                safeDir
                    ? `$matched = $procs | Where-Object { try { $_.Path -and $_.Path.ToLower().StartsWith('${safeDir}') } catch { $true } }; $running = (@($matched).Count -gt 0);`
                    : '$running = ($procs.Count -gt 0);',
                '$title = ""; $artist = ""; $playing = $false;',
                'if ($running) {',
                '  try {',
                '    Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null;',
                '    $mgr = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime]::RequestAsync().GetAwaiter().GetResult();',
                '    $cur = $mgr.GetCurrentSession();',
                '    if ($cur) {',
                '      $props = $cur.TryGetMediaPropertiesAsync().GetAwaiter().GetResult();',
                '      $pb = $cur.GetPlaybackInfo();',
                '      $title = [string]$props.Title;',
                '      $artist = [string]$props.Artist;',
                '      $playing = ($pb.PlaybackStatus -eq 4);',
                '    }',
                '  } catch {}',
                '}',
                '@{ running=$running; title=$title; artist=$artist; playing=$playing } | ConvertTo-Json -Compress',
            ].join(' ');
            const proc = spawnImpl('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'ignore'],
            });
            let out = '';
            const timer = setTimeout(() => {
                try {
                    proc.kill();
                }
                catch (cause) {
                    fallbackChannel.publish('ncm-together:cleanup:queryWindowsClientAndSmtc.kill', cause);
                }
                resolve({ running: state.clientRunning, track: state.localTrack });
            }, 4000);
            proc.stdout?.on('data', (d) => {
                out += d.toString('utf8');
            });
            proc.on('error', () => {
                clearTimeout(timer);
                resolve({ running: false, track: null });
            });
            proc.on('exit', () => {
                clearTimeout(timer);
                try {
                    const parsed = JSON.parse(out.trim());
                    resolve({
                        running: Boolean(parsed?.running),
                        track: parsed?.title
                            ? {
                                title: String(parsed.title),
                                artist: String(parsed.artist || ''),
                                playing: Boolean(parsed.playing),
                            }
                            : null,
                    });
                }
                catch {
                    resolve({ running: false, track: null });
                }
            });
        });
    }
    return queryWindowsClientAndSmtc;
}
function createAccountActions(runtime, room, library) {
    const { state, weapiPost, mergeCookies, refreshAccount, pushLog, saveState, cfg, lyricsMemCache, coverMemCache, } = runtime;
    const { stopRoomHeartbeat, getCurrentPositionSec } = room;
    const { fetchCoverDataUrl } = library;
    let pendingQr = null; // { unikey, qrUrl, createdAt }
    async function createQrLogin() {
        const { data } = await weapiPost('/weapi/login/qrcode/unikey', { type: 1 });
        const unikey = data?.unikey;
        if (!unikey)
            throw new Error(data?.message || '获取网易云扫码 key 失败');
        const qrUrl = `https://music.163.com/login?codekey=${unikey}`;
        pendingQr = { unikey, qrUrl, createdAt: Date.now() };
        pushLog('已生成网易云小号扫码登录二维码');
        return { ok: true, unikey, qrUrl };
    }
    async function checkQrLogin(unikey = '') {
        const key = unikey || pendingQr?.unikey;
        if (!key)
            return { ok: false, code: 0, message: '请先生成二维码' };
        const { data, setCookies } = await weapiPost('/weapi/login/qrcode/client/login', { key, type: 1 });
        const code = Number(data?.code || 0);
        if (code === 803) {
            state.cookie = mergeCookies(state.cookie, setCookies);
            if (!state.cookie.includes('os='))
                state.cookie = mergeCookies(state.cookie, ['os=pc']);
            const acc = await refreshAccount();
            pendingQr = null;
            pushLog(`小号扫码登录成功：${acc?.nickname || '已登录'}（VIP=${acc?.vipType ? '是' : '否'}）`);
            return { ok: true, code: 803, loggedIn: true, account: acc, message: '登录成功' };
        }
        return {
            ok: true,
            code,
            loggedIn: false,
            message: data?.message || (code === 800 ? '二维码已过期' : code === 802 ? '已扫码，请在手机确认' : '等待扫码'),
        };
    }
    function logoutAccount() {
        stopRoomHeartbeat();
        state.cookie = '';
        state.account = null;
        if (state.room)
            state.room.active = false;
        pendingQr = null;
        pushLog('已退出网易云小号登录');
        return { ok: true };
    }
    async function getStatusSnapshot() {
        const pos = getCurrentPositionSec();
        let lyricsWindow = {
            currentIndex: -1,
            currentLine: null,
            window: [],
        };
        let coverDataUrl = '';
        if (state.room?.songId) {
            const lyr = lyricsMemCache.get(state.room.songId);
            if (lyr)
                lyricsWindow = getLyricsWindow(lyr.lines, pos, 5);
            if (state.room.coverUrl) {
                const cachedCover = coverMemCache.get(state.room.songId);
                if (cachedCover) {
                    coverDataUrl = cachedCover;
                }
                else {
                    const bgCover = fetchCoverDataUrl(state.room.songId, state.room.coverUrl).catch(() => '');
                    coverDataUrl = await Promise.race([
                        bgCover,
                        new Promise((resolve) => setTimeout(() => resolve(''), 450)),
                    ]);
                }
            }
        }
        const cardsList = Object.values(state.songCards)
            .sort((a, b) => (b.listenedAt || 0) - (a.listenedAt || 0))
            .slice(0, 30);
        return {
            ok: true,
            config: cfg(),
            loggedIn: Boolean(state.cookie && state.account),
            account: state.account,
            pendingQr,
            room: state.room
                ? {
                    ...state.room,
                    positionSec: pos,
                    coverDataUrl,
                    cachedCard: state.room.songId ? state.songCards[state.room.songId] || null : null,
                }
                : null,
            lyrics: lyricsWindow,
            clientRunning: state.clientRunning,
            clientStartedAt: state.clientStartedAt,
            localTrack: state.localTrack,
            songCardsCount: Object.keys(state.songCards).length,
            recentCards: cardsList,
            logs: state.logs.slice(-50).reverse(),
        };
    }
    function clearLogs() {
        state.logs = [];
        saveState();
        return { ok: true };
    }
    return { createQrLogin, checkQrLogin, logoutAccount, getStatusSnapshot, clearLogs };
}
export function createNcmTogetherManager(options = {}) {
    const runtime = createRuntime(options);
    const library = createNcmLibrary(runtime);
    const room = createListeningRoom(runtime, library);
    const { createOrJoinRoom, leaveRoom, getCurrentPositionSec, startRoomHeartbeat } = room;
    const { fetchSongDetail, fetchSongLyrics, searchSongs, resolveLinkFromText, saveSongCard } = library;
    const { createQrLogin, checkQrLogin, logoutAccount, getStatusSnapshot, clearLogs } = createAccountActions(runtime, room, library);
    const { cfg, state, loadState, refreshAccount, weapiPost, pushLog } = runtime;
    const controlQueue = createQueue(runtime, library);
    const prepareTrackForListening = createTrackReader(runtime, library);
    const { startProcessHook, stopProcessHook } = createProcessMonitor(runtime, createProcessQuery(runtime), leaveRoom); /** 启动后自动恢复未结束的一起听房间（或同步云端正在进行中的房间） */
    async function restoreActiveRoomOnBoot() {
        if (!state.cookie || !cfg().enabled)
            return;
        if (state.room?.active && state.room.roomId) {
            pushLog(`重启恢复一起听房间：${state.room.roomId}`);
            startRoomHeartbeat();
            return;
        }
        try {
            const { data } = await weapiPost('/weapi/listen/together/status/get', {});
            const info = data?.data;
            if (info && info.inRoom === true && info.roomInfo?.roomId) {
                const roomId = String(info.roomInfo.roomId);
                state.room = {
                    roomId,
                    inviteUrl: `https://st.music.163.com/listen-together/share/?roomId=${roomId}`,
                    active: true,
                    songId: String(info.status?.songId || info.roomInfo?.songId || ''),
                    name: '',
                    artist: '',
                    album: '',
                    coverUrl: '',
                    durationSec: 0,
                    positionSec: Number(info.status?.progress || 0) / 1000,
                    positionSyncedAt: Date.now(),
                    playing: info.status?.status === 'PLAY' || info.status?.playing === true,
                    userCount: Array.isArray(info.roomInfo?.roomUsers) ? info.roomInfo.roomUsers.length : 2,
                    soloEmptySince: 0,
                    playMode: 'ORDER',
                };
                pushLog(`检测到云端仍有进行中的一起听房间：${roomId}，已自动重连同步`);
                startRoomHeartbeat();
            }
        }
        catch (cause) {
            fallbackChannel.publish('ncm-together:fallback:restoreActiveRoomOnBoot.weapiPost', cause);
        }
    }
    loadState();
    setTimeout(() => {
        void restoreActiveRoomOnBoot();
    }, 2000).unref?.();
    return {
        createQrLogin,
        checkQrLogin,
        refreshAccount,
        logoutAccount,
        createOrJoinRoom,
        leaveRoom,
        controlQueue,
        fetchSongDetail,
        fetchSongLyrics,
        searchSongs,
        resolveLinkFromText,
        prepareTrackForListening,
        saveSongCard,
        getSongCard: (songId) => state.songCards[String(songId || '').trim()] || null,
        getCurrentPositionSec,
        getLyricsWindowAt: async (songId, posSec) => {
            const lyr = await fetchSongLyrics(songId);
            return getLyricsWindow(lyr.lines, posSec, 5);
        },
        startProcessHook,
        stopProcessHook,
        syncProcessHook: () => {
            if (cfg().enabled && cfg().processHookEnabled) {
                startProcessHook();
            }
            else {
                stopProcessHook();
            }
        },
        getStatusSnapshot,
        clearLogs,
        getState: () => state,
    };
}
