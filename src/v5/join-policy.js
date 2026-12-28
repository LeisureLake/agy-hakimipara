import { fallbackChannel } from '../runtime-error-telemetry.js';
import { OneBotClient } from '../onebot-client.js';
import { DatabaseSync } from 'node:sqlite';
export { fallbackChannel };
export const PROCESSING_TIMEOUT_MS = 60_000;
const VALID_GROUP_MODES = new Set(['manual', 'keyword', 'auto_all', 'auto_reject']);
const VALID_INVITE_MODES = new Set(['manual', 'auto_all', 'auto_reject']);
const VALID_FRIEND_MODES = new Set(['manual', 'keyword', 'auto_all', 'auto_reject']);
export const DEFAULT_JOIN_REQUESTS_CONFIG = Object.freeze({
    enabled: false,
    notifyOwnerDm: true,
    syncOnConnect: true,
    groupMode: 'manual',
    inviteMode: 'manual',
    friendMode: 'manual',
    approveKeywords: [],
    rejectKeywords: [],
    minQqLevel: 0,
    defaultRejectReason: '',
    friendRemarkTemplate: '',
    groupOverrides: {},
});
function parseKeywordList(raw) {
    if (Array.isArray(raw)) {
        return [...new Set(raw.map((s) => String(s ?? '').trim()).filter(Boolean))].slice(0, 60);
    }
    return [
        ...new Set(String(raw ?? '')
            .split(/[,，;\n]+/)
            .map((s) => s.trim())
            .filter(Boolean)),
    ].slice(0, 60);
}
export function normalizeJoinRequestsConfig(raw = {}) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const groupMode = VALID_GROUP_MODES.has(src.groupMode) ? src.groupMode : 'manual';
    const inviteMode = VALID_INVITE_MODES.has(src.inviteMode) ? src.inviteMode : 'manual';
    const friendMode = VALID_FRIEND_MODES.has(src.friendMode) ? src.friendMode : 'manual';
    const rawLvl = Number(src.minQqLevel);
    const minQqLevel = Number.isFinite(rawLvl) && rawLvl > 0 ? Math.min(256, Math.round(rawLvl)) : 0;
    const groupOverrides = {};
    if (src.groupOverrides && typeof src.groupOverrides === 'object' && !Array.isArray(src.groupOverrides)) {
        for (const [gid, ov] of Object.entries(src.groupOverrides)) {
            const cleanGid = String(gid ?? '').replace(/\D/g, '');
            if (!cleanGid || !ov || typeof ov !== 'object')
                continue;
            groupOverrides[cleanGid] = {
                ...(VALID_GROUP_MODES.has(ov.mode) ? { mode: ov.mode } : {}),
                ...(ov.approveKeywords !== undefined
                    ? { approveKeywords: parseKeywordList(ov.approveKeywords) }
                    : {}),
                ...(ov.rejectKeywords !== undefined ? { rejectKeywords: parseKeywordList(ov.rejectKeywords) } : {}),
                ...(Number.isFinite(Number(ov.minQqLevel))
                    ? { minQqLevel: Math.max(0, Math.min(256, Math.round(Number(ov.minQqLevel)))) }
                    : {}),
                ...(typeof ov.defaultRejectReason === 'string'
                    ? { defaultRejectReason: ov.defaultRejectReason.trim().slice(0, 120) }
                    : {}),
            };
        }
    }
    const rawNotify = typeof src.notifyOwnerDm === 'boolean'
        ? src.notifyOwnerDm
        : typeof src.notifyOwner === 'boolean'
            ? src.notifyOwner
            : true;
    return {
        enabled: src.enabled === true,
        notifyOwnerDm: rawNotify,
        syncOnConnect: src.syncOnConnect !== false,
        groupMode,
        inviteMode,
        friendMode,
        approveKeywords: parseKeywordList(src.approveKeywords),
        rejectKeywords: parseKeywordList(src.rejectKeywords),
        minQqLevel,
        defaultRejectReason: String(src.defaultRejectReason ?? '')
            .trim()
            .slice(0, 120),
        friendRemarkTemplate: String(src.friendRemarkTemplate ?? '')
            .trim()
            .slice(0, 64),
        groupOverrides,
    };
}
/**
 * 防伪造提取入群问答中的「答案：」文本用于放行关键词匹配。
 * 仅当原始 comment 以 `问题[0-9]*：` 开头时按行提取 `答案：` 段；
 * 拒绝黑名单词始终扫描完整原始 comment，防止申请人在自造 `\n答案：` 前夹带黑名单词绕过。
 */
export function extractAnswerForMatching(rawComment) {
    const text = String(rawComment ?? '')
        .replace(/\r\n?/g, '\n')
        .trim();
    if (!text)
        return '';
    if (!/^\s*问题\d*[：:]/u.test(text)) {
        return text;
    }
    const lines = text.split('\n');
    const answers = [];
    let inAnswer = false;
    for (const line of lines) {
        if (/^\s*问题\d*[：:]/u.test(line)) {
            inAnswer = false;
            continue;
        }
        const ansMatch = /^\s*答案[：:]\s*(.*)$/u.exec(line);
        if (ansMatch) {
            inAnswer = true;
            if (ansMatch[1].trim())
                answers.push(ansMatch[1].trim());
            continue;
        }
        if (inAnswer && line.trim()) {
            answers.push(line.trim());
        }
    }
    return answers.join('\n').trim();
}
export function evaluateJoinRequestPolicy({ reqKind = 'group_add', groupId = '', comment = '', qqLevel = null, policy = DEFAULT_JOIN_REQUESTS_CONFIG, } = {}) {
    const norm = normalizeJoinRequestsConfig(policy);
    const cleanGid = String(groupId ?? '').replace(/\D/g, '');
    const ov = reqKind === 'group_add' && cleanGid && norm.groupOverrides[cleanGid]
        ? norm.groupOverrides[cleanGid]
        : null;
    const effMode = reqKind === 'group_invite'
        ? norm.inviteMode
        : reqKind === 'friend_add'
            ? norm.friendMode
            : ov?.mode || norm.groupMode;
    const rejectKeywords = ov?.rejectKeywords ?? norm.rejectKeywords;
    const approveKeywords = ov?.approveKeywords ?? norm.approveKeywords;
    const minQqLevel = ov?.minQqLevel ?? norm.minQqLevel;
    const defaultRejectReason = ov?.defaultRejectReason ?? norm.defaultRejectReason;
    const rawLower = String(comment ?? '').toLowerCase();
    const ansLower = extractAnswerForMatching(comment).toLowerCase();
    // 1. 拒绝关键词全文优先（仅对带留言的加群/加好友生效）
    if (reqKind !== 'group_invite' && rejectKeywords.length > 0 && rawLower) {
        for (const kw of rejectKeywords) {
            const k = kw.toLowerCase();
            if (k && (rawLower.includes(k) || ansLower.includes(k))) {
                return {
                    decision: 'reject',
                    reason: defaultRejectReason || '未通过验证信息审核',
                    matchedRule: `reject_keyword:${kw}`,
                };
            }
        }
    }
    // 2. 自动拒绝模式
    if (effMode === 'auto_reject') {
        return {
            decision: 'reject',
            reason: defaultRejectReason || '',
            matchedRule: 'auto_reject',
        };
    }
    // 3. 人工模式
    if (effMode === 'manual') {
        return { decision: 'manual', reason: '', matchedRule: 'manual' };
    }
    // 4. QQ 等级门槛（未满足最低等级、等级为 0 或未探测到等级时一律转人工待审，严防 0 级新号/隐藏等级绕过自动秒过）
    if (reqKind !== 'group_invite' && minQqLevel > 0) {
        const hasValidLevel = qqLevel !== null &&
            qqLevel !== undefined &&
            qqLevel !== '' &&
            Number.isFinite(Number(qqLevel)) &&
            Number(qqLevel) >= 0;
        const numericLevel = hasValidLevel ? Number(qqLevel) : null;
        if (numericLevel === null || numericLevel < minQqLevel) {
            return {
                decision: 'manual',
                reason: numericLevel === null
                    ? `未获取到有效QQ等级，需人工复核（门槛 ${minQqLevel}）`
                    : `QQ等级(${numericLevel})低于自动放行门槛(${minQqLevel})`,
                matchedRule: 'below_min_level',
            };
        }
    }
    // 5. 全部自动放行
    if (effMode === 'auto_all') {
        return { decision: 'approve', reason: '', matchedRule: 'auto_all' };
    }
    // 6. 关键词放行（仅匹配防伪造提取后的真实答案段）
    if (effMode === 'keyword') {
        if (approveKeywords.length > 0 && ansLower) {
            for (const kw of approveKeywords) {
                const k = kw.toLowerCase();
                if (k && ansLower.includes(k)) {
                    return {
                        decision: 'approve',
                        reason: '',
                        matchedRule: `approve_keyword:${kw}`,
                    };
                }
            }
        }
        return { decision: 'manual', reason: '', matchedRule: 'keyword_unmatched' };
    }
    return { decision: 'manual', reason: '', matchedRule: 'manual' };
}
export function parseDurationToSeconds(rawInput, defaultSec = 600) {
    const s = String(rawInput ?? '')
        .trim()
        .toLowerCase();
    if (!s)
        return defaultSec;
    const m = /^(\d+(?:\.\d+)?)\s*(s|sec|秒|m|min|分|分钟|h|hr|小时|时|d|day|天)?$/i.exec(s);
    if (!m)
        return null;
    const val = Number(m[1]);
    if (!Number.isFinite(val) || val < 0)
        return null;
    if (val === 0)
        return 0;
    const unit = (m[2] || 'm').toLowerCase();
    let sec = val;
    if (['m', 'min', '分', '分钟'].includes(unit))
        sec = val * 60;
    else if (['h', 'hr', '小时', '时'].includes(unit))
        sec = val * 3600;
    else if (['d', 'day', '天'].includes(unit))
        sec = val * 86400;
    return Math.max(1, Math.min(30 * 86400, Math.round(sec)));
}
/**
 * 解析主人 0-Token 审批与群管指令。
 */
export function parseOwnerModerationCommand(rawText, messageSegments = []) {
    const raw = String(rawText ?? '').trim();
    if (!raw)
        return null;
    // 1. 查看待审列表：#待审 / /待审 / #申请列表 / /申请列表
    if (/^(?:\/|#|!|！)\s*(?:待审|申请列表|入群申请)\s*$/i.test(raw)) {
        return { category: 'requests', action: 'list' };
    }
    // 2. 批准申请：#准 [J1|QQ] [备注] / /准 ... / #同意 ...
    const approveMatch = /^(?:\/|#|!|！)\s*(?:准|批准|同意)(?:\s+([\s\S]*)|$)/i.exec(raw);
    if (approveMatch) {
        const rest = String(approveMatch[1] ?? '').trim();
        if (!rest)
            return { category: 'requests', action: 'approve', target: '', remark: '' };
        const parts = rest.split(/\s+/);
        const first = parts[0].replace(/^#/, '');
        if (/^(?:J\d{1,7}|\d{5,15})$/i.test(first)) {
            return {
                category: 'requests',
                action: 'approve',
                target: first.toUpperCase(),
                remark: parts.slice(1).join(' ').trim(),
            };
        }
        return { category: 'requests', action: 'approve', target: '', remark: rest };
    }
    // 3. 拒绝申请：#拒 [J1|QQ] [理由] / /拒 ... / #拒绝 ...
    const rejectMatch = /^(?:\/|#|!|！)\s*(?:拒|拒绝|驳回)(?:\s+([\s\S]*)|$)/i.exec(raw);
    if (rejectMatch) {
        const rest = String(rejectMatch[1] ?? '').trim();
        if (!rest)
            return { category: 'requests', action: 'reject', target: '', reason: '' };
        const parts = rest.split(/\s+/);
        const first = parts[0].replace(/^#/, '');
        if (/^(?:J\d{1,7}|\d{5,15})$/i.test(first)) {
            return {
                category: 'requests',
                action: 'reject',
                target: first.toUpperCase(),
                reason: parts.slice(1).join(' ').trim(),
            };
        }
        return { category: 'requests', action: 'reject', target: '', reason: rest };
    }
    // 提取首个 @ 的 QQ 号作为辅助目标
    const firstAtQq = Array.isArray(messageSegments)
        ? (() => {
            const hit = messageSegments.find((seg) => seg?.type === 'at' && /^\d{5,15}$/.test(String(seg?.data?.qq ?? '').trim()));
            return hit ? String(hit.data.qq).trim() : '';
        })()
        : '';
    // 4. 禁言：#禁言 [@某人 或 QQ号] [10m]
    const muteMatch = /^(?:\/|#|!|！)\s*禁言(?:\s+([\s\S]*)|$)/i.exec(raw);
    if (muteMatch) {
        const tokens = String(muteMatch[1] ?? '')
            .trim()
            .split(/\s+/)
            .filter(Boolean);
        let targetQq = firstAtQq;
        let durationRaw = '';
        for (const tok of tokens) {
            const cleanQq = tok.replace(/^@/, '');
            if (!targetQq && /^\d{5,15}$/.test(cleanQq)) {
                targetQq = cleanQq;
            }
            else if (!durationRaw &&
                /^\d+(?:\.\d+)?\s*(?:s|sec|秒|m|min|分|分钟|h|hr|小时|时|d|day|天)?$/i.test(tok)) {
                durationRaw = tok;
            }
        }
        return { category: 'group_admin', action: 'mute', targetQq, durationRaw };
    }
    // 5. 解禁：#解禁 [@某人 或 QQ号]
    const unmuteMatch = /^(?:\/|#|!|！)\s*解禁(?:\s+([\s\S]*)|$)/i.exec(raw);
    if (unmuteMatch) {
        const tokens = String(unmuteMatch[1] ?? '')
            .trim()
            .split(/\s+/)
            .filter(Boolean);
        let targetQq = firstAtQq;
        if (!targetQq) {
            const hit = tokens.find((t) => /^\d{5,15}$/.test(t.replace(/^@/, '')));
            if (hit)
                targetQq = hit.replace(/^@/, '');
        }
        return { category: 'group_admin', action: 'unmute', targetQq };
    }
    // 6. 踢人：#踢 [@某人 或 QQ号] [拉黑]
    const kickMatch = /^(?:\/|#|!|！)\s*(?:踢|踢出)(?:\s+([\s\S]*)|$)/i.exec(raw);
    if (kickMatch) {
        const rest = String(kickMatch[1] ?? '').trim();
        const tokens = rest.split(/\s+/).filter(Boolean);
        let targetQq = firstAtQq;
        if (!targetQq) {
            const hit = tokens.find((t) => /^\d{5,15}$/.test(t.replace(/^@/, '')));
            if (hit)
                targetQq = hit.replace(/^@/, '');
        }
        const rejectAgain = /(?:拉黑|永不|拒绝再加|block|ban)/i.test(rest);
        return { category: 'group_admin', action: 'kick', targetQq, rejectAgain };
    }
    // 7. 改名片：#改名片 <@某人 或 QQ号> <新名片>
    const cardMatch = /^(?:\/|#|!|！)\s*改名片(?:\s+([\s\S]*)|$)/i.exec(raw);
    if (cardMatch) {
        const rest = String(cardMatch[1] ?? '').trim();
        let targetQq = firstAtQq;
        let card = '';
        if (firstAtQq) {
            // 去掉开头的 @昵称 token
            const stripped = rest.replace(/^@\S+\s*/, '').trim();
            card = stripped;
        }
        else {
            const m = /^@?(\d{5,15})(?:\s+([\s\S]*))?$/.exec(rest);
            if (m) {
                targetQq = m[1];
                card = String(m[2] ?? '').trim();
            }
        }
        return { category: 'group_admin', action: 'set_card', targetQq, card };
    }
    return null;
}
