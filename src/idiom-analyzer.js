import { lookupIdiomOnline, ONLINE_TIMEOUT_MS } from './v5/idiom-online.js';
export { clearIdiomOnlineCache, lookupIdiomOnline, parseZdicHtml } from './v5/idiom-online.js';
import { fallbackChannel } from './runtime-error-telemetry.js';
export { createIdiomHistoryStore } from './v5/idiom-history.js';
/**
 * 内置「扩展与玩法 · 成语解析」核心模块 (src/idiom-analyzer.js)
 *
 * - 离线词典：复用 pwxcoo/chinese-xinhua 精简版（30,895 条）
 * - 在线补充：本地未收录或缺少现代例句时可自动查询汉典（zdic.net，严格 2.3s 超时与防反爬页判断）
 * - 分流策略：主人 / 白名单用户直唤大模型输出口语化释义与现代样句（未收录引导联网核实）；其余用户 0-Token 秒回
 * - 管理命令：支持主人在聊天中 /成语加白 @某人、/成语移白 @某人、/成语白名单 实时写回 config.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { IDIOM_COUNT, getIdiomMap } from './idiom-data.mjs';
export { IDIOM_COUNT };
const DEFAULT_LLM_STYLE = '用自然口语化、接地气的方式解释，像给朋友聊天一样；可适当带轻微调侃或劝人意味（如合适），同时保证核心含义准确不跑偏。';
const MAX_CUSTOM_IDIOM_ENTRIES = 100_000;
const CUSTOM_DICT_MODES = new Set(['merge', 'replace']);
export const BUILTIN_IDIOM_DICT_SOURCE = Object.freeze({
    name: 'pwxcoo/chinese-xinhua',
    license: 'MIT',
    url: 'https://github.com/pwxcoo/chinese-xinhua',
    count: IDIOM_COUNT,
});
const customDictState = {
    filePath: '',
    fileName: '',
    mode: 'merge',
    updatedAt: 0,
    entries: Object.create(null),
    count: 0,
};
let activeMapCache = null;
function invalidateActiveMapCache() {
    activeMapCache = null;
}
function getActiveIdiomMap() {
    if (customDictState.count === 0)
        return getIdiomMap();
    if (customDictState.mode === 'replace')
        return customDictState.entries;
    if (!activeMapCache) {
        activeMapCache = Object.assign(Object.create(null), getIdiomMap(), customDictState.entries);
    }
    return activeMapCache;
}
function isRecord(x) {
    return !!x && typeof x === 'object' && !Array.isArray(x);
}
function normalizeCustomEntryTuple(raw) {
    if (Array.isArray(raw)) {
        return [
            String(raw[0] ?? '')
                .trim()
                .slice(0, 120),
            String(raw[1] ?? '')
                .trim()
                .slice(0, 1200),
            String(raw[2] ?? '')
                .trim()
                .slice(0, 600),
            String(raw[3] ?? '')
                .trim()
                .slice(0, 800),
        ];
    }
    if (isRecord(raw)) {
        return [
            String(raw.pinyin ?? raw.py ?? '')
                .trim()
                .slice(0, 120),
            String(raw.explanation ?? raw.def ?? raw.meaning ?? raw.desc ?? '')
                .trim()
                .slice(0, 1200),
            String(raw.derivation ?? raw.origin ?? raw.source ?? '')
                .trim()
                .slice(0, 600),
            String(raw.example ?? raw.sample ?? raw.sentence ?? '')
                .trim()
                .slice(0, 800),
        ];
    }
    if (typeof raw === 'string') {
        return ['', raw.trim().slice(0, 1200), '', ''];
    }
    return null;
}
export function parseCustomIdiomDataset(rawData) {
    let parsed = rawData;
    if (typeof rawData === 'string') {
        const trimmed = rawData.replace(/^\uFEFF/, '').trim();
        if (!trimmed) {
            return {
                ok: false,
                entries: Object.create(null),
                count: 0,
                skipped: 0,
                error: '上传的数据为空',
            };
        }
        try {
            parsed = JSON.parse(trimmed);
        }
        catch (err) {
            return {
                ok: false,
                entries: Object.create(null),
                count: 0,
                skipped: 0,
                error: `JSON 解析失败：${err instanceof Error ? err.message : err}`,
            };
        }
    }
    if (!parsed || typeof parsed !== 'object') {
        return {
            ok: false,
            entries: Object.create(null),
            count: 0,
            skipped: 0,
            error: '数据源必须是 JSON 数组或对象映射',
        };
    }
    // 支持包装对象：{ items / idioms / data / entries: ... }
    if (!Array.isArray(parsed)) {
        for (const wrapperKey of ['items', 'idioms', 'data', 'entries']) {
            const candidate = parsed[wrapperKey];
            if (Array.isArray(candidate) ||
                (candidate && typeof candidate === 'object' && Object.keys(parsed).length <= 6)) {
                if (wrapperKey === 'entries' ||
                    Array.isArray(candidate) ||
                    (candidate && typeof candidate === 'object')) {
                    const looksLikeWrapper = Object.keys(parsed).every((k) => [
                        'version',
                        'fileName',
                        'mode',
                        'updatedAt',
                        'source',
                        'license',
                        'count',
                        'items',
                        'idioms',
                        'data',
                        'entries',
                    ].includes(k));
                    if (looksLikeWrapper) {
                        parsed = candidate;
                        break;
                    }
                }
            }
        }
    }
    const entries = Object.create(null);
    let count = 0;
    let skipped = 0;
    const pushEntry = (rawWord, rawValue) => {
        if (count >= MAX_CUSTOM_IDIOM_ENTRIES) {
            skipped += 1;
            return;
        }
        const word = String(rawWord ?? '').trim();
        const len = [...word].length;
        if (!word ||
            len < 1 ||
            len > 20 ||
            word === '__proto__' ||
            word === 'constructor' ||
            word === 'prototype') {
            skipped += 1;
            return;
        }
        const tuple = normalizeCustomEntryTuple(rawValue);
        if (!tuple || (!tuple[0] && !tuple[1] && !tuple[3])) {
            skipped += 1;
            return;
        }
        if (!Object.prototype.hasOwnProperty.call(entries, word))
            count += 1;
        entries[word] = tuple;
    };
    if (Array.isArray(parsed)) {
        for (const item of parsed) {
            if (!item || typeof item !== 'object') {
                skipped += 1;
                continue;
            }
            const word = item.word ?? item.idiom ?? item.term ?? item.name ?? '';
            pushEntry(word, item);
        }
    }
    else if (parsed && typeof parsed === 'object') {
        for (const [word, val] of Object.entries(parsed)) {
            pushEntry(word, val);
        }
    }
    else {
        return {
            ok: false,
            entries: Object.create(null),
            count: 0,
            skipped: 0,
            error: '无法识别的数据源结构',
        };
    }
    if (count === 0) {
        return {
            ok: false,
            entries: Object.create(null),
            count: 0,
            skipped,
            error: '未解析出有效成语词条，请确认包含 word/explanation 或 { "成语": [拼音, 释义, 出处, 例句] }',
        };
    }
    return { ok: true, entries, count, skipped, error: '' };
}
export function getIdiomDictMeta() {
    const builtinCount = IDIOM_COUNT;
    const customEnabled = customDictState.count > 0;
    let totalCount = builtinCount;
    if (customEnabled) {
        if (customDictState.mode === 'replace') {
            totalCount = customDictState.count;
        }
        else {
            totalCount = Object.keys(getActiveIdiomMap()).length;
        }
    }
    return {
        builtinCount,
        builtinSource: BUILTIN_IDIOM_DICT_SOURCE.name,
        builtinLicense: BUILTIN_IDIOM_DICT_SOURCE.license,
        builtinUrl: BUILTIN_IDIOM_DICT_SOURCE.url,
        customEnabled,
        customFileName: customEnabled ? customDictState.fileName : '',
        customCount: customDictState.count,
        customMode: customDictState.mode,
        customUpdatedAt: customEnabled ? customDictState.updatedAt : 0,
        totalCount,
    };
}
export function initCustomIdiomDict(filePath) {
    if (filePath)
        customDictState.filePath = String(filePath);
    const target = customDictState.filePath;
    customDictState.entries = Object.create(null);
    customDictState.count = 0;
    customDictState.fileName = '';
    customDictState.mode = 'merge';
    customDictState.updatedAt = 0;
    invalidateActiveMapCache();
    if (!target || !fs.existsSync(target)) {
        return getIdiomDictMeta();
    }
    try {
        const raw = JSON.parse(fs.readFileSync(target, 'utf8').replace(/^\uFEFF/, ''));
        const parsed = parseCustomIdiomDataset(raw?.entries ?? raw);
        if (parsed.ok) {
            customDictState.entries = parsed.entries;
            customDictState.count = parsed.count;
            customDictState.fileName = String(raw?.fileName || path.basename(target)).slice(0, 120);
            customDictState.mode = CUSTOM_DICT_MODES.has(String(raw?.mode)) ? String(raw.mode) : 'merge';
            customDictState.updatedAt = Number(raw?.updatedAt) || 0;
            invalidateActiveMapCache();
        }
    }
    catch (cause) {
        fallbackChannel.publish('idiom-analyzer:lookup:initCustomIdiomDict.parse', cause);
    }
    return getIdiomDictMeta();
}
export function saveCustomIdiomDict({ filePath = '', rawData, fileName = 'custom-idioms.json', mode = 'merge', } = {}) {
    const target = String(filePath || customDictState.filePath || '').trim();
    if (!target) {
        return { ok: false, error: '未指定自定义词典保存路径' };
    }
    const cleanMode = CUSTOM_DICT_MODES.has(String(mode)) ? String(mode) : 'merge';
    const cleanFileName = path.basename(String(fileName || 'custom-idioms.json').trim()).slice(0, 120) || 'custom-idioms.json';
    const parsed = parseCustomIdiomDataset(rawData);
    if (!parsed.ok) {
        return { ok: false, error: parsed.error, skipped: parsed.skipped };
    }
    const updatedAt = Date.now();
    const payload = {
        version: 1,
        fileName: cleanFileName,
        mode: cleanMode,
        updatedAt,
        entries: parsed.entries,
    };
    atomicWriteCompactJsonFile(target, payload);
    customDictState.filePath = target;
    customDictState.fileName = cleanFileName;
    customDictState.mode = cleanMode;
    customDictState.updatedAt = updatedAt;
    customDictState.entries = parsed.entries;
    customDictState.count = parsed.count;
    invalidateActiveMapCache();
    return {
        ok: true,
        count: parsed.count,
        skipped: parsed.skipped,
        meta: getIdiomDictMeta(),
    };
}
export function clearCustomIdiomDict(filePath = '') {
    const target = String(filePath || customDictState.filePath || '').trim();
    if (target) {
        try {
            fs.unlinkSync(target);
        }
        catch (cause) {
            if (cause.code !== 'ENOENT') {
                fallbackChannel.publish('idiom-analyzer:cleanup:clearCustomIdiomDict.unlinkSync', cause);
            }
        }
    }
    customDictState.entries = Object.create(null);
    customDictState.count = 0;
    customDictState.fileName = '';
    customDictState.mode = 'merge';
    customDictState.updatedAt = 0;
    invalidateActiveMapCache();
    return { ok: true, meta: getIdiomDictMeta() };
}
export const DEFAULT_IDIOM_ANALYZER_CONFIG = Object.freeze({
    enabled: true,
    triggerKeywords: ['查成语', '成语解析', '这个成语是什么意思'],
    allowGroups: [],
    llmWhitelist: [],
    ownerAlwaysLlm: true,
    ownerSlashUseLlm: true,
    enableOnlineLookup: true,
    showDerivation: true,
    packAsForward: false,
    replyPrefix: '',
    llmStyle: DEFAULT_LLM_STYLE,
});
function parseStringList(raw) {
    const arr = Array.isArray(raw) ? raw : String(raw ?? '').split(/[\r\n,，;；、]+/);
    const seen = new Set();
    const out = [];
    for (const item of arr) {
        const s = String(item ?? '').trim();
        if (!s || seen.has(s))
            continue;
        seen.add(s);
        out.push(s);
    }
    return out;
}
function parseNumericIdList(raw) {
    const arr = Array.isArray(raw) ? raw : String(raw ?? '').split(/[\r\n,，;；、\s]+/);
    const seen = new Set();
    const out = [];
    for (const item of arr) {
        const id = String(item ?? '')
            .replace(/[^\d]/g, '')
            .trim();
        if (!id || seen.has(id))
            continue;
        seen.add(id);
        out.push(id);
    }
    return out;
}
export function normalizeIdiomAnalyzerConfig(raw = {}, prev = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const base = prev && typeof prev === 'object' ? prev : DEFAULT_IDIOM_ANALYZER_CONFIG;
    const triggerKeywords = src.triggerKeywords !== undefined
        ? parseStringList(src.triggerKeywords)
        : parseStringList(base.triggerKeywords ?? DEFAULT_IDIOM_ANALYZER_CONFIG.triggerKeywords);
    const allowGroups = src.allowGroups !== undefined
        ? parseNumericIdList(src.allowGroups)
        : parseNumericIdList(base.allowGroups ?? []);
    const llmWhitelist = src.llmWhitelist !== undefined
        ? parseNumericIdList(src.llmWhitelist)
        : parseNumericIdList(base.llmWhitelist ?? []);
    const pickBool = (key, fallback) => src[key] !== undefined ? Boolean(src[key]) : base[key] !== undefined ? Boolean(base[key]) : fallback;
    const rawStyle = src.llmStyle !== undefined ? String(src.llmStyle ?? '').trim() : String(base.llmStyle ?? '').trim();
    const rawPrefix = src.replyPrefix !== undefined
        ? String(src.replyPrefix ?? '').trim()
        : String(base.replyPrefix ?? '').trim();
    return {
        enabled: pickBool('enabled', DEFAULT_IDIOM_ANALYZER_CONFIG.enabled),
        triggerKeywords: triggerKeywords.length > 0
            ? triggerKeywords.slice(0, 30)
            : [...DEFAULT_IDIOM_ANALYZER_CONFIG.triggerKeywords],
        allowGroups: allowGroups.slice(0, 200),
        llmWhitelist: llmWhitelist.slice(0, 500),
        ownerAlwaysLlm: pickBool('ownerAlwaysLlm', DEFAULT_IDIOM_ANALYZER_CONFIG.ownerAlwaysLlm),
        ownerSlashUseLlm: pickBool('ownerSlashUseLlm', DEFAULT_IDIOM_ANALYZER_CONFIG.ownerSlashUseLlm),
        enableOnlineLookup: pickBool('enableOnlineLookup', DEFAULT_IDIOM_ANALYZER_CONFIG.enableOnlineLookup),
        showDerivation: pickBool('showDerivation', DEFAULT_IDIOM_ANALYZER_CONFIG.showDerivation),
        packAsForward: pickBool('packAsForward', DEFAULT_IDIOM_ANALYZER_CONFIG.packAsForward),
        replyPrefix: rawPrefix.slice(0, 80),
        llmStyle: (rawStyle || DEFAULT_LLM_STYLE).slice(0, 500),
    };
}
export function stripLeadingAtMentions(raw) {
    let s = String(raw ?? '').trim();
    while (/^@[^\s/]+(?:\s+|(?=\/))/.test(s)) {
        s = s.replace(/^@[^\s/]+(?:\s+|(?=\/))/, '').trimStart();
    }
    return s.trim();
}
export function cleanCandidateWord(raw) {
    let s = stripLeadingAtMentions(raw);
    if (!s)
        return '';
    s = s.replace(/^[\s:：,，.。!！?？“”"'‘’「」『』《》【】\[\]()（）·\-—]+/, '');
    s = s.replace(/[\s:：,，.。!！?？“”"'‘’「」『』《》【】\[\]()（）·\-—]+$/, '');
    s = s.replace(/(?:这个|该|此)?成语(?:是)?(?:什么|啥)?意思.*$/, '');
    s = s.replace(/(?:是)?(?:什么|啥)意思.*$/, '');
    s = s.replace(/(?:怎么|如何)(?:读|解释|理解|用).*$/, '');
    s = s.replace(/(?:的)?(?:解释|释义|出处|读音|拼音|例句|样句).*$/, '');
    s = s.replace(/^(?:请|帮我|给我|请问|帮忙)?(?:查一下|查一查|查查|查询|查|解释一下|解释下|解释|解析一下|解析下|解析|科普一下|科普|讲讲|说说|什么是)/, '');
    s = s.replace(/^[\s:：,，.。!！?？“”"'‘’「」『』《》【】\[\]()（）]+/, '');
    s = s.replace(/[\s:：,，.。!！?？“”"'‘’「」『』《》【】\[\]()（）]+$/, '');
    return s;
}
function isPlausibleIdiomToken(word) {
    if (!word)
        return false;
    const len = [...word].length;
    if (len < 2 || len > 12)
        return false;
    return /^[\u4e00-\u9fff·，,]+$/.test(word);
}
function isStrictShortIdiomCandidate(word) {
    if (!isPlausibleIdiomToken(word))
        return false;
    const len = [...word].length;
    if (len > 8)
        return false;
    if (/[了的过着吗嘛啊呀呢吧啦哈哦嗯这那我你他她它咱帮看]/u.test(word))
        return false;
    if (/(?:今天|明天|昨天|天气|帮我|看看|这个|那个)/.test(word))
        return false;
    return true;
}
function findIdiomInText(text) {
    const s = String(text ?? '');
    if (!s)
        return '';
    const map = getActiveIdiomMap();
    const spans = s.match(/[\u4e00-\u9fff]{3,}/g) || [];
    let best = '';
    for (const span of spans) {
        const chars = [...span];
        const maxLen = Math.min(12, chars.length);
        for (let len = maxLen; len >= 3; len -= 1) {
            for (let i = 0; i <= chars.length - len; i += 1) {
                const sub = chars.slice(i, i + len).join('');
                if (map[sub]) {
                    if (len > [...best].length)
                        best = sub;
                }
            }
            if (best && [...best].length >= len)
                break;
        }
    }
    return best;
}
function extractQuotedTextFromRaw(rawText) {
    const m = String(rawText ?? '').match(/\[引用\s+[^\]]*?[:：]([^\]]+)\]/);
    return m ? m[1].trim() : '';
}
export function isIdiomLlmAllowed({ userId = '', isOwner = false, config = DEFAULT_IDIOM_ANALYZER_CONFIG, } = {}) {
    const cfg = normalizeIdiomAnalyzerConfig(config);
    if (cfg.ownerAlwaysLlm !== false && isOwner === true)
        return true;
    const uid = String(userId ?? '')
        .replace(/[^\d]/g, '')
        .trim();
    if (!uid)
        return false;
    return cfg.llmWhitelist.includes(uid);
}
export function parseIdiomAdminCommand({ plainContent = '', rawMessage = [], selfId = '', } = {}) {
    const text = stripLeadingAtMentions(plainContent);
    if (!text)
        return null;
    const m = text.match(/^\/成语(加白|移白|白名单)(?:\s+([\s\S]*))?$/u);
    if (!m)
        return null;
    const sub = m[1];
    const args = String(m[2] || '').trim();
    const action = sub === '加白' ? 'add' : sub === '移白' ? 'remove' : 'list';
    const selfStr = String(selfId ?? '').trim();
    const seen = new Set();
    const qqIds = [];
    const pushId = (rawId) => {
        const clean = String(rawId ?? '').trim();
        if (!/^\d{5,15}$/.test(clean))
            return;
        if (selfStr && clean === selfStr)
            return;
        if (seen.has(clean))
            return;
        seen.add(clean);
        qqIds.push(clean);
    };
    if (Array.isArray(rawMessage)) {
        for (const seg of rawMessage) {
            if (seg?.type !== 'at')
                continue;
            const target = String(seg.data?.qq ?? '').trim();
            if (!target || target === 'all')
                continue;
            pushId(target);
        }
    }
    const textIds = args.match(/\d{5,15}/g) || [];
    for (const tid of textIds)
        pushId(tid);
    return { action, qqIds, rawArgs: args };
}
function isGroupAllowedByIdiomConfig(sessionKey, cfg, ignoreGate) {
    if (ignoreGate)
        return true;
    const key = String(sessionKey || '').trim();
    const m = key.match(/^(?:qq|wechat):group:(.+)$/);
    if (!m)
        return true;
    const allow = Array.isArray(cfg.allowGroups) ? cfg.allowGroups : [];
    if (!allow.length)
        return true;
    return allow.includes(m[1]);
}
export function detectIdiomTrigger({ plainContent = '', textContent = '', quotedText = '', config = DEFAULT_IDIOM_ANALYZER_CONFIG, sessionKey = '', isOwner = false, userId = '', atOnly = false, explicitAtBot = false, ignoreGate = false, } = {}) {
    const cfg = normalizeIdiomAnalyzerConfig(config);
    if (!ignoreGate && !cfg.enabled) {
        return { triggered: false, mode: '', word: '', matchedBy: '', useLlm: false, reason: 'disabled' };
    }
    if (!isGroupAllowedByIdiomConfig(sessionKey, cfg, ignoreGate)) {
        return {
            triggered: false,
            mode: '',
            word: '',
            matchedBy: '',
            useLlm: false,
            reason: 'group_not_allowed',
        };
    }
    const cleanText = stripLeadingAtMentions(plainContent);
    if (!cleanText) {
        return { triggered: false, mode: '', word: '', matchedBy: '', useLlm: false, reason: 'empty' };
    }
    // 避免管理命令被当成成语查询
    if (/^\/成语(?:加白|移白|白名单)(?:\s|$)/u.test(cleanText)) {
        return {
            triggered: false,
            mode: '',
            word: '',
            matchedBy: '',
            useLlm: false,
            reason: 'admin_command',
        };
    }
    const allowedLlm = isIdiomLlmAllowed({ userId, isOwner, config: cfg });
    const buildResult = (mode, word, matchedBy) => ({
        triggered: true,
        mode,
        word,
        matchedBy,
        useLlm: allowedLlm && (mode !== 'slash' || cfg.ownerSlashUseLlm !== false),
        reason: 'matched',
    });
    // 1. 斜杠命令：/成语 <词> 或 /成语<词>（无论是否 atOnly 均直接触发）
    const slashMatch = cleanText.match(/^\/(?:成语|idiom)(?:\s+([\s\S]*)|([\u4e00-\u9fff·]{2,12}))?$/iu);
    if (slashMatch) {
        const rawArg = String(slashMatch[1] || slashMatch[2] || '').trim();
        const cleaned = cleanCandidateWord(rawArg);
        if (!cleaned) {
            return {
                triggered: true,
                mode: 'slash',
                word: '',
                matchedBy: '/成语',
                useLlm: false,
                reason: 'help',
            };
        }
        return buildResult('slash', cleaned, '/成语');
    }
    const map = getActiveIdiomMap();
    const keywords = [...cfg.triggerKeywords].sort((a, b) => b.length - a.length);
    const effQuote = String(quotedText || '').trim() || extractQuotedTextFromRaw(textContent);
    // 2. 配置触发词（关键词前后或引用消息中提取成语）
    for (const kw of keywords) {
        const idx = cleanText.indexOf(kw);
        if (idx === -1)
            continue;
        const beforeRaw = cleanText.slice(0, idx);
        const afterRaw = cleanText.slice(idx + kw.length);
        const before = beforeRaw.trim();
        const after = afterRaw.trim();
        const isMeaningKw = /什么|啥意思|意思/.test(kw);
        if (after) {
            const inAfter = findIdiomInText(after);
            if (inAfter)
                return buildResult('keyword', inAfter, kw);
            const fromAfter = cleanCandidateWord(after);
            if (fromAfter && (map[fromAfter] || isStrictShortIdiomCandidate(fromAfter))) {
                return buildResult('keyword', fromAfter, kw);
            }
        }
        if (before) {
            const inBefore = findIdiomInText(before);
            if (inBefore)
                return buildResult('keyword', inBefore, kw);
            const fromBefore = cleanCandidateWord(before);
            const hasBeforeSep = /[\s:：,，」』”"')）]$/.test(beforeRaw);
            if (fromBefore &&
                (map[fromBefore] || ((isMeaningKw || hasBeforeSep) && isStrictShortIdiomCandidate(fromBefore)))) {
                return buildResult('keyword', fromBefore, kw);
            }
        }
        if (effQuote) {
            const inQuote = findIdiomInText(effQuote);
            if (inQuote)
                return buildResult('keyword', inQuote, kw);
        }
        return {
            triggered: false,
            mode: '',
            word: '',
            matchedBy: kw,
            useLlm: false,
            reason: 'keyword_without_candidate',
        };
    }
    // 3. 纯词典自然问句：<dict-idiom>是什么意思（atOnly 群须显式 @ 机器人）
    if (!atOnly || explicitAtBot) {
        const meaningMatch = cleanText.match(/^([\u4e00-\u9fff]{3,12}?)(?:是)?(?:什么|啥)意思[呀啊呢嘛吗?？。!！]*$/);
        if (meaningMatch) {
            const candidate = meaningMatch[1].trim();
            if (map[candidate]) {
                return buildResult('natural', candidate, 'natural-meaning');
            }
        }
    }
    return { triggered: false, mode: '', word: '', matchedBy: '', useLlm: false, reason: 'no_match' };
}
export function lookupIdiomLocal(word) {
    const w = String(word ?? '').trim();
    if (!w)
        return null;
    if (customDictState.count > 0 && Object.prototype.hasOwnProperty.call(customDictState.entries, w)) {
        const tuple = customDictState.entries[w];
        return {
            word: w,
            pinyin: String(tuple[0] || '').trim(),
            explanation: String(tuple[1] || '').trim(),
            derivation: String(tuple[2] || '').trim(),
            example: String(tuple[3] || '').trim(),
            source: 'custom',
            exampleIsClassical: Boolean(tuple[3] && /[★《》]/.test(tuple[3])),
        };
    }
    if (customDictState.count > 0 && customDictState.mode === 'replace')
        return null;
    const builtinMap = getIdiomMap();
    if (!Object.prototype.hasOwnProperty.call(builtinMap, w))
        return null;
    const tuple = builtinMap[w];
    if (!tuple)
        return null;
    return {
        word: w,
        pinyin: String(tuple[0] || '').trim(),
        explanation: String(tuple[1] || '').trim(),
        derivation: String(tuple[2] || '').trim(),
        example: String(tuple[3] || '').trim(),
        source: 'local',
        exampleIsClassical: Boolean(tuple[3] && /[★《》]/.test(tuple[3])),
    };
}
export async function resolveIdiomEntry(word, { enableOnline = true, timeoutMs = ONLINE_TIMEOUT_MS, fetchImpl = fetch, useCache } = {}) {
    const local = lookupIdiomLocal(word);
    const needsOnline = Boolean(enableOnline) && (!local || !local.example || local.exampleIsClassical);
    if (!needsOnline)
        return local;
    const online = await lookupIdiomOnline(word, { timeoutMs, fetchImpl, useCache });
    if (!online)
        return local;
    if (!local)
        return online;
    const useOnlineExample = Boolean(online.example) && (!local.example || (local.exampleIsClassical && !online.exampleIsClassical));
    return {
        word: local.word,
        pinyin: local.pinyin || online.pinyin,
        explanation: local.explanation || online.explanation,
        derivation: local.derivation || online.derivation,
        example: useOnlineExample ? online.example : local.example || online.example,
        source: 'local+zdic',
        exampleIsClassical: useOnlineExample ? online.exampleIsClassical : local.exampleIsClassical,
    };
}
function normalizeExampleDisplay(word, example) {
    let s = String(example ?? '').trim();
    if (!s)
        return '';
    s = s.replace(/[～~]/g, word);
    s = s.replace(/\s*[★◎]\s*/g, ' —— ');
    return s;
}
export function formatLocalIdiomReply(entry, { showDerivation = true, prefix = '' } = {}) {
    const cleanPrefix = String(prefix ?? '').trim();
    const lines = [];
    const title = entry.pinyin ? `📖 ${entry.word}（${entry.pinyin}）` : `📖 ${entry.word}`;
    lines.push(cleanPrefix ? `${cleanPrefix}\n${title}` : title);
    lines.push('');
    lines.push('【释义】');
    lines.push(entry.explanation || '暂无释义');
    if (showDerivation && entry.derivation) {
        lines.push('【出处】');
        lines.push(entry.derivation);
    }
    lines.push('【样句】');
    lines.push(entry.example ? normalizeExampleDisplay(entry.word, entry.example) : '暂无例句');
    return lines.join('\n');
}
export function formatIdiomNotFoundReply(word, { prefix = '' } = {}) {
    const cleanPrefix = String(prefix ?? '').trim();
    const msg = `📖 未查到「${word}」的解析（本地词典与汉典在线均未收录）。`;
    return cleanPrefix ? `${cleanPrefix}\n${msg}` : msg;
}
export function formatIdiomHelpText(config = DEFAULT_IDIOM_ANALYZER_CONFIG) {
    const cfg = normalizeIdiomAnalyzerConfig(config);
    const kws = cfg.triggerKeywords.join(' / ');
    return [
        '📖 成语解析使用说明',
        '• 斜杠命令：/成语 自作多情',
        '• 白名单管理（主人）：/成语加白 @某人 或 QQ号、/成语移白 @某人 或 QQ号、/成语白名单',
        `• 自然语言触发词：${kws}`,
        `• 离线词典：已内置 ${IDIOM_COUNT.toLocaleString('en-US')} 条成语`,
        '• 白名单用户与主人默认走大模型输出口语化释义与现代样句（缺失时联网核实）；其余用户走 0-Token 本地词典 + 汉典补充秒回。',
    ].join('\n');
}
export function buildIdiomLlmDirective({ word, entry = null, config = DEFAULT_IDIOM_ANALYZER_CONFIG, sender = '群友', } = {}) {
    const cfg = normalizeIdiomAnalyzerConfig(config);
    const styleGuide = cfg.llmStyle || DEFAULT_LLM_STYLE;
    const parts = [
        `${sender}正在查询成语「${word}」。请严格按纯文本逐行格式回复（不要使用 Markdown 加粗/标题符号），不要寒暄跑题。标题后空一行，【释义】/【出处】/【样句】必须各自单独成行，不要连写在上一句末尾。整条解析必须放在单个气泡内一次性完整输出，严禁使用 || 拆分成多条消息，也不要附带表情包。`,
        `输出格式：`,
        cfg.replyPrefix ? cfg.replyPrefix : '',
        `📖 ${word}（准确带声调拼音）`,
        '',
        '【释义】',
        styleGuide,
        cfg.showDerivation ? '【出处】\n（若确有可靠出处请简要写明；无把握可省略此段）' : '',
        '【样句】',
        `写一条自然、现代、贴近日常生活的完整例句（包含「${word}」）。`,
    ];
    if (entry) {
        const refLines = [
            '\n以下是词典参考（请以拼音和核心意思为准，用口语重新表达【释义】并原创一条现代【样句】）：',
        ];
        if (entry.pinyin)
            refLines.push(`- 拼音：${entry.pinyin}`);
        if (entry.explanation)
            refLines.push(`- 词典释义：${entry.explanation.slice(0, 260)}`);
        if (cfg.showDerivation && entry.derivation)
            refLines.push(`- 出处：${entry.derivation.slice(0, 180)}`);
        parts.push(refLines.join('\n'));
    }
    else {
        parts.push(`\n离线词典与汉典未收录「${word}」。请优先使用联网搜索（web_search）核实它的准确拼音、含义与常见用法后再按上述格式回答；若确认不是成语或查无此词，请如实说明。`);
    }
    return parts.filter((line, idx, arr) => !(line === '' && (idx === 0 || arr[idx - 1] === ''))).join('\n');
}
function atomicWriteCompactJsonFile(filePath, data) {
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
    fs.renameSync(tmp, filePath);
}
