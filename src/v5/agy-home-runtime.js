import { fallbackChannel } from '../runtime-error-telemetry.js';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { CODE_ROOT } from '../runtime-paths.js';
import { applySystemProxyToEnv } from '../system-proxy.js';
function childProfile(home, env) {
    const profile = typeof home === 'string' ? home : home?.enabled ? home.effectiveHome : '';
    return (profile || env.BOT_AGY_HOME || '').trim();
}
export function cliHome(options) {
    return resolve(childProfile(options.botAgyHome, process.env) || homedir());
}
// Windows resolves environment names case-insensitively. Keep inherited
// per-user configuration directories inside the same isolated bot profile.
function isolateWindowsProfile(env, root) {
    const paths = {
        APPDATA: join(root, 'AppData', 'Roaming'),
        LOCALAPPDATA: join(root, 'AppData', 'Local'),
        HOME: root, USERPROFILE: root, AGY_HOME: root, BOT_AGY_HOME: root,
        XDG_CACHE_HOME: join(root, '.cache'), XDG_STATE_HOME: join(root, '.local', 'state'),
        XDG_CONFIG_HOME: join(root, '.config'), XDG_DATA_HOME: join(root, '.local', 'share'),
    };
    for (const name of Object.keys(env)) {
        const key = name.toUpperCase();
        if (!Object.hasOwn(paths, key))
            continue;
        delete env[name];
        env[key] = paths[key];
    }
}
// Absent overrides already follow HOME; rewrite only explicit desktop overrides.
function isolateInheritedXdg(env, root) {
    return {
        ...(env.XDG_CACHE_HOME !== undefined && { XDG_CACHE_HOME: join(root, '.cache') }),
        ...(env.XDG_STATE_HOME !== undefined && { XDG_STATE_HOME: join(root, '.local', 'state') }),
    };
}
/** Create a new process environment. Never modify the running bridge's environment. */
export function buildAgyCliEnv(options = {}) {
    const env = { ...(options.baseEnv ?? process.env) };
    if (options.childCli)
        env.QQ_CAT_CHILD_CLI = '1';
    const windows = (options.platform ?? process.platform) === 'win32';
    if (windows) {
        const disable = 'AGY_CLI_DISABLE_AUTO_UPDATE';
        const overrides = options.childCli ? [disable, 'QQ_CAT_CHILD_CLI'] : [disable];
        for (const key of Object.keys(env)) {
            if (overrides.includes(key.toUpperCase()) && key !== key.toUpperCase())
                delete env[key];
        }
        env[disable] = 'true';
    }
    if (options.dataDir)
        env.QQ_CAT_DATA_DIR ||= resolve(options.dataDir);
    env.QQ_CAT_CODE_DIR ||= CODE_ROOT;
    const target = childProfile(options.botAgyHome, env);
    if (target) {
        const root = resolve(target);
        const desktop = (env.HOME || env.USERPROFILE || homedir()).trim();
        if (desktop && resolve(desktop) !== root)
            env.QQ_CAT_REAL_HOME ||= resolve(desktop);
        try {
            mkdirSync(root, { recursive: true, mode: 0o700 });
        }
        catch (cause) {
            // Keep the isolated paths even if creation fails. The CLI must not use the desktop home.
            fallbackChannel.publish('v5.agy-home-runtime:write:buildAgyCliEnv.mkdirSync', cause);
        }
        if (windows)
            isolateWindowsProfile(env, root);
        Object.assign(env, {
            HOME: root,
            USERPROFILE: root,
            AGY_HOME: root,
            BOT_AGY_HOME: root,
            XDG_CONFIG_HOME: join(root, '.config'),
            XDG_DATA_HOME: join(root, '.local', 'share'),
            ...isolateInheritedXdg(env, root),
        });
    }
    if (options.boundKey)
        env.QQ_BRIDGE_SELF_KEY = options.boundKey;
    if (options.boundToken)
        env.QQ_BRIDGE_AGENT_TOKEN = options.boundToken;
    if (options.mcpProfile)
        env.QQ_MCP_PROFILE = options.mcpProfile;
    if (options.mcpAllowedCategories)
        env.QQ_MCP_ALLOWED_CATEGORIES = options.mcpAllowedCategories;
    if (options.injectSystemProxy !== false)
        applySystemProxyToEnv(env, { includeNodeUseEnvProxy: true });
    return env;
}
const posix = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
const windows = (s) => '"' + s.replace(/[`"$]/g, (c) => '`' + c) + '"';
/** Build the interactive login command for an isolated profile. The user completes sign-in. */
export function buildIsolatedAgyLoginCommand({ binaryPath = '', botAgyHome = '', platform = process.platform, } = {}) {
    const win = platform === 'win32';
    const exe = String(binaryPath || '').trim() || (win ? 'agy.exe' : 'agy');
    const home = String(botAgyHome || '').trim();
    if (win) {
        if (!home)
            return windows(exe) + ' login';
        const prefix = ['HOME', 'USERPROFILE', 'AGY_HOME', 'BOT_AGY_HOME']
            .map((key) => '$env:' + key + '=' + windows(home))
            .join('; ');
        return prefix + '; & ' + windows(exe) + ' login';
    }
    const login = posix(exe) + ' login';
    if (!home)
        return login;
    const escaped = posix(home);
    return [
        'HOME=' + escaped,
        'XDG_CONFIG_HOME=' + posix(join(home, '.config')),
        'AGY_HOME=' + escaped,
        'BOT_AGY_HOME=' + escaped,
        login,
    ].join(' ');
}
export function buildWindowsDetachedLoginSpawnSpec(loginCommand = '') {
    const encoded = Buffer.from(String(loginCommand || ''), 'utf16le').toString('base64');
    return {
        command: 'cmd.exe',
        args: ['/d', '/s', '/c', `"start "" powershell.exe -NoExit -NoProfile -EncodedCommand ${encoded}"`],
        options: {
            detached: true,
            stdio: 'ignore',
            windowsHide: false,
            windowsVerbatimArguments: true,
        },
        encodedCommand: encoded,
    };
}
