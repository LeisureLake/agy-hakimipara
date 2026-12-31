import { SENSITIVE_RE } from '../sensitive.js';
import { parseStoredSessionScope } from '../platform-key.js';
export function unsafeSlang(content, risk = content) {
    return SENSITIVE_RE.test(content) || HIGH_RISK_SLANG_RE.test(risk);
}
// Check all user-supplied parts together before either manual or pending storage.
export function unsafeSlangTeaching(term, fields) {
    return unsafeSlang([term, fields.meaning, fields.replyHint, fields.usage].join(' ').trim());
}
export const HIGH_RISK_SLANG_RE = /(?:高风险|严重敏感|涉政|色情|暴力|攻击|辱骂|违法|诈骗)/i;
export const SLANG_STATUS = Object.freeze({
    CANDIDATE: 'candidate',
    CONFIRMED: 'confirmed',
    REJECTED: 'rejected',
});
export const SLANG_KIND = Object.freeze({
    TERM: 'term',
    CALL_RESPONSE: 'call_response',
});
export const SLANG_REINFER_MILESTONES = Object.freeze([3, 8, 20]);
// 把不可信群聊文本转义后再放进 learner prompt，防止 XML/HTML 标签与 prompt injection 污染。
export function escapeLearnerText(s) {
    return String(s ?? '')
        .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}
// 无法识别的归属一律隔离成这个前缀，而不是退回 'global'。
//
// 为什么：'global' 是"对所有会话可见"。把写错/被破坏的 scope 归一到 'global' 等于
// 把一条本该私有的解释广播给所有群（fail-open）。隔离值同时必须**幂等** —— 加载时
// normalizeSlangEntry 会再次归一化，如果第二次又退回 'global'，隔离就形同虚设。
export const SCOPE_QUARANTINE = 'invalid:';
const QUARANTINED_SCOPE_MAX = SCOPE_QUARANTINE.length + 40;
/** 归一化黑话条目的会话归属：`'global'`、`'group:<id>'`/`'private:<id>'` 或 `'wechat:<kind>:<id>'`；无法识别时隔离，并自动修复历史 `invalid:qq:`/`invalid:wechat:` 误隔离条目。 */
export function normalizeSlangScope(value) {
    const s = String(value ?? '').trim();
    if (!s || s === 'global')
        return 'global';
    if (s.startsWith(SCOPE_QUARANTINE)) {
        const inner = s.slice(SCOPE_QUARANTINE.length);
        if (/^(?:qq|wechat):/.test(inner)) {
            const recovered = parseStoredSessionScope(inner);
            if (recovered)
                return recovered;
        }
        return s.slice(0, QUARANTINED_SCOPE_MAX);
    }
    const parsed = parseStoredSessionScope(s);
    if (parsed)
        return parsed;
    return `${SCOPE_QUARANTINE}${s.slice(0, 40)}`;
}
/** 某条黑话是否应当在 `currentKey` 这个会话里可见。 */
export function slangScopeVisible(scope, currentKey) {
    const s = normalizeSlangScope(scope);
    if (s === 'global')
        return true;
    // 隔离中的归属对任何会话都不可见（包括没有 currentKey 的调用）。
    if (s.startsWith(SCOPE_QUARANTINE))
        return false;
    if (!currentKey)
        return false;
    return s === normalizeSlangScope(currentKey);
}
