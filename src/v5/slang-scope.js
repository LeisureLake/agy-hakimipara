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
/**
 * 解析合法的黑话会话归属：
 * - `group:<id>` / `qq:group:<id>` / `private:<id>` / `qq:private:<id>` -> `group:<id>` / `private:<id>`
 * - `wechat:group:<id>` / `wechat:private:<id>` -> `wechat:<kind>:<id>`（与 QQ 数字 ID 严格隔离）
 */
function parseValidSlangScope(raw) {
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
/** 归一化黑话条目的会话归属：`'global'`、`'group:<id>'`/`'private:<id>'` 或 `'wechat:<kind>:<id>'`；无法识别时隔离，并自动修复历史 `invalid:qq:`/`invalid:wechat:` 误隔离条目。 */
export function normalizeSlangScope(value) {
    const s = String(value ?? '').trim();
    if (!s || s === 'global')
        return 'global';
    if (s.startsWith(SCOPE_QUARANTINE)) {
        const inner = s.slice(SCOPE_QUARANTINE.length);
        if (/^(?:qq|wechat):/.test(inner)) {
            const recovered = parseValidSlangScope(inner);
            if (recovered)
                return recovered;
        }
        return s.slice(0, QUARANTINED_SCOPE_MAX);
    }
    const parsed = parseValidSlangScope(s);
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
