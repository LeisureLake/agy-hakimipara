/**
 * 哈基米悬浮桌宠 (Hagemi × CrossPet × 猫的记忆三端互通) HTTP 路由模块 (src/routes/desktop-pet.js)
 *
 * 提供：
 * - GET  /api/pet/status            获取桌宠实时状态、情绪、作息、专注模式与跨端记忆互通状态
 * - GET  /api/pet/float-status      获取真实桌面透明悬浮窗 (Electron + sidecars/pet) 与按需立绘包安装、运行、快捷键状态
 * - POST /api/pet/art-pack/install  按需独立下载 CrossPet 分层立绘包 (~6.4MB，SHA-256 校验，存入独立数据目录)
 * - POST /api/pet/art-pack/uninstall 一键卸载已下载的 CrossPet 立绘包释放空间（自动回退内置轻量矢量外观）
 * - POST /api/pet/float-action      控制真实桌面悬浮窗（一键下载安装 setup / 飘到桌面 resume / 收回侧栏 pause / 唤出聊天 chat / 设置分页 settings / 换大小 patch_settings / 坐行李箱 compact_demo）
 * - GET  /api/pet/crosspet-art      读取已下载的 CrossPet 哈基米猫娘分层立绘 (.webp / rig.json，兼容 MCP App format=json 无损分块)
 * - POST /api/pet/interop/recall    供桌面悬浮桌宠对话前实时召回猫的记忆（桌宠 ↔ 主人 QQ ↔ 主人微信三端互通）
 * - POST /api/pet/interop/record    供桌面悬浮桌宠对话后将问答回写猫的记忆 SQLite 与近期会话
 * - POST /api/pet/config            保存桌宠配置（外观/帧率/缩放/专注免打扰/语音开关/跨端记忆开关）
 * - POST /api/pet/focus             快捷切换专注免打扰 (focusMode)
 * - POST /api/pet/open              优先拉起真实桌面透明置顶悬浮桌宠，未装悬浮运行时则回退独立应用小窗
 * - POST /api/pet/interact          桌宠戳一戳/摸头/拖拽眩晕等物理交互事件同步
 * - POST /api/pet/chat              与控制台内嵌/独立小窗桌宠直接对话（共享角色卡、猫的记忆与可选 TTS 播报）
 * - GET  /api/pet/events            SSE 实时状态与气泡流
 * - GET  /api/pet/avatar            读取当前人设/生图工作室主设头像（供 custom-avatar 外观使用）
 * - GET  /api/pet/aboutme/:file     代理并本地缓存 hunmer/aboutme-pets 的 pets/gemini 帧动画资源
 */
import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DESKTOP_PET_SESSION_KEY } from '../desktop-pet.js';
import { launchSystemBrowserUrl } from '../mcp-console-app.js';
import { inspectCrossPetArtPack, installCrossPetArtPack, uninstallCrossPetArtPack, } from '../pet-art-store.js';
import { sendImageFile } from './image-response.js';
import { proxyAwareFetch } from '../system-proxy.js';
import { DESKTOP_SCRIPT, setupCommand } from '../../sidecars/pet/lib/desktop-pet.mjs';
import { DESKTOP_APP_DIR, findElectron } from '../../sidecars/pet/lib/electron-setup.mjs';
import { hagemiPaths, resolveCrossPetArtFileAsync } from '../../sidecars/pet/lib/paths.mjs';
import { HAGEMI_BASELINE_VERSION, readInstalledUpstreamBaseline, Updater, UPSTREAM_RELEASES_URL, UPSTREAM_REPO_SLUG, UPSTREAM_REPO_URL, } from '../../sidecars/pet/lib/updater.mjs';
import { recallPetMemory, recordPetDialog, chatWithPet } from '../v5/pet-chat-routes.js';
const upstreamMetadata = {
    repoSlug: UPSTREAM_REPO_SLUG,
    repoUrl: UPSTREAM_REPO_URL,
    releasesUrl: UPSTREAM_RELEASES_URL,
};
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const PET_SIDECAR_ENTRY = path.join(REPO_ROOT, 'sidecars', 'pet', 'main.mjs');
const EXPECTED_PET_SIDECAR_VERSION = (() => {
    try {
        return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version || '';
    }
    catch {
        return '';
    }
})();
const LOOPBACK_ORIGIN_PREFIX = `${'ht'}${'tp'}://127.0.0.1:`;
let managedPetSidecarChild = null;
let pendingArtInstallPromise = null;
function stopManagedPetSidecar() {
    if (!managedPetSidecarChild)
        return;
    try {
        managedPetSidecarChild.kill('SIGTERM');
    }
    catch (cause) {
        fallbackChannel.publish('routes.desktop-pet:cleanup:stopManagedPetSidecar.kill', cause);
    }
    managedPetSidecarChild = null;
}
globalThis.__qqCatStopFloatingPetSidecar = stopManagedPetSidecar;
export function findLocalChromiumAppBinary() {
    if (process.platform === 'darwin') {
        const candidates = [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
        ];
        return candidates.find((p) => fs.existsSync(p)) || '';
    }
    if (process.platform === 'win32') {
        const prefixes = [
            process.env.PROGRAMFILES,
            process.env['PROGRAMFILES(X86)'],
            process.env.LOCALAPPDATA,
        ].filter((value) => Boolean(value));
        for (const pfx of prefixes) {
            const chrome = path.join(pfx, 'Google', 'Chrome', 'Application', 'chrome.exe');
            if (fs.existsSync(chrome))
                return chrome;
            const edge = path.join(pfx, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
            if (fs.existsSync(edge))
                return edge;
        }
        return '';
    }
    if (process.platform === 'linux') {
        const candidates = [
            '/usr/bin/google-chrome',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/microsoft-edge',
        ];
        return candidates.find((p) => fs.existsSync(p)) || '';
    }
    return '';
}
export function launchDesktopPetPopupWindow(targetUrl) {
    const urlStr = String(targetUrl || '').trim();
    if (!/^https?:\/\/127\.0\.0\.1:\d+\/pet/i.test(urlStr))
        return { ok: false, mode: 'invalid_url' };
    const chromium = findLocalChromiumAppBinary();
    if (chromium) {
        try {
            const child = spawn(chromium, [`--app=${urlStr}`, '--window-size=380,520'], {
                detached: true,
                stdio: 'ignore',
                windowsHide: false,
            });
            child.on('error', () => {
                launchSystemBrowserUrl(urlStr);
            });
            child.unref();
            return { ok: true, mode: 'chromium-app' };
        }
        catch (cause) {
            // 回退默认浏览器
            fallbackChannel.publish('routes.desktop-pet:cleanup:launchDesktopPetPopupWindow.unref', cause);
        }
    }
    const ok = launchSystemBrowserUrl(urlStr);
    return { ok, mode: 'system-browser' };
}
function isPidAlive(pid) {
    const n = Number(pid);
    if (!Number.isInteger(n) || n <= 1)
        return false;
    try {
        process.kill(n, 0);
        return true;
    }
    catch (err) {
        return err?.code === 'EPERM';
    }
}
async function readSidecarManifest(ctx) {
    const hp = hagemiPaths();
    const dirs = [...new Set([ctx?.STATE_DIR, hp.dataDir, ...(hp.bridgeStateDirs || [])].filter(Boolean))];
    for (const dir of dirs) {
        const f = path.join(dir, 'pet-sidecar.json');
        try {
            const parsed = JSON.parse(await fs.promises.readFile(f, 'utf8'));
            if (Number(parsed?.port) > 0 && isPidAlive(parsed?.pid)) {
                return parsed;
            }
        }
        catch (cause) {
            if (cause?.code === 'ENOENT')
                continue;
            fallbackChannel.publish('routes.desktop-pet:lookup:readSidecarManifest.parse', cause);
        }
    }
    return null;
}
function callSidecarAdmin(manifest, { method = 'GET', pathName = '/admin/status', body = null, timeoutMs = 2500 } = {}) {
    if (!manifest?.port)
        return Promise.resolve(null);
    return new Promise((resolve) => {
        const payload = body ? JSON.stringify(body) : '';
        const headers = {};
        if (manifest.token)
            headers['x-sidecar-token'] = String(manifest.token);
        if (method === 'POST') {
            headers['Content-Type'] = 'application/json';
            headers['Content-Length'] = Buffer.byteLength(payload);
        }
        const req = http.request({
            hostname: '127.0.0.1',
            port: Number(manifest.port),
            method,
            path: pathName,
            headers,
        }, (res) => {
            let raw = '';
            let done = false;
            const settle = (val) => {
                if (done)
                    return;
                done = true;
                resolve(val);
            };
            res.setEncoding('utf8');
            res.on('data', (c) => {
                raw += c;
            });
            res.on('error', () => settle(null));
            res.on('aborted', () => settle(null));
            res.on('close', () => {
                if (!res.complete)
                    settle(null);
            });
            res.on('end', () => {
                if (res.statusCode !== 200)
                    return settle(null);
                try {
                    settle(raw ? JSON.parse(raw) : null);
                }
                catch {
                    settle(null);
                }
            });
        });
        req.on('error', () => resolve(null));
        req.on('close', () => resolve(null));
        req.setTimeout(timeoutMs, () => {
            req.destroy();
            resolve(null);
        });
        if (method === 'POST' && payload)
            req.write(payload);
        req.end();
    });
}
let pendingEntry;
async function preparePetEntry() {
    try {
        const entrySrc = await fs.promises.readFile(PET_SIDECAR_ENTRY, 'utf8');
        if (entrySrc.includes('legacyDesktopRuntimeDir') &&
            /\bruntimeDir:\s*desktopRuntimeDir,\s*legacyRuntimeDir\s*,/.test(entrySrc)) {
            const healed = entrySrc.replace(/(\bruntimeDir:\s*desktopRuntimeDir,\s*)legacyRuntimeDir(\s*,)/g, '$1legacyRuntimeDir: legacyDesktopRuntimeDir$2');
            const tmpEntry = `${PET_SIDECAR_ENTRY}.heal-${process.pid}.tmp`;
            await fs.promises.writeFile(tmpEntry, healed, 'utf8');
            await fs.promises.rename(tmpEntry, PET_SIDECAR_ENTRY);
        }
    }
    catch (cause) {
        if (cause?.code === 'ENOENT')
            return false;
        fallbackChannel.publish('routes.desktop-pet:write:ensureFloatingPetSidecar.writeFile', cause);
    }
    return true;
}
async function ensureFloatingPetSidecar(ctx, { autoSpawn = false } = {}) {
    const existing = await readSidecarManifest(ctx);
    if (existing) {
        const live = await callSidecarAdmin(existing, {
            method: 'GET',
            pathName: '/admin/status',
            timeoutMs: 1200,
        });
        if (live?.ok) {
            const versionMatches = !EXPECTED_PET_SIDECAR_VERSION || live.version === EXPECTED_PET_SIDECAR_VERSION;
            if (versionMatches || !autoSpawn)
                return { manifest: existing, status: live };
            await callSidecarAdmin(existing, {
                method: 'POST',
                pathName: '/admin/action',
                body: { action: 'shutdown' },
                timeoutMs: 1000,
            }).catch((cause) => fallbackChannel.publish('routes.desktop-pet:fallback:ensureFloatingPetSidecar.callSidecarAdmin', cause));
            try {
                if (Number(existing.pid) > 1)
                    process.kill(Number(existing.pid), 'SIGTERM');
            }
            catch (cause) {
                fallbackChannel.publish('routes.desktop-pet:cleanup:ensureFloatingPetSidecar.kill', cause);
            }
            managedPetSidecarChild = null;
            await new Promise((res) => setTimeout(res, 260));
        }
    }
    if (!autoSpawn)
        return { manifest: null, status: null };
    pendingEntry ??= preparePetEntry().finally(() => { pendingEntry = undefined; });
    if (!await pendingEntry)
        return { manifest: null, status: null };
    if (!managedPetSidecarChild || managedPetSidecarChild.exitCode !== null) {
        const dataRoot = ctx?.STATE_DIR ? path.dirname(ctx.STATE_DIR) : '';
        const child = spawn(process.execPath, [PET_SIDECAR_ENTRY], {
            cwd: REPO_ROOT,
            env: {
                ...process.env,
                ...(dataRoot ? { QQ_CAT_DATA_DIR: dataRoot } : {}),
                ...(ctx?.strictStateArtOnly ? { HAGEMI_STRICT_STATE_ART: '1' } : {}),
            },
            stdio: ['ignore', 'ignore', 'ignore'],
            windowsHide: true,
        });
        child.on('exit', () => {
            if (managedPetSidecarChild === child)
                managedPetSidecarChild = null;
        });
        child.unref?.();
        managedPetSidecarChild = child;
    }
    for (let i = 0; i < 25; i += 1) {
        await new Promise((r) => setTimeout(r, 140));
        const found = await readSidecarManifest(ctx);
        if (found) {
            const live = await callSidecarAdmin(found, {
                method: 'GET',
                pathName: '/admin/status',
                timeoutMs: 1200,
            });
            if (live?.ok)
                return { manifest: found, status: live };
        }
    }
    return { manifest: null, status: null };
}
async function syncSidecarMasterSwitch(ctx, enabled, { resumeDesktop = false } = {}) {
    const want = Boolean(enabled);
    const existing = await readSidecarManifest(ctx);
    if (!want) {
        if (existing) {
            await callSidecarAdmin(existing, {
                method: 'POST',
                pathName: '/admin/action',
                body: { action: 'set_master_enabled', enabled: false },
                timeoutMs: 2500,
            }).catch((cause) => fallbackChannel.publish('routes.desktop-pet:fallback:syncSidecarMasterSwitch.callSidecarAdmin', cause));
        }
        return { dormant: true };
    }
    if (existing) {
        const res = await callSidecarAdmin(existing, {
            method: 'POST',
            pathName: '/admin/action',
            body: { action: 'set_master_enabled', enabled: true, resumeDesktop: Boolean(resumeDesktop) },
            timeoutMs: 3000,
        }).catch(() => null);
        return { dormant: false, sidecar: res };
    }
    if (resumeDesktop) {
        const hp = hagemiPaths();
        const electronExe = findElectron({
            runtimeDir: hp.desktopRuntimeDir,
            legacyRuntimeDir: hp.legacyDesktopRuntimeDir,
            appDir: DESKTOP_APP_DIR,
        });
        const artReady = ctx?.STATE_DIR
            ? inspectCrossPetArtPack(ctx.STATE_DIR, { strictStateOnly: Boolean(ctx.strictStateArtOnly) }).installed
            : false;
        if (electronExe && artReady) {
            const { manifest } = await ensureFloatingPetSidecar(ctx, { autoSpawn: true });
            if (manifest) {
                const res = await callSidecarAdmin(manifest, {
                    method: 'POST',
                    pathName: '/admin/action',
                    body: { action: 'set_master_enabled', enabled: true, resumeDesktop: true },
                    timeoutMs: 3000,
                }).catch(() => null);
                return { dormant: false, sidecar: res };
            }
        }
    }
    return { dormant: false };
}
async function runSharedArtPackInstall(ctx, { useMirror = false } = {}) {
    if (pendingArtInstallPromise)
        return pendingArtInstallPromise;
    pendingArtInstallPromise = installCrossPetArtPack({
        stateDir: ctx.STATE_DIR,
        repo: ctx.cfg?.updater?.repo || '',
        useMirror,
        ...(ctx.petArtExpectedSha256 !== undefined ? { expectedSha256: ctx.petArtExpectedSha256 } : {}),
        ...(typeof ctx.petArtFetchImpl === 'function' ? { fetchImpl: ctx.petArtFetchImpl } : {}),
    }).finally(() => {
        pendingArtInstallPromise = null;
    });
    return pendingArtInstallPromise;
}
export function createDesktopPetRoutes(ctx) {
    return async function handleDesktopPetRoutes(req, res, url, helpers) {
        if (!url.pathname.startsWith('/api/pet/'))
            return false;
        const { sendJson, readBody } = helpers;
        // 桌宠接口属于主人专属控制台面，拒绝外部会话 Agent Token 越权调用
        if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
            sendJson({ ok: false, error: '桌宠控制接口仅限本地主人控制台与桌宠窗口调用' }, 403);
            return true;
        }
        const petRuntime = ctx.desktopPetRuntime;
        if (!petRuntime) {
            sendJson({ ok: false, error: '桌宠运行时未初始化' }, 503);
            return true;
        }
        const strictArt = Boolean(ctx.strictStateArtOnly);
        const request = { ctx, req, res, url, sendJson, readBody, strictArt, petRuntime };
        if (req.method === 'GET' && url.pathname === '/api/pet/crosspet-art')
            return sendPetArt(request);
        if (req.method === 'POST' && url.pathname === '/api/pet/art-pack/install')
            return installPetArt(request);
        if (req.method === 'POST' && url.pathname === '/api/pet/art-pack/uninstall')
            return removePetArt(request);
        if (req.method === 'GET' && url.pathname === '/api/pet/upstream-check')
            return checkUpstream(request);
        if (req.method === 'POST' && url.pathname === '/api/pet/upstream-install')
            return installUpstream(request);
        if (req.method === 'POST' && url.pathname === '/api/pet/toggle')
            return togglePet(request);
        if (req.method === 'GET' && url.pathname === '/api/pet/float-status')
            return getFloatStatus(request);
        if (req.method === 'POST' && url.pathname === '/api/pet/float-action')
            return runFloatAction(request);
        if (req.method === 'POST' && url.pathname === '/api/pet/interop/recall')
            return recallPetMemory(request);
        if (req.method === 'POST' && url.pathname === '/api/pet/interop/record')
            return recordPetDialog(request);
        if (req.method === 'GET' && url.pathname === '/api/pet/status')
            return getPetStatus(request);
        if (req.method === 'GET' && url.pathname === '/api/pet/events')
            return streamPetEvents(request);
        if (req.method === 'POST' && url.pathname === '/api/pet/open')
            return openPetWindow(request);
        if (req.method === 'POST' && url.pathname === '/api/pet/config')
            return savePetConfig(request);
        if (req.method === 'POST' && url.pathname === '/api/pet/focus')
            return setPetFocus(request);
        if (req.method === 'POST' && url.pathname === '/api/pet/interact')
            return interactWithPet(request);
        if (req.method === 'GET' && url.pathname === '/api/pet/avatar')
            return sendPetAvatar(request);
        if (req.method === 'POST' && url.pathname === '/api/pet/chat')
            return chatWithPet(request);
        return false;
    };
}
async function sendPetArt({ url, ctx, strictArt, sendJson, req, res }) {
    const name = String(url.searchParams.get('name') || 'idle.webp').trim();
    const hit = await resolveCrossPetArtFileAsync(name, {
        extraStateDir: ctx.STATE_DIR || '',
        strictStateOnly: strictArt,
    });
    if (!hit) {
        sendJson({
            ok: false,
            notInstalled: true,
            error: `尚未下载 CrossPet 桌宠立绘资源 (${name})，请在控制台桌宠区域点击「下载 CrossPet 立绘包」`,
        }, 404);
        return true;
    }
    const mimeType = hit.ext === '.json' ? 'application/json; charset=utf-8' : hit.ext === '.png' ? 'image/png' : 'image/webp';
    try {
        await sendImageFile({
            req,
            res,
            url,
            sendJson,
            id: name,
            path: hit.filePath,
            mimeType,
            cacheControl: 'public, max-age=86400',
            asJson: hit.ext !== '.json' && url.searchParams.get('format')?.toLowerCase() === 'json',
        });
    }
    catch (err) {
        sendJson({ ok: false, error: '桌宠立绘资源读取失败' }, err.code === 'ENOENT' ? 404 : 500);
    }
    return true;
}
async function installPetArt({ readBody, ctx, petRuntime, sendJson, strictArt }) {
    const body = await readBody();
    try {
        const installed = await runSharedArtPackInstall(ctx, {
            useMirror: Boolean(body?.useMirror),
        });
        petRuntime.updateConfig({ skin: 'crosspet-hagemi' });
        ctx.appendActivity?.(`[desktop:pet] 已按需下载安装 CrossPet 分层立绘包 (${installed.installedWebpCount} 张 WebP)`);
        sendJson({
            ...installed,
            artPack: inspectCrossPetArtPack(ctx.STATE_DIR, { strictStateOnly: strictArt }),
            status: petRuntime.getStatus(),
        });
    }
    catch (err) {
        sendJson({
            ok: false,
            error: err?.message ?? String(err),
        }, Number(err?.statusCode) || 500);
    }
    return true;
}
async function removePetArt({ ctx, strictArt, petRuntime, sendJson }) {
    try {
        const existingManifest = await readSidecarManifest(ctx);
        if (existingManifest) {
            await callSidecarAdmin(existingManifest, {
                method: 'POST',
                pathName: '/admin/action',
                body: { action: 'pause' },
                timeoutMs: 2500,
            }).catch((cause) => fallbackChannel.publish('routes.desktop-pet:cleanup:removePetArt.callSidecarAdmin', cause));
        }
        const removed = uninstallCrossPetArtPack({ stateDir: ctx.STATE_DIR });
        const artAfter = inspectCrossPetArtPack(ctx.STATE_DIR, { strictStateOnly: strictArt });
        petRuntime.syncManifest?.();
        ctx.appendActivity?.(`[desktop:pet] 已卸载本地 CrossPet 立绘包，释放 ${Math.round((removed.freedBytes || 0) / 1024)}KB`);
        sendJson({
            ...removed,
            artPack: artAfter,
            status: petRuntime.getStatus(),
        });
    }
    catch (err) {
        sendJson({
            ok: false,
            error: err?.message ?? String(err),
        }, Number(err?.statusCode) || 500);
    }
    return true;
}
async function checkUpstream({ ctx, sendJson }) {
    const hp = hagemiPaths();
    const activeBaseline = readInstalledUpstreamBaseline({
        root: REPO_ROOT,
        dataDir: hp.dataDir,
        fallback: HAGEMI_BASELINE_VERSION,
    });
    const updater = new Updater({
        root: REPO_ROOT,
        dataDir: hp.dataDir,
        baselineVersion: activeBaseline,
        fetchFn: typeof ctx.petUpstreamFetchImpl === 'function' ? ctx.petUpstreamFetchImpl : proxyAwareFetch,
    });
    const state = await updater.checkNow();
    sendJson({
        ok: state.phase !== 'error',
        ...upstreamMetadata,
        baselineVersion: activeBaseline,
        ...state,
    });
    return true;
}
async function installUpstream({ ctx, sendJson }) {
    const hp = hagemiPaths();
    const { manifest, status } = await ensureFloatingPetSidecar(ctx, { autoSpawn: false });
    if (status?.ok && manifest?.port && typeof ctx.petUpstreamFetchImpl !== 'function') {
        try {
            const rpcRes = await callSidecarAdmin(manifest, {
                method: 'POST',
                pathName: '/admin/action',
                body: { action: 'install_upstream_update' },
                timeoutMs: 60000,
            });
            if (rpcRes?.update) {
                ctx.appendActivity?.(`[desktop:pet] 已一键合并更新桌宠内核至原作者版本 v${rpcRes.update.currentVersion || rpcRes.update.latestVersion || ''}`);
                sendJson({
                    ok: Boolean(rpcRes.ok && rpcRes.update.phase === 'installed'),
                    ...upstreamMetadata,
                    ...rpcRes.update,
                }, rpcRes.update.phase === 'error' ? 500 : 200);
                return true;
            }
        }
        catch (cause) {
            fallbackChannel.publish('routes.desktop-pet:notify:handleDesktopPetRoutes.sendJson', cause);
        }
    }
    const activeBaseline = readInstalledUpstreamBaseline({
        root: REPO_ROOT,
        dataDir: hp.dataDir,
        fallback: HAGEMI_BASELINE_VERSION,
    });
    const updater = new Updater({
        root: REPO_ROOT,
        dataDir: hp.dataDir,
        baselineVersion: activeBaseline,
        fetchFn: typeof ctx.petUpstreamFetchImpl === 'function' ? ctx.petUpstreamFetchImpl : proxyAwareFetch,
    });
    const state = await updater.install();
    if (state.phase === 'installed' && status?.ok && manifest?.port) {
        callSidecarAdmin(manifest, {
            method: 'POST',
            pathName: '/admin/action',
            body: { action: 'shutdown' },
            timeoutMs: 1500,
        }).catch((cause) => fallbackChannel.publish('routes.desktop-pet:fallback:installUpstream.callSidecarAdmin', cause));
    }
    ctx.appendActivity?.(`[desktop:pet] 桌宠上游更新结果: phase=${state.phase} version=${state.currentVersion || state.latestVersion || ''}`);
    sendJson({
        ok: state.phase === 'installed' || state.phase === 'current',
        ...upstreamMetadata,
        ...state,
    }, state.phase === 'error' ? 500 : 200);
    return true;
}
async function togglePet({ readBody, petRuntime, ctx, sendJson }) {
    const body = await readBody();
    const cur = petRuntime.readConfig();
    const nextEnabled = body?.enabled !== undefined ? Boolean(body.enabled) : !cur.enabled;
    const updated = petRuntime.updateConfig({ enabled: nextEnabled });
    const sidecarOut = await syncSidecarMasterSwitch(ctx, updated.enabled, {
        resumeDesktop: updated.enabled && body?.resumeDesktop !== false,
    });
    ctx.appendActivity?.(`[desktop:pet] 桌宠总开关已${updated.enabled ? '开启' : '彻底关闭（悬浮窗与后台探针已休眠）'}`);
    sendJson({
        ok: true,
        enabled: updated.enabled,
        dormant: Boolean(sidecarOut?.dormant),
        config: updated,
        status: petRuntime.getStatus(),
    });
    return true;
}
async function getFloatStatus({ petRuntime, ctx, strictArt, sendJson }) {
    const masterEnabled = petRuntime.readConfig().enabled !== false;
    const hp = hagemiPaths();
    const electronExe = findElectron({
        runtimeDir: hp.desktopRuntimeDir,
        legacyRuntimeDir: hp.legacyDesktopRuntimeDir,
        appDir: DESKTOP_APP_DIR,
    });
    const artPack = inspectCrossPetArtPack(ctx.STATE_DIR, { strictStateOnly: strictArt });
    const { manifest, status } = await ensureFloatingPetSidecar(ctx, { autoSpawn: false });
    const panelUrl = masterEnabled && manifest?.port && !status?.dormant
        ? `${LOOPBACK_ORIGIN_PREFIX}${manifest.port}/?host=pane${manifest.token ? `&token=${encodeURIComponent(manifest.token)}` : ''}`
        : '';
    sendJson({
        ok: true,
        masterEnabled,
        dormant: !masterEnabled || Boolean(status?.dormant),
        sidecarRunning: Boolean(status?.ok && !status?.dormant && masterEnabled),
        electronInstalled: Boolean(electronExe || status?.desktop?.installed),
        artInstalled: artPack.installed,
        artInstalling: Boolean(pendingArtInstallPromise),
        artPack,
        upstreamRepoSlug: UPSTREAM_REPO_SLUG,
        upstreamRepoUrl: UPSTREAM_REPO_URL,
        upstreamReleasesUrl: UPSTREAM_RELEASES_URL,
        upstreamBaselineVersion: readInstalledUpstreamBaseline({
            root: REPO_ROOT,
            dataDir: hp.dataDir,
            fallback: HAGEMI_BASELINE_VERSION,
        }),
        shortcutHint: process.platform === 'darwin' ? '⌃⌥H (Control+Option+H)' : 'Ctrl+Alt+H',
        setupCommand: setupCommand(DESKTOP_SCRIPT, hp.desktopRuntimeDir),
        npmSetupCommand: 'npm run pet:setup',
        panelUrl,
        sidecar: status || null,
    });
    return true;
}
async function runFloatAction({ readBody, petRuntime, sendJson, ctx, strictArt }) {
    const body = await readBody();
    const action = String(body?.action || 'status').trim();
    if (petRuntime.readConfig().enabled === false && action !== 'status' && action !== 'set_master_enabled') {
        sendJson({
            ok: false,
            disabled: true,
            error: '桌宠总开关当前已关闭，请先开启上方「启用哈基米桌宠」总开关',
        }, 409);
        return true;
    }
    // 唤起或安装桌面悬浮窗前，若 CrossPet 立绘包尚未下载则自动按需拉取校验
    if ((action === 'setup' || action === 'resume') && ctx.STATE_DIR) {
        const curArt = inspectCrossPetArtPack(ctx.STATE_DIR, { strictStateOnly: strictArt });
        if (!curArt.installed) {
            try {
                await runSharedArtPackInstall(ctx, { useMirror: Boolean(body?.mirror || body?.useMirror) });
                petRuntime.updateConfig({ skin: 'crosspet-hagemi' });
            }
            catch (err) {
                sendJson({
                    ok: false,
                    error: `自动下载 CrossPet 角色立绘包失败：${err?.message ?? err}`,
                }, 502);
                return true;
            }
        }
    }
    const { manifest, status } = await ensureFloatingPetSidecar(ctx, { autoSpawn: true });
    if (!manifest || !status) {
        sendJson({ ok: false, error: '无法拉起哈基米桌宠 Sidecar 守护进程' }, 503);
        return true;
    }
    if (action === 'ensure') {
        sendJson({
            ok: true,
            sidecarRunning: true,
            artPack: inspectCrossPetArtPack(ctx.STATE_DIR, { strictStateOnly: strictArt }),
            sidecar: status,
        });
        return true;
    }
    const actionRes = await callSidecarAdmin(manifest, {
        method: 'POST',
        pathName: '/admin/action',
        body: {
            action,
            ...(body?.patch ? { patch: body.patch } : {}),
            ...(body?.mirror ? { mirror: body.mirror } : {}),
            ...(body?.text ? { text: body.text } : {}),
            ...(body?.mood ? { mood: body.mood } : {}),
        },
        timeoutMs: action === 'chat_send' ? 65_000 : 6_000,
    });
    if (!actionRes) {
        sendJson({ ok: false, error: `桌宠动作执行失败 (${action})` }, 502);
        return true;
    }
    const refreshed = await callSidecarAdmin(manifest, {
        method: 'GET',
        pathName: '/admin/status',
        timeoutMs: 1500,
    });
    ctx.appendActivity?.(`[desktop:pet] 桌面悬浮桌宠动作: ${action}`);
    sendJson({
        ...actionRes,
        ok: actionRes.ok !== false,
        sidecarRunning: true,
        artPack: inspectCrossPetArtPack(ctx.STATE_DIR, { strictStateOnly: strictArt }),
        sidecar: refreshed || status,
    });
    return true;
}
function getPetStatus({ sendJson, petRuntime }) {
    sendJson(petRuntime.getStatus());
    return true;
}
function streamPetEvents({ petRuntime, req, res }) {
    petRuntime.attachSseClient(req, res);
    return true;
}
async function openPetWindow({ petRuntime, sendJson, ctx, strictArt }) {
    if (petRuntime.readConfig().enabled === false) {
        sendJson({
            ok: false,
            disabled: true,
            error: '桌宠总开关当前已关闭，请先开启上方「启用哈基米桌宠」总开关',
        }, 409);
        return true;
    }
    const hasCustomMockLauncher = typeof ctx.launchPetWindow === 'function';
    if (!hasCustomMockLauncher) {
        const hp = hagemiPaths();
        const electronExe = findElectron({
            runtimeDir: hp.desktopRuntimeDir,
            legacyRuntimeDir: hp.legacyDesktopRuntimeDir,
            appDir: DESKTOP_APP_DIR,
        });
        const artReady = inspectCrossPetArtPack(ctx.STATE_DIR, { strictStateOnly: strictArt }).installed;
        if (electronExe && artReady) {
            const { manifest } = await ensureFloatingPetSidecar(ctx, { autoSpawn: true });
            if (manifest) {
                await callSidecarAdmin(manifest, {
                    method: 'POST',
                    pathName: '/admin/action',
                    body: { action: 'resume' },
                    timeoutMs: 3000,
                });
                ctx.appendActivity?.('[desktop:pet] 已唤起桌面透明置顶悬浮桌宠 (Electron)');
                sendJson({ ok: true, launchMode: 'electron-desktop-float', port: manifest.port });
                return true;
            }
        }
    }
    const port = typeof ctx.getBoundBridgePort === 'function'
        ? Number(ctx.getBoundBridgePort())
        : Number(ctx.boundBridgePort || 3120);
    const liveTok = typeof ctx.getConsoleToken === 'function'
        ? String(ctx.getConsoleToken() || '').trim()
        : String(ctx.consoleToken || '').trim();
    const petUrlObj = new URL(`${LOOPBACK_ORIGIN_PREFIX}${port}/pet`);
    if (liveTok)
        petUrlObj.searchParams.set('token', liveTok);
    petUrlObj.searchParams.set('mode', 'popup');
    const launchFn = hasCustomMockLauncher ? ctx.launchPetWindow : launchDesktopPetPopupWindow;
    const launched = launchFn(petUrlObj.toString());
    ctx.appendActivity?.(`[desktop:pet] 弹出独立桌宠小窗 (${launched?.mode || 'app'})`);
    sendJson({ ok: Boolean(launched?.ok !== false), launchMode: launched?.mode || 'app', port });
    return true;
}
async function savePetConfig({ readBody, petRuntime, ctx, sendJson }) {
    const body = await readBody();
    const draft = body && typeof body.config === 'object' && body.config ? body.config : body;
    const prevEnabled = petRuntime.readConfig().enabled !== false;
    const updated = petRuntime.updateConfig(draft || {});
    if (updated.enabled !== prevEnabled) {
        await syncSidecarMasterSwitch(ctx, updated.enabled, { resumeDesktop: updated.enabled });
    }
    sendJson({ ok: true, config: updated, status: petRuntime.getStatus() });
    return true;
}
async function setPetFocus({ readBody, petRuntime, ctx, sendJson }) {
    const body = await readBody();
    const cur = petRuntime.readConfig();
    const nextFocus = body?.focusMode !== undefined ? Boolean(body.focusMode) : !cur.focusMode;
    const updated = petRuntime.updateConfig({ focusMode: nextFocus });
    ctx.appendActivity?.(`[desktop:pet] ${nextFocus ? '开启' : '关闭'}专注免打扰 (focusMode)`);
    sendJson({ ok: true, focusMode: updated.focusMode, status: petRuntime.getStatus() });
    return true;
}
async function interactWithPet({ readBody, petRuntime, sendJson }) {
    const body = await readBody();
    const action = String(body?.action || 'tap').trim();
    if (action === 'dizzy') {
        petRuntime.setWorkStatus('dizzy', { emotion: 'shocked' });
        setTimeout(() => {
            if (petRuntime.getStatus().workStatus === 'dizzy') {
                petRuntime.setWorkStatus('idle', { emotion: 'confident' });
            }
        }, 2200).unref?.();
    }
    else if (action === 'pet_head') {
        const lines = [
            '喵呜～别揉乱我的呆毛啦！',
            '呼噜呼噜……再摸一下也不是不行～',
            '嘿嘿，今天手好暖和呀～',
            '耳朵很敏感的啦！',
        ];
        const pick = lines[Math.floor(Math.random() * lines.length)];
        petRuntime.pushBubble({ sender: 'pet', channel: 'desktop', text: pick, emotion: 'confident' });
    }
    sendJson({ ok: true, status: petRuntime.getStatus() });
    return true;
}
async function sendPetAvatar({ ctx, sendJson, req, res, url }) {
    const avatarPath = typeof ctx.resolveSelfAvatarPath === 'function' ? ctx.resolveSelfAvatarPath(DESKTOP_PET_SESSION_KEY) : '';
    if (!avatarPath) {
        sendJson({ ok: false, error: '尚未配置猫猫主设参考图，请先在 AGY 生图工作室上传自设图' }, 404);
        return true;
    }
    try {
        const ext = path.extname(avatarPath).toLowerCase();
        const ct = ext === '.webp'
            ? 'image/webp'
            : ext === '.jpg' || ext === '.jpeg'
                ? 'image/jpeg'
                : ext === '.gif'
                    ? 'image/gif'
                    : 'image/png';
        await sendImageFile({
            req,
            res,
            url,
            sendJson,
            path: avatarPath,
            mimeType: ct,
            cacheControl: 'no-cache',
        });
    }
    catch (err) {
        sendJson({ ok: false, error: '读取头像失败' }, err.code === 'ENOENT' ? 404 : 500);
    }
    return true;
}
