import os from 'node:os';
import path from 'node:path';
export function resolveDefaultBotAgyHome(dataDir = '') {
    const base = String(dataDir || '').trim()
        ? path.resolve(String(dataDir).trim())
        : path.join(os.homedir(), '.gemini', 'agy-hakimipara');
    return path.join(base, 'bot-agy-home');
}
export function validateSafeBotAgyHomePath(rawPath, { dataDir = '', realHomeDir = os.homedir(), workspaceDir = '' } = {}) {
    const trimmed = String(rawPath ?? '').trim();
    if (!trimmed)
        return { ok: true, value: '' };
    if (trimmed.length > 512 || /[\0\r\n\u0001-\u001f\u007f]/.test(trimmed)) {
        return { ok: false, error: 'botAgyHome 路径格式无效或包含非法控制字符' };
    }
    if (/^(?:\\\\|\/\/)/.test(trimmed)) {
        return { ok: false, error: '安全拦截：botAgyHome 不允许使用网络共享路径 (UNC)' };
    }
    const baseDir = String(dataDir || '').trim() ? path.resolve(String(dataDir).trim()) : process.cwd();
    const resolved = path.resolve(baseDir, trimmed);
    const normCmp = (p) => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
    const targetCmp = normCmp(resolved);
    const rootCmp = normCmp(path.parse(resolved).root || '/');
    if (targetCmp === rootCmp) {
        return { ok: false, error: '安全拦截：botAgyHome 不能指向磁盘或系统根目录' };
    }
    if (realHomeDir && targetCmp === normCmp(realHomeDir)) {
        return {
            ok: false,
            error: 'botAgyHome 不能直接指向当前系统用户主目录（会失去插件与钩子隔离效果，请留空使用默认隔离目录或指定独立子目录）',
        };
    }
    if (dataDir && targetCmp === normCmp(baseDir)) {
        return {
            ok: false,
            error: '安全拦截：botAgyHome 不能直接等于插件数据根目录，请使用子目录（如默认 bot-agy-home）',
        };
    }
    if (workspaceDir) {
        const wsAbs = path.resolve(workspaceDir);
        const relToWs = path.relative(wsAbs, resolved);
        if (!relToWs || (!relToWs.startsWith('..') && !path.isAbsolute(relToWs))) {
            return {
                ok: false,
                error: '安全拦截：botAgyHome 严禁位于 cat-workspace 会话沙箱目录内，防止模型读取登录凭据',
            };
        }
    }
    return { ok: true, value: resolved };
}
export function resolveEffectiveBotAgyHome(agyCfg = {}, { dataDir = '', env = process.env } = {}) {
    const defaultHome = resolveDefaultBotAgyHome(dataDir);
    const rawCustom = typeof agyCfg?.botAgyHomePath === 'string' ? agyCfg.botAgyHomePath.trim() : '';
    const rawConfiguredHome = typeof agyCfg?.botAgyHome === 'string' ? agyCfg.botAgyHome.trim() : '';
    const envHome = typeof env?.BOT_AGY_HOME === 'string' ? env.BOT_AGY_HOME.trim() : '';
    const baseDir = String(dataDir || '').trim() ? path.resolve(String(dataDir).trim()) : process.cwd();
    let enabled;
    if (typeof agyCfg?.botAgyHomeEnabled === 'boolean') {
        enabled = agyCfg.botAgyHomeEnabled;
    }
    else {
        enabled = Boolean(rawConfiguredHome || envHome);
    }
    const customCandidate = rawCustom ||
        (rawConfiguredHome && path.resolve(baseDir, rawConfiguredHome) !== defaultHome
            ? rawConfiguredHome
            : '');
    if (!enabled) {
        return {
            enabled: false,
            effectiveHome: '',
            defaultHome,
            customPath: customCandidate,
            envOverride: envHome || '',
        };
    }
    const chosenRaw = customCandidate || rawConfiguredHome || envHome || defaultHome;
    const effectiveHome = path.resolve(baseDir, chosenRaw);
    return {
        enabled: true,
        effectiveHome,
        defaultHome,
        customPath: effectiveHome === defaultHome ? '' : customCandidate || effectiveHome,
        envOverride: envHome || '',
    };
}
