function validStatus(status) {
    return Object.values(STYLE_STATUS).some((value) => value === status);
}
/**
 * 按群说话风格（Expression Style）自主学习与控制台审核管理器 (src/group-style.js)
 *
 * 借鉴 astrbot_plugin_self_learning & MaiBot 风格学习设计：
 * 1. 从真实群聊上下文中提取「情境 → 群友表达风格」样本（自动过滤机器人自身、卡片/JSON 与系统噪声）。
 * 2. 提取出的新风格一律先进入待审队列（pending），必须经管理员在控制台「批准」后才按群注入（绝不污染主干人设）。
 * 3. 单群注入严格限长（默认 <= 220 字符），不同群各自长出不同“群友画风”。
 */
import { fallbackChannel } from './runtime-error-telemetry.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
export const STYLE_STATUS = Object.freeze({
    PENDING: 'pending',
    APPROVED: 'approved',
    REJECTED: 'rejected',
});
export const DEFAULT_GROUP_STYLE_CONFIG = Object.freeze({
    enabled: true,
    maxInjectItems: 6,
    maxInjectChars: 220,
});
function cleanText(val, max = 120) {
    return String(val ?? '')
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max);
}
export function normalizeGroupStyleScope(raw = '') {
    const s = String(raw ?? '').trim();
    if (!s)
        return '';
    if (/^\d{1,20}$/.test(s))
        return `group:${s}`;
    const mw = /^wechat:group:(\d{1,20})$/i.exec(s);
    if (mw)
        return `wechat:group:${mw[1]}`;
    const m = /^(?:qq:)?group:(\d{1,20})$/i.exec(s);
    return m ? `group:${m[1]}` : '';
}
export function normalizeGroupStyleConfig(raw = {}) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const clamp = (v, min, max, def) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
    };
    return {
        enabled: src.enabled !== false,
        maxInjectItems: clamp(src.maxInjectItems, 1, 12, DEFAULT_GROUP_STYLE_CONFIG.maxInjectItems),
        maxInjectChars: clamp(src.maxInjectChars, 80, 480, DEFAULT_GROUP_STYLE_CONFIG.maxInjectChars),
    };
}
export function filterHumanMessagesForStyle(messages = []) {
    const list = Array.isArray(messages) ? messages : [];
    const out = [];
    for (const m of list) {
        if (!m || m.isSelf || m.is_self)
            continue;
        const rawBody = String(m.plain ?? m.text ?? '');
        const stripped = rawBody
            .replace(/\[CQ:[^\]]+\]/g, ' ')
            .replace(/https?:\/\/\S+/gi, ' ')
            .trim();
        if (!stripped ||
            /^[\[{]/.test(stripped) ||
            /^(?:\[图片\]|\[表情\]|\[语音\]|\[视频\]|\[转发\])+$/.test(stripped)) {
            continue;
        }
        const text = cleanText(stripped, 120);
        if (text.length < 2)
            continue;
        const sender = cleanText(m.sender || m.nickname || '群友', 24) || '群友';
        out.push({ sender, text });
    }
    return out.slice(-40);
}
function createStyleStore({ stateDir = '', getConfig = () => DEFAULT_GROUP_STYLE_CONFIG, now = () => Date.now(), log = () => { }, } = {}) {
    const storePath = stateDir ? path.join(stateDir, 'group-styles.json') : '';
    let items = [];
    function save() {
        if (!storePath)
            return;
        try {
            fs.mkdirSync(path.dirname(storePath), { recursive: true });
            const tmp = `${storePath}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify({ items }, null, 2), 'utf8');
            fs.renameSync(tmp, storePath);
        }
        catch (cause) {
            fallbackChannel.publish('group-style:write:save.mkdirSync', cause);
        }
    }
    function load() {
        if (!storePath)
            return;
        try {
            if (!fs.existsSync(storePath))
                return;
            const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
            const rawList = parsed && typeof parsed === 'object' && 'items' in parsed && Array.isArray(parsed.items)
                ? parsed.items
                : Array.isArray(parsed)
                    ? parsed
                    : [];
            items = rawList
                .filter((it) => Boolean(it && typeof it === 'object'))
                .map((it) => ({
                id: String(it.id || `gs_${crypto.randomBytes(5).toString('hex')}`),
                scope: normalizeGroupStyleScope(it.scope) || String(it.scope || '').trim(),
                situation: cleanText(it.situation, 48),
                expression: cleanText(it.expression, 90),
                sample: cleanText(it.sample, 80),
                status: validStatus(it.status) ? it.status : STYLE_STATUS.PENDING,
                source: cleanText(it.source || 'auto', 20),
                createdAt: Number(it.createdAt) || now(),
                updatedAt: Number(it.updatedAt) || now(),
            }))
                .filter((it) => it.scope && it.situation && it.expression)
                .slice(0, 300);
        }
        catch (cause) {
            fallbackChannel.publish('group-style:lookup:load.parse', cause);
        }
    }
    load();
    function dedupeKey(scope, situation, expression) {
        return `${scope}::${situation.toLowerCase()}::${expression.toLowerCase()}`;
    }
    function insertEntry({ scope, situation, expression, sample = '', status = STYLE_STATUS.PENDING, source = 'auto', }) {
        const normScope = normalizeGroupStyleScope(scope);
        const sit = cleanText(situation, 48);
        const exp = cleanText(expression, 90);
        if (!normScope || !sit || !exp)
            return null;
        const key = dedupeKey(normScope, sit, exp);
        if (items.some((it) => dedupeKey(it.scope, it.situation, it.expression) === key)) {
            return null;
        }
        const ts = now();
        const entry = {
            id: `gs_${ts.toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
            scope: normScope,
            situation: sit,
            expression: exp,
            sample: cleanText(sample, 80),
            status: Object.values(STYLE_STATUS).includes(status) ? status : STYLE_STATUS.PENDING,
            source: cleanText(source, 20) || 'auto',
            createdAt: ts,
            updatedAt: ts,
        };
        items.unshift(entry);
        if (items.length > 300)
            items = items.slice(0, 300);
        return entry;
    }
    return {
        insertEntry,
        save,
        log,
        get items() {
            return items;
        },
        set items(value) {
            items = value;
        },
        now,
        getConfig,
    };
}
function createStyleLearning({ insertEntry, save, log }) {
    function addManual({ scope = '', situation = '', expression = '', sample = '', autoApprove = false } = {}) {
        const normScope = normalizeGroupStyleScope(scope);
        if (!normScope)
            return { ok: false, error: '请选择有效的 QQ 群作用域 (group:群号)' };
        const sit = cleanText(situation, 48);
        const exp = cleanText(expression, 90);
        if (!sit || !exp)
            return { ok: false, error: '触发情境与表达风格均不能为空' };
        const entry = insertEntry({
            scope: normScope,
            situation: sit,
            expression: exp,
            sample,
            status: autoApprove ? STYLE_STATUS.APPROVED : STYLE_STATUS.PENDING,
            source: 'manual',
        });
        if (!entry)
            return { ok: false, error: '该群已存在相同风格条目' };
        save();
        return { ok: true, item: entry };
    }
    async function learnFromMessages({ scope = '', messages = [], chatJsonFn = null, roleName = '哈基米', } = {}) {
        const normScope = normalizeGroupStyleScope(scope);
        if (!normScope) {
            return { ok: false, error: '请选择有效的 QQ 群作用域 (group:群号)', added: [] };
        }
        const humanMsgs = filterHumanMessagesForStyle(messages);
        if (humanMsgs.length < 3) {
            return { ok: false, error: '有效群友发言不足 3 条，暂无法提炼群画风', added: [] };
        }
        if (typeof chatJsonFn !== 'function') {
            return { ok: false, error: '未配置语义辅助模型，无法自动分析群聊风格', added: [] };
        }
        const transcript = humanMsgs.map((m) => `${m.sender}: ${m.text}`).join('\n');
        const sys = [
            '你是语言风格分析助手。请从下方真实 QQ 群友聊天记录里提炼 2~4 条最具代表性的「说话画风 / 表达习惯」（不要照抄人名、隐私、链接、或任何机器人客服腔）。',
            `这些条目将先进入待审列表，审核通过后用于让「${roleName}」模仿本群群友语气自然融群。`,
            '每条包含：situation（什么情境，<=16字）、expression（本群常用的口语接话套路/语气，<=42字）、sample（简短原话参考，<=30字）。',
            '严格返回 JSON：{"styles":[{"situation":"...","expression":"...","sample":"..."}]}',
        ].join('\n');
        const usr = `群作用域：${normScope}\n近期真实群聊：\n${transcript}`;
        const parsed = await chatJsonFn({ systemPrompt: sys, userPrompt: usr, timeoutMs: 25000 }).catch(() => null);
        const rawStyles = Array.isArray(parsed?.styles) ? parsed.styles : [];
        const added = [];
        for (const s of rawStyles.slice(0, 6)) {
            if (!s || typeof s !== 'object')
                continue;
            const entry = insertEntry({
                scope: normScope,
                situation: s.situation,
                expression: s.expression,
                sample: s.sample || '',
                status: STYLE_STATUS.PENDING,
                source: 'llm',
            });
            if (entry)
                added.push(entry);
        }
        if (added.length > 0) {
            save();
            log(`[group-style] 从 ${normScope} 学习提取 ${added.length} 条待审群画风`);
        }
        return {
            ok: true,
            scope: normScope,
            sampledCount: humanMsgs.length,
            added,
        };
    }
    return { addManual, learnFromMessages };
}
function createStyleModeration(store) {
    const { now, save, getConfig } = store;
    function setStatus(id, nextStatus) {
        const cleanId = String(id || '').trim();
        if (!validStatus(nextStatus)) {
            return { ok: false, error: '无效的审核状态' };
        }
        const hit = store.items.find((it) => it.id === cleanId);
        if (!hit)
            return { ok: false, error: '未找到指定风格条目' };
        hit.status = nextStatus;
        hit.updatedAt = now();
        save();
        return { ok: true, item: { ...hit } };
    }
    function remove(id) {
        const cleanId = String(id || '').trim();
        const before = store.items.length;
        store.items = store.items.filter((it) => it.id !== cleanId);
        if (store.items.length === before)
            return { ok: false, error: '未找到指定风格条目' };
        save();
        return { ok: true };
    }
    function list({ scope = '', status = '' } = {}) {
        const normScope = scope ? normalizeGroupStyleScope(scope) : '';
        const cleanStatus = String(status || '').trim();
        return store.items
            .filter((it) => (!normScope || it.scope === normScope) && (!cleanStatus || it.status === cleanStatus))
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
            .map((it) => ({ ...it }));
    }
    function getStats() {
        const stats = {
            total: store.items.length,
            pending: 0,
            approved: 0,
            rejected: 0,
            byScope: {},
        };
        for (const it of store.items) {
            if (it.status === STYLE_STATUS.APPROVED)
                stats.approved += 1;
            else if (it.status === STYLE_STATUS.REJECTED)
                stats.rejected += 1;
            else
                stats.pending += 1;
            const counts = (stats.byScope[it.scope] ??= { pending: 0, approved: 0, rejected: 0 });
            counts[it.status] += 1;
        }
        return stats;
    }
    function buildPromptInjection(scope = '', { maxItems, maxChars } = {}) {
        const cfg = normalizeGroupStyleConfig(getConfig());
        if (!cfg.enabled)
            return '';
        const normScope = normalizeGroupStyleScope(scope);
        if (!normScope)
            return '';
        const limItems = Math.min(12, Math.max(1, Number(maxItems ?? cfg.maxInjectItems) || 6));
        const limChars = Math.min(480, Math.max(80, Number(maxChars ?? cfg.maxInjectChars) || 220));
        const approved = list({ scope: normScope, status: STYLE_STATUS.APPROVED }).slice(0, limItems);
        if (!approved.length)
            return '';
        const lines = ['【本群画风参考 —— 自然模仿，不盖过人设】'];
        for (const it of approved) {
            const candidate = `- ${it.situation} → ${it.expression}`;
            const nextBody = `${lines.join('\n')}\n${candidate}`;
            if (nextBody.length > limChars)
                break;
            lines.push(candidate);
        }
        return lines.length > 1 ? lines.join('\n') : '';
    }
    return { setStatus, remove, list, getStats, buildPromptInjection };
}
/**
 * 创建按群风格学习与审核管理器。
 */
export function createGroupStyleManager(options = {}) {
    const store = createStyleStore(options);
    const styleLearning = createStyleLearning(store);
    const styleModeration = createStyleModeration(store);
    const { addManual, learnFromMessages } = styleLearning;
    const { setStatus, remove, list, getStats, buildPromptInjection } = styleModeration;
    return {
        addManual,
        learnFromMessages,
        setStatus,
        remove,
        list,
        getStats,
        buildPromptInjection,
    };
}
