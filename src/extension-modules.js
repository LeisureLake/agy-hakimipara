function isRecord(value) {
    return !!value && typeof value === 'object';
}
/**
 * 控制台模块分类与权限声明规范 (src/extension-modules.js)
 *
 * 供扩展加载器 (extensions-loader.js)、插件市场 (extension-market.js)、
 * PR 静态检查器 (scripts/market-check.mjs) 与前端商店面板共用。
 *
 * 规则：
 * - 插件按左侧面板的四大模块归类：`daily`（日常工作台）、`behavior`（聊天行为）、`channels`（接入与频道）、`ops`（管理与运维）；
 * - 每个插件对应所属模块中的一个独立功能胶囊；
 * - 若未填写或填写了未知分类，则统一归类到 `ops`（管理与运维）；历史胶囊级模块名通过别名自动映射到对应模块。
 */
import { ID_RE, safeZipPath } from './extension-zip.js';
export const FALLBACK_MODULE_ID = 'ops';
export const CONSOLE_MODULES = Object.freeze([
    {
        id: 'daily',
        label: '日常工作台',
        group: '日常工作台',
        description: '运行总览、实时围观、猫猫形象、长期记忆及日常效率类插件胶囊',
        featuredInStore: true,
    },
    {
        id: 'behavior',
        label: '聊天行为',
        group: '聊天行为',
        description: '发言模式、黑话词库、接梗互动与聊天节奏类插件胶囊',
        featuredInStore: true,
    },
    {
        id: 'channels',
        label: '接入与频道',
        group: '接入与频道',
        description: '机器人接入、群聊白名单、多平台频道与外部订阅桥接类插件胶囊',
        featuredInStore: true,
    },
    {
        id: 'ops',
        label: '管理与运维',
        group: '管理与运维',
        description: '令牌与花费、访问与安全、巡检备份、诊断工具及未归类插件胶囊（默认兜底模块）',
        featuredInStore: true,
    },
]);
export const CONSOLE_MODULE_MAP = Object.freeze(Object.fromEntries(CONSOLE_MODULES.map((m) => [m.id, m])));
export const MODULE_ALIASES = Object.freeze({
    // daily（日常工作台）历史胶囊名与别名
    overview: 'daily',
    live: 'daily',
    persona: 'daily',
    memory: 'daily',
    'daily-watch': 'daily',
    watch: 'daily',
    observer: 'daily',
    'live-watch': 'daily',
    roles: 'daily',
    role: 'daily',
    avatar: 'daily',
    mem: 'daily',
    // behavior（聊天行为）历史胶囊名与别名
    'social-v2': 'behavior',
    'social-v1': 'behavior',
    slang: 'behavior',
    v2: 'behavior',
    chat: 'behavior',
    // channels（接入与频道）历史胶囊名与别名
    onboarding: 'channels',
    sessions: 'channels',
    bilibili: 'channels',
    douyin: 'channels',
    ncm: 'channels',
    whitelist: 'channels',
    groups: 'channels',
    bili: 'channels',
    dy: 'channels',
    music: 'channels',
    netease: 'channels',
    // ops（管理与运维）历史胶囊名与别名
    usage: 'ops',
    access: 'ops',
    operations: 'ops',
    reference: 'ops',
    debug: 'ops',
    maintenance: 'ops',
    misc: 'ops',
    other: 'ops',
    general: 'ops',
    tool: 'ops',
});
export const EXTENSION_CAPABILITIES = Object.freeze({
    network: {
        id: 'network',
        label: '联网请求',
        risk: 'medium',
        description: '使用 fetch / HTTP(S) 访问外部网络接口或下载数据',
    },
    filesystem: {
        id: 'filesystem',
        label: '读写本地文件',
        risk: 'high',
        description: '使用 node:fs 读写本地磁盘目录与文件',
    },
    process: {
        id: 'process',
        label: '启动外部进程',
        risk: 'high',
        description: '使用 child_process 调用本机命令行或子进程',
    },
    'dynamic-code': {
        id: 'dynamic-code',
        label: '动态执行代码',
        risk: 'high',
        description: '使用 eval / Function / vm 等动态代码执行能力',
    },
    'plugin-config': {
        id: 'plugin-config',
        label: '读取或修改宿主配置',
        risk: 'medium',
        description: '读取或变更插件主配置状态',
    },
    onebot: {
        id: 'onebot',
        label: '调用 OneBot 扩展接口',
        risk: 'medium',
        description: '向 OneBot 协议端发送消息、文件或查询群成员信息',
    },
    'external-mcp': {
        id: 'external-mcp',
        label: '接入本机外部 MCP 服务',
        risk: 'high',
        description: '申请在受控白名单中放行指定本机 MCP 服务',
    },
});
/**
 * 判断字符串是否为规范的控制台模块 ID（严格匹配，不含别名或兜底）。
 * @param {string} raw
 * @returns {boolean}
 */
export function isKnownConsoleModule(raw) {
    const key = String(raw || '')
        .trim()
        .toLowerCase();
    return Boolean(key && Object.hasOwn(CONSOLE_MODULE_MAP, key));
}
/**
 * 将扩展声明的模块名归一化为控制台模块 ID；
 * 未填写或不在当前分类中的值一律归入 `operations`（调试与运维）。
 * @param {string} raw
 * @returns {{ module: string, moduleLabel: string, fellBack: boolean, rawModule: string }}
 */
export function normalizeExtensionModule(raw) {
    const rawStr = String(raw || '').trim();
    const key = rawStr.toLowerCase();
    if (key && Object.hasOwn(CONSOLE_MODULE_MAP, key)) {
        const info = CONSOLE_MODULE_MAP[key];
        return { module: info.id, moduleLabel: info.label, fellBack: false, rawModule: rawStr };
    }
    if (key && Object.hasOwn(MODULE_ALIASES, key)) {
        const mapped = MODULE_ALIASES[key];
        const info = CONSOLE_MODULE_MAP[mapped];
        return { module: info.id, moduleLabel: info.label, fellBack: false, rawModule: rawStr };
    }
    const fallback = CONSOLE_MODULE_MAP[FALLBACK_MODULE_ID];
    return { module: fallback.id, moduleLabel: fallback.label, fellBack: true, rawModule: rawStr };
}
/**
 * 获取模块中文名。
 * @param {string} moduleId
 * @returns {string}
 */
export function getModuleLabel(moduleId) {
    return normalizeExtensionModule(moduleId).moduleLabel;
}
/**
 * 归一化并过滤能力声明清单。
 * @param {unknown} rawList
 * @returns {string[]}
 */
export function normalizeCapabilities(rawList) {
    if (!Array.isArray(rawList))
        return [];
    const seen = new Set();
    const out = [];
    for (const item of rawList) {
        const k = String(item || '')
            .trim()
            .toLowerCase();
        if (!k || !Object.hasOwn(EXTENSION_CAPABILITIES, k) || seen.has(k))
            continue;
        seen.add(k);
        out.push(k);
    }
    return out;
}
const MAX_CHAT = 6;
const MAX_SCREENSHOTS = 4;
const MAX_IMAGE_URL = 400;
// 商店仅展示有限条目，不改写安装包内供运行时使用的完整菜单。
function cleanText(value, limit, multiline = false) {
    if (typeof value !== 'string')
        return '';
    const text = multiline
        ? value.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '')
        : value.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
    return text
        .trim()
        .slice(0, limit)
        .replace(/[\ud800-\udbff]$/, '')
        .trimEnd();
}
function normalizeList(input, limit, normalize) {
    const result = [];
    if (!Array.isArray(input))
        return result;
    for (const item of input) {
        const value = normalize(item);
        if (value)
            result.push(value);
        if (result.length === limit)
            break;
    }
    return result;
}
function normalizeCommand(item) {
    if (!isRecord(item))
        return null;
    const cmd = cleanText(item?.cmd, 32);
    if (!cmd)
        return null;
    return {
        cmd,
        usage: cleanText(item.usage, 120),
        desc: cleanText(item.desc, 160),
        scope: item.scope === 'group' || item.scope === 'private' ? item.scope : 'all',
        ownerOnly: item.ownerOnly === true,
    };
}
function normalizeBubble(item, options) {
    if (!isRecord(item))
        return null;
    if (item?.role !== 'user' && item?.role !== 'bot')
        return null;
    const text = cleanText(item.text, 280, true);
    const image = normalizePreviewImage(item.image, options);
    if (!text && !image)
        return null;
    const sender = cleanText(item.sender, 20);
    return { role: item.role, ...(sender && { sender }), ...(text && { text }), ...(image && { image }) };
}
function isHttpsImage(src) {
    if (src.length > MAX_IMAGE_URL ||
        !/^https:\/\/[^/?#]/i.test(src) ||
        /[\\<>"\s\x00-\x1f\x7f-\x9f]/.test(src))
        return false;
    try {
        const url = new URL(src);
        return Boolean(url.hostname && !url.username && !url.password);
    }
    catch {
        return false;
    }
}
function normalizePreviewImage(value, { resolveLocal, allowRemote = true }) {
    if (typeof value !== 'string' ||
        value.length > MAX_IMAGE_URL ||
        /[\\<>"\x00-\x1f\x7f-\x9f\ud800-\udfff]/u.test(value))
        return '';
    const src = value.trim();
    if (isHttpsImage(src))
        return allowRemote ? src : '';
    const rel = src.replace(/^\.\//, '');
    if (!safeZipPath(rel) ||
        rel.includes('..') ||
        /[:%?#`]/.test(rel) ||
        !/\.(png|jpe?g|webp|gif)$/i.test(rel))
        return '';
    return resolveLocal ? resolveLocal(rel) : rel;
}
export function normalizeMarketMetadata(source, options = {}) {
    return {
        icon: normalizePreviewImage(source?.icon, options),
        menuCommands: normalizeList(source?.menuCommands, 12, normalizeCommand),
        previewChat: normalizeList(source?.previewChat, MAX_CHAT, (msg) => normalizeBubble(msg, options)),
        screenshots: normalizeList(source?.screenshots, MAX_SCREENSHOTS, (src) => normalizePreviewImage(src, options)),
    };
}
// 仅解析审计过的包内文件。本地目录保留相对路径，远端索引生成 Raw 地址。
export function registryMarketMetadata(manifest, { files, assetsBase, warnings = [] }) {
    const missing = new Set();
    const metadata = normalizeMarketMetadata(manifest, {
        resolveLocal(rel) {
            if (!files.has(rel)) {
                if (missing.size < 1 + MAX_CHAT + MAX_SCREENSHOTS)
                    missing.add(rel);
                return '';
            }
            if (!assetsBase)
                return rel;
            if (typeof manifest.id !== 'string' || !ID_RE.test(manifest.id))
                return '';
            const encoded = rel.split('/').map(encodeURIComponent).join('/');
            const raw = `${assetsBase.replace(/\/$/, '')}/extensions/${manifest.id}/${encoded}`;
            return isHttpsImage(raw) ? raw : '';
        },
    });
    for (const rel of missing)
        warnings.push(`预览图片文件不存在，已忽略：\`${rel}\``);
    return Object.fromEntries(Object.entries(metadata).filter(([, value]) => value.length));
}
