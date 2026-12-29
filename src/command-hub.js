import { formatDisambigTrigger, formatScopeTag, sortGroupNames, formatOwnerTag, stripLeadingPrefix, buildGlobalCommandCatalog, normToken, TABLETOP_SLASH_MAP, splitDeclaredMenuTriggers, } from './v5/command-catalog.js';
export { CONSOLE_ADMIN_COMMANDS, splitDeclaredMenuTriggers, buildGlobalCommandCatalog, } from './v5/command-catalog.js';
const GLOBAL_HELP_RE = /^\/(?:help|帮助|菜单)(?:\s+([\s\S]*))?$/i;
const HELP_ADMIN_QUERY_RE = /^(?:管理|admin)$/i;
const HELP_BRIEF_QUERY_RE = /^(?:简版|brief)$/i;
const PAGE_SIZE = 12;
function formatOverviewLine(mod, cmd) {
    const aliasHint = cmd.aliases.length ? `（兼容：${cmd.aliases.join(' / ')}）` : '';
    const conflictTriggers = Array.isArray(cmd.conflictingTriggers) && cmd.conflictingTriggers.length > 0
        ? cmd.conflictingTriggers
        : [cmd.primaryTrigger || cmd.cmd];
    const conflictTargets = [...new Set(conflictTriggers.map((t) => formatDisambigTrigger(t)).filter(Boolean))];
    const conflictHint = cmd.hasConflict
        ? mod.builtin
            ? cmd.cmd !== cmd.recommended
                ? ` [宿主内置可用 ${cmd.cmd}]`
                : ' [宿主内置命令]'
            : ` [重名可用 ${conflictTargets.map((t) => `/${mod.id} ${t}`).join(' / ')}]`
        : '';
    const permHint = cmd.ownerOnly ? ' [管理]' : '';
    return `• ${cmd.recommended}${aliasHint}${permHint} — ${cmd.desc || mod.name}${conflictHint}`;
}
function getDisabledExtensions(extensionManager) {
    if (typeof extensionManager?.list !== 'function')
        return [];
    const list = extensionManager.list();
    if (!Array.isArray(list))
        return [];
    return list
        .filter((item) => item && item.id && item.enabled === false)
        .map((item) => ({ id: String(item.id), name: String(item.name || item.id) }));
}
function renderAdminHelp(modules, disabledExtensions = []) {
    const adminMods = modules
        .map((mod) => ({ mod, cmds: mod.commands.filter((c) => c.ownerOnly === true) }))
        .filter((x) => x.cmds.length > 0);
    if (adminMods.length === 0 && disabledExtensions.length === 0) {
        return '🛡️ 当前会话暂无管理员专属指令。';
    }
    const lines = ['🛡️ 管理员专属指令速查'];
    for (const { mod, cmds } of adminMods) {
        lines.push(`\n【${mod.name}】`);
        for (const c of cmds) {
            const displayCmd = c.usage || c.recommended;
            const extraAliases = (c.aliases || []).filter((a) => !displayCmd.toLowerCase().includes(String(a).toLowerCase()));
            const aliasText = extraAliases.length ? `（兼容：${extraAliases.join(' / ')}）` : '';
            const scopeTag = formatScopeTag(c.scope);
            lines.push(`• ${displayCmd}${aliasText} [${scopeTag}] — ${c.desc || '无描述'}`);
        }
    }
    if (disabledExtensions.length > 0) {
        const disabledText = disabledExtensions
            .map((d) => (d.name && d.name !== d.id ? `${d.name}(${d.id})` : d.id))
            .join('、');
        lines.push(`\n⏸ 当前已停用扩展（${disabledExtensions.length}）：${disabledText}`);
    }
    lines.push('\n💡 查单条用法：/help <模块名或命令名>');
    return lines.join('\n');
}
function renderBriefHelp(modules, { kind, isOwner, cfg }) {
    const byGroup = new Map();
    let hiddenOwnerCount = 0;
    let visibleModCount = 0;
    for (const mod of modules) {
        const visibleCmds = kind === 'group' ? mod.commands.filter((c) => !c.ownerOnly) : mod.commands;
        hiddenOwnerCount += mod.commands.length - visibleCmds.length;
        if (visibleCmds.length === 0)
            continue;
        const g = mod.group || '常用功能';
        if (!byGroup.has(g))
            byGroup.set(g, []);
        byGroup.get(g).push(mod.name);
        visibleModCount += 1;
    }
    if (visibleModCount === 0) {
        return '📖 当前会话暂无可用模块（可在控制台启用内置玩法或安装扩展插件）。';
    }
    const lines = [`📖 功能目录（共 ${visibleModCount} 个模块）`];
    for (const groupName of sortGroupNames(byGroup.keys())) {
        lines.push(`\n【${groupName}】`);
        lines.push(byGroup.get(groupName).join(' · '));
    }
    const footer = ['详细分页：/help', '查板块：/help <板块名>', '查用法：/help <模块名或命令名>'];
    if (kind === 'group' && isOwner && hiddenOwnerCount > 0) {
        footer.push('管理指令：私聊发 /help 管理');
    }
    if (cfg?.socialV2?.trpg?.enabled === true)
        footer.push('跑团专查：.help');
    lines.push(`\n💡 ${footer.join(' · ')}`);
    return lines.join('\n');
}
function renderModuleDetail(matchedMod, otherMatches = []) {
    const lines = [
        `📦 ${matchedMod.name}（${matchedMod.builtin ? '宿主内置' : `插件 ${matchedMod.id}`}）`,
        matchedMod.description ? `简介：${matchedMod.description}` : '',
        '可用命令：',
    ].filter(Boolean);
    for (const c of matchedMod.commands) {
        const aliasText = c.aliases.length ? ` | 兼容别名：${c.aliases.join(' / ')}` : '';
        lines.push(`• ${c.usage} — ${c.desc || '无描述'}（${formatScopeTag(c.scope)} · ${formatOwnerTag(c.ownerOnly)}${aliasText}）`);
    }
    if (Array.isArray(otherMatches) && otherMatches.length > 0) {
        const names = otherMatches
            .slice(0, 4)
            .map((x) => x.name)
            .join(' / ');
        lines.push(`\n💡 另外也匹配到：${names}（发 /help <完整名称> 可查看）`);
    }
    return lines.join('\n');
}
function renderGroupHelp(groupName, items) {
    const lines = [`📂 【${groupName}】可用命令（共 ${items.length} 条）`];
    for (const { mod, cmd } of items) {
        lines.push(formatOverviewLine(mod, cmd));
    }
    lines.push('\n💡 查完整用法：/help <模块名或命令名>');
    return lines.join('\n');
}
function renderCommandDetails(matchedCmds, queryBare = '') {
    const qBareLow = String(queryBare || '').toLowerCase();
    const lines = matchedCmds.map(({ mod, cmd }) => {
        const conflicts = Array.isArray(cmd.conflictingTriggers) ? cmd.conflictingTriggers : [];
        const matchedConflict = qBareLow
            ? conflicts.find((t) => stripLeadingPrefix(t).toLowerCase() === qBareLow)
            : null;
        const conflictTarget = formatDisambigTrigger(matchedConflict || conflicts[0] || cmd.primaryTrigger || cmd.cmd);
        const parts = [
            `🔎 ${cmd.recommended}（来源：${mod.name}${mod.builtin ? '' : ` / ${mod.id}`}）`,
            `• 用法：${cmd.usage}`,
            cmd.desc ? `• 说明：${cmd.desc}` : '',
            cmd.aliases.length ? `• 兼容别名：${cmd.aliases.join('、')}` : '',
            `• 适用场景：${formatScopeTag(cmd.scope)} | 权限：${formatOwnerTag(cmd.ownerOnly)}`,
            cmd.hasConflict
                ? mod.builtin
                    ? cmd.cmd !== cmd.recommended
                        ? `• 宿主内置别名：${cmd.cmd}`
                        : '• 说明：此命令为宿主内置命令'
                    : `• 重名消歧：/${mod.id} ${conflictTarget}`
                : '',
        ].filter(Boolean);
        return parts.join('\n');
    });
    return lines.join('\n\n');
}
/**
 * 解析并响应 0-Token 全局 `/help`（支持 `/帮助`、`/菜单`、极简视图、管理员视图、分页、板块/模块/命令查询与关键词反查）。
 */
export function handleGlobalHelpCommand(plainContent, { cfg = null, extensionManager = null, kind = 'group', sessionKey = '', platform = '', isOwner = false, } = {}) {
    const m = GLOBAL_HELP_RE.exec(String(plainContent || '').trim());
    if (!m)
        return { handled: false };
    const query = String(m[1] || '').trim();
    const { modules } = buildGlobalCommandCatalog({
        cfg,
        extensionManager,
        kind,
        sessionKey,
        platform,
        isOwner,
    });
    // 1) 管理员专属视图：/help 管理 | /help admin（仅私聊向管理员输出，防止群聊公屏泄露管理指令与停用扩展清单）
    if (HELP_ADMIN_QUERY_RE.test(query)) {
        if (!isOwner) {
            return {
                handled: true,
                reply: '仅主人/管理员可查看管理指令。发送 /help 查看当前会话可用命令。',
            };
        }
        if (kind === 'group') {
            return {
                handled: true,
                reply: '🛡️ 为避免在群聊公屏暴露管理指令与停用扩展清单，请私聊机器人发送 /help 管理 查看。',
            };
        }
        const { modules: adminCatalogModules } = buildGlobalCommandCatalog({
            cfg,
            extensionManager,
            kind,
            sessionKey,
            platform,
            isOwner: true,
            includeAllScopes: true,
        });
        return {
            handled: true,
            reply: renderAdminHelp(adminCatalogModules, getDisabledExtensions(extensionManager)),
        };
    }
    // 2) 极简一屏视图：/help 简版 | /help brief
    if (HELP_BRIEF_QUERY_RE.test(query)) {
        return { handled: true, reply: renderBriefHelp(modules, { kind, isOwner, cfg }) };
    }
    // 3) 纯数字或空参数 -> 按板块聚拢排序后分页展示可用命令总览
    if (!query || /^\d+$/.test(query)) {
        return commandOverview(query, modules, { kind, isOwner, cfg });
    }
    return searchCommands(query, modules, { kind, isOwner, extensionManager, cfg });
}
function commandOverview(query, modules, { kind = 'group', isOwner = false, cfg = null }) {
    const flat = [];
    let hiddenOwnerCount = 0;
    for (const mod of modules) {
        for (const c of mod.commands) {
            if (kind === 'group' && c.ownerOnly === true) {
                hiddenOwnerCount += 1;
                continue;
            }
            flat.push({ mod, cmd: c });
        }
    }
    if (flat.length === 0) {
        const hint = kind === 'group' && isOwner && hiddenOwnerCount > 0
            ? '（管理员指令请私聊发 /help 管理 查看）'
            : '（可在控制台启用内置玩法或安装扩展插件）';
        return {
            handled: true,
            reply: `📖 当前会话暂无公开可用命令${hint}。`,
        };
    }
    // 分页前按板块聚拢，避免同一板块在多页反复撕裂
    const orderedGroups = sortGroupNames(new Set(flat.map((x) => x.mod.group || '常用功能')));
    const groupRank = new Map(orderedGroups.map((g, i) => [g, i]));
    const clustered = flat
        .map((item, idx) => ({ ...item, idx, rank: groupRank.get(item.mod.group || '常用功能') ?? 999 }))
        .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.idx - b.idx));
    const totalPages = Math.max(1, Math.ceil(clustered.length / PAGE_SIZE));
    const page = Math.min(totalPages, Math.max(1, Number(query || 1) || 1));
    const slice = clustered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    const byGroup = new Map();
    for (const item of slice) {
        const g = item.mod.group || '常用功能';
        if (!byGroup.has(g))
            byGroup.set(g, []);
        byGroup.get(g).push(item);
    }
    const lines = [`📖 命令总览（第 ${page}/${totalPages} 页 · 共 ${clustered.length} 条可用命令）`];
    for (const [groupName, items] of byGroup) {
        lines.push(`\n【${groupName}】`);
        for (const { mod, cmd } of items) {
            lines.push(formatOverviewLine(mod, cmd));
        }
    }
    const footer = [];
    if (totalPages > 1)
        footer.push(`翻页：/help ${page < totalPages ? page + 1 : 1}`);
    footer.push('极简视图：/help 简版');
    footer.push('查用法：/help <板块/模块/命令>');
    if (kind === 'group' && isOwner && hiddenOwnerCount > 0)
        footer.push('管理指令：私聊发 /help 管理');
    if (cfg?.socialV2?.trpg?.enabled === true)
        footer.push('跑团专查：.help');
    lines.push(`\n💡 ${footer.join(' · ')}`);
    return { handled: true, reply: lines.join('\n') };
}
function searchCommands(query, modules, { kind = 'group', isOwner = false, extensionManager = null }) {
    const qLower = query.toLowerCase();
    const qBare = stripLeadingPrefix(query).toLowerCase();
    // 4) 精确匹配模块名 / 插件 ID / 别名
    const exactMods = modules.filter((mod) => mod.id.toLowerCase() === qLower ||
        mod.name.toLowerCase() === qLower ||
        mod.aliases.some((a) => a.toLowerCase() === qLower || a.toLowerCase() === qBare));
    if (exactMods.length > 0) {
        return { handled: true, reply: renderModuleDetail(exactMods[0], exactMods.slice(1)) };
    }
    // 构建按板块索引（供精确/模糊板块查询；群聊公开板块查询跳过纯管理项）
    const groupBuckets = new Map();
    for (const mod of modules) {
        const g = mod.group || '常用功能';
        for (const cmd of mod.commands) {
            if (kind === 'group' && cmd.ownerOnly === true)
                continue;
            const bucket = groupBuckets.get(g);
            if (bucket)
                bucket.push({ mod, cmd });
            else
                groupBuckets.set(g, [{ mod, cmd }]);
        }
    }
    // 5) 精确匹配板块名（如 `/help 娱乐互动`）
    const exactGroup = [...groupBuckets.keys()].find((g) => g.toLowerCase() === qLower);
    if (exactGroup) {
        return { handled: true, reply: renderGroupHelp(exactGroup, groupBuckets.get(exactGroup)) };
    }
    // 6) 精确匹配具体命令名（支持拆分后的组合触发词与带/不带前缀匹配）
    const matchedCmds = [];
    for (const mod of modules) {
        for (const c of mod.commands) {
            const candidates = [
                ...(c.triggerKeys || []),
                stripLeadingPrefix(c.cmd).toLowerCase(),
                stripLeadingPrefix(c.recommended).toLowerCase(),
                ...(c.aliases || []).map((x) => stripLeadingPrefix(x).toLowerCase()),
            ];
            if (candidates.includes(qBare) || normToken(c.cmd) === qLower || normToken(c.recommended) === qLower) {
                matchedCmds.push({ mod, cmd: c });
            }
        }
    }
    if (matchedCmds.length > 0) {
        return { handled: true, reply: renderCommandDetails(matchedCmds, qBare) };
    }
    // 7) 模糊匹配模块名（多命中时附带提示）
    const fuzzyMods = modules.filter((mod) => mod.name.toLowerCase().includes(qLower));
    if (fuzzyMods.length > 0) {
        return { handled: true, reply: renderModuleDetail(fuzzyMods[0], fuzzyMods.slice(1)) };
    }
    // 8) 模糊匹配板块名
    const fuzzyGroup = sortGroupNames(groupBuckets.keys()).find((g) => g.toLowerCase().includes(qLower));
    if (fuzzyGroup) {
        return { handled: true, reply: renderGroupHelp(fuzzyGroup, groupBuckets.get(fuzzyGroup)) };
    }
    // 9) 按命令描述 / 用法 / 模块简介 / 标签关键词模糊反查
    if (qLower.length >= 2) {
        const keywordHits = [];
        for (const mod of modules) {
            const modHay = `${mod.description || ''} ${(mod.tags || []).join(' ')}`.toLowerCase();
            for (const cmd of mod.commands) {
                if (kind === 'group' && cmd.ownerOnly === true && !isOwner)
                    continue;
                const cmdHay = `${cmd.cmd || ''} ${cmd.usage || ''} ${cmd.desc || ''}`.toLowerCase();
                if (cmdHay.includes(qLower) || modHay.includes(qLower)) {
                    keywordHits.push({ mod, cmd });
                }
            }
        }
        if (keywordHits.length === 1) {
            return { handled: true, reply: renderCommandDetails(keywordHits) };
        }
        if (keywordHits.length > 1) {
            const shown = keywordHits.slice(0, 8);
            const lines = [`🔎 找到 ${keywordHits.length} 条与「${query}」相关的命令：`];
            for (const { mod, cmd } of shown) {
                lines.push(formatOverviewLine(mod, cmd));
            }
            if (keywordHits.length > shown.length) {
                lines.push(`… 其余 ${keywordHits.length - shown.length} 条已省略，可输入更精确关键词`);
            }
            lines.push('\n💡 查完整用法：/help <模块名或命令名>');
            return { handled: true, reply: lines.join('\n') };
        }
    }
    // 10) 仅管理员私聊可见：提示已停用扩展，避免在群聊公屏或向普通成员泄露停用清单
    if (isOwner && kind !== 'group') {
        const disabledHit = getDisabledExtensions(extensionManager).find((d) => d.id.toLowerCase() === qLower ||
            d.name.toLowerCase() === qLower ||
            d.id.toLowerCase().includes(qLower) ||
            d.name.toLowerCase().includes(qLower));
        if (disabledHit) {
            return {
                handled: true,
                reply: `⏸ 扩展「${disabledHit.name}（${disabledHit.id}）」当前已停用，可在控制台重新启用。`,
            };
        }
    }
    return {
        handled: true,
        reply: `未找到与「${query}」匹配的命令或模块。发送 /help 查看可用命令总览，或发 /help 简版 查看板块列表。`,
    };
}
/**
 * 将统一 `/` 推荐前缀的宿主内置命令转写为原有内置引擎可识别的格式（保留原参数）。
 * 返回 null 表示非内置转写命令。
 */
function featureEnabled(value) {
    return value !== null && typeof value === 'object' && 'enabled' in value && value.enabled === true;
}
export function rewriteUnifiedSlashForBuiltin(plainContent, cfg = null, { platform = 'qq' } = {}) {
    const raw = String(plainContent || '').trim();
    if (!raw.startsWith('/'))
        return null;
    const v2 = cfg?.socialV2 || {};
    // 1) /跑团 <子命令> -> .<子命令>（例如 /跑团 帮助 -> .help，/跑团 r 1d100 -> .r 1d100）
    if (featureEnabled(v2.trpg)) {
        const trpgM = /^\/(?:跑团|trpg)(?:\s+([\s\S]*))?$/i.exec(raw);
        if (trpgM) {
            const sub = String(trpgM[1] || '').trim();
            if (!sub || /^(?:帮助|help)$/i.test(sub))
                return '.help';
            if (sub.startsWith('.') || sub.startsWith('。'))
                return sub;
            return `.${sub}`;
        }
    }
    // 2) /桌游、/海龟汤、/谁是卧底、/数字炸弹、/加入、/开始、/结束 -> 对应 .命令
    if (featureEnabled(v2.tabletop)) {
        const sp = raw.search(/\s/);
        const head = sp === -1 ? raw : raw.slice(0, sp);
        const tail = sp === -1 ? '' : raw.slice(sp);
        const mapped = TABLETOP_SLASH_MAP[head];
        if (mapped)
            return `${mapped}${tail}`;
    }
    // 3) /求真、/基米求真 -> 基米求真（仅 QQ 通道内置事实核查处理器；兼容 at_only 群显式前缀触发）
    if (platform !== 'wechat' && featureEnabled(v2.factCheck)) {
        const fcM = /^\/(?:求真|基米求真)(?:\s+([\s\S]*))?$/u.exec(raw);
        if (fcM) {
            const sub = String(fcM[1] || '').trim();
            return sub ? `基米求真 ${sub}` : '基米求真';
        }
    }
    return null;
}
/**
 * 解析 `/插件名 命令 [参数]` 或 `/<插件ID> <命令> [参数]` 重名消歧调用。
 * 命中时返回 { extensionId, innerCommand }，否则返回 null。
 */
export function resolveScopedExtensionCommand(plainContent, extensionManager) {
    const raw = String(plainContent || '').trim();
    if (!raw.startsWith('/') || typeof extensionManager?.list !== 'function')
        return null;
    const m = /^\/([^\s]+)\s+([^\s]+)([\s\S]*)$/.exec(raw);
    if (!m)
        return null;
    const targetToken = String(m[1] || '')
        .trim()
        .toLowerCase();
    const cmdPart = String(m[2] || '').trim();
    const restPart = String(m[3] || '');
    if (!targetToken || !cmdPart)
        return null;
    const list = extensionManager.list();
    const hit = list.find((item) => {
        if (!item || !item.enabled || item.loadFailed)
            return false;
        const idMatch = String(item.id || '').toLowerCase() === targetToken;
        const nameMatch = String(item.name || '').toLowerCase() === targetToken ||
            String(item.capsuleLabel || '').toLowerCase() === targetToken;
        const aliasMatch = Array.isArray(item.menuAliases) &&
            item.menuAliases.some((a) => String(a || '').toLowerCase() === targetToken);
        return idMatch || nameMatch || aliasMatch;
    });
    if (!hit)
        return null;
    const normalizedCmd = cmdPart.startsWith('/') ? cmdPart : `/${cmdPart}`;
    const cmds = Array.isArray(hit.commands) ? hit.commands : [];
    const matchedCmd = cmds.find((c) => String(c || '').toLowerCase() === normalizedCmd.toLowerCase());
    if (!matchedCmd)
        return null;
    return {
        extensionId: hit.id,
        innerCommand: `${matchedCmd}${restPart}`,
    };
}
/**
 * 为仅通过 onMessage 处理纯文字触发的旧插件补齐：
 * 1) 定向重名消歧：`/插件名 决斗 @某人` 或 `/<插件ID> 决斗 @某人` -> 仅调度该插件 onMessage("决斗 @某人")；
 * 2) 统一 `/` 推荐别名：`/决斗 @某人` -> 若唯一匹配某插件在 menuCommands 声明的纯文字触发词（含组合拆分后的子词）则定向调度，若多个插件重名则返回消歧提示。
 */
export function resolveOnMessagePluginSlash(plainContent, extensionManager) {
    const raw = String(plainContent || '').trim();
    if (!raw.startsWith('/') || typeof extensionManager?.list !== 'function')
        return null;
    const list = extensionManager.list().filter((item) => item && item.enabled && !item.loadFailed);
    if (!list.length)
        return null;
    const menuCatalog = typeof extensionManager.getMenuCatalog === 'function' ? extensionManager.getMenuCatalog() : [];
    const menuById = new Map(menuCatalog.filter((e) => e && e.id).map((e) => [e.id, e]));
    const getPlainMenuTriggers = (item) => {
        const entry = menuById.get(item.id) || item;
        const mcs = Array.isArray(entry?.menuCommands) ? entry.menuCommands : [];
        const registeredSlash = new Set((Array.isArray(item.commands) ? item.commands : []).map((c) => String(c || '').toLowerCase()));
        const seen = new Set();
        const out = [];
        for (const mc of mcs) {
            for (const trig of splitDeclaredMenuTriggers(mc?.cmd)) {
                if (!trig || trig.startsWith('/') || /\s/.test(trig))
                    continue;
                if (registeredSlash.has(`/${trig.toLowerCase()}`))
                    continue;
                const low = trig.toLowerCase();
                if (seen.has(low))
                    continue;
                seen.add(low);
                out.push(trig);
            }
        }
        return out;
    };
    // 1) 定向消歧：/插件名|插件ID <纯文字或点前缀命令> [参数]
    const scopedM = /^\/([^\s]+)\s+([^\s]+)([\s\S]*)$/.exec(raw);
    if (scopedM) {
        const targetToken = String(scopedM[1] || '')
            .trim()
            .toLowerCase();
        const rawCmdPart = String(scopedM[2] || '').trim();
        const cmdPartNoSlash = rawCmdPart.replace(/^\/+/, '');
        const cmdPartBare = stripLeadingPrefix(rawCmdPart);
        const restPart = String(scopedM[3] || '');
        const hit = list.find((item) => {
            const entry = menuById.get(item.id) || item;
            const aliases = Array.isArray(entry?.menuAliases)
                ? entry.menuAliases
                : Array.isArray(item.menuAliases)
                    ? item.menuAliases
                    : [];
            return (String(item.id || '').toLowerCase() === targetToken ||
                String(item.name || '').toLowerCase() === targetToken ||
                String(item.capsuleLabel || '').toLowerCase() === targetToken ||
                aliases.some((a) => String(a || '').toLowerCase() === targetToken));
        });
        if (hit && rawCmdPart) {
            const triggers = getPlainMenuTriggers(hit);
            const rawCmdLow = rawCmdPart.toLowerCase();
            const noSlashLow = cmdPartNoSlash.toLowerCase();
            const bareLow = cmdPartBare.toLowerCase();
            const matchedTrig = triggers.find((t) => {
                const tLow = t.toLowerCase();
                return tLow === rawCmdLow || tLow === noSlashLow;
            }) || (bareLow ? triggers.find((t) => stripLeadingPrefix(t.toLowerCase()) === bareLow) : undefined);
            if (matchedTrig) {
                return { mode: 'scoped', extensionId: hit.id, rewrittenText: `${matchedTrig}${restPart}` };
            }
        }
    }
    // 2) 统一 `/` 前缀：/<纯文字命令> [参数]
    const headM = /^\/([^\s]+)([\s\S]*)$/.exec(raw);
    if (!headM)
        return null;
    const cmdBare = String(headM[1] || '').trim();
    const rest = String(headM[2] || '');
    if (!cmdBare)
        return null;
    const matches = [];
    for (const item of list) {
        const triggers = getPlainMenuTriggers(item);
        const matchedTrig = triggers.find((t) => t.toLowerCase() === cmdBare.toLowerCase());
        if (matchedTrig)
            matches.push({ item, trigger: matchedTrig });
    }
    if (matches.length === 1) {
        return {
            mode: 'unified',
            extensionId: matches[0].item.id,
            rewrittenText: `${matches[0].trigger}${rest}`,
        };
    }
    if (matches.length > 1) {
        const hints = matches.map((x) => `/${x.item.id} ${x.trigger}`).join('、');
        return {
            mode: 'ambiguous',
            reply: `多个插件均支持「${cmdBare}」命令，请指定插件名消歧：${hints}`,
        };
    }
    return null;
}
