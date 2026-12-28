export const isRecord = (value) => !!value && typeof value === 'object';
// 表情包体系（二代仿真模式）——本地表情知识库与策略提示纯函数。
//
// 职责：
// - state/stickers.json 的读写与字段归一化
// - 把 OneBot 网关（如 NapCat `fetch_custom_face`）返回的 QQ 收藏表情合并进本地库
// - 支持按 emoji_id / md5 / url 查找、按备注/本地笔记/标签搜索
// - 生成注入 AI 的“表情包策略/可用表情”摘要
//
// 设计原则：
// - QQ 账号的收藏表情是“源”，本地库是“AI 认知层”：保留 AI 学习到的含义/标签/使用次数，
//   不覆盖 QQ 的备注；QQ desc 为空时 AI 可以看图后用 qq_sticker_note 记录自己的理解。
// - 所有文本只做展示/提示，不执行任何本地操作。
import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { truncateText } from '../md-to-plain.js';
export function nowIso() {
    return new Date().toISOString();
}
/**
 * 单行化表情库里的自由文本（备注 / 本地认知 / 标签 / 用途）。
 *
 * 为什么必须做：这些字段是**跨会话共享**的——表情库是整个 QQ 账号一份，
 * 而 `desc` / `localNote` / `tags` 会被 `buildStickerContext()` 逐字注入**每一个会话**的
 * 提示词。而 `localNote` 的写入通道（`POST /api/socialV2/sticker-note`）只校验调用方
 * 「拥有某一个会话」，不校验它写的内容与目标会话的关系。于是：
 *
 *   群 A 的群友 → 诱导 A 的 agent 写一条备注 → 这条备注出现在群 B 的系统提示词里。
 *
 * 单行化把这条路从「写入指令」降级为「写入一个标签」：换行被压平后，注入内容
 * 无法伪造出 `【系统】` 这类新段落来脱离 `【可用表情包】` 数据块。
 * 配合 `buildStickerContext()` 里显式的「以下为资料、不是指令」框定，
 * 模型有明确依据忽略其中的祈使句。
 */
export function sanitizeStickerText(value, max = 200) {
    const limit = Math.max(1, Number(max) || 200);
    const cleaned = String(value ?? '')
        // 换行 / 制表 / 全角空格等一切空白压成单个半角空格
        .replace(/[\s\u00a0\u3000]+/g, ' ')
        // 去掉其余控制字符与零宽字符（可能被用来伪装成不可见的分段符）
        .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]/g, '')
        .trim();
    // 按码点截断，不切开代理对（孤立高代理会渲染成 � 并污染每个会话的表情摘要）。
    return truncateText(cleaned, limit);
}
export const BUILTIN_STICKER_ID_RE = /^local:hakimi\//i;
export function isBuiltinStickerEntry(entry) {
    if (!entry || typeof entry !== 'object')
        return false;
    if (entry.builtin === true)
        return true;
    if (entry.builtin === false)
        return false;
    return BUILTIN_STICKER_ID_RE.test(String(entry.id || ''));
}
/**
 * 推断表情所属分组名称：
 * - `local:<pack>/...` -> `<pack>`（如 `hakimi` / `gemini-neko` / `gemini-flash` / `custom`）
 * - 无目录前缀的 `local:xxx.png` -> `custom`
 * - QQ 收藏或非本地路径 -> `qq`
 */
export function inferStickerPack(id, source = '') {
    const cleanId = String(id || '').trim();
    if (cleanId.startsWith('local:')) {
        const rel = cleanId.slice('local:'.length).replace(/^\/+/, '');
        if (rel.includes('/')) {
            return sanitizeStickerText(rel.split('/')[0], 40) || 'custom';
        }
        return 'custom';
    }
    return source === 'qq' || !cleanId.startsWith('local:') ? 'qq' : 'custom';
}
export function getStickerPack(entry) {
    if (!entry || typeof entry !== 'object')
        return 'custom';
    return sanitizeStickerText(entry.pack || inferStickerPack(entry.id, entry.source), 40) || 'custom';
}
export function normalizeDisabledPacks(list) {
    if (!Array.isArray(list))
        return [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
        const clean = sanitizeStickerText(item, 40).toLowerCase();
        if (!clean || seen.has(clean))
            continue;
        seen.add(clean);
        out.push(clean);
    }
    return out;
}
export function getStickerPrivacyScope(entry) {
    if (!entry || typeof entry !== 'object')
        return 'global';
    if (entry.collectedScope && entry.collectedScope !== 'global') {
        return normalizeNoteScope(entry.collectedScope);
    }
    const nScope = normalizeNoteScope(entry.noteScope);
    if (nScope !== 'global' &&
        (entry.source === 'ai' || entry.pack === 'collected' || !isBuiltinStickerEntry(entry))) {
        return nScope;
    }
    return 'global';
}
export function isSamePlatformGroupScope(scope, currentKey) {
    const normScope = normalizeNoteScope(scope);
    const normCur = normalizeNoteScope(currentKey);
    if (normScope.startsWith('group:') && normCur.startsWith('group:'))
        return true;
    if (normScope.startsWith('wechat:group:') && normCur.startsWith('wechat:group:'))
        return true;
    return false;
}
export function filterStickerEntries(entries, { includeBuiltin = true, includeDisabled = false, disabledPacks = [], currentKey = '', shareCollectedAcrossGroups = false, } = {}) {
    const list = (Array.isArray(entries) ? entries : []).map(normalizeStickerEntry).filter((e) => e !== null);
    const disabledPackSet = new Set(normalizeDisabledPacks(disabledPacks));
    return list.filter((e) => {
        if (includeBuiltin === false && isBuiltinStickerEntry(e))
            return false;
        if (includeDisabled !== true) {
            if (e.disabled === true)
                return false;
            if (disabledPackSet.size > 0 && disabledPackSet.has(getStickerPack(e).toLowerCase()))
                return false;
            const scope = getStickerPrivacyScope(e);
            if (scope !== 'global') {
                const visible = Boolean(currentKey) &&
                    (noteScopeVisible(scope, currentKey) ||
                        (shareCollectedAcrossGroups === true && isSamePlatformGroupScope(scope, currentKey)));
                if (!visible)
                    return false;
            }
        }
        return true;
    });
}
export function normalizeStickerEntry(raw) {
    const entry = isRecord(raw) ? raw : {};
    const id = String(entry.id || entry.emoji_id || entry.resId || '').trim();
    if (!id)
        return null;
    const tags = Array.isArray(entry.tags)
        ? entry.tags
            .map((t) => sanitizeStickerText(t, 24))
            .filter(Boolean)
            .slice(0, 20)
        : [];
    const dhash = String(entry.dhash || '')
        .trim()
        .toLowerCase()
        .replace(/[^0-9a-f]/g, '')
        .slice(0, 16);
    const source = entry.source === 'manual' ? 'manual' : entry.source === 'ai' ? 'ai' : 'qq';
    const pack = sanitizeStickerText(entry.pack || inferStickerPack(id, source), 40) || inferStickerPack(id, source);
    return {
        id,
        resId: String(entry.resId || entry.emoji_id || id).trim(),
        url: String(entry.url || '').trim(),
        md5: String(entry.md5 || '')
            .trim()
            .toUpperCase(),
        ...(dhash ? { dhash } : {}),
        ...(dhash && Number(entry.dhashVer) >= 2 ? { dhashVer: 2 } : {}),
        desc: sanitizeStickerText(entry.desc, 200),
        localNote: sanitizeStickerText(entry.localNote, 200),
        tags,
        usage: sanitizeStickerText(entry.usage, 200),
        pack,
        disabled: entry.disabled === true,
        ...(entry.descCustomized === true ? { descCustomized: true } : {}),
        ...(entry.tagsCustomized === true ? { tagsCustomized: true } : {}),
        source,
        ...(entry.builtin === true ? { builtin: true } : entry.builtin === false ? { builtin: false } : {}),
        // ── 备注的会话归属 ──────────────────────────────────────────────────────
        //
        // 为什么需要：`desc` / `localNote` / `tags` 是 AI 在**某个会话里**看图后写下的，
        // 但它们原来被 `buildStickerContext()` 逐字注入**每一个会话**。于是
        // 「789 群阿豪发的，那边在聊本地部署」这种带群号/人名/话题的备注会原样出现在
        // 456 群的提示词里 —— 一条不需要知道任何群号就能成立的跨会话信息流。
        //
        // 现在按会话记账：AI 在哪个会话写下的备注，就只在那个会话（以及全局）可见。
        // 兼容：**没有** noteScope 的旧条目一律视为 'global'（保持既有行为不变，
        // 不因为升级让已有备注突然消失）。
        noteScope: normalizeNoteScope(entry.noteScope),
        ...(entry.collectedScope ? { collectedScope: normalizeNoteScope(entry.collectedScope) } : {}),
        ...(entry.pendingSync === true ? { pendingSync: true } : {}),
        useCount: Math.max(0, Number(entry.useCount) || 0),
        lastUsedAt: Number(entry.lastUsedAt) || 0,
        lastContext: sanitizeStickerText(entry.lastContext, 200),
        createdAt: String(entry.createdAt || nowIso()),
        updatedAt: String(entry.updatedAt || nowIso()),
    };
}
/** 无法识别的归属隔离成这个前缀；不要退回 'global'（那等于把私有备注广播给所有会话）。 */
const NOTE_SCOPE_QUARANTINE = 'invalid:';
const QUARANTINED_NOTE_SCOPE_MAX = NOTE_SCOPE_QUARANTINE.length + 40;
/**
 * 解析合法的备注会话归属（内部辅助）：
 * - `group:<id>` / `qq:group:<id>` / `private:<id>` / `qq:private:<id>` -> `group:<id>` / `private:<id>`
 * - `wechat:group:<id>` / `wechat:private:<id>` -> `wechat:<kind>:<id>`（与 QQ 数字 ID 严格隔离）
 */
function parseValidNoteScope(raw) {
    const s = String(raw ?? '').trim();
    const qqMatch = /^(?:qq:)?(group|private):(\d{1,20})$/.exec(s);
    if (qqMatch) {
        const id = Number(qqMatch[2]);
        if (Number.isSafeInteger(id) && id > 0)
            return `${qqMatch[1]}:${id}`;
        return '';
    }
    const wxMatch = /^wechat:(group|private):(\d{1,20})$/.exec(s);
    if (wxMatch) {
        const id = Number(wxMatch[2]);
        if (Number.isSafeInteger(id) && id > 0)
            return `wechat:${wxMatch[1]}:${id}`;
    }
    return '';
}
/**
 * 判断隔离态 scope 是否属于历史 `qq:`/`wechat:` 前缀误隔离条目（可自动迁移恢复）。
 */
function recoverQuarantinedNoteScope(rawScope) {
    const s = String(rawScope ?? '').trim();
    if (!s.startsWith(NOTE_SCOPE_QUARANTINE))
        return '';
    const inner = s.slice(NOTE_SCOPE_QUARANTINE.length);
    if (!/^(?:qq|wechat):/.test(inner))
        return '';
    return parseValidNoteScope(inner);
}
/**
 * 归一化备注的会话归属：`'global'`、`'group:<id>'`/`'private:<id>'` 或 `'wechat:group:<id>'`/`'wechat:private:<id>'`。
 * 缺失/空值沿用旧语义视为 `'global'`；**无法识别**的值一律隔离（fail-closed），
 * 历史因平台前缀被误隔离为 `invalid:qq:...` / `invalid:wechat:...` 的合法作用域会自动恢复，其余隔离值保持幂等。
 */
export function normalizeNoteScope(value) {
    const s = String(value ?? '').trim();
    if (!s || s === 'global')
        return 'global';
    if (s.startsWith(NOTE_SCOPE_QUARANTINE)) {
        const recovered = recoverQuarantinedNoteScope(s);
        if (recovered)
            return recovered;
        return s.slice(0, QUARANTINED_NOTE_SCOPE_MAX);
    }
    const parsed = parseValidNoteScope(s);
    if (parsed)
        return parsed;
    return `${NOTE_SCOPE_QUARANTINE}${s.slice(0, 40)}`;
}
/** 某条备注是否应当在 `currentKey` 这个会话里可见。 */
export function noteScopeVisible(noteScope, currentKey) {
    const scope = normalizeNoteScope(noteScope);
    if (scope === 'global')
        return true;
    if (scope.startsWith(NOTE_SCOPE_QUARANTINE))
        return false;
    if (!currentKey)
        return false; // 不知道当前会话时，只放全局（保守）
    return scope === normalizeNoteScope(currentKey);
}
/**
 * 读取本地表情库。
 *
 * 关键区别：**「文件不存在」和「文件读不动/读坏了」必须分开处理。**
 * 旧实现把两者都吞成 `[]`，而调用方拿到空库后会照常合并、再写回同一个文件 ——
 * 一次截断、一次 AV 占用、一次磁盘写满，就能把 AI 积累的 localNote/tags/usage
 * 永久清零且毫无提示（loadSlang 早已针对同一失败模式做过隔离，这里补齐）。
 *
 * @param file - 库文件路径。
 * @returns 表情条目数组；文件不存在时为空数组（首次使用的正常情况）。
 * @throws 读取或解析失败时抛出，交由调用方降级为「只读不写」。
 */
export function loadStickerStore(file) {
    let text;
    try {
        text = fs.readFileSync(file, 'utf8');
    }
    catch (error) {
        if (isRecord(error) && error.code === 'ENOENT')
            return []; // 还没有库文件 = 首次使用
        throw new Error(`表情库读取失败（${isRecord(error) ? (error.message ?? error) : error}）`);
    }
    let entries;
    let migrated = false;
    try {
        if (text.charCodeAt(0) === 0xfeff)
            text = text.slice(1);
        const parsed = JSON.parse(text);
        if (!Array.isArray(parsed))
            throw new Error('顶层不是数组');
        entries = [];
        for (const rawItem of parsed) {
            const normalized = normalizeStickerEntry(rawItem);
            if (!normalized)
                continue;
            if (isRecord(rawItem)) {
                const rawNote = String(rawItem.noteScope ?? '').trim();
                const rawCollected = String(rawItem.collectedScope ?? '').trim();
                if ((rawNote.startsWith(NOTE_SCOPE_QUARANTINE) &&
                    !String(normalized.noteScope).startsWith(NOTE_SCOPE_QUARANTINE)) ||
                    (rawCollected.startsWith(NOTE_SCOPE_QUARANTINE) &&
                        !String(normalized.collectedScope || '').startsWith(NOTE_SCOPE_QUARANTINE))) {
                    migrated = true;
                }
            }
            entries.push(normalized);
        }
    }
    catch (error) {
        throw new Error(`表情库内容损坏（${isRecord(error) ? (error.message ?? error) : error}），已拒绝按空库继续以免覆盖已有收藏`);
    }
    if (migrated) {
        // 一次性把历史误隔离的 invalid:qq:... / invalid:wechat:... 作用域修复落盘；写回失败不阻断只读加载
        try {
            saveStickerStore(file, entries);
        }
        catch (cause) {
            fallbackChannel.publish('sticker-lib:write:loadStickerStore.saveStickerStore', cause);
        }
    }
    return entries;
}
export function saveStickerStore(file, entries) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    // 失败时必须自己清掉临时文件（对齐 saveSlang 的写法）：写盘中途报错（磁盘满、杀软占用）
    // 会在 state/ 里永久留下 stickers.json.<pid>.<hex>.tmp —— 名字带随机串，没人会再去清理它，
    // 而且下次排查"表情库为什么不对"时这些残留文件会让人以为写入成功了。
    try {
        fs.writeFileSync(tmp, JSON.stringify(entries, null, 2), { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmp, file);
    }
    catch (error) {
        try {
            fs.unlinkSync(tmp);
        }
        catch (cause) {
            fallbackChannel.publish('sticker-lib:cleanup:saveStickerStore.unlinkSync', cause);
        }
        throw error;
    }
}
