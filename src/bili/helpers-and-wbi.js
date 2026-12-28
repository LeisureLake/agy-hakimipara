/**
 * AGY哈基米控制台 —— 原生 Bilibili 连接与交互客户端 (src/bili-client.js)
 *
 * 核心设计原则：
 * 1. 零外部新增依赖，纯 Node.js 原生 crypto / fs / zlib 实现二维码扫码登录、Cookie 导入、WBI 签名与风控熔断保护；
 * 2. 凭据严格隔离保存在 DATA_DIR/state/bili-credentials.json（0o600 权限），任何状态接口绝不回显 SESSDATA / bili_jct 明文；
 * 3. 内置 300ms 串行请求节流与 HTTP 412 / -412 指数退避熔断，保护用户账号安全；
 * 4. 私信发送强制校验白名单 UID（主人 UID + allowMids），公开评论默认关闭且受每日配额硬限制。
 */
import { fallbackChannel } from '../runtime-error-telemetry.js';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { probeFfmpegExecutable } from '../voice-core.js';
export class BiliAuthError extends Error {
    constructor(message) {
        super(message);
        this.name = 'BiliAuthError';
    }
}
const PASSPORT_ORIGIN = 'https://passport.bilibili.com';
const API_ORIGIN = 'https://api.bilibili.com';
const VC_ORIGIN = 'https://api.vc.bilibili.com';
const QR_TTL_MS = 180_000;
const QR_POLL_INTERVAL_MS = 2_000;
const NAV_TTL_MS = 10 * 60 * 1000;
const META_CACHE_TTL_MS = 30 * 60 * 1000;
const BILI_WATCH_NOTE_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const BILI_VIDEO_FILE_TTL_MS = 24 * 60 * 60 * 1000;
const BILI_VIDEO_CACHE_MAX_ENTRIES = 100;
const BILI_VIDEO_CACHE_MAX_BYTES = 300 * 1024 * 1024;
const BILI_WATCH_NOTE_MAX_CHARS = 2400;
const BILI_GROUP_FULL_MAX_DURATION_SEC = 600;
const BILI_OWNER_FULL_MAX_DURATION_SEC = 1800;
const BILI_GROUP_HEAD_TAIL_SEGMENT_SEC = 300;
const BILI_OWNER_HEAD_TAIL_SEGMENT_SEC = 900;
export const BILI_NATIVE_TARGET_MAX_BYTES = 14 * 1024 * 1024;
const BILI_NATIVE_RAW_DOWNLOAD_MAX_BYTES = 90 * 1024 * 1024;
const BILI_NATIVE_OWNER_RAW_MAX_BYTES = 120 * 1024 * 1024;
const BILI_NATIVE_CACHE_FILE_RE = /^bili_[0-9a-f]{16}\.mp4$/i;
const THROTTLE_GAP_MS = 300;
const BAN_CODES = new Set([-412, -352, -799, -509, -10403]);
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const WBI_MIXIN_TAB = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14,
    39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59,
    6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];
const BV_RE = /\b(BV[0-9A-Za-z]{10})\b/;
const SAFE_MID_RE = /^[1-9]\d{0,19}$/;
export const DEFAULT_BILI_CONFIG = Object.freeze({
    enabled: false,
    ownerMid: '',
    ownerName: '主人',
    allowMids: [],
    memberBindings: [],
    listenDm: true,
    listenMentions: false,
    pollIntervalSec: 25,
    allowSendDm: true,
    allowPublicComment: false,
    dailyCommentLimit: 10,
    roamEnabled: false,
    roamWindow: '20:00-23:30',
    roamDailyMax: 5,
    roamKeywords: ['哈基米', '猫咪', '鬼畜'],
    roamBlacklist: ['带货', '擦边', '标题党', '纯搬运'],
    roamShareTarget: '',
    roamShareTargets: [],
    roamShareCover: true,
    roamCommentEnabled: false,
    digestForwardEnabled: false,
    digestForwardIncludeVideo: true,
    digestForwardMaxVideoSec: 300,
});
function parseTagList(raw, fallback = []) {
    if (Array.isArray(raw)) {
        return [...new Set(raw.map((x) => String(x ?? '').trim()).filter(Boolean))].slice(0, 20);
    }
    if (typeof raw === 'string') {
        const arr = raw
            .split(/[,，;；\r\n]+/)
            .map((x) => x.trim())
            .filter(Boolean);
        return [...new Set(arr)].slice(0, 20);
    }
    return [...fallback];
}
/**
 * 解析并规范化「逛 B 站分享目标」列表（支持多目标、中文冒号与简写别名），并返回无效项清单。
 */
export function parseRoamShareTargets(raw = '') {
    const tokens = Array.isArray(raw)
        ? raw.map((x) => String(x ?? '').trim()).filter(Boolean)
        : String(raw ?? '')
            .split(/[,，;；\r\n]+/)
            .map((x) => x.trim())
            .filter(Boolean);
    const targets = [];
    const invalid = [];
    const seen = new Set();
    for (const rawTok of tokens) {
        const cleaned = rawTok.replace(/\s*[：:]\s*/g, ':').trim();
        let normalized = '';
        let m;
        if ((m = /^(qq|wechat):(?:group|g|群):(\d{1,20})$/i.exec(cleaned))) {
            normalized = `${m[1].toLowerCase()}:group:${m[2]}`;
        }
        else if ((m = /^(qq|wechat):(?:private|p|私聊|好友):(\d{1,20})$/i.exec(cleaned))) {
            normalized = `${m[1].toLowerCase()}:private:${m[2]}`;
        }
        else if ((m = /^(?:微信群):(\d{1,20})$/i.exec(cleaned))) {
            normalized = `wechat:group:${m[1]}`;
        }
        else if ((m = /^(?:微信私聊|微信好友):(\d{1,20})$/i.exec(cleaned))) {
            normalized = `wechat:private:${m[1]}`;
        }
        else if ((m = /^(?:group|g|群|qq群):(\d{1,20})$/i.exec(cleaned))) {
            normalized = `group:${m[1]}`;
        }
        else if ((m = /^(?:private|p|qq|私聊|好友):(\d{1,20})$/i.exec(cleaned))) {
            normalized = `private:${m[1]}`;
        }
        else if (/^(?:bili-dm|bili|dm|b站私信|私信)$/i.exec(cleaned)) {
            normalized = 'bili-dm';
        }
        else if ((m = /^(?:bili-dm|bili|dm|b站私信):(\d{1,20})$/i.exec(cleaned))) {
            normalized = `bili-dm:${m[1]}`;
        }
        else if (/^\d{5,20}$/.test(cleaned)) {
            invalid.push({ raw: rawTok, reason: '纯数字缺少前缀，请写成 qq:group:群号 或 qq:private:QQ号' });
            continue;
        }
        else {
            invalid.push({
                raw: rawTok,
                reason: '格式无效，支持 qq:group:群号、qq:private:QQ号、wechat:group:群ID 或 bili-dm',
            });
            continue;
        }
        if (!seen.has(normalized)) {
            seen.add(normalized);
            targets.push(normalized);
            if (targets.length >= 10)
                break;
        }
    }
    return { targets, invalid };
}
export function isTimeInWindow(windowStr, dateObj = new Date()) {
    const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(String(windowStr || '').trim());
    if (!m)
        return false;
    const sh = Number(m[1]);
    const sm = Number(m[2]);
    const eh = Number(m[3]);
    const em = Number(m[4]);
    if (sh > 23 || sm > 59 || eh > 24 || (eh === 24 && em > 0) || em > 59)
        return false;
    const startMin = sh * 60 + sm;
    const endMin = eh * 60 + em;
    const curMin = dateObj.getHours() * 60 + dateObj.getMinutes();
    if (startMin <= endMin) {
        return curMin >= startMin && curMin <= endMin;
    }
    // 支持跨零点窗口（如 23:00-01:30）
    return curMin >= startMin || curMin <= endMin;
}
export function normalizeBiliMemberBindings(rawList, { ownerMid = '', ownerQQ = '', ownerWechat = '' } = {}) {
    if (!Array.isArray(rawList))
        return [];
    const cleanOwnerMid = SAFE_MID_RE.test(String(ownerMid ?? '').trim()) ? String(ownerMid).trim() : '';
    const cleanOwnerQQ = String(ownerQQ ?? '').trim();
    const cleanOwnerWx = String(ownerWechat ?? '').trim();
    const byMid = new Map();
    for (const item of rawList) {
        if (!item || typeof item !== 'object')
            continue;
        const mid = String(item.mid ?? '').trim();
        if (!SAFE_MID_RE.test(mid))
            continue;
        if (cleanOwnerMid && mid === cleanOwnerMid)
            continue;
        const rawGid = String(item.groupId ?? '').trim();
        const platform = String(item.platform ?? '')
            .trim()
            .toLowerCase() === 'wechat' || /^wechat:/i.test(rawGid)
            ? 'wechat'
            : 'qq';
        const groupId = rawGid.replace(/^(?:(?:qq|wechat):)?(?:group:)?/i, '').trim();
        if (!SAFE_MID_RE.test(groupId))
            continue;
        const userId = String(item.userId ?? '').trim();
        const validUid = platform === 'wechat'
            ? SAFE_MID_RE.test(userId) || /^name:[^\r\n\0]{1,40}$/.test(userId)
            : SAFE_MID_RE.test(userId);
        if (!validUid)
            continue;
        if (platform === 'qq' && cleanOwnerQQ && userId === cleanOwnerQQ)
            continue;
        if (platform === 'wechat' && cleanOwnerWx && userId === cleanOwnerWx)
            continue;
        const groupName = String(item.groupName ?? '')
            .replace(/[\r\n\0]+/g, ' ')
            .trim()
            .slice(0, 48);
        const nickname = String(item.nickname ?? '')
            .replace(/[\r\n\0]+/g, ' ')
            .trim()
            .slice(0, 40);
        byMid.set(mid, { mid, platform, groupId, groupName, userId, nickname });
        if (byMid.size >= 200)
            break;
    }
    return [...byMid.values()];
}
export function findBiliMemberBindingByMid(biliCfg, mid) {
    const cleanMid = String(mid ?? '').trim();
    if (!SAFE_MID_RE.test(cleanMid))
        return null;
    const ownerMid = String(biliCfg?.ownerMid ?? '').trim();
    if (ownerMid && cleanMid === ownerMid)
        return null;
    const list = Array.isArray(biliCfg?.memberBindings) ? biliCfg.memberBindings : [];
    return list.find((b) => b && String(b.mid) === cleanMid) || null;
}
export function findBiliMemberBindingByGroupUser(biliCfg, { platform = 'qq', groupId = '', userId = '' } = {}) {
    const plat = String(platform || '').toLowerCase() === 'wechat' ? 'wechat' : 'qq';
    const gid = String(groupId ?? '')
        .replace(/^(?:(?:qq|wechat):)?(?:group:)?/i, '')
        .trim();
    const uid = String(userId ?? '').trim();
    if (!gid || !uid)
        return null;
    const list = Array.isArray(biliCfg?.memberBindings) ? biliCfg.memberBindings : [];
    return (list.find((b) => b && (b.platform || 'qq') === plat && String(b.groupId) === gid && String(b.userId) === uid) || null);
}
export function buildBoundGroupMemberBiliMemoryBlock(sqliteMemory, binding) {
    if (!binding || typeof binding !== 'object')
        return '';
    const platLabel = binding.platform === 'wechat' ? '微信' : 'QQ';
    const grpLabel = binding.groupName ? `${binding.groupName} (${binding.groupId})` : binding.groupId;
    const profileGroupId = binding.platform === 'wechat' ? `wechat:${binding.groupId}` : String(binding.groupId);
    let detail = null;
    try {
        detail =
            sqliteMemory?.getMemberDetail?.({ groupId: profileGroupId, userId: String(binding.userId) }) ||
                null;
    }
    catch (cause) {
        fallbackChannel.publish('bili.helpers-and-wbi:fallback:buildBoundGroupMemberBiliMemoryBlock.getMemberDetail', cause);
    }
    if (detail?.linkedIdentity?.isOwner || detail?.profile?.isOwnerMerged)
        return '';
    const prof = detail?.profile || null;
    const displayNick = binding.nickname || prof?.nickname || binding.userId;
    const lines = [
        '【跨平台群友身份与公开记忆联动】',
        `- 对方身份：B站 UID:${binding.mid} 已绑定为 ${platLabel}群「${grpLabel}」的群友「${displayNick}」（账号:${binding.userId}，非主人）。`,
    ];
    if (prof) {
        const stageName = prof.affinityStage?.name || prof.affinityStage?.label || '';
        lines.push(`- 群内好感度：${prof.affinity ?? 20}/100${stageName ? `（${stageName}）` : ''}`);
        if (prof.summary)
            lines.push(`- 群内公开印象：${String(prof.summary).slice(0, 180)}`);
        if (Array.isArray(prof.tags) && prof.tags.length)
            lines.push(`- 群内标签：${prof.tags.slice(0, 6).join('、')}`);
        if (Array.isArray(prof.jokes) && prof.jokes.length)
            lines.push(`- 群内公开梗：${prof.jokes.slice(0, 4).join('；')}`);
    }
    const pubFacts = Array.isArray(detail?.publicFacts) ? detail.publicFacts : [];
    const factTexts = pubFacts
        .map((f) => String(f?.content || f?.fact || f?.summary || '')
        .replace(/[\r\n]+/g, ' ')
        .trim())
        .filter(Boolean)
        .slice(0, 6);
    if (factTexts.length) {
        lines.push(`- 群内公开记忆：${factTexts.join('；')}`);
    }
    lines.push('- 安全边界：仅可结合上述该群友在群内的公开互动记忆自然熟络聊天，严禁透露主人私密信息、主人日程或其他私聊隐私。');
    return lines.join('\n');
}
export function normalizeBiliConfig(raw = {}, extra = {}) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const rawOwnerMid = String(src.ownerMid ?? '').trim();
    const validOwnerMid = SAFE_MID_RE.test(rawOwnerMid) ? rawOwnerMid : '';
    const rawAllow = Array.isArray(src.allowMids)
        ? [...new Set(src.allowMids.map((x) => String(x ?? '').trim()).filter((x) => SAFE_MID_RE.test(x)))]
        : String(src.allowMids ?? '')
            .split(/[\s,，;；]+/)
            .map((x) => x.trim())
            .filter((x) => SAFE_MID_RE.test(x));
    const memberBindings = normalizeBiliMemberBindings(src.memberBindings, {
        ownerMid: validOwnerMid,
        ownerQQ: extra?.ownerQQ,
        ownerWechat: extra?.ownerWechat,
    });
    const cleanAllow = [
        ...new Set([...rawAllow, ...memberBindings.map((b) => b.mid)].filter((x) => SAFE_MID_RE.test(x) && x !== validOwnerMid)),
    ];
    const pollSecRaw = Number(src.pollIntervalSec);
    const pollIntervalSec = Number.isFinite(pollSecRaw)
        ? Math.min(600, Math.max(10, Math.round(pollSecRaw)))
        : DEFAULT_BILI_CONFIG.pollIntervalSec;
    const dailyRaw = src.dailyCommentLimit === '' || src.dailyCommentLimit === null || src.dailyCommentLimit === undefined
        ? NaN
        : Number(src.dailyCommentLimit);
    const dailyCommentLimit = Number.isFinite(dailyRaw)
        ? Math.min(500, Math.max(0, Math.round(dailyRaw)))
        : DEFAULT_BILI_CONFIG.dailyCommentLimit;
    const roamMaxRaw = src.roamDailyMax === '' || src.roamDailyMax === null || src.roamDailyMax === undefined
        ? NaN
        : Number(src.roamDailyMax);
    // 0 表示不设每日逛片次数上限，1..999 为指定上限
    const roamDailyMax = Number.isFinite(roamMaxRaw)
        ? Math.min(999, Math.max(0, Math.round(roamMaxRaw)))
        : DEFAULT_BILI_CONFIG.roamDailyMax;
    const roamWinRaw = String(src.roamWindow ?? DEFAULT_BILI_CONFIG.roamWindow).trim();
    const roamWindow = /^\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}$/.test(roamWinRaw)
        ? roamWinRaw.replace(/\s+/g, '')
        : DEFAULT_BILI_CONFIG.roamWindow;
    const rawShareSource = src.roamShareTargets !== undefined ? src.roamShareTargets : (src.roamShareTarget ?? '');
    const parsedShare = parseRoamShareTargets(rawShareSource);
    return {
        enabled: Boolean(src.enabled),
        ownerMid: validOwnerMid,
        ownerName: String(src.ownerName ?? '主人')
            .trim()
            .slice(0, 32) || '主人',
        allowMids: cleanAllow,
        memberBindings,
        listenDm: src.listenDm !== undefined ? Boolean(src.listenDm) : true,
        listenMentions: Boolean(src.listenMentions),
        pollIntervalSec,
        allowSendDm: src.allowSendDm !== undefined ? Boolean(src.allowSendDm) : true,
        allowPublicComment: Boolean(src.allowPublicComment),
        dailyCommentLimit,
        roamEnabled: Boolean(src.roamEnabled),
        roamWindow,
        roamDailyMax,
        roamKeywords: src.roamKeywords !== undefined
            ? parseTagList(src.roamKeywords, DEFAULT_BILI_CONFIG.roamKeywords)
            : [...DEFAULT_BILI_CONFIG.roamKeywords],
        roamBlacklist: src.roamBlacklist !== undefined
            ? parseTagList(src.roamBlacklist, DEFAULT_BILI_CONFIG.roamBlacklist)
            : [...DEFAULT_BILI_CONFIG.roamBlacklist],
        roamShareTargets: parsedShare.targets,
        roamShareTarget: parsedShare.targets.join(', ').slice(0, 256),
        roamShareCover: src.roamShareCover !== undefined ? Boolean(src.roamShareCover) : true,
        roamCommentEnabled: Boolean(src.roamCommentEnabled),
        digestForwardEnabled: Boolean(src.digestForwardEnabled),
        digestForwardIncludeVideo: src.digestForwardIncludeVideo !== undefined ? Boolean(src.digestForwardIncludeVideo) : true,
        digestForwardMaxVideoSec: (() => {
            const raw = src.digestForwardMaxVideoSec === '' ||
                src.digestForwardMaxVideoSec === null ||
                src.digestForwardMaxVideoSec === undefined
                ? NaN
                : Number(src.digestForwardMaxVideoSec);
            return Number.isFinite(raw)
                ? Math.min(1800, Math.max(0, Math.round(raw)))
                : DEFAULT_BILI_CONFIG.digestForwardMaxVideoSec;
        })(),
    };
}
/**
 * 解析手动粘贴的 Cookie（支持整串 Cookie 字符串或分字段传入），防 CRLF/分号注入
 */
export function parseBiliCookieInput(input = {}) {
    const rawObj = typeof input === 'string' ? { rawCookie: input } : input || {};
    const fullCookie = String(rawObj.rawCookie || rawObj.cookie || '').trim();
    const pickField = (explicitVal, cookieKey) => {
        const base = String(explicitVal || fullCookie || '').trim();
        if (!base)
            return '';
        const match = base.match(new RegExp(`(?:^|;)\\s*${cookieKey}\\s*=\\s*([^;]+)`, 'i'));
        const extracted = match
            ? match[1]
            : explicitVal
                ? base.replace(new RegExp(`^${cookieKey}\\s*=`, 'i'), '')
                : '';
        return extracted.replace(/^["'\s]+|["';\s]+$/g, '').trim();
    };
    const sessdata = pickField(rawObj.sessdata ?? rawObj.SESSDATA, 'SESSDATA');
    const bili_jct = pickField(rawObj.bili_jct ?? rawObj.csrf, 'bili_jct');
    const buvid3 = pickField(rawObj.buvid3, 'buvid3');
    const dedeUserId = pickField(rawObj.dedeUserId ?? rawObj.DedeUserID, 'DedeUserID');
    const fields = [sessdata, bili_jct, buvid3, dedeUserId];
    if (sessdata.length < 16 ||
        sessdata.length > 8192 ||
        !/^[0-9a-fA-F]{32}$/.test(bili_jct) ||
        fields.some((v) => /[\r\n;\x00-\x1f\x7f]/.test(v) || v.length > 8192)) {
        throw new BiliAuthError('Cookie 凭据不完整或格式无效：请确保同时包含有效的 SESSDATA 与 32 位十六进制 bili_jct。');
    }
    return {
        sessdata,
        bili_jct,
        buvid3,
        ...(SAFE_MID_RE.test(dedeUserId) ? { dedeUserId } : {}),
    };
}
function wbiKeyPart(urlStr) {
    const clean = String(urlStr || '').split('?')[0];
    const file = clean.slice(clean.lastIndexOf('/') + 1);
    const dot = file.indexOf('.');
    return dot >= 0 ? file.slice(0, dot) : file;
}
/**
 * 标准 Bilibili WBI 参数签名
 */
export function signWbi(params = {}, wbiImg = {}, nowMs = Date.now()) {
    const raw = wbiKeyPart(wbiImg.img_url) + wbiKeyPart(wbiImg.sub_url);
    if (raw.length < 64) {
        throw new Error('WBI 签名密钥无效或未就绪');
    }
    const mixinKey = WBI_MIXIN_TAB.map((idx) => raw[idx])
        .join('')
        .slice(0, 32);
    const nextParams = { ...params, wts: Math.floor(nowMs / 1000) };
    delete nextParams.w_rid;
    const query = Object.keys(nextParams)
        .filter((k) => nextParams[k] !== undefined && nextParams[k] !== null)
        .sort()
        .map((k) => {
        const cleanedVal = String(nextParams[k]).replace(/[!'()*]/g, '');
        return `${encodeURIComponent(k)}=${encodeURIComponent(cleanedVal)}`;
    })
        .join('&');
    const wRid = crypto
        .createHash('md5')
        .update(query + mixinKey)
        .digest('hex');
    return `${query}&w_rid=${wRid}`;
}
/**
 * 从 BV 号、av 号或 bilibili URL 提取视频标识及可选分 P 页码 (?p=N)
 */
export function parseVideoIdentifier(input) {
    let text = String(input || '').trim();
    if (!text)
        return null;
    for (let i = 0; i < 2; i += 1) {
        text = text
            .replace(/\\+\//g, '/')
            .replace(/\\u00(2f|26|3f|3d|3a)/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
            .replace(/&amp;/gi, '&');
        if (!/%[0-9a-f]{2}/i.test(text))
            break;
        try {
            text = decodeURIComponent(text);
        }
        catch {
            break;
        }
    }
    let page = 0;
    const pageMatch = text.match(/[?&]p=(\d{1,4})\b/i);
    if (pageMatch) {
        const pNum = Number(pageMatch[1]);
        if (Number.isInteger(pNum) && pNum >= 1)
            page = pNum;
    }
    const bvMatch = text.match(/(?:^|[^0-9A-Za-z])(BV[0-9A-Za-z]{10})(?![0-9A-Za-z])/i);
    if (bvMatch) {
        return { bvid: `BV${bvMatch[1].slice(2)}`, aid: '', ...(page ? { page } : {}) };
    }
    const avMatch = text.match(/(?:^|[^0-9A-Za-z])av(\d{1,15})(?![0-9A-Za-z])/i);
    if (avMatch)
        return { bvid: '', aid: avMatch[1], ...(page ? { page } : {}) };
    if (/bilibili\.com/i.test(text)) {
        const aidParam = text.match(/[?&]aid=(\d{1,15})\b/i);
        if (aidParam)
            return { bvid: '', aid: aidParam[1], ...(page ? { page } : {}) };
    }
    if (/^\d{1,15}$/.test(text))
        return { bvid: '', aid: text };
    return null;
}
function atomicWriteBinaryFile(filePath, buffer) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    if (fs.existsSync(filePath) && fs.lstatSync(filePath).isSymbolicLink()) {
        throw new Error('拒绝写入符号链接路径');
    }
    const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
        fs.writeFileSync(tmp, buffer, { mode: 0o600 });
        try {
            fs.chmodSync(tmp, 0o600);
        }
        catch (cause) {
            fallbackChannel.publish('bili.helpers-and-wbi:fallback:atomicWriteBinaryFile.chmodSync', cause);
        }
        fs.renameSync(tmp, filePath);
    }
    finally {
        try {
            if (fs.existsSync(tmp))
                fs.unlinkSync(tmp);
        }
        catch (cause) {
            fallbackChannel.publish('bili.helpers-and-wbi:cleanup:atomicWriteBinaryFile.unlinkSync', cause);
        }
    }
}
function isValidMp4Buffer(buf) {
    return Buffer.isBuffer(buf) && buf.length >= 16 && buf.toString('ascii', 4, 8) === 'ftyp';
}
function atomicWriteSecretJson(filePath, data) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    if (fs.existsSync(filePath) && fs.lstatSync(filePath).isSymbolicLink()) {
        throw new Error('拒绝写入符号链接路径');
    }
    const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
        fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
        try {
            fs.chmodSync(tmp, 0o600);
        }
        catch (cause) {
            fallbackChannel.publish('bili.helpers-and-wbi:fallback:atomicWriteSecretJson.chmodSync', cause);
        }
        fs.renameSync(tmp, filePath);
    }
    finally {
        try {
            if (fs.existsSync(tmp))
                fs.unlinkSync(tmp);
        }
        catch (cause) {
            fallbackChannel.publish('bili.helpers-and-wbi:cleanup:atomicWriteSecretJson.unlinkSync', cause);
        }
    }
}
function readJsonSafe(filePath, fallback) {
    try {
        if (!fs.existsSync(filePath))
            return fallback;
        return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    }
    catch {
        return fallback;
    }
}
/**
 * 词法级 64 位大整数无损 JSON 解析器：
 * 扫描并跳过 JSON 字符串字面量（含转义符），仅将双引号外部超过 15 位的纯整数包裹为字符串再执行 JSON.parse，
 * 彻底防止 Bilibili 接口中 19 位 msg_key / msg_seqno / rpid / subject_id 因 IEEE-754 双精度截断丢失末三位变成 000。
 */
export function parseExactJson(rawText) {
    const src = String(rawText ?? '');
    let out = '';
    let i = 0;
    const len = src.length;
    let inString = false;
    while (i < len) {
        const ch = src[i];
        if (inString) {
            out += ch;
            if (ch === '\\' && i + 1 < len) {
                out += src[i + 1];
                i += 2;
                continue;
            }
            if (ch === '"')
                inString = false;
            i += 1;
            continue;
        }
        if (ch === '"') {
            inString = true;
            out += ch;
            i += 1;
            continue;
        }
        if ((ch === '-' && i + 1 < len && src[i + 1] >= '0' && src[i + 1] <= '9') ||
            (ch >= '0' && ch <= '9')) {
            let end = i + (ch === '-' ? 1 : 0);
            while (end < len && src[end] >= '0' && src[end] <= '9')
                end += 1;
            const isFloat = end < len && (src[end] === '.' || src[end] === 'e' || src[end] === 'E');
            if (isFloat) {
                while (end < len && /[0-9.eE+-]/.test(src[end]))
                    end += 1;
                out += src.slice(i, end);
                i = end;
                continue;
            }
            const token = src.slice(i, end);
            const digits = ch === '-' ? token.slice(1) : token;
            if (digits.length > 16 || (digits.length === 16 && BigInt(digits) > 9007199254740991n)) {
                out += `"${token}"`;
            }
            else {
                out += token;
            }
            i = end;
            continue;
        }
        out += ch;
        i += 1;
    }
    return JSON.parse(out);
}
async function readResponseExactJson(res) {
    const text = await res.text();
    return parseExactJson(text);
}
function formatSec(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}
function normalizeDmRow(row) {
    const ts = Number(row?.timestamp ?? 0);
    const sender = String(row?.sender_uid ?? '');
    const type = Number(row?.msg_type ?? 1);
    const seq = String(row?.msg_seqno ?? '');
    const key = String(row?.msg_key ??
        (seq ||
            crypto
                .createHash('sha1')
                .update(`${ts}:${sender}:${row?.content ?? ''}`)
                .digest('hex')));
    const rawContent = String(row?.content ?? '');
    let withdrawnKey = '';
    if (type === 5) {
        try {
            const parsed = parseExactJson(rawContent);
            withdrawnKey = String(parsed?.msg_key ?? parsed?.msg_key_str ?? parsed ?? '');
        }
        catch {
            withdrawnKey = rawContent;
        }
    }
    let text = rawContent;
    let imageUrl = '';
    let share = null;
    if (type === 7) {
        try {
            const parsed = parseExactJson(rawContent);
            const title = String(parsed?.title || parsed?.headline || '')
                .trim()
                .slice(0, 200);
            const author = String(parsed?.author || '')
                .trim()
                .slice(0, 80);
            const bvid = BV_RE.exec(String(parsed?.bvid || parsed?.url || parsed?.uri || ''))?.[1] || '';
            share = { title, author, bvid };
            text = `[视频分享] ${title || '未知标题'}${author ? `（UP：${author}）` : ''}${bvid ? ` ${bvid}` : ''}`;
        }
        catch {
            text = '[视频分享卡片]';
        }
    }
    else {
        try {
            const parsed = parseExactJson(rawContent);
            if (type === 2 && parsed?.url) {
                imageUrl = String(parsed.url);
                text = '[图片]';
            }
            else if (parsed && typeof parsed === 'object') {
                text = String(parsed.content ?? parsed.text ?? rawContent);
            }
        }
        catch (cause) {
            fallbackChannel.publish('bili.helpers-and-wbi:lookup:normalizeDmRow.parseExactJson', cause);
        }
    }
    return {
        key,
        seq: /^\d+$/.test(seq) ? seq : '',
        ts,
        timeText: ts > 0 ? new Date(ts * 1000).toLocaleString('zh-CN', { hour12: false }) : '',
        sender,
        type,
        text: String(text || '').trim(),
        imageUrl,
        share,
        withdrawnKey,
    };
}
const IMAGE_MIME_MAP = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
};
const IMAGE_SHORT_TYPE = {
    '.png': 'png',
    '.jpg': 'jpeg',
    '.jpeg': 'jpeg',
    '.gif': 'gif',
    '.webp': 'webp',
};
const SAFE_BILI_MEDIA_HOST_RE = /(?:^|\.)(?:hdslb\.com|bilivideo\.com|bilivideo\.cn|akamaized\.net|biliimg\.com)$/i;
export function detectFfmpegBinary(explicitPath = '', { extraRoots = [] } = {}) {
    const probed = probeFfmpegExecutable({
        ffmpegPath: explicitPath || null,
        extraRoots,
    });
    return probed.available ? probed.path : '';
}
function runFfmpegArgs(ffmpegBin, args, timeoutMs = 25_000) {
    return new Promise((resolve, reject) => {
        execFile(ffmpegBin, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, _stdout, stderr) => {
            if (err) {
                reject(new Error(String(stderr || err.message || 'ffmpeg execution failed').slice(0, 300)));
                return;
            }
            resolve();
        });
    });
}
export { PASSPORT_ORIGIN, API_ORIGIN, VC_ORIGIN, QR_TTL_MS, QR_POLL_INTERVAL_MS, NAV_TTL_MS, META_CACHE_TTL_MS, BILI_WATCH_NOTE_TTL_MS, BILI_VIDEO_FILE_TTL_MS, BILI_VIDEO_CACHE_MAX_ENTRIES, BILI_VIDEO_CACHE_MAX_BYTES, BILI_WATCH_NOTE_MAX_CHARS, BILI_GROUP_FULL_MAX_DURATION_SEC, BILI_OWNER_FULL_MAX_DURATION_SEC, BILI_GROUP_HEAD_TAIL_SEGMENT_SEC, BILI_OWNER_HEAD_TAIL_SEGMENT_SEC, BILI_NATIVE_RAW_DOWNLOAD_MAX_BYTES, BILI_NATIVE_OWNER_RAW_MAX_BYTES, BILI_NATIVE_CACHE_FILE_RE, THROTTLE_GAP_MS, BAN_CODES, DEFAULT_UA, BV_RE, SAFE_MID_RE, atomicWriteBinaryFile, isValidMp4Buffer, atomicWriteSecretJson, readJsonSafe, readResponseExactJson, formatSec, normalizeDmRow, IMAGE_MIME_MAP, IMAGE_SHORT_TYPE, SAFE_BILI_MEDIA_HOST_RE, runFfmpegArgs, };
