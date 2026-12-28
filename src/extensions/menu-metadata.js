/**
 * 扩展声明式指令菜单元数据规范化工具 (src/extensions/menu-metadata.js)
 *
 * 零外部依赖，供主进程加载器 (loader-helpers.js) 与隔离沙箱子进程 (plugin-host-worker.mjs) 共用。
 * 允许任意扩展在 extension.json 或 export default 中声明结构化指令清单，并支持按宿主实时配置
 * 自动收录已启用的宿主内置玩法（群聊桌游房 / TRPG 跑团骰娘 / 基米求真 / 成语解析）。
 */
const VALID_MENU_SCOPES = new Set(['all', 'group', 'private']);
const MAX_MENU_COMMANDS = 30;
const MAX_MENU_ALIASES = 8;
/**
 * 推荐的插件菜单板块名（供脚手架模板与社区插件参考，保持宽容兼容，不强拦截自定义值；
 * 「系统管理」留给宿主内置控制台管理命令）。
 */
export const RECOMMENDED_MENU_GROUPS = Object.freeze(['娱乐互动', '实用工具', '群管运维']);
function cleanInlineText(raw, maxLen) {
    return String(raw ?? '')
        .replace(/[\u0000-\u001F\u007F]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}
export function normalizeMenuGroup(raw) {
    return cleanInlineText(raw, 24);
}
export function normalizeMenuAliases(rawList) {
    if (!Array.isArray(rawList))
        return [];
    const seen = new Set();
    const out = [];
    for (const item of rawList) {
        const clean = cleanInlineText(item, 24);
        if (!clean)
            continue;
        const key = clean.toLowerCase();
        if (seen.has(key))
            continue;
        seen.add(key);
        out.push(clean);
        if (out.length >= MAX_MENU_ALIASES)
            break;
    }
    return out;
}
export function normalizeMenuCommands(rawList) {
    if (!Array.isArray(rawList))
        return [];
    const out = [];
    for (const item of rawList) {
        if (!item || typeof item !== 'object' || Array.isArray(item))
            continue;
        const cmd = cleanInlineText(item.cmd ?? item.command ?? item.trigger, 64);
        if (!cmd)
            continue;
        const usage = cleanInlineText(item.usage, 120);
        const desc = cleanInlineText(item.desc ?? item.description, 160);
        const rawScope = String(item.scope || 'all')
            .trim()
            .toLowerCase();
        const scope = VALID_MENU_SCOPES.has(rawScope) ? rawScope : 'all';
        const ownerOnly = item.ownerOnly === true;
        out.push({
            cmd,
            ...(usage ? { usage } : {}),
            ...(desc ? { desc } : {}),
            scope,
            ...(ownerOnly ? { ownerOnly: true } : {}),
        });
        if (out.length >= MAX_MENU_COMMANDS)
            break;
    }
    return out;
}
function parseKeywordListLocal(raw, fallback = []) {
    const arr = Array.isArray(raw)
        ? raw
        : typeof raw === 'string' && raw.trim()
            ? raw.split(/[\r\n,，;；、]+/)
            : fallback;
    const seen = new Set();
    const out = [];
    for (const item of arr) {
        const clean = cleanInlineText(item, 32);
        if (!clean || seen.has(clean))
            continue;
        seen.add(clean);
        out.push(clean);
        if (out.length >= 12)
            break;
    }
    return out.length > 0 ? out : [...fallback];
}
export function buildBuiltinMenuCatalogEntries(hostCfg = null) {
    const v2 = hostCfg && typeof hostCfg === 'object' ? hostCfg.socialV2 : null;
    if (!v2 || typeof v2 !== 'object')
        return [];
    return [...gameMenuEntries(v2), ...utilityMenuEntries(v2)];
}
function gameMenuEntries(v2) {
    const entries = [];
    // 1. 群聊桌游房 (socialV2.tabletop)
    if (v2.tabletop?.enabled === true) {
        const tt = v2.tabletop;
        const games = tt.enabledGames && typeof tt.enabledGames === 'object' ? tt.enabledGames : {};
        const soupOn = (games.turtle_soup ?? games.turtleSoup) !== false;
        const ucOn = games.undercover !== false;
        const bombOn = (games.number_bomb ?? games.numberBomb) !== false;
        const prefixless = tt.allowPrefixlessTrigger === true;
        const fmtUsage = (dotCmd, plainCmd) => (prefixless ? `${dotCmd} 或 ${plainCmd}` : dotCmd);
        const cmds = [
            {
                cmd: '.桌游',
                usage: fmtUsage('.桌游', '桌游帮助'),
                desc: '查看当前桌游房间状态与支持玩法',
                scope: 'group',
            },
        ];
        if (soupOn)
            cmds.push({
                cmd: '.海龟汤',
                usage: fmtUsage('.海龟汤', '开一局海龟汤'),
                desc: '开启海龟汤情境推理局',
                scope: 'group',
            });
        if (ucOn)
            cmds.push({
                cmd: '.谁是卧底',
                usage: fmtUsage('.谁是卧底', '开一局谁是卧底'),
                desc: '开启多人谁是卧底局（私聊发词）',
                scope: 'group',
            });
        if (bombOn)
            cmds.push({
                cmd: '.数字炸弹',
                usage: fmtUsage('.数字炸弹', '开一局数字炸弹'),
                desc: '开启数字炸弹猜数局',
                scope: 'group',
            });
        cmds.push({
            cmd: '.加入',
            usage: fmtUsage('.加入 / .开始', '加入 / 开始游戏'),
            desc: '加入当前桌游并开局',
            scope: 'group',
        }, { cmd: '.结束', usage: fmtUsage('.结束', '散桌'), desc: '结束当前桌游并公布谜底', scope: 'group' });
        entries.push({
            id: 'builtin-tabletop',
            name: '群聊桌游房',
            version: 'builtin',
            description: '宿主内置多人互动桌游（海龟汤 / 谁是卧底 / 数字炸弹）',
            module: 'daily',
            moduleLabel: '日常互动',
            tags: ['内置玩法', '桌游', '群聊'],
            menuGroup: '娱乐互动',
            menuAliases: normalizeMenuAliases([
                '桌游',
                soupOn ? '海龟汤' : '',
                ucOn ? '谁是卧底' : '',
                bombOn ? '数字炸弹' : '',
            ]),
            menuCommands: normalizeMenuCommands(cmds),
            commands: cmds.map((c) => c.cmd),
            builtin: true,
        });
    }
    // 2. TRPG 跑团骰娘 (socialV2.trpg)
    if (v2.trpg?.enabled === true) {
        const ruleLabel = String(v2.trpg.ruleSet || 'coc7').toLowerCase() === 'dnd5e' ? 'DND5E' : 'COC7';
        const cmds = [
            {
                cmd: '.r',
                usage: '.r [骰子表达式，如 1d100 / 2d6+3]',
                desc: `快速掷骰（当前规则集：${ruleLabel}）`,
                scope: 'all',
            },
            { cmd: '.ra', usage: '.ra <技能名> [技能值]', desc: '属性或技能检定', scope: 'all' },
            { cmd: '.sc', usage: '.sc <成功损耗>/<失败损耗>', desc: 'COC 理智值（SAN）检定', scope: 'all' },
            { cmd: '.st', usage: '.st <属性名><数值> ...', desc: '录入或更新当前角色卡属性', scope: 'all' },
            {
                cmd: '.pc',
                usage: '.pc show | list | use | del',
                desc: '查看、切换或管理跑团角色卡',
                scope: 'all',
            },
            {
                cmd: '.find',
                usage: '.find <关键词> / .draw <牌堆名>',
                desc: '速查跑团规则条目或抽取牌堆',
                scope: 'all',
            },
            { cmd: '.log', usage: '.log on | off | end', desc: '开启、暂停或导出跑团日志记录', scope: 'group' },
            { cmd: '.help', usage: '.help', desc: '查看跑团骰娘指令速查说明', scope: 'all' },
        ];
        entries.push({
            id: 'builtin-trpg',
            name: 'TRPG 跑团骰娘',
            version: 'builtin',
            description: `宿主内置零延迟跑团检定、人物卡与跑团日志系统（${ruleLabel}）`,
            module: 'daily',
            moduleLabel: '日常互动',
            tags: ['内置玩法', '跑团', '骰娘'],
            menuGroup: '娱乐互动',
            menuAliases: normalizeMenuAliases(['跑团', '骰娘', '骰子', 'coc', 'dnd']),
            menuCommands: normalizeMenuCommands(cmds),
            commands: cmds.map((c) => c.cmd),
            builtin: true,
        });
    }
    return entries;
}
function utilityMenuEntries(v2) {
    const entries = [];
    // 3. 基米求真 (socialV2.factCheck)
    if (v2.factCheck?.enabled === true) {
        const kws = parseKeywordListLocal(v2.factCheck.triggerKeywords, [
            '基米求真',
            '求真',
            '查真假',
            '帮查真假',
            '这是真的吗',
            '真的假的',
        ]);
        const primary = kws[0] || '基米求真';
        const otherPreview = kws.slice(1, 4).join(' / ');
        const cmds = [
            {
                cmd: primary,
                usage: `${primary} <待核查内容>（或引用消息回复「${primary}」）`,
                desc: `联网多源查证真伪与谣言辟谣${otherPreview ? `（同义触发词：${otherPreview}）` : ''}`,
                scope: 'all',
            },
        ];
        entries.push({
            id: 'builtin-fact-check',
            name: '基米求真',
            version: 'builtin',
            description: '宿主内置事实核查与群聊传言多源求真助手',
            module: 'daily',
            moduleLabel: '日常互动',
            tags: ['内置玩法', '求真', '辟谣'],
            menuGroup: '实用工具',
            menuAliases: normalizeMenuAliases(['求真', '辟谣', '查真假', ...kws.slice(0, 4)]),
            menuCommands: normalizeMenuCommands(cmds),
            commands: kws.slice(0, 6),
            builtin: true,
        });
    }
    // 4. 成语解析 (socialV2.idiomAnalyzer)
    if (v2.idiomAnalyzer?.enabled === true) {
        const kws = parseKeywordListLocal(v2.idiomAnalyzer.triggerKeywords, [
            '查成语',
            '成语解析',
            '这个成语是什么意思',
        ]);
        const kwPrimary = kws[0] || '查成语';
        const cmds = [
            {
                cmd: '/成语',
                usage: '/成语 <四字成语>',
                desc: '秒查成语拼音、释义、出处与近反义词（发送 /成语 查看用法）',
                scope: 'all',
            },
            {
                cmd: kwPrimary,
                usage: `${kwPrimary} <成语>（或引用消息发送「${kwPrimary}」）`,
                desc: `自然语言触发成语解析${kws.length > 1 ? `（亦支持：${kws.slice(1, 4).join(' / ')}）` : ''}`,
                scope: 'all',
            },
        ];
        entries.push({
            id: 'builtin-idiom-analyzer',
            name: '成语解析',
            version: 'builtin',
            description: '宿主内置 3 万词本地成语词典秒回与深度语境解析',
            module: 'daily',
            moduleLabel: '日常互动',
            tags: ['内置玩法', '成语', '词典'],
            menuGroup: '实用工具',
            menuAliases: normalizeMenuAliases(['成语', ...kws.slice(0, 5)]),
            menuCommands: normalizeMenuCommands(cmds),
            commands: ['/成语', ...kws.slice(0, 4)],
            builtin: true,
        });
    }
    // 5. 外链视频提取直发 (socialV2.tools.sendExtractedVideo)
    if (v2.tools?.sendExtractedVideo !== false) {
        const cmds = [
            {
                cmd: '.提取视频',
                usage: '.提取视频 <微博/小红书/抖音/B站/X链接>（或引用链接消息回复「.提取视频」）',
                desc: '0-Token 免唤醒提取微博（含 t.cn 短链）、小红书、抖音分享链等外链 MP4 视频并直发群聊',
                scope: 'all',
            },
        ];
        entries.push({
            id: 'builtin-video-extractor',
            name: '外链视频提取',
            version: 'builtin',
            description: '宿主内置微博/小红书/抖音/B站/X 外链视频流安全提取与 MP4 直发助手',
            module: 'daily',
            moduleLabel: '日常互动',
            tags: ['内置玩法', '视频提取', '微博'],
            menuGroup: '实用工具',
            menuAliases: normalizeMenuAliases(['提取视频', '解析视频', '扒视频', '微博视频']),
            menuCommands: normalizeMenuCommands(cmds),
            commands: ['.提取视频', '/提取视频'],
            builtin: true,
        });
    }
    return entries;
}
export function buildMenuCatalogFromRegistry(registry, disabledIds, hostCfg = null) {
    const out = [];
    const seenIds = new Set();
    for (const r of registry.values()) {
        if (r.loadFailed || disabledIds.has(r.id) || !r.enabled)
            continue;
        seenIds.add(r.id);
        out.push({
            id: r.id,
            name: r.name,
            version: r.version,
            description: r.description || '',
            module: r.module || 'ops',
            moduleLabel: r.moduleLabel || '管理与运维',
            tags: Array.isArray(r.tags) ? [...r.tags] : [],
            menuGroup: r.menuGroup || '',
            menuAliases: Array.isArray(r.menuAliases) ? [...r.menuAliases] : [],
            menuCommands: Array.isArray(r.menuCommands) ? r.menuCommands.map((c) => ({ ...c })) : [],
            commands: Object.keys(r.commands || {}),
        });
    }
    for (const builtinEntry of buildBuiltinMenuCatalogEntries(hostCfg)) {
        if (seenIds.has(builtinEntry.id))
            continue;
        out.push(builtinEntry);
    }
    return out;
}
export function hasMatchingMenuConsumerInRegistry(registry, disabledIds, field, name, selected = null) {
    for (const [id, rec] of registry) {
        if (rec.loadFailed || disabledIds.has(id) || !rec.needsMenuCatalog)
            continue;
        if (selected && !selected.has(id))
            continue;
        if (rec[field]?.[name])
            return true;
    }
    return false;
}
