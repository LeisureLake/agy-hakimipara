function isObject(value) {
    return value !== null && typeof value === 'object';
}
function parsePack(source, name) {
    return /\.ya?ml$/i.test(name) ? yaml.load(source) : JSON.parse(source);
}
/**
 * 海豹核心（SealDice）兼容 0-Token 跑团规则速查词典引擎 (src/trpg-helpdoc.js)
 *
 * 支持：
 * 1. 开箱内置 55+ 条 CoC 7 版（技能/战斗/理智/疯狂/恐惧症/躁狂症）与 D&D 5e SRD（法术/状态/动作/休息）速查词条
 * 2. 兼容海豹自定义词典包热加载（<stateDir>/trpg-docs/*.json, *.yaml, *.yml），支持键值映射格式与结构化 entries 数组格式
 * 3. 零依赖本地 BM25 + CJK 双字切分（Bigram）+ 别名权重评分：高置信度榜首直出详情，多候选时列出编号速查列表并支持 `.find #序号`
 */
import { fallbackChannel } from './runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { BUILTIN_TRPG_HELPDOCS } from './v5/trpg-builtins.js';
export { BUILTIN_TRPG_HELPDOCS };
const MAX_DOC_FILE_BYTES = 2 * 1024 * 1024;
function sanitizeDocFileName(rawName = '') {
    const base = path.basename(String(rawName || '').trim());
    if (!base || base.startsWith('.') || !/\.(?:json|ya?ml)$/i.test(base)) {
        throw new Error('词典包文件名须以 .json / .yaml / .yml 结尾');
    }
    const safe = base.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_');
    if (!safe || safe.length > 80) {
        throw new Error('词典包文件名长度不合法');
    }
    return safe;
}
function extractSearchTokens(str = '') {
    const clean = String(str || '')
        .toLowerCase()
        .trim();
    if (!clean)
        return [];
    const tokens = new Set();
    // ASCII words / numbers
    const asciiMatches = clean.match(/[a-z0-9_+#.-]{2,}/g) || [];
    for (const w of asciiMatches)
        tokens.add(w);
    // CJK characters & bigrams
    const cjkRuns = clean.match(/[\u4e00-\u9fff]+/g) || [];
    for (const run of cjkRuns) {
        if (run.length === 1) {
            tokens.add(run);
        }
        else {
            for (let i = 0; i < run.length - 1; i += 1) {
                tokens.add(run.slice(i, i + 2));
            }
            if (run.length <= 6)
                tokens.add(run);
        }
    }
    return [...tokens];
}
function normalizeEntry(raw, idx, fallbackGroup = 'custom', packTitle = '内置词典', packId = '__builtin__') {
    if (!isObject(raw))
        return null;
    const title = String(raw.title ?? raw.name ?? raw.term ?? '')
        .trim()
        .slice(0, 80);
    const content = String(raw.content ?? raw.desc ?? raw.text ?? raw.body ?? '')
        .trim()
        .slice(0, 4000);
    if (!title || !content)
        return null;
    const group = String(raw.group ?? raw.system ?? raw.category ?? fallbackGroup)
        .trim()
        .toLowerCase() || 'custom';
    const aliases = Array.isArray(raw.aliases)
        ? raw.aliases
            .map((a) => String(a || '').trim())
            .filter(Boolean)
            .slice(0, 20)
        : typeof raw.alias === 'string'
            ? raw.alias.split(/[,，/|\s]+/).filter(Boolean)
            : [];
    const tags = Array.isArray(raw.tags)
        ? raw.tags
            .map((t) => String(t || '').trim())
            .filter(Boolean)
            .slice(0, 16)
        : [];
    const titleLow = title.toLowerCase();
    const aliasesLow = aliases.map((a) => a.toLowerCase());
    const tagsLow = tags.map((t) => t.toLowerCase());
    const corpus = `${title} ${aliases.join(' ')} ${tags.join(' ')} ${content}`;
    const tokens = extractSearchTokens(corpus);
    return {
        id: `${packId}::${idx}::${title}`,
        packId,
        packTitle,
        title,
        titleLow,
        group,
        aliases,
        aliasesLow,
        tags,
        tagsLow,
        content,
        contentLow: content.toLowerCase(),
        tokenSet: new Set(tokens),
        docLen: Math.max(10, tokens.length),
    };
}
function parseDocPackObject(parsed, fileName) {
    if (!isObject(parsed)) {
        throw new Error(`词典文件 ${fileName} 内容必须是对象或数组`);
    }
    const packId = fileName;
    if (Array.isArray(parsed)) {
        const entries = parsed
            .map((item, i) => normalizeEntry(item, i, 'custom', fileName, packId))
            .filter((e) => e !== null);
        if (!entries.length)
            throw new Error('词典数组内未找到有效的 { title, content } 词条');
        return { title: fileName.replace(/\.(?:json|ya?ml)$/i, ''), group: 'custom', entries };
    }
    const title = String(parsed._title ?? parsed.title ?? parsed.name ?? fileName.replace(/\.(?:json|ya?ml)$/i, ''))
        .trim()
        .slice(0, 64);
    const group = String(parsed._group ?? parsed.group ?? parsed.system ?? 'custom')
        .trim()
        .toLowerCase() || 'custom';
    if (Array.isArray(parsed.entries) || Array.isArray(parsed.items) || Array.isArray(parsed.docs)) {
        const rawList = parsed.entries || parsed.items || parsed.docs;
        if (!Array.isArray(rawList))
            throw new TypeError('词条列表格式错误');
        const entries = rawList
            .map((item, i) => normalizeEntry(item, i, group, title, packId))
            .filter((e) => e !== null);
        if (!entries.length)
            throw new Error('词典 entries 列表内未找到有效词条');
        return { title, group, entries };
    }
    // 海豹 helpdoc 标准键值映射格式：{ "火球术": "3环塑能...", "护盾术": "..." }
    const entries = [];
    let idx = 0;
    for (const [k, v] of Object.entries(parsed)) {
        if (!k || k.startsWith('_'))
            continue;
        if (typeof v === 'string' && v.trim()) {
            const e = normalizeEntry({ title: k, content: v, group }, idx++, group, title, packId);
            if (e)
                entries.push(e);
        }
        else if (isObject(v) && !Array.isArray(v)) {
            const e = normalizeEntry({ title: k, ...v, group: v.group || group }, idx++, group, title, packId);
            if (e)
                entries.push(e);
        }
    }
    if (!entries.length) {
        throw new Error('未识别到任何有效规则词条（支持 { "词条名": "正文" } 或 { entries: [{ title, content }] } 格式）');
    }
    return { title, group, entries };
}
function parseGroupFilterFromQuery(rawQuery = '') {
    let q = String(rawQuery || '').trim();
    let group = '';
    const flagM = /^--?(?:group|g|sys)=([a-z0-9_-]+)\s+(.+)$/i.exec(q);
    if (flagM) {
        group = flagM[1].toLowerCase();
        q = flagM[2].trim();
    }
    else {
        const prefM = /^(coc7?|dnd5?e?)\s+(.+)$/i.exec(q);
        if (prefM) {
            group = prefM[1].toLowerCase().startsWith('coc') ? 'coc7' : 'dnd5e';
            q = prefM[2].trim();
        }
    }
    if (group === 'coc')
        group = 'coc7';
    if (group === 'dnd')
        group = 'dnd5e';
    return { group, query: q };
}
function createHelpIndex(stateDir) {
    const docsDir = path.join(stateDir, 'trpg-docs');
    const builtinEntries = BUILTIN_TRPG_HELPDOCS.map((item, i) => normalizeEntry(item, i, item.group, '内置 CoC7 & D&D5e 核心速查词典', '__builtin__')).filter((e) => e !== null);
    let customPacks = [];
    let allEntries = [...builtinEntries];
    let tokenDf = new Map();
    let avgDocLen = 20;
    const lastSearchBySession = new Map();
    function rebuildBm25Index() {
        allEntries = [...customPacks.flatMap((p) => p.entries), ...builtinEntries];
        const df = new Map();
        let totalLen = 0;
        for (const entry of allEntries) {
            totalLen += entry.docLen;
            for (const tok of entry.tokenSet) {
                df.set(tok, (df.get(tok) || 0) + 1);
            }
        }
        tokenDf = df;
        avgDocLen = allEntries.length ? totalLen / allEntries.length : 20;
    }
    function reload() {
        const loaded = [];
        if (fs.existsSync(docsDir)) {
            const files = fs
                .readdirSync(docsDir)
                .filter((f) => /\.(?:json|ya?ml)$/i.test(f) && !f.startsWith('.'))
                .sort((a, b) => a.localeCompare(b));
            for (const fileName of files) {
                const fp = path.join(docsDir, fileName);
                try {
                    const st = fs.statSync(fp);
                    if (!st.isFile() || st.size <= 0 || st.size > MAX_DOC_FILE_BYTES)
                        continue;
                    const text = fs.readFileSync(fp, 'utf8');
                    const parsed = parsePack(text, fileName);
                    const pack = parseDocPackObject(parsed, fileName);
                    loaded.push({
                        id: fileName,
                        fileName,
                        title: pack.title,
                        group: pack.group,
                        builtin: false,
                        entryCount: pack.entries.length,
                        entries: pack.entries,
                    });
                }
                catch (cause) {
                    fallbackChannel.publish('trpg-helpdoc:lookup:reload.statSync', cause);
                }
            }
        }
        customPacks = loaded;
        rebuildBm25Index();
        return listPacks();
    }
    reload();
    function listPacks() {
        const builtinGroups = [...new Set(builtinEntries.map((e) => e.group))];
        return [
            {
                id: '__builtin__',
                fileName: 'builtin-coc7-dnd5e',
                title: '内置 CoC7 & D&D5e 核心速查词典',
                group: builtinGroups.join('/'),
                builtin: true,
                entryCount: builtinEntries.length,
            },
            ...customPacks.map((p) => ({
                id: p.id,
                fileName: p.fileName,
                title: p.title,
                group: p.group,
                builtin: false,
                entryCount: p.entryCount,
            })),
        ];
    }
    return {
        docsDir,
        reload,
        get allEntries() {
            return allEntries;
        },
        set allEntries(value) {
            allEntries = value;
        },
        get tokenDf() {
            return tokenDf;
        },
        set tokenDf(value) {
            tokenDf = value;
        },
        get avgDocLen() {
            return avgDocLen;
        },
        set avgDocLen(value) {
            avgDocLen = value;
        },
        listPacks,
        lastSearchBySession,
    };
}
function createHelpPacks({ docsDir, reload }) {
    function savePackFile({ fileName, content }) {
        const safeName = sanitizeDocFileName(fileName);
        const rawStr = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
        if (Buffer.byteLength(rawStr, 'utf8') > MAX_DOC_FILE_BYTES) {
            throw new Error('词典包体积不能超过 2MB');
        }
        const parsed = parsePack(rawStr, safeName);
        const pack = parseDocPackObject(parsed, safeName);
        fs.mkdirSync(docsDir, { recursive: true });
        const target = path.join(docsDir, safeName);
        const tmp = `${target}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, rawStr, 'utf8');
        fs.renameSync(tmp, target);
        reload();
        return {
            id: safeName,
            fileName: safeName,
            title: pack.title,
            group: pack.group,
            builtin: false,
            entryCount: pack.entries.length,
        };
    }
    function deletePackFile(idOrName) {
        const raw = String(idOrName || '').trim();
        if (!raw || raw === '__builtin__' || raw === 'builtin-coc7-dnd5e') {
            throw new Error('内置核心速查词典不可删除');
        }
        const safeName = sanitizeDocFileName(raw);
        const target = path.join(docsDir, safeName);
        try {
            fs.unlinkSync(target);
        }
        catch (cause) {
            if (cause.code === 'ENOENT')
                return false;
            throw cause;
        }
        reload();
        return true;
    }
    return { savePackFile, deletePackFile };
}
function createHelpSearch(store) {
    function search(rawInput = '', { defaultGroup = '', limit = 6 } = {}) {
        const { group: explicitGroup, query } = parseGroupFilterFromQuery(rawInput);
        const qLow = query.toLowerCase().trim();
        if (!qLow) {
            return {
                query: '',
                groupFilter: explicitGroup,
                totalDocs: store.allEntries.length,
                bestDirect: false,
                hits: [],
            };
        }
        const qTokens = extractSearchTokens(qLow);
        const N = Math.max(1, store.allEntries.length);
        const k1 = 1.4;
        const b = 0.75;
        const prefGroup = explicitGroup || (defaultGroup === 'dnd5e' ? 'dnd5e' : defaultGroup.startsWith('coc') ? 'coc7' : '');
        const scored = [];
        for (const entry of store.allEntries) {
            if (explicitGroup && entry.group !== explicitGroup)
                continue;
            let score = 0;
            if (entry.titleLow === qLow) {
                score += 150;
            }
            else if (entry.aliasesLow.includes(qLow)) {
                score += 135;
            }
            else if (entry.titleLow.startsWith(qLow)) {
                score += 88;
            }
            else if (entry.titleLow.includes(qLow) || qLow.includes(entry.titleLow)) {
                score += 66;
            }
            else if (entry.aliasesLow.some((a) => a.includes(qLow) || qLow.includes(a))) {
                score += 54;
            }
            if (entry.tagsLow.some((t) => t === qLow || t.includes(qLow))) {
                score += 26;
            }
            if (entry.contentLow.includes(qLow)) {
                score += 22;
            }
            for (const tok of qTokens) {
                if (!entry.tokenSet.has(tok))
                    continue;
                const df = store.tokenDf.get(tok) || 1;
                const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
                const normDenom = 1 + k1 * (1 - b + b * (entry.docLen / store.avgDocLen));
                const bm = idf * ((k1 + 1) / normDenom);
                const fieldBoost = entry.titleLow.includes(tok)
                    ? 2.6
                    : entry.aliasesLow.some((a) => a.includes(tok))
                        ? 2.0
                        : 1.0;
                score += bm * 8 * fieldBoost;
            }
            if (score <= 0)
                continue;
            // 自定义词典包与当前群规则体系轻微优先加权（同名词条优先自定义包）
            if (entry.packId !== '__builtin__')
                score += 4;
            if (!explicitGroup && prefGroup && entry.group === prefGroup)
                score += 3;
            scored.push({
                id: entry.id,
                title: entry.title,
                group: entry.group,
                packTitle: entry.packTitle,
                aliases: entry.aliases,
                tags: entry.tags,
                content: entry.content,
                score: Math.round(score * 100) / 100,
            });
        }
        scored.sort((a, bItem) => bItem.score - a.score);
        const hits = scored.slice(0, Math.max(1, Math.min(15, Number(limit) || 6)));
        const bestDirect = hits.length === 1 ||
            (hits.length >= 2 && hits[0].score >= 95 && hits[0].score >= hits[1].score * 1.42);
        return {
            query,
            groupFilter: explicitGroup,
            totalDocs: store.allEntries.length,
            bestDirect,
            hits,
        };
    }
    return { search };
}
export function createTrpgHelpDocManager(stateDir) {
    const store = createHelpIndex(stateDir);
    const helpPacks = createHelpPacks(store);
    const helpSearch = createHelpSearch(store);
    const { listPacks, reload, lastSearchBySession } = store;
    const { savePackFile, deletePackFile } = helpPacks;
    const { search } = helpSearch;
    function formatEntryDetail(hit) {
        const badge = hit.group ? `[${hit.group.toUpperCase()}] ` : '';
        const aliasNote = Array.isArray(hit.aliases) && hit.aliases.length
            ? `（别名：${hit.aliases.slice(0, 4).join(' / ')}）`
            : '';
        return `📖 ${badge}【${hit.title}】${aliasNote}\n${hit.content}`;
    }
    function handleFindCommand(rawArgs = '', { sessionKey = '', defaultGroup = '', isOwner = false } = {}) {
        const arg = String(rawArgs || '').trim();
        if (!arg || /^(?:help|list|info)$/i.test(arg)) {
            const packs = listPacks();
            const total = packs.reduce((acc, p) => acc + (p.entryCount || 0), 0);
            return {
                handled: true,
                publicReply: [
                    `📖 海豹兼容跑团速查词典（共装载 ${packs.length} 个词库 · ${total} 条规则）：`,
                    '• .find <关键词>（或 .help <词条>）：检索技能、法术、状态与疯狂规则（如 .find 火球术、.find 孤注一掷）',
                    '• .find coc <关键词> / .find dnd <关键词>：限定规则体系检索',
                    '• .find #<序号>：展开上一次多结果检索中的指定条目',
                ].join('\n'),
            };
        }
        if (/^reload$/i.test(arg)) {
            if (!isOwner) {
                return { handled: true, publicReply: '⚠️ 仅骰主/管理员可执行 .find reload 热重载词典库。' };
            }
            const packs = reload();
            const total = packs.reduce((acc, p) => acc + (p.entryCount || 0), 0);
            return {
                handled: true,
                publicReply: `📖 已热重载跑团词典库：共 ${packs.length} 个词库，${total} 条词条。`,
            };
        }
        const pickMatch = /^#?(\d{1,2})$/.exec(arg);
        if (pickMatch && sessionKey && lastSearchBySession.has(sessionKey)) {
            const idx = Number(pickMatch[1]) - 1;
            const prevHits = lastSearchBySession.get(sessionKey) || [];
            if (prevHits[idx]) {
                return { handled: true, publicReply: formatEntryDetail(prevHits[idx]) };
            }
        }
        const res = search(arg, { defaultGroup, limit: 6 });
        if (!res.hits.length) {
            return {
                handled: true,
                publicReply: `📖 未检索到与「${arg}」匹配的规则词条（当前共 ${res.totalDocs} 条内置/扩展词条，可尝试缩短关键词如 .find 火球 或 .find 濒死）。`,
            };
        }
        if (sessionKey) {
            lastSearchBySession.set(sessionKey, res.hits);
            if (lastSearchBySession.size > 200) {
                const oldest = lastSearchBySession.keys().next().value;
                if (oldest)
                    lastSearchBySession.delete(oldest);
            }
        }
        if (res.bestDirect) {
            const moreHint = res.hits.length > 1
                ? `\n💡 其他近似词条：${res.hits
                    .slice(1, 4)
                    .map((h, i) => `#${i + 2} ${h.title}`)
                    .join(' · ')}（发 .find #序号 查看）`
                : '';
            return {
                handled: true,
                publicReply: `${formatEntryDetail(res.hits[0])}${moreHint}`,
            };
        }
        const rows = res.hits.map((h, i) => {
            const snippet = h.content.replace(/\s+/g, ' ').slice(0, 52);
            return `#${i + 1} [${h.group.toUpperCase()}] ${h.title} — ${snippet}${h.content.length > 52 ? '…' : ''}`;
        });
        return {
            handled: true,
            publicReply: [
                `📖 检索「${res.query}」命中 ${res.hits.length} 条规则（发送 .find #序号 或精确词条名查看全文）：`,
                ...rows,
            ].join('\n'),
        };
    }
    return {
        reload,
        listPacks,
        savePackFile,
        deletePackFile,
        search,
        handleFindCommand,
    };
}
