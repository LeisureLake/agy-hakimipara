import { buildBuiltinMenuCatalogEntries } from '../extensions/menu-metadata.js';
const GROUP_ORDER = Object.freeze(['系统管理', '娱乐互动', '实用工具', '群管运维', '内置功能', '扩展插件']);
export const CONSOLE_ADMIN_COMMANDS = Object.freeze([
    {
        cmd: '/reset',
        aliases: ['/new'],
        usage: '/reset（或 /new）',
        desc: '重置当前会话上下文并开新对话',
        scope: 'all',
        ownerOnly: true,
    },
    {
        cmd: '/status',
        aliases: [],
        usage: '/status',
        desc: '查看当前桥接在线状态、模型与会话信息',
        scope: 'all',
        ownerOnly: true,
    },
    {
        cmd: '/model',
        aliases: [],
        usage: '/model [模型名]',
        desc: '查看或切换当前会话使用的 AI 模型',
        scope: 'all',
        ownerOnly: true,
    },
    {
        cmd: '/role',
        aliases: [],
        usage: '/role [角色名]',
        desc: '查看或切换当前角色卡',
        scope: 'all',
        ownerOnly: true,
    },
    {
        cmd: '/silent',
        aliases: ['/active'],
        usage: '/silent | /active',
        desc: '切换全局静默模式（仅管理员可对话）或恢复正常接话',
        scope: 'all',
        ownerOnly: true,
    },
    {
        cmd: '/pause',
        aliases: ['/resume'],
        usage: '/pause | /resume',
        desc: '暂停或恢复 AI 自动唤醒回复',
        scope: 'all',
        ownerOnly: true,
    },
    {
        cmd: '/成长',
        aliases: [],
        usage: '/成长 [状态|暂停|恢复|撤销|清空]',
        desc: '查看或管理角色长期相处成长记录',
        scope: 'all',
        ownerOnly: true,
    },
]);
export const TABLETOP_SLASH_MAP = Object.freeze({
    '/桌游': '.桌游',
    '/海龟汤': '.海龟汤',
    '/谁是卧底': '.谁是卧底',
    '/数字炸弹': '.数字炸弹',
    '/加入': '.加入',
    '/开始': '.开始',
    '/结束': '.结束',
});
export function normToken(raw) {
    return String(raw || '')
        .trim()
        .toLowerCase();
}
export function stripLeadingPrefix(raw) {
    return String(raw || '')
        .trim()
        .replace(/^[/.。]+/, '')
        .trim();
}
function stripTrailingArgPlaceholders(raw) {
    let s = String(raw || '').trim();
    let prev = '';
    while (s && s !== prev) {
        prev = s;
        s = s.replace(/\s*(?:\[[^\]]*\]|<[^>]*>|\([^)]*\)|（[^）]*）)\s*$/, '').trim();
    }
    return s;
}
function splitOutsideBrackets(raw) {
    const s = String(raw || '').trim();
    if (!s)
        return [];
    const parts = [];
    let buf = '';
    let depth = 0;
    for (let i = 0; i < s.length; i += 1) {
        const ch = s[i];
        if (ch === '[' || ch === '<' || ch === '(' || ch === '（') {
            depth += 1;
            buf += ch;
            continue;
        }
        if (ch === ']' || ch === '>' || ch === ')' || ch === '）') {
            if (depth > 0)
                depth -= 1;
            buf += ch;
            continue;
        }
        if (depth === 0) {
            if (ch === '|' || ch === '｜') {
                parts.push(buf);
                buf = '';
                continue;
            }
            if (ch === '/' && i > 0 && /\s/.test(s[i - 1]) && i + 1 < s.length && /\s/.test(s[i + 1])) {
                parts.push(buf);
                buf = '';
                continue;
            }
        }
        buf += ch;
    }
    parts.push(buf);
    return parts;
}
/**
 * 将扩展 menuCommands[].cmd 拆分为独立的命令触发词列表：
 * - 先在括号占位块外部按 ` / `、`｜`、`|` 拆分组合触发词（保留 `[板块/功能/关键词]` 内部斜杠）；
 * - 再对每个子触发词分别剥离尾部参数占位（如 `查询 [目标] / 状态 [目标]` -> `['查询', '状态']`）。
 */
export function splitDeclaredMenuTriggers(rawCmd) {
    const parts = splitOutsideBrackets(rawCmd);
    const seen = new Set();
    const out = [];
    for (const part of parts) {
        const t = stripTrailingArgPlaceholders(part);
        if (!t)
            continue;
        const key = t.toLowerCase();
        if (seen.has(key))
            continue;
        seen.add(key);
        out.push(t);
    }
    return out;
}
function scopeMatches(scope, kind) {
    const s = String(scope || 'all').toLowerCase();
    if (s === 'all' || !kind)
        return true;
    return s === kind;
}
export function formatScopeTag(scope) {
    const s = String(scope || 'all').toLowerCase();
    if (s === 'group')
        return '仅群聊';
    if (s === 'private')
        return '仅私聊';
    return '群聊/私聊';
}
export function formatOwnerTag(ownerOnly) {
    return ownerOnly ? '仅管理员' : '所有人';
}
function parseGroupTarget(raw) {
    const s = String(raw ?? '')
        .trim()
        .toLowerCase();
    if (!s)
        return { platform: '', gid: '' };
    let platform = '';
    let rest = s;
    if (rest.startsWith('wechat:')) {
        platform = 'wechat';
        rest = rest.slice('wechat:'.length);
    }
    else if (rest.startsWith('qq:')) {
        platform = 'qq';
        rest = rest.slice('qq:'.length);
    }
    if (rest.startsWith('group:')) {
        rest = rest.slice('group:'.length);
    }
    return { platform, gid: rest.trim() };
}
function matchesBuiltinAllowGroups(allowGroups, sessionKey, kind) {
    if (!Array.isArray(allowGroups) || allowGroups.length === 0)
        return true;
    if (kind !== 'group' || !sessionKey)
        return true;
    const sk = String(sessionKey).trim();
    if (!/(?:^|:)group:/i.test(sk))
        return true;
    const cur = parseGroupTarget(sk);
    if (!cur.gid)
        return true;
    const curPlatform = cur.platform || 'qq';
    return allowGroups.some((g) => {
        const t = parseGroupTarget(g);
        if (!t.gid || t.gid !== cur.gid)
            return false;
        if (t.platform && t.platform !== curPlatform)
            return false;
        return true;
    });
}
function isBuiltinAllowedInSession(entryId, cfg, sessionKey, kind) {
    if (kind !== 'group' || !sessionKey || !cfg?.socialV2)
        return true;
    const v2 = cfg.socialV2;
    if (entryId === 'builtin-tabletop')
        return matchesBuiltinAllowGroups(v2.tabletop?.allowGroups, sessionKey, kind);
    if (entryId === 'builtin-trpg')
        return matchesBuiltinAllowGroups(v2.trpg?.allowGroups, sessionKey, kind);
    if (entryId === 'builtin-fact-check')
        return matchesBuiltinAllowGroups(v2.factCheck?.allowGroups, sessionKey, kind);
    if (entryId === 'builtin-idiom-analyzer')
        return matchesBuiltinAllowGroups(v2.idiomAnalyzer?.allowGroups, sessionKey, kind);
    return true;
}
function toSingleRecommendedSlash(rawTrigger, entryId = '') {
    const raw = String(rawTrigger || '').trim();
    if (!raw)
        return '';
    if (raw.startsWith('/'))
        return raw;
    if (raw.startsWith('.')) {
        const bare = raw.slice(1);
        if (entryId === 'builtin-trpg') {
            return raw === '.help' ? '/跑团 帮助' : `/跑团 ${bare}`;
        }
        if (entryId === 'builtin-tabletop' && TABLETOP_SLASH_MAP[`/${bare}`]) {
            return `/${bare}`;
        }
        if (entryId === 'builtin-video-extractor' && bare === '提取视频') {
            return '/提取视频';
        }
        // 非宿主内置模块声明的 `.xxx` 保持原前缀，避免误标成 `/跑团 xxx`
        return raw;
    }
    if (entryId === 'builtin-fact-check')
        return '/求真';
    return `/${raw}`;
}
function toRecommendedSlash(cmd, entryId = '') {
    const triggers = splitDeclaredMenuTriggers(cmd);
    if (triggers.length === 0)
        return String(cmd || '').trim();
    if (triggers.length === 1)
        return toSingleRecommendedSlash(triggers[0], entryId);
    return triggers.map((t) => toSingleRecommendedSlash(t, entryId)).join(' / ');
}
export function sortGroupNames(names) {
    return [...names].sort((a, b) => {
        const ia = GROUP_ORDER.indexOf(a);
        const ib = GROUP_ORDER.indexOf(b);
        if (ia !== -1 && ib !== -1)
            return ia - ib;
        if (ia !== -1)
            return -1;
        if (ib !== -1)
            return 1;
        return a.localeCompare(b, 'zh-Hans-CN');
    });
}
const QQ_ONLY_BUILTIN_IDS = new Set([
    'builtin-fact-check',
    'builtin-idiom-analyzer',
    'builtin-video-extractor',
]);
const WHALE_CONSOLE_ADMIN_CMDS = new Set(['/reset', '/status', '/role', '/silent']);
function detectCatalogPlatform(platform, sessionKey) {
    const p = String(platform || '')
        .trim()
        .toLowerCase();
    if (p === 'wechat' || p === 'qq')
        return p;
    if (String(sessionKey || '')
        .trim()
        .toLowerCase()
        .startsWith('wechat:'))
        return 'wechat';
    return 'qq';
}
export function formatDisambigTrigger(rawTrigger) {
    const s = String(rawTrigger || '').trim();
    if (!s)
        return '';
    if (s.startsWith('.'))
        return s;
    return stripLeadingPrefix(s);
}
/**
 * 构建当前会话可见的统一命令目录（按分类分组，支持平台能力过滤与内置模块 allowGroups 过滤）。
 */
export function buildGlobalCommandCatalog({ cfg = null, extensionManager = null, kind = 'group', sessionKey = '', platform = '', isOwner = false, includeAllScopes = false, } = {}) {
    const resolvedPlatform = detectCatalogPlatform(platform, sessionKey);
    const modules = [];
    appendAdminCommands(modules, resolvedPlatform, { kind, isOwner, includeAllScopes });
    // 2. 扩展插件 + 宿主内置模块（复用 menu-metadata.js 单一数据源）
    let catalogList;
    if (typeof extensionManager?.getMenuCatalog === 'function') {
        const rawCatalog = extensionManager.getMenuCatalog();
        catalogList = Array.isArray(rawCatalog) ? [...rawCatalog] : [];
        const existingIds = new Set(catalogList.map((e) => e?.id).filter(Boolean));
        for (const b of buildBuiltinMenuCatalogEntries(cfg)) {
            if (!existingIds.has(b.id))
                catalogList.push(b);
        }
    }
    else {
        catalogList = buildBuiltinMenuCatalogEntries(cfg);
    }
    for (const entry of catalogList) {
        if (!entry || !entry.id)
            continue;
        if (entry.builtin && resolvedPlatform === 'wechat' && QQ_ONLY_BUILTIN_IDS.has(entry.id))
            continue;
        if (entry.builtin && !includeAllScopes && !isBuiltinAllowedInSession(entry.id, cfg, sessionKey, kind))
            continue;
        const rawMenuCmds = Array.isArray(entry.menuCommands) && entry.menuCommands.length > 0
            ? entry.menuCommands
            : Array.isArray(entry.commands)
                ? entry.commands.map((c) => ({ cmd: c, desc: entry.description || '', scope: 'all' }))
                : [];
        const visibleCmds = [];
        const appendMenuEntries = () => {
            for (const c of rawMenuCmds) {
                const cmdStr = String(c?.cmd || '').trim();
                if (!cmdStr)
                    continue;
                if (c.ownerOnly === true && !isOwner)
                    continue;
                if (!includeAllScopes && !scopeMatches(c.scope, kind))
                    continue;
                const triggers = splitDeclaredMenuTriggers(cmdStr);
                const effectiveTriggers = triggers.length > 0 ? triggers : [cmdStr];
                const rec = toRecommendedSlash(cmdStr, entry.id);
                const aliases = [];
                const compatBase = effectiveTriggers.join(' / ');
                if (rec && rec !== compatBase)
                    aliases.push(compatBase);
                const triggerKeys = [
                    ...new Set([
                        ...effectiveTriggers.map((t) => stripLeadingPrefix(t).toLowerCase()),
                        ...effectiveTriggers.map((t) => stripLeadingPrefix(toSingleRecommendedSlash(t, entry.id)).toLowerCase()),
                        stripLeadingPrefix(cmdStr).toLowerCase(),
                    ].filter(Boolean)),
                ];
                visibleCmds.push({
                    cmd: cmdStr,
                    triggers: effectiveTriggers,
                    primaryTrigger: effectiveTriggers[0] || cmdStr,
                    recommended: rec || cmdStr,
                    triggerKeys,
                    aliases,
                    usage: String(c.usage || rec || cmdStr).trim(),
                    desc: String(c.desc || entry.description || '').trim(),
                    scope: c.scope || 'all',
                    ownerOnly: c.ownerOnly === true,
                    sourceId: entry.id,
                    sourceName: entry.name || entry.id,
                    group: entry.menuGroup || (entry.builtin ? '内置功能' : entry.moduleLabel || '扩展插件'),
                });
            }
        };
        appendMenuEntries();
        if (visibleCmds.length === 0)
            continue;
        modules.push({
            id: entry.id,
            name: entry.name || entry.id,
            group: entry.menuGroup || (entry.builtin ? '内置功能' : entry.moduleLabel || '扩展插件'),
            description: String(entry.description || '').trim(),
            aliases: Array.isArray(entry.menuAliases) ? [...entry.menuAliases] : [],
            tags: Array.isArray(entry.tags) ? [...entry.tags] : [],
            builtin: Boolean(entry.builtin),
            commands: visibleCmds,
        });
    }
    // 检测重名命令以便在帮助中提示 /插件ID <冲突触发词> 消歧
    const cmdOwners = new Map();
    for (const mod of modules) {
        for (const c of mod.commands) {
            for (const key of c.triggerKeys) {
                if (!cmdOwners.has(key))
                    cmdOwners.set(key, new Set());
                cmdOwners.get(key).add(mod.name);
            }
        }
    }
    const duplicateKeys = new Set([...cmdOwners.entries()].filter(([, set]) => set.size > 1).map(([k]) => k));
    for (const mod of modules) {
        for (const c of mod.commands) {
            const conflicts = (c.triggers || []).filter((t) => duplicateKeys.has(stripLeadingPrefix(t).toLowerCase()));
            c.conflictingTriggers = conflicts;
            c.hasConflict = conflicts.length > 0 || c.triggerKeys.some((k) => duplicateKeys.has(k));
        }
    }
    return { modules, duplicateKeys: [...duplicateKeys] };
}
function appendAdminCommands(modules, resolvedPlatform, { kind = 'group', isOwner, includeAllScopes }) {
    // 1. 控制台管理命令（仅主人/管理员可见；微信通道仅展示 Whale 实际支持的管理命令）
    const adminCmds = CONSOLE_ADMIN_COMMANDS.filter((c) => (!c.ownerOnly || isOwner) &&
        (includeAllScopes || scopeMatches(c.scope, kind)) &&
        (resolvedPlatform !== 'wechat' || WHALE_CONSOLE_ADMIN_CMDS.has(c.cmd))).map((c) => ({
        cmd: c.cmd,
        triggers: [c.cmd, ...(c.aliases || [])],
        primaryTrigger: c.cmd,
        recommended: c.cmd,
        triggerKeys: [
            stripLeadingPrefix(c.cmd).toLowerCase(),
            ...(c.aliases || []).map((a) => stripLeadingPrefix(a).toLowerCase()),
        ].filter(Boolean),
        aliases: [...(c.aliases || [])],
        usage: c.usage,
        desc: c.desc,
        scope: c.scope,
        ownerOnly: Boolean(c.ownerOnly),
        sourceId: 'console-admin',
        sourceName: '控制台管理',
        group: '系统管理',
    }));
    if (adminCmds.length > 0) {
        modules.push({
            id: 'console-admin',
            name: '控制台管理',
            group: '系统管理',
            description: '会话管理、模型切换与运行状态控制',
            aliases: ['管理', '控制台', '系统', 'admin'],
            tags: ['管理', '系统'],
            builtin: true,
            commands: adminCmds,
        });
    }
}
