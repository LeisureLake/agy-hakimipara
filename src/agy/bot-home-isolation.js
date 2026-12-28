import { fallbackChannel } from '../runtime-error-telemetry.js';
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { validateSafeBotAgyHomePath } from '../v5/agy-home-paths.js';
const BOT_HOME_CREDENTIAL_FILENAMES = Object.freeze([
    'oauth_creds.json',
    'google_accounts.json',
    'google_account_id',
    'accounts.json',
    'credentials.json',
    'auth.json',
    'token.json',
    'account.json',
    'user_status.json',
    'hosts.json',
]);
const BOT_HOME_WIN32_STATE_CREDENTIAL_FILENAMES = Object.freeze([
    'jetski_state.pbtxt',
    'antigravity_state.pbtxt',
]);
const BOT_HOME_AUX_STATE_FILENAMES = Object.freeze([
    'user_id',
    'installation_id',
    'state.json',
    'onboarding.json',
    ...BOT_HOME_WIN32_STATE_CREDENTIAL_FILENAMES,
]);
const BOT_HOME_SANITIZED_SETTINGS_KEYS_TO_STRIP = Object.freeze([
    'mcpServers',
    'disabledMcpServers',
    'hooks',
    'plugins',
    'extensions',
    'contextFileName',
]);
const BOT_HOME_SYNC_META_REL = join('.gemini', '.hakimi-isolation-sync.json');
const SCAN_DIRS = Object.freeze([
    '.gemini',
    join('.gemini', 'antigravity-cli'),
    join('.gemini', 'antigravity-cli', 'auth'),
    join('.gemini', 'antigravity'),
    join('.gemini', 'antigravity', 'auth'),
    join('.gemini', 'antigravity-ide'),
    join('.gemini', 'antigravity-ide', 'auth'),
    join('.config', 'agy'),
    join('.config', 'antigravity'),
    join('.config', 'antigravity-cli'),
]);
const SETTINGS_PATHS = Object.freeze([
    join('.gemini', 'settings.json'),
    join('.gemini', 'antigravity-cli', 'settings.json'),
    join('.gemini', 'antigravity', 'settings.json'),
    join('.config', 'agy', 'settings.json'),
    join('.config', 'agy', 'config.json'),
    join('.config', 'antigravity-cli', 'settings.json'),
]);
const MAX_SYNC_FILE_BYTES = 2 * 1024 * 1024;
// 读取历史同步时间戳，用于控制台展示
function readHistoricalSyncTime(home) {
    try {
        const dir = join(home, '.gemini');
        if (!lstatSync(dir).isDirectory())
            return 0;
        const file = join(dir, '.hakimi-isolation-sync.json');
        const info = lstatSync(file);
        if (!info.isFile() || info.size > 65536)
            return 0;
        const metadata = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
        if (!metadata || typeof metadata !== 'object' || !('syncedAt' in metadata))
            return 0;
        const value = Number(metadata.syncedAt);
        return Number.isSafeInteger(value) && value > 0 ? value : 0;
    }
    catch {
        return 0;
    }
}
export { resolveDefaultBotAgyHome, validateSafeBotAgyHomePath, resolveEffectiveBotAgyHome, } from '../v5/agy-home-paths.js';
export { buildIsolatedAgyLoginCommand, buildWindowsDetachedLoginSpawnSpec, buildAgyCliEnv, } from '../v5/agy-home-runtime.js';
// 仅检查扩展路径本身，不解析用户设置且不跟随目录符号链接
function extensionStatus(home) {
    try {
        if (!lstatSync(home).isDirectory())
            return null;
        const root = join(home, '.gemini');
        const dir = lstatSync(root, { throwIfNoEntry: false });
        if (!dir)
            return false;
        if (!dir.isDirectory())
            return null;
        if (lstatSync(join(root, 'hooks.json'), { throwIfNoEntry: false }))
            return true;
        const config = join(root, 'config');
        const cfg = lstatSync(config, { throwIfNoEntry: false });
        if (cfg && !cfg.isDirectory())
            return null;
        for (const parent of cfg ? [root, config] : [root]) {
            for (const name of ['hooks', 'plugins', 'extensions']) {
                const entry = join(parent, name);
                const stat = lstatSync(entry, { throwIfNoEntry: false });
                if (!stat)
                    continue;
                if (!stat.isDirectory())
                    return null;
                if (readdirSync(entry).length > 0)
                    return true;
            }
        }
        return false;
    }
    catch {
        return null;
    }
}
function atomicCopyBufferRestricted(destPath, buf) {
    const dir = dirname(destPath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${destPath}.${process.pid}.${Math.random().toString(16).slice(2, 10)}.tmp`;
    writeFileSync(tmp, buf, { mode: 0o600 });
    try {
        renameSync(tmp, destPath);
    }
    catch {
        try {
            rmSync(destPath, { force: true });
        }
        catch (cause) {
            fallbackChannel.publish('agy.bot-home-isolation:cleanup:atomicCopyBufferRestricted.rmSync', cause);
        }
        renameSync(tmp, destPath);
    }
}
let statusProvider = null;
export function setAgyLoginStatusProvider(provider) {
    statusProvider = provider;
}
export function inspectBotAgyHomeCredentials(homeDir, options = {}) {
    const platform = options.platform || process.platform;
    const abs = String(homeDir || '').trim() ? resolve(String(homeDir).trim()) : '';
    let exists = false;
    try {
        exists = Boolean(abs && statSync(abs, { throwIfNoEntry: false })?.isDirectory());
    }
    catch {
        exists = false;
    }
    if (!exists) {
        return {
            exists: false,
            interactiveOnly: false,
            requiresInteractiveLogin: true,
            hasCredentials: false,
            credentialFiles: [],
            hasThirdPartyPluginsOrHooks: false,
            lastSyncedAt: 0,
        };
    }
    const credFilenames = platform === 'win32'
        ? [...BOT_HOME_CREDENTIAL_FILENAMES, ...BOT_HOME_WIN32_STATE_CREDENTIAL_FILENAMES]
        : BOT_HOME_CREDENTIAL_FILENAMES;
    const found = [];
    for (const relDir of SCAN_DIRS) {
        const dirPath = join(abs, relDir);
        if (!statSync(dirPath, { throwIfNoEntry: false })?.isDirectory())
            continue;
        for (const fname of credFilenames) {
            const fp = join(dirPath, fname);
            try {
                const st = lstatSync(fp);
                if (st.isFile() && !st.isSymbolicLink() && st.size > 2) {
                    found.push(join(relDir, fname).replaceAll('\\', '/'));
                }
            }
            catch (cause) {
                fallbackChannel.publish('agy.bot-home-isolation:lookup:inspectBotAgyHomeCredentials.lstatSync', cause);
            }
        }
    }
    let hasCredentials = found.length > 0;
    if (statusProvider) {
        try {
            const status = statusProvider(abs);
            if (typeof status === 'boolean')
                hasCredentials = status;
        }
        catch {
            if (found.length === 0)
                hasCredentials = false;
        }
    }
    return {
        exists: true,
        interactiveOnly: false,
        requiresInteractiveLogin: !hasCredentials,
        hasCredentials,
        credentialFiles: found,
        hasThirdPartyPluginsOrHooks: extensionStatus(abs) ?? false,
        lastSyncedAt: readHistoricalSyncTime(abs),
    };
}
/**
 * 从桌面端主目录（~/.gemini 及 ~/.config）按白名单仅同步登录态与认证文件到独立 botAgyHome：
 * - 严格排除 hooks.json、第三方 MCP 插件、extensions、daemon 套接字与 brain/ 历史会话轨迹；
 * - 对 settings.json 自动剥离 mcpServers / disabledMcpServers / hooks / plugins / extensions / contextFileName。
 */
export function syncBotAgyHomeCredentials(opts = {}) {
    const sourceHomeDir = opts.sourceHomeDir ?? os.homedir();
    const targetHomeDir = opts.targetHomeDir ?? '';
    const dataDir = opts.dataDir ?? '';
    const workspaceDir = opts.workspaceDir ?? '';
    const platform = opts.platform ?? process.platform;
    const check = validateSafeBotAgyHomePath(targetHomeDir, {
        dataDir,
        realHomeDir: sourceHomeDir,
        workspaceDir,
    });
    if (!check.ok || !check.value) {
        return {
            ok: false,
            error: check.error || '未指定有效的 botAgyHome 隔离目录',
            targetHomeDir: String(targetHomeDir || ''),
            syncedFiles: [],
            syncedCount: 0,
            hasCredentials: false,
            credentialFiles: [],
            desktopHasCredentials: false,
        };
    }
    const srcHome = resolve(String(sourceHomeDir || os.homedir()));
    const dstHome = check.value;
    mkdirSync(join(dstHome, '.gemini'), { recursive: true, mode: 0o700 });
    const syncedSet = new Set();
    const copyAllowedFile = (srcRel, dstRel = srcRel) => {
        const srcFp = join(srcHome, srcRel);
        try {
            const st = lstatSync(srcFp);
            if (!st.isFile() || st.isSymbolicLink() || st.size <= 0 || st.size > MAX_SYNC_FILE_BYTES) {
                return false;
            }
            const buf = readFileSync(srcFp);
            const dstFp = join(dstHome, dstRel);
            atomicCopyBufferRestricted(dstFp, buf);
            syncedSet.add(dstRel.replaceAll('\\', '/'));
            return true;
        }
        catch {
            return false;
        }
    };
    const copySanitizedSettings = (srcRel, dstRel = srcRel) => {
        const srcFp = join(srcHome, srcRel);
        try {
            const st = lstatSync(srcFp);
            if (!st.isFile() || st.isSymbolicLink() || st.size <= 0 || st.size > MAX_SYNC_FILE_BYTES) {
                return false;
            }
            const parsed = JSON.parse(readFileSync(srcFp, 'utf8').replace(/^\uFEFF/, ''));
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
                return false;
            const clean = { ...parsed };
            for (const k of BOT_HOME_SANITIZED_SETTINGS_KEYS_TO_STRIP) {
                delete clean[k];
            }
            const dstFp = join(dstHome, dstRel);
            atomicCopyBufferRestricted(dstFp, Buffer.from(`${JSON.stringify(clean, null, 2)}\n`, 'utf8'));
            syncedSet.add(dstRel.replaceAll('\\', '/'));
            return true;
        }
        catch {
            return false;
        }
    };
    for (const relDir of SCAN_DIRS) {
        for (const fname of [...BOT_HOME_CREDENTIAL_FILENAMES, ...BOT_HOME_AUX_STATE_FILENAMES]) {
            copyAllowedFile(join(relDir, fname));
        }
    }
    for (const settingsRel of SETTINGS_PATHS) {
        copySanitizedSettings(settingsRel);
    }
    // 若桌面端仅在 .gemini/antigravity/ 或根目录 .gemini/ 下保存了凭据而尚未初始化 antigravity-cli 子目录，自动镜像一份供独立 CLI 识别
    for (const fname of BOT_HOME_CREDENTIAL_FILENAMES) {
        const cliRel = join('.gemini', 'antigravity-cli', fname);
        if (!statSync(join(dstHome, cliRel), { throwIfNoEntry: false })) {
            if (!copyAllowedFile(join('.gemini', 'antigravity', fname), cliRel)) {
                if (!copyAllowedFile(join('.gemini', 'antigravity-ide', fname), cliRel)) {
                    copyAllowedFile(join('.gemini', fname), cliRel);
                }
            }
        }
    }
    const syncedFiles = [...syncedSet];
    if (!syncedFiles.length)
        return {
            ok: false, code: 'nothing_to_sync', error: '没有可同步的项目，请在隔离目录交互式登录。',
            targetHomeDir: dstHome, syncedFiles, syncedCount: 0, hasCredentials: false,
            credentialFiles: [], desktopHasCredentials: false,
        };
    const syncedAt = Date.now();
    try {
        const metaPayload = JSON.stringify({ syncedAt, syncedFiles }, null, 2) + '\n';
        atomicCopyBufferRestricted(join(dstHome, BOT_HOME_SYNC_META_REL), Buffer.from(metaPayload, 'utf8'));
    }
    catch (cause) {
        fallbackChannel.publish('agy.bot-home-isolation:fallback:syncBotAgyHomeCredentials.stringify', cause);
    }
    const desktopInspection = inspectBotAgyHomeCredentials(srcHome, { platform });
    const targetInspection = inspectBotAgyHomeCredentials(dstHome, { platform });
    return {
        ok: true,
        targetHomeDir: dstHome,
        syncedFiles,
        syncedCount: syncedFiles.length,
        syncedAt,
        hasCredentials: targetInspection.hasCredentials,
        credentialFiles: targetInspection.credentialFiles,
        desktopHasCredentials: desktopInspection.hasCredentials,
    };
}
