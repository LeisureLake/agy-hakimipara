/**
 * FluidSynth + FFmpeg 音频渲染与用户显式授权 OneBot HTTP 投递模块 (renderer.mjs)
 *
 * 安全边界：
 * - 不修改或绕过控制台守卫；仅在用户显式开启授权开关后调用本机回环 OneBot HTTP 接口
 * - 投递文件路径严格校验位于 outputDir 目录内，限制后缀与体积（<= 20MB）
 */
import { debuglog } from 'node:util';
const traceFallback = debuglog('hakimi');
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const ALLOWED_AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.flac']);
const ALLOWED_MIDI_EXTS = new Set(['.mid', '.midi']);
function isInsideDir(baseDir, targetPath) {
    const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
    return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}
export async function renderMidiToAudio({ midiPath, soundfontPath, fluidSynthBin, ffmpegBin = '', outputDir, baseName, exportMp3 = true, }) {
    if (!fluidSynthBin || !fs.existsSync(fluidSynthBin)) {
        throw new Error('未找到 FluidSynth 可执行文件，请先在安装引导中下载 FluidSynth 引擎');
    }
    if (!soundfontPath || !fs.existsSync(soundfontPath)) {
        throw new Error('未找到 SoundFont 音色库 (.sf2 / .sf3)，请先下载开源音色库');
    }
    if (!midiPath || !fs.existsSync(midiPath)) {
        throw new Error(`MIDI 文件不存在: ${midiPath}`);
    }
    fs.mkdirSync(outputDir, { recursive: true });
    const rawWavPath = path.join(outputDir, `.raw_${baseName}_${Date.now()}.wav`);
    const finalWavPath = path.join(outputDir, `${baseName}.wav`);
    const finalMp3Path = path.join(outputDir, `${baseName}.mp3`);
    const fsArgs = [
        '-n',
        '-i',
        '-q',
        '-T',
        'wav',
        '-F',
        rawWavPath,
        '-r',
        '44100',
        '-g',
        '0.65',
        '-o',
        'synth.reverb.active=1',
        '-o',
        'synth.reverb.room-size=0.72',
        '-o',
        'synth.reverb.damp=0.45',
        '-o',
        'synth.reverb.width=0.8',
        '-o',
        'synth.reverb.level=0.55',
        '-o',
        'synth.chorus.active=1',
        '-o',
        'synth.chorus.level=0.35',
        soundfontPath,
        midiPath,
    ];
    try {
        await execFileAsync(fluidSynthBin, fsArgs, {
            cwd: path.dirname(fluidSynthBin),
            timeout: 60_000,
            maxBuffer: 4 * 1024 * 1024,
            windowsHide: true,
        });
    }
    catch (err) {
        try {
            fs.rmSync(rawWavPath, { force: true });
        }
        catch {
            traceFallback('market-catalog.src.fluidsynth-composer.renderer:cleanup:renderMidiToAudio.rmSync');
        }
        const detail = String(err?.stderr || err?.message || err).slice(0, 240);
        throw new Error(`FluidSynth 渲染失败: ${detail}`);
    }
    if (!fs.existsSync(rawWavPath) || fs.statSync(rawWavPath).size < 44) {
        try {
            fs.rmSync(rawWavPath, { force: true });
        }
        catch {
            traceFallback('market-catalog.src.fluidsynth-composer.renderer:cleanup:renderMidiToAudio.rmSync');
        }
        throw new Error('FluidSynth 未输出有效 WAV 音频');
    }
    if (exportMp3 && ffmpegBin && fs.existsSync(ffmpegBin)) {
        try {
            await execFileAsync(ffmpegBin, [
                '-y',
                '-i',
                rawWavPath,
                '-af',
                'loudnorm=I=-16:TP=-1.5:LRA=11',
                '-c:a',
                'libmp3lame',
                '-b:a',
                '192k',
                finalMp3Path,
            ], {
                timeout: 45_000,
                maxBuffer: 4 * 1024 * 1024,
                windowsHide: true,
            });
            if (fs.existsSync(finalMp3Path) && fs.statSync(finalMp3Path).size > 256) {
                try {
                    fs.rmSync(rawWavPath, { force: true });
                }
                catch {
                    traceFallback('market-catalog.src.fluidsynth-composer.renderer:cleanup:renderMidiToAudio.rmSync');
                }
                return {
                    audioPath: finalMp3Path,
                    format: 'mp3',
                    sizeBytes: fs.statSync(finalMp3Path).size,
                };
            }
        }
        catch {
            // FFmpeg 转码失败时自动保留 WAV 兜底，不中断出曲
            traceFallback('market-catalog.src.fluidsynth-composer.renderer:cleanup:renderMidiToAudio.rmSync');
        }
    }
    if (fs.existsSync(finalWavPath)) {
        try {
            fs.rmSync(finalWavPath, { force: true });
        }
        catch {
            traceFallback('market-catalog.src.fluidsynth-composer.renderer:cleanup:renderMidiToAudio.rmSync');
        }
    }
    fs.renameSync(rawWavPath, finalWavPath);
    return {
        audioPath: finalWavPath,
        format: 'wav',
        sizeBytes: fs.statSync(finalWavPath).size,
    };
}
export function isAllowedOneBotUrl(rawUrl, allowNonLoopback = false) {
    const s = String(rawUrl || '').trim();
    if (!s)
        return false;
    try {
        const u = new URL(s);
        if (u.protocol !== 'http:' && u.protocol !== 'https:')
            return false;
        if (allowNonLoopback)
            return true;
        const host = u.hostname.toLowerCase();
        return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
    }
    catch {
        return false;
    }
}
export function parseSessionTarget(sessionKey) {
    const raw = String(sessionKey || '').trim();
    const groupMatch = /^(?:qq:)?group:(\d{4,20})$/i.exec(raw);
    if (groupMatch)
        return { kind: 'group', id: groupMatch[1] };
    const privMatch = /^(?:qq:)?private:(\d{4,20})$/i.exec(raw);
    if (privMatch)
        return { kind: 'private', id: privMatch[1] };
    return null;
}
export async function callOneBotApi({ onebotHttpUrl, accessToken = '', action, body = {}, allowNonLoopback = false, timeoutMs = 20_000, }) {
    if (!isAllowedOneBotUrl(onebotHttpUrl, allowNonLoopback)) {
        throw new Error('OneBot HTTP 地址无效或不是本机回环地址 (127.0.0.1 / localhost)');
    }
    const cleanAction = String(action || '').replace(/^\/+/, '');
    const endpoint = new URL(cleanAction, onebotHttpUrl.endsWith('/') ? onebotHttpUrl : `${onebotHttpUrl}/`).href;
    const headers = { 'content-type': 'application/json' };
    const tok = String(accessToken || '').trim();
    if (tok)
        headers.authorization = `Bearer ${tok}`;
    const resp = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (resp.status >= 300 && resp.status < 400) {
        throw new Error(`OneBot 接口拒绝重定向响应 (HTTP ${resp.status})`);
    }
    const text = await resp.text();
    let parsed = null;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        traceFallback('market-catalog.src.fluidsynth-composer.renderer:lookup:callOneBotApi.parse');
    }
    if (!resp.ok) {
        throw new Error(`OneBot HTTP ${resp.status}: ${String(parsed?.message || text).slice(0, 160)}`);
    }
    if (parsed && typeof parsed.retcode === 'number' && parsed.retcode !== 0) {
        throw new Error(`OneBot ${cleanAction} 失败 (retcode=${parsed.retcode}): ${String(parsed.wording || parsed.msg || parsed.message || '').slice(0, 160)}`);
    }
    return parsed || { status: 'ok', retcode: 0 };
}
export async function testOneBotLogin({ onebotHttpUrl, accessToken = '', allowNonLoopback = false, }) {
    const res = await callOneBotApi({
        onebotHttpUrl,
        accessToken,
        action: 'get_login_info',
        body: {},
        allowNonLoopback,
        timeoutMs: 8_000,
    });
    return {
        userId: res?.data?.user_id ?? '',
        nickname: res?.data?.nickname ?? '',
    };
}
export async function sendOneBotText({ onebotHttpUrl, accessToken = '', sessionKey, text, allowNonLoopback = false, }) {
    const target = parseSessionTarget(sessionKey);
    if (!target)
        throw new Error(`不支持的会话目标: ${sessionKey}`);
    const msg = String(text || '').trim();
    if (!msg)
        return null;
    if (target.kind === 'group') {
        return callOneBotApi({
            onebotHttpUrl,
            accessToken,
            action: 'send_group_msg',
            body: { group_id: Number(target.id), message: msg },
            allowNonLoopback,
        });
    }
    return callOneBotApi({
        onebotHttpUrl,
        accessToken,
        action: 'send_private_msg',
        body: { user_id: Number(target.id), message: msg },
        allowNonLoopback,
    });
}
export async function deliverAudioViaOneBot({ onebotHttpUrl, accessToken = '', sessionKey, filePath, outputDir, displayName = '', delivery = 'file', fallbackToVoice = true, allowNonLoopback = false, }) {
    const target = parseSessionTarget(sessionKey);
    if (!target)
        throw new Error(`无法解析 QQ 发送目标: ${sessionKey}`);
    const resolvedFile = path.resolve(filePath);
    if (!isInsideDir(outputDir, resolvedFile)) {
        throw new Error('拒绝发送产物目录之外的文件');
    }
    if (!fs.existsSync(resolvedFile)) {
        throw new Error(`待发送音频文件不存在: ${resolvedFile}`);
    }
    const ext = path.extname(resolvedFile).toLowerCase();
    const isAudio = ALLOWED_AUDIO_EXTS.has(ext);
    const isMidi = ALLOWED_MIDI_EXTS.has(ext);
    if (!isAudio && !isMidi) {
        throw new Error(`不支持发送的文件类型: ${ext}`);
    }
    const stat = fs.statSync(resolvedFile);
    if (stat.size <= 0 || stat.size > MAX_UPLOAD_BYTES) {
        throw new Error(`文件体积超出限制 (${stat.size} bytes)`);
    }
    const fileName = String(displayName || path.basename(resolvedFile)).replace(/[\\/:*?"<>|]/g, '_');
    const sendAsVoice = async () => {
        if (!isAudio)
            throw new Error('MIDI 工程文件不支持作为语音条发送');
        const b64 = fs.readFileSync(resolvedFile).toString('base64');
        const seg = [{ type: 'record', data: { file: `base64://${b64}` } }];
        if (target.kind === 'group') {
            await callOneBotApi({
                onebotHttpUrl,
                accessToken,
                action: 'send_group_msg',
                body: { group_id: Number(target.id), message: seg },
                allowNonLoopback,
                timeoutMs: 30_000,
            });
        }
        else {
            await callOneBotApi({
                onebotHttpUrl,
                accessToken,
                action: 'send_private_msg',
                body: { user_id: Number(target.id), message: seg },
                allowNonLoopback,
                timeoutMs: 30_000,
            });
        }
        return { method: 'voice', fileName, sizeBytes: stat.size };
    };
    if (delivery === 'voice' && isAudio) {
        return sendAsVoice();
    }
    try {
        if (target.kind === 'group') {
            await callOneBotApi({
                onebotHttpUrl,
                accessToken,
                action: 'upload_group_file',
                body: { group_id: Number(target.id), file: resolvedFile, name: fileName },
                allowNonLoopback,
                timeoutMs: 30_000,
            });
        }
        else {
            await callOneBotApi({
                onebotHttpUrl,
                accessToken,
                action: 'upload_private_file',
                body: { user_id: Number(target.id), file: resolvedFile, name: fileName },
                allowNonLoopback,
                timeoutMs: 30_000,
            });
        }
        return { method: 'file', fileName, sizeBytes: stat.size };
    }
    catch (fileErr) {
        if (fallbackToVoice && isAudio) {
            const voiceRes = await sendAsVoice();
            return { ...voiceRes, fallbackFrom: String(fileErr?.message || fileErr) };
        }
        throw fileErr;
    }
}
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { compileScoreToMidiFile, sanitizeTrackSlug } from './midi-engine.mjs';
export const AUDIO_EXTS = ['.mp3', '.wav', '.ogg', '.flac'];
const MIDI_EXTS = ['.mid', '.midi'];
const deliveryTimestamps = [];
function canDeliverUnderRateLimit(maxPerHour) {
    const limit = Math.max(1, Math.min(30, Number(maxPerHour) || 6));
    const cutoff = Date.now() - 3600_000;
    while (deliveryTimestamps.length > 0 && deliveryTimestamps[0] < cutoff) {
        deliveryTimestamps.shift();
    }
    return deliveryTimestamps.length < limit;
}
function recordDeliveryTimestamp() {
    deliveryTimestamps.push(Date.now());
}
function expandHomeDir(raw) {
    const value = String(raw || '').trim();
    if (!value)
        return '';
    if (value === '~')
        return os.homedir();
    if (value.startsWith('~/') || value.startsWith('~\\')) {
        return path.join(os.homedir(), value.slice(2));
    }
    return path.resolve(value);
}
function resolveRuntimeDir(config) {
    const custom = expandHomeDir(config?.runtimeDir);
    if (custom)
        return custom;
    const legacyDir = path.join(os.homedir(), '.gemini', 'antigravity', 'scratch', 'fluidsynth-mcp');
    if (fs.existsSync(legacyDir))
        return legacyDir;
    return path.join(os.homedir(), '.gemini', 'agy-hakimipara', 'fluidsynth-runtime');
}
function resolveOutputDir(config) {
    const custom = expandHomeDir(config?.outputDir);
    if (custom)
        return custom;
    return path.join(resolveRuntimeDir(config), 'output');
}
function resolveBundledMcpDir(extensionDir = '') {
    if (extensionDir) {
        const candidate = path.join(extensionDir, 'mcp');
        if (fs.existsSync(path.join(candidate, 'server.py')))
            return candidate;
    }
    const moduleDir = path.dirname(fileURLToPath(import.meta.url));
    const cleanDir = moduleDir.replace(/[\\/]\.hakimi-cache[\\/][^\\/]+$/, '');
    const candidate = path.join(cleanDir, 'mcp');
    if (fs.existsSync(path.join(candidate, 'server.py')))
        return candidate;
    return path.join(moduleDir, 'mcp');
}
function findExecutableOnPath(names, extraDirs = []) {
    const dirs = [];
    for (const d of extraDirs) {
        if (d)
            dirs.push(d);
    }
    const envPath = String(process.env.PATH || '');
    for (const part of envPath.split(path.delimiter)) {
        const trimmed = part.trim();
        if (trimmed)
            dirs.push(trimmed);
    }
    for (const dir of dirs) {
        for (const name of names) {
            const full = path.join(dir, name);
            try {
                if (fs.existsSync(full) && fs.statSync(full).isFile())
                    return full;
            }
            catch {
                traceFallback('market-catalog.src.fluidsynth-composer.index:lookup:findExecutableOnPath.statSync');
            }
        }
    }
    return '';
}
function findFileRecursive(rootDir, targetNames, maxDepth = 4) {
    if (!rootDir || !fs.existsSync(rootDir) || maxDepth < 0)
        return '';
    const want = new Set(targetNames.map((n) => n.toLowerCase()));
    let entries = [];
    try {
        entries = fs.readdirSync(rootDir, { withFileTypes: true });
    }
    catch {
        return '';
    }
    for (const ent of entries) {
        if (ent.isFile() && want.has(ent.name.toLowerCase())) {
            return path.join(rootDir, ent.name);
        }
    }
    if (maxDepth > 0) {
        for (const ent of entries) {
            if (!ent.isDirectory())
                continue;
            const hit = findFileRecursive(path.join(rootDir, ent.name), targetNames, maxDepth - 1);
            if (hit)
                return hit;
        }
    }
    return '';
}
function findSoundfonts(sfDir) {
    if (!sfDir || !fs.existsSync(sfDir))
        return [];
    const out = [];
    for (const name of fs.readdirSync(sfDir)) {
        const ext = path.extname(name).toLowerCase();
        if (ext !== '.sf2' && ext !== '.sf3')
            continue;
        const full = path.join(sfDir, name);
        try {
            const st = fs.statSync(full);
            if (st.isFile() && st.size > 0) {
                out.push({ name, ext, sizeBytes: st.size, path: full });
            }
        }
        catch {
            traceFallback('market-catalog.src.fluidsynth-composer.index:lookup:findSoundfonts.statSync');
        }
    }
    return out;
}
function resolveUvBinary(config) {
    const explicit = expandHomeDir(config?.uvExecutablePath);
    if (explicit && fs.existsSync(explicit))
        return explicit;
    return findExecutableOnPath(process.platform === 'win32' ? ['uv.exe', 'uv'] : ['uv'], [
        path.join(os.homedir(), '.local', 'bin'),
        path.join(os.homedir(), '.cargo', 'bin'),
    ]);
}
function buildDesktopMcpSnippet(env) {
    return {
        mcpServers: {
            fluidsynth: {
                command: env.uvBin || 'uv',
                args: ['--directory', path.join(env.runtimeDir, 'mcp'), 'run', 'server.py'],
                env: {
                    FLUIDSYNTH_BIN_DIR: env.binDir,
                    FLUIDSYNTH_SOUNDFONTS_DIR: env.sfDir,
                    FLUIDSYNTH_OUTPUT_DIR: env.outputDir,
                },
            },
        },
    };
}
function inspectHostMcpConfig(config) {
    const allowWrite = Boolean(config?.allowWriteHostMcpConfig);
    const rawPath = String(config?.hostMcpConfigPath || '').trim();
    const cfgPath = rawPath ? expandHomeDir(rawPath) : '';
    if (!cfgPath) {
        return { allowWrite, cfgPath: '', configured: false };
    }
    if (!fs.existsSync(cfgPath)) {
        return { allowWrite, cfgPath, configured: false };
    }
    try {
        const raw = fs
            .readFileSync(cfgPath, 'utf8')
            .replace(/^\uFEFF/, '')
            .trim();
        if (!raw)
            return { allowWrite, cfgPath, configured: false };
        const parsed = JSON.parse(raw);
        return { allowWrite, cfgPath, configured: Boolean(parsed?.mcpServers?.fluidsynth) };
    }
    catch {
        return { allowWrite, cfgPath, configured: false };
    }
}
function inspectEnvironment({ config, extensionDir = '' }) {
    const runtimeDir = resolveRuntimeDir(config);
    const binDir = path.join(runtimeDir, 'bin', 'fluidsynth');
    const sfDir = path.join(runtimeDir, 'soundfonts');
    const outDir = resolveOutputDir(config);
    const bundledMcpDir = resolveBundledMcpDir(extensionDir);
    const uvBin = resolveUvBinary(config);
    const localFluidSynth = findFileRecursive(binDir, ['fluidsynth.exe', 'fluidsynth'], 4);
    const fluidSynthBin = localFluidSynth ||
        findExecutableOnPath(process.platform === 'win32' ? ['fluidsynth.exe', 'fluidsynth'] : ['fluidsynth']);
    const soundfonts = findSoundfonts(sfDir);
    const ffmpegBin = findExecutableOnPath(process.platform === 'win32' ? ['ffmpeg.exe', 'ffmpeg'] : ['ffmpeg']);
    const mcpInfo = inspectHostMcpConfig(config);
    const bundledReady = fs.existsSync(path.join(bundledMcpDir, 'server.py'));
    const onebotEnabled = Boolean(config?.enableOneBotDelivery);
    const onebotUrl = String(config?.onebotHttpUrl || '').trim();
    const onebotValid = onebotEnabled && isAllowedOneBotUrl(onebotUrl, false);
    const autoRenderEnabled = Boolean(config?.enableAutoRenderFromReply);
    return {
        runtimeDir,
        binDir,
        sfDir,
        outputDir: outDir,
        bundledMcpDir,
        bundledReady,
        uvBin,
        fluidSynthBin,
        soundfonts,
        ffmpegBin,
        mcpAllowWrite: mcpInfo.allowWrite,
        mcpConfigPath: mcpInfo.cfgPath,
        mcpConfigured: mcpInfo.configured,
        onebotEnabled,
        onebotUrl,
        onebotValid,
        autoRenderEnabled,
        coreRenderReady: Boolean(fluidSynthBin && soundfonts.length > 0),
        qqFlowReady: Boolean(fluidSynthBin && soundfonts.length > 0 && onebotValid),
    };
}
function listRenderedTracks(outputDir, limit = 10) {
    if (!outputDir || !fs.existsSync(outputDir))
        return [];
    const allowed = new Set([...AUDIO_EXTS, ...MIDI_EXTS]);
    const entries = [];
    for (const name of fs.readdirSync(outputDir)) {
        const ext = path.extname(name).toLowerCase();
        if (!allowed.has(ext))
            continue;
        const fullPath = path.join(outputDir, name);
        try {
            const stat = fs.statSync(fullPath);
            if (!stat.isFile())
                continue;
            entries.push({
                name,
                ext,
                filePath: fullPath,
                sizeBytes: stat.size,
                mtimeMs: stat.mtimeMs,
                updatedAt: new Date(stat.mtimeMs).toISOString(),
            });
        }
        catch {
            traceFallback('market-catalog.src.fluidsynth-composer.index:lookup:listRenderedTracks.statSync');
        }
    }
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return entries.slice(0, Math.max(1, Number(limit) || 10));
}
function taggedStageError(diagCode, message, extra = {}) {
    const err = new Error(message);
    err.diagCode = diagCode;
    Object.assign(err, extra);
    return err;
}
async function compileRenderAndDeliver({ score, sessionKey, config, extensionDir = '', log, }) {
    const env = inspectEnvironment({ config, extensionDir });
    if (!env.fluidSynthBin) {
        throw taggedStageError('engine_not_ready', '未找到 FluidSynth 引擎，请先在插件引导中下载 Win64 引擎');
    }
    if (!env.soundfonts.length) {
        throw taggedStageError('engine_not_ready', '未找到 SoundFont 音色库，请先下载 MuseScore_General.sf3');
    }
    fs.mkdirSync(env.outputDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const baseName = `${sanitizeTrackSlug(score.title)}_${stamp}`;
    const midiPath = path.join(env.outputDir, `${baseName}.mid`);
    let rendered;
    try {
        compileScoreToMidiFile(score, midiPath);
        rendered = await renderMidiToAudio({
            midiPath,
            soundfontPath: env.soundfonts[0].path,
            fluidSynthBin: env.fluidSynthBin,
            ffmpegBin: env.ffmpegBin,
            outputDir: env.outputDir,
            baseName,
            exportMp3: true,
        });
    }
    catch (renderErr) {
        throw taggedStageError('render_failed', `渲染失败: ${renderErr?.message || renderErr}`);
    }
    if (sessionKey && config?.enableOneBotDelivery && isAllowedOneBotUrl(config?.onebotHttpUrl, false)) {
        if (!canDeliverUnderRateLimit(config?.maxPerHour)) {
            log?.(`[fluidsynth-composer] 已达每小时发曲上限 (${config?.maxPerHour || 6})，跳过发送: ${baseName}`);
            return { ...rendered, midiPath, delivered: false, reason: 'rate_limit' };
        }
        const deliveryMode = String(config?.defaultDelivery || 'file') === 'voice' ? 'voice' : 'file';
        const { onebotAccessToken: accessToken = '', onebotHttpUrl = '' } = config;
        const destination = { onebotHttpUrl, accessToken, sessionKey, outputDir: env.outputDir };
        let sendRes;
        try {
            sendRes = await deliverAudioViaOneBot({
                ...destination,
                filePath: rendered.audioPath,
                displayName: path.basename(rendered.audioPath),
                delivery: deliveryMode,
                fallbackToVoice: config?.fallbackToVoice !== false,
            });
        }
        catch (deliverErr) {
            throw taggedStageError('delivery_failed', `音频已渲染但投递失败: ${deliverErr?.message || deliverErr}`, {
                rendered: true,
                audioPath: rendered.audioPath,
                midiPath,
            });
        }
        if (config?.sendMidi) {
            await deliverAudioViaOneBot({
                ...destination,
                filePath: midiPath,
                displayName: path.basename(midiPath),
                delivery: 'file',
                fallbackToVoice: false,
            }).catch(() => traceFallback('composer:notify:midiAttachment'));
        }
        recordDeliveryTimestamp();
        return { ...rendered, midiPath, delivered: true, sendRes };
    }
    return { ...rendered, midiPath, delivered: false, reason: 'onebot_disabled' };
}
export { compileRenderAndDeliver, inspectEnvironment, resolveOutputDir, listRenderedTracks, findFileRecursive, buildDesktopMcpSnippet, expandHomeDir, };
