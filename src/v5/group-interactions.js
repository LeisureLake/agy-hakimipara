import { DEFAULT_REPEAT_CHAIN_CONFIG, DEFAULT_LONG_FORWARD_CONFIG, DEFAULT_GROUP_WELCOME_CONFIG } from './group-defaults.js';
export { DEFAULT_REPEAT_CHAIN_CONFIG, DEFAULT_LONG_FORWARD_CONFIG, DEFAULT_GROUP_WELCOME_CONFIG };
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { SENSITIVE_RE } from '../sensitive.js';
export { fallbackChannel };
const PLACEHOLDER_NO_REPEAT_RE = /\[(?:CQ:|图片|视频|语音|合并转发|转发消息|动画表情|表情|文件|引用|卡片|分享|红包|位置|音乐|Markdown|未知)/i;
export function normalizeRepeatChainConfig(raw = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const clamp = (v, def, min, max) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
    };
    return {
        enabled: src.enabled !== false,
        threshold: clamp(src.threshold, DEFAULT_REPEAT_CHAIN_CONFIG.threshold, 2, 10),
        minDistinctUsers: clamp(src.minDistinctUsers, DEFAULT_REPEAT_CHAIN_CONFIG.minDistinctUsers, 1, 5),
        cooldownMs: clamp(src.cooldownMs, DEFAULT_REPEAT_CHAIN_CONFIG.cooldownMs, 10000, 3600000),
        maxChars: clamp(src.maxChars, DEFAULT_REPEAT_CHAIN_CONFIG.maxChars, 10, 400),
        allowInAtOnly: src.allowInAtOnly === true,
    };
}
export function normalizeLongForwardConfig(raw = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const clamp = (v, def, min, max) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
    };
    return {
        enabled: src.enabled !== false,
        minChars: clamp(src.minChars, DEFAULT_LONG_FORWARD_CONFIG.minChars, 120, 2000),
        minLines: clamp(src.minLines, DEFAULT_LONG_FORWARD_CONFIG.minLines, 4, 40),
        chunkMaxChars: clamp(src.chunkMaxChars, DEFAULT_LONG_FORWARD_CONFIG.chunkMaxChars, 150, 1000),
    };
}
/**
 * 提取可安全复读的纯文本 / text+face 结构化消息载荷；
 * 含占位符（如 [表情317] / [文件...]）、敏感文本或非 text/face 段一律拒绝返回 null。
 */
export function extractRepeatablePayload(plainText, rawSegments = null, maxChars = DEFAULT_REPEAT_CHAIN_CONFIG.maxChars) {
    const requested = Number(maxChars);
    const limit = Number.isFinite(requested) ? Math.max(2, Math.round(requested)) : DEFAULT_REPEAT_CHAIN_CONFIG.maxChars;
    if (Array.isArray(rawSegments)) {
        if (rawSegments.length === 0)
            return null;
        const items = [];
        for (const seg of rawSegments) {
            if (seg?.type === 'text') {
                const t = String(seg.data?.text ?? '');
                if (/[\r\n]/.test(t) || PLACEHOLDER_NO_REPEAT_RE.test(t))
                    return null;
                const previous = items.at(-1);
                if (previous?.type === 'text') {
                    previous.text += t;
                }
                else {
                    items.push({ type: 'text', text: t });
                }
            }
            else if (seg?.type === 'face') {
                const id = String(seg.data?.id ?? '').trim();
                if (!/^\d{1,6}$/.test(id))
                    return null;
                items.push({ type: 'face', id });
            }
            else {
                return null;
            }
        }
        if (!items.length)
            return null;
        if (items[0]?.type === 'text')
            items[0].text = items[0].text.replace(/^\s+/, '');
        const last = items.at(-1);
        if (last?.type === 'text')
            last.text = last.text.replace(/\s+$/, '');
        const cleaned = items.filter((it) => it.type === 'face' || it.text !== '');
        if (!cleaned.length)
            return null;
        if (cleaned[0]?.type === 'text' && /^[\/!！]/.test(cleaned[0].text))
            return null;
        let textChars = 0;
        let faceCount = 0;
        for (const it of cleaned) {
            if (it.type === 'face')
                faceCount += 1;
            else
                textChars += it.text.length;
        }
        if (faceCount > 10)
            return null;
        if (faceCount === 0 && (textChars < 2 || textChars > limit))
            return null;
        if (faceCount > 0 && textChars + faceCount * 2 > limit)
            return null;
        const signature = cleaned.map((it) => (it.type === 'face' ? `\u0000F:${it.id}\u0000` : it.text)).join('');
        const displayText = cleaned.map((it) => (it.type === 'face' ? `[表情${it.id}]` : it.text)).join('');
        if (SENSITIVE_RE.test(displayText))
            return null;
        const segments = cleaned.map((it) => it.type === 'face' ? { type: 'face', data: { id: it.id } } : { type: 'text', data: { text: it.text } });
        return { key: signature, text: displayText, segments };
    }
    if (rawSegments != null)
        return null;
    const s = String(plainText ?? '').trim();
    if (!s || s.length < 2 || s.length > limit)
        return null;
    if (/^[\/!！]/.test(s))
        return null;
    if (/[\r\n]/.test(s))
        return null;
    if (PLACEHOLDER_NO_REPEAT_RE.test(s))
        return null;
    if (SENSITIVE_RE.test(s))
        return null;
    return { key: s, text: s, segments: [{ type: 'text', data: { text: s } }] };
}
function changed(previous, next) {
    return previous?.epoch !== next?.epoch || previous?.textOnly !== next?.textOnly || previous?.threePeople !== next?.threePeople;
}
function acceptRepeat(st, senderId, payload, cfg, nowMs) {
    const uid = String(senderId ?? '').trim() || `anon_${st.count}`;
    if (payload.key === st.key) {
        st.count += 1;
        st.users.add(uid);
    }
    else {
        st.key = payload.key;
        st.text = payload.text;
        st.count = 1;
        st.users = new Set([uid]);
        if (st.repeatedKey !== payload.key)
            st.repeatedKey = '';
    }
    if (st.count < cfg.threshold || st.users.size < cfg.minDistinctUsers ||
        st.repeatedKey === payload.key || !(nowMs - st.lastRepeatAt >= cfg.cooldownMs))
        return false;
    st.repeatedKey = payload.key;
    st.lastRepeatAt = nowMs;
    return true;
}
export function createRepeatChainTracker(readRules) {
    const groups = new Map(); // key -> { key, text, count, users: Set<string>, repeatedKey, lastRepeatAt }
    /**
     * 喂入一条群消息，返回是否应当立即 0 Token 跟风复读。
     * @returns {{ shouldRepeat: boolean, text?: string, segments?: Array }}
     */
    function observe(groupKey, senderId, plainText, rawCfg = {}, nowMs = Date.now(), rawSegments = null) {
        const cfg = normalizeRepeatChainConfig(rawCfg);
        const rules = readRules?.();
        if (!cfg.enabled || rules === null)
            return { shouldRepeat: false };
        if (rules?.threePeople)
            cfg.minDistinctUsers = Math.max(3, cfg.minDistinctUsers);
        const key = String(groupKey || '').trim();
        if (!/^(?:(?:qq|wechat):)?group:\d+$/i.test(key))
            return { shouldRepeat: false };
        let st = groups.get(key);
        if (!st || changed(st.rules, rules)) {
            st = { key: '', text: '', count: 0, users: new Set(), repeatedKey: st?.repeatedKey ?? '', lastRepeatAt: st?.lastRepeatAt ?? 0, rules };
            groups.set(key, st);
        }
        const payload = extractRepeatablePayload(plainText, rawSegments, cfg.maxChars);
        if (!payload || (rules?.textOnly && payload.segments.some(seg => seg.type !== 'text'))) {
            st.key = '';
            st.text = '';
            st.count = 0;
            st.users.clear();
            return { shouldRepeat: false };
        }
        if (acceptRepeat(st, senderId, payload, cfg, nowMs)) {
            return {
                shouldRepeat: true,
                text: payload.text,
                segments: payload.segments,
            };
        }
        return { shouldRepeat: false };
    }
    function reset(groupKey) {
        if (groupKey)
            groups.delete(String(groupKey));
        else
            groups.clear();
    }
    return { observe, reset };
}
/**
 * 判断一条发往 QQ 群的消息是否应当自动打包为合并转发卡片。
 */
export function shouldPackLongForward(text, rawCfg = {}) {
    const s = String(text ?? '').trim();
    if (!s)
        return false;
    if (s.includes('【基米求真】') && rawCfg?.factCheckForward !== false)
        return true;
    const cfg = normalizeLongForwardConfig(rawCfg);
    if (!cfg.enabled)
        return false;
    const lineCount = s.split(/\r?\n/).length;
    return s.length >= cfg.minChars || lineCount >= cfg.minLines;
}
/**
 * 将长文本切分为自然段落并构建标准 OneBot v11 `node` 合并转发数组。
 */
export function buildLongForwardNodes(text, { selfUserId = '10000', selfNickname = '哈基米', chunkMaxChars = DEFAULT_LONG_FORWARD_CONFIG.chunkMaxChars, } = {}) {
    const raw = String(text ?? '').trim();
    if (!raw)
        return [];
    const limit = Math.max(150, Math.min(1000, Number(chunkMaxChars) || 450));
    const paragraphs = raw
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean);
    const chunks = [];
    let buf = '';
    for (const para of paragraphs) {
        if (!buf) {
            if (para.length <= limit) {
                buf = para;
            }
            else {
                for (let i = 0; i < para.length; i += limit) {
                    chunks.push(para.slice(i, i + limit));
                }
            }
        }
        else if (buf.length + 2 + para.length <= limit) {
            buf += `\n\n${para}`;
        }
        else {
            chunks.push(buf);
            if (para.length <= limit) {
                buf = para;
            }
            else {
                buf = '';
                for (let i = 0; i < para.length; i += limit) {
                    chunks.push(para.slice(i, i + limit));
                }
            }
        }
    }
    if (buf)
        chunks.push(buf);
    if (chunks.length === 0)
        chunks.push(raw.slice(0, limit));
    const uin = String(selfUserId || '10000').replace(/\D/g, '') || '10000';
    const name = String(selfNickname || '哈基米')
        .trim()
        .slice(0, 32) || '哈基米';
    return chunks.map((chunk) => ({
        type: 'node',
        data: {
            user_id: uin,
            uin,
            nickname: name,
            name,
            content: [{ type: 'text', data: { text: chunk } }],
        },
    }));
}
// 上游配额/限流/鉴权/熔断/引擎异常特征：命中后绝不透传至 QQ 群聊，避免穿帮与社死
const UPSTREAM_QUOTA_OR_AUTH_RE = /(?:resource_exhausted|quota\s*exceeded|rate[_\s-]?limit|too many requests|(?<![-\w])429\b|(?<![-\w])401\b|(?<![-\w])403\b(?!.*b站)|unauthorized|permission_denied|熔断保护|冷却中|api[_\s-]?key|billing|insufficient_quota|unknown model|plan model not specified|客户端内置引擎|未检测到运行中的\s*Google Antigravity|turn\s*超时|timed?\s*out|ECONNREFUSED|ENOTFOUND|502\s*Bad Gateway|503\s*Service Unavailable)/i;
export function isUpstreamQuotaOrAuthError(message) {
    const s = String(message ?? '').trim();
    if (!s)
        return false;
    return UPSTREAM_QUOTA_OR_AUTH_RE.test(s);
}
/**
 * 规范化新人入群欢迎配置。
 */
export function normalizeGroupWelcomeConfig(raw = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const mode = String(src.mode || '').trim() === 'ai' ? 'ai' : 'template';
    const nCool = Number(src.cooldownSec);
    const cooldownSec = Number.isFinite(nCool)
        ? Math.min(3600, Math.max(5, Math.round(nCool)))
        : DEFAULT_GROUP_WELCOME_CONFIG.cooldownSec;
    const tplRaw = typeof src.template === 'string' ? src.template.trim() : '';
    const template = (tplRaw || DEFAULT_GROUP_WELCOME_CONFIG.template).slice(0, 200);
    return {
        enabled: src.enabled === true,
        mode,
        cooldownSec,
        template,
    };
}
/**
 * 新人入群欢迎状态跟踪器：过滤机器人自身入群并强制单群冷却防刷屏。
 */
export function createGroupWelcomeTracker() {
    const lastWelcomeAt = new Map(); // groupId -> timestampMs
    /**
     * 评估是否应响应入群事件。
     * @returns {{ shouldWelcome: boolean, mode?: 'template' | 'ai', text?: string }}
     */
    function evaluate({ groupId, userId, selfId, nickname = '', rawCfg = {}, nowMs = Date.now(), } = {}) {
        const cfg = normalizeGroupWelcomeConfig(rawCfg);
        if (!cfg.enabled)
            return { shouldWelcome: false };
        const gid = String(groupId ?? '').trim();
        const uid = String(userId ?? '').trim();
        if (!gid || !uid)
            return { shouldWelcome: false };
        if (selfId != null && String(selfId).trim() && uid === String(selfId).trim()) {
            return { shouldWelcome: false };
        }
        const prev = lastWelcomeAt.get(gid) || 0;
        if (nowMs - prev < cfg.cooldownSec * 1000) {
            return { shouldWelcome: false };
        }
        lastWelcomeAt.set(gid, nowMs);
        const displayName = String(nickname || '').trim() || `QQ ${uid}`;
        const text = cfg.template.replace(/\{name\}/gi, displayName).replace(/\{qq\}/gi, uid);
        return {
            shouldWelcome: true,
            mode: cfg.mode,
            text,
        };
    }
    function reset(groupId) {
        if (groupId != null)
            lastWelcomeAt.delete(String(groupId).trim());
        else
            lastWelcomeAt.clear();
    }
    return { evaluate, reset };
}
