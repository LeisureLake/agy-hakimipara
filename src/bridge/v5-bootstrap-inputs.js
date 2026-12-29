export function isRow(value) {
    return value !== null && typeof value === 'object';
}
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { roleFileStem } from '../role-card.js';
import { AGY_ACCEPTED_EFFORT_OPTIONS, DEFAULT_AGY_MODEL } from '../agy-client.js';
export const SILENT_MARKER = '[SILENT]';
export function isSilentMarker(text) {
    return /^\s*\[SILENT\]\s*$/i.test(String(text ?? '').trim());
}
const SEND_TOOL_RE = /^mcp__(?:onebot|onebot-safe)__(?:qq_(?:send_group_message|send_private_message|reply|send_burst|send_message|send_sticker|send_self_image|send_generated_image|send_web_image|extract_and_send_video|send_bili_digest_forward|codex_generate_image|speak|send_voice|share_music)|wechat_(?:pat|send_file))$/;
export function isSendToolName(name) {
    return SEND_TOOL_RE.test(String(name ?? ''));
}
export function isSuppressedSendToolArgs(rawArgs) {
    if (!rawArgs)
        return false;
    let obj = rawArgs;
    if (typeof rawArgs === 'string') {
        const trimmed = rawArgs.trim();
        if (!trimmed.startsWith('{'))
            return false;
        try {
            obj = JSON.parse(trimmed);
        }
        catch {
            return false;
        }
    }
    if (!isRow(obj))
        return false;
    if (obj.arguments && typeof obj.arguments === 'object')
        obj = obj.arguments;
    else if (typeof obj.arguments === 'string' && obj.arguments.trim().startsWith('{')) {
        try {
            obj = JSON.parse(obj.arguments);
        }
        catch (cause) {
            fallbackChannel.publish('bridge.bootstrap-fs-and-lock:lookup:isSuppressedSendToolArgs.parse', cause);
        }
    }
    else if (obj.input && typeof obj.input === 'object') {
        obj = obj.input;
    }
    return isRow(obj) && (obj.sendToChat === false || obj.previewOnly === true);
}
export function isSuppressedSendToolResult(resultText, toolName = '') {
    if (typeof resultText !== 'string')
        return false;
    const trimmed = resultText.trim();
    if (!trimmed.startsWith('{'))
        return false;
    try {
        const parsed = JSON.parse(trimmed);
        return parsed?.sentToChat === false || parsed?.sent === false || parsed?.previewOnly === true;
    }
    catch {
        // 仅观看时，视频工具在单行 JSON 后另附 read_file 提示。只信首行的明确回执。
        if (!/^mcp__(?:onebot|onebot-safe)__qq_extract_and_send_video$/.test(toolName))
            return false;
        const lines = trimmed.split('\n', 3);
        if (lines.length !== 2 || !lines[1].startsWith('[外链视频已提取落盘'))
            return false;
        try {
            const receipt = JSON.parse(lines[0]);
            return receipt?.ok === true && receipt.sent === false && receipt.sentToChat !== true;
        }
        catch {
            return false;
        }
    }
}
export const SPACE_SPLIT_HINT = '想分多条消息时用空格分隔；不想分条就不要加空格，用标点连接。注意：中英文/数字之间的空格也会被当作分条信号。';
export const DIRECTION_HINT = '注意：消息里的 [引用 某人：...] 表示这句话是在回应被引用的人；引用的是你的消息才是在找你，引用别人时别默认是在找你。';
export const REASONING_EFFORT_OPTIONS = ['low', 'high', 'max'];
export const REASONING_EFFORT_DEFAULT = 'max';
export const REASONING_EFFORT_NONE = 'none';
export const AGY_DEFAULT_MODEL = DEFAULT_AGY_MODEL;
export const AGY_DEFAULT_EFFORT = 'low';
const AGY_FALLBACK_EFFORT_OPTIONS = ['low', 'medium', 'high', 'xhigh', 'max'];
export function agyEffortOptions() {
    return typeof AGY_ACCEPTED_EFFORT_OPTIONS !== 'undefined' && Array.isArray(AGY_ACCEPTED_EFFORT_OPTIONS) && AGY_ACCEPTED_EFFORT_OPTIONS.length > 0
        ? AGY_ACCEPTED_EFFORT_OPTIONS
        : AGY_FALLBACK_EFFORT_OPTIONS;
}
export function normalizeReasoningEffort(value) {
    const v = String(value ?? '').trim();
    if (!v || /\p{Cc}/u.test(v)) {
        throw new Error(`思考强度不能为空或包含控制字符；${REASONING_EFFORT_NONE} 表示不指定`);
    }
    if (v.toLowerCase() === REASONING_EFFORT_NONE)
        return REASONING_EFFORT_NONE;
    return v;
}
export function escapeCqText(text) {
    return String(text ?? '').replace(/\[CQ:/gi, '[CQ：');
}
export function unquoteJsonString(value) {
    if (typeof value !== 'string')
        return value;
    const t = value.trim();
    if (t.startsWith('"')) {
        try {
            const parsed = JSON.parse(t);
            if (typeof parsed === 'string')
                return parsed;
        }
        catch (cause) {
            fallbackChannel.publish('bridge.bootstrap-fs-and-lock:lookup:unquoteJsonString.parse', cause);
        }
    }
    return value;
}
export function sanitizeRoleName(name) {
    return roleFileStem(name);
}
export function normalizeOwnerQQ(value) {
    if (value === undefined || value === null)
        return null;
    const s = String(value).trim();
    if (!s)
        return null;
    if (!/^\d+$/.test(s))
        throw new Error('ownerQQ 必须是 QQ 号（正整数）');
    const n = Number(s);
    if (!Number.isSafeInteger(n) || n <= 0)
        throw new Error('ownerQQ 必须是 QQ 号（正整数）');
    return n;
}
export function normalizeAdminQQs(value, ownerQQ = null, { strict = false } = {}) {
    if (value === undefined || value === null || value === '')
        return [];
    const rawList = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,，、;；]+/).filter(Boolean) : [];
    const ownerStr = ownerQQ != null && String(ownerQQ).trim() !== '' ? String(ownerQQ).trim() : '';
    const seen = new Set();
    const out = [];
    for (const item of rawList) {
        const s = String(item ?? '')
            .trim()
            .replace(/^(?:qq:)?(?:private:)?/i, '');
        if (!s)
            continue;
        if (!/^\d+$/.test(s)) {
            if (strict)
                throw new Error(`副管理员 QQ 号无效：${s}（必须是正整数）`);
            continue;
        }
        const n = Number(s);
        if (!Number.isSafeInteger(n) || n <= 0) {
            if (strict)
                throw new Error(`副管理员 QQ 号无效：${s}（必须是正整数）`);
            continue;
        }
        const key = String(n);
        if (key === ownerStr || seen.has(key))
            continue;
        seen.add(key);
        out.push(n);
        if (out.length >= 50)
            break;
    }
    return out;
}
export function normalizeAccessMode(value) {
    return String(value ?? '')
        .trim()
        .toLowerCase() === 'blacklist'
        ? 'blacklist'
        : 'whitelist';
}
export function isQqAdminOrOwner(userId, cfg) {
    const s = String(userId ?? '')
        .trim()
        .replace(/^(?:qq:)?(?:private:)?/i, '');
    if (!s || !/^\d+$/.test(s))
        return false;
    if (cfg?.ownerQQ != null && String(cfg.ownerQQ).trim() !== '' && s === String(cfg.ownerQQ).trim())
        return true;
    return Array.isArray(cfg?.adminQQs) && cfg.adminQQs.some((a) => String(a).trim() === s);
}
export function normalizeIdList(value) {
    if (!Array.isArray(value))
        return [];
    const out = [];
    for (const v of value) {
        const raw = String(v ?? '').trim();
        if (!raw)
            continue;
        if (/^\d+$/.test(raw)) {
            out.push(raw);
            continue;
        }
        const m = /^(qq|wechat):(?:(group|private):)?(\d+)$/i.exec(raw);
        if (m) {
            out.push(m[2] ? `${m[1].toLowerCase()}:${m[2].toLowerCase()}:${m[3]}` : `${m[1].toLowerCase()}:${m[3]}`);
        }
    }
    return out;
}
export function ignoredSender(id, cfg) {
    const sender = String(id ?? '');
    if (!sender || isQqAdminOrOwner(sender, cfg))
        return false;
    return Array.isArray(cfg.ignore?.sendQQ) && cfg.ignore.sendQQ.includes(sender);
}
export { DEFAULT_WECHAT_CONFIG, resolveBundledWechatBridge, normalizeWechatConfig } from '../v5/wechat-config.js';
