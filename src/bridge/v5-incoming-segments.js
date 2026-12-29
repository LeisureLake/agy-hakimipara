import { parseQqJsonCard, parseQqMusicSegment, parseQqXmlCard } from '../qq-card-parser.js';
import { forwardIdFromData } from '../forward.js';
import { formatInboundQqFace } from '../qq-faces.js';
const normalized = (value) => String(value ?? '')
    .replace(/\s+/gu, ' ')
    .trim();
function renderIncoming(list, markdown, emitted, atMap, replyMap, includeReply, selfId, hasReplySegment) {
    const textOut = [];
    const plainOut = [];
    let quoteTargetIsSelf = false;
    let quotedMessageId = null;
    const selfStr = String(selfId ?? '');
    for (const seg of list) {
        const d = seg?.data ?? {};
        switch (seg?.type) {
            case 'text': {
                const t = d.text ?? '';
                if (markdown.size && markdown.has(normalized(t)))
                    break;
                textOut.push(t);
                plainOut.push(t);
                break;
            }
            case 'at': {
                const id = String(d.qq);
                const piece = d.qq === 'all' ? '@全体成员' : '@' + (atMap.get(id) || id);
                textOut.push(piece);
                plainOut.push(piece);
                break;
            }
            case 'face': {
                const piece = formatInboundQqFace(d.id);
                textOut.push(piece);
                plainOut.push(piece);
                break;
            }
            case 'mface': {
                const piece = `[表情${d.summary ? `:${d.summary}` : ''}]`;
                textOut.push(piece);
                plainOut.push(piece);
                break;
            }
            case 'image':
                textOut.push('[图片]');
                plainOut.push('[图片]');
                break;
            case 'record':
                textOut.push('[语音]');
                plainOut.push('[语音]');
                break;
            case 'video':
                textOut.push('[视频]');
                plainOut.push('[视频]');
                break;
            case 'file': {
                const piece = `[文件${d.name ?? ''}]`;
                textOut.push(piece);
                plainOut.push(piece);
                break;
            }
            case 'reply': {
                const id = d.id != null ? String(d.id) : null;
                if (quotedMessageId === null && id?.trim())
                    quotedMessageId = id.trim();
                const info = id !== null ? replyMap.get(id) : null;
                if (selfStr && info?.userId != null && String(info.userId) === selfStr) {
                    quoteTargetIsSelf = true;
                }
                if (!includeReply)
                    break;
                const parts = [info?.sender, info?.text].filter(Boolean);
                textOut.push(parts.length ? `[引用 ${parts.join('：')}]` : '[引用消息]');
                break;
            }
            case 'json': {
                const piece = parseQqJsonCard(d).text;
                textOut.push(piece);
                plainOut.push(piece);
                break;
            }
            case 'xml': {
                const piece = parseQqXmlCard(d).text;
                textOut.push(piece);
                plainOut.push(piece);
                break;
            }
            case 'music': {
                const piece = parseQqMusicSegment(d).text;
                textOut.push(piece);
                plainOut.push(piece);
                break;
            }
            case 'markdown': {
                const piece = String(d.text ?? d.content ?? '[Markdown]');
                const key = normalized(piece);
                if (emitted.has(key))
                    break;
                emitted.add(key);
                textOut.push(piece);
                plainOut.push(piece);
                break;
            }
            case 'forward': {
                const fid = forwardIdFromData(d);
                const piece = fid ? `[转发消息 id=${fid}]` : '[转发消息]';
                textOut.push(piece);
                plainOut.push(piece);
                break;
            }
            default: {
                const piece = `[${seg?.type ?? '未知'}]`;
                textOut.push(piece);
                plainOut.push(piece);
                break;
            }
        }
    }
    return {
        textContent: textOut.join('').trim(),
        plainContent: plainOut.join('').trim(),
        quoteTargetIsSelf,
        quotedMessageId,
        hasReplySegment,
        replyInfos: replyMap,
    };
}
export async function parseIncomingMessageSegments(segments, options = {}) {
    const { resolveAtName, resolveReply, includeReply = true, selfId = null } = options ?? {};
    if (typeof segments === 'string') {
        const trimmed = segments.trim();
        return {
            textContent: trimmed,
            plainContent: trimmed,
            quoteTargetIsSelf: false,
            quotedMessageId: null,
            hasReplySegment: false,
            replyInfos: new Map(),
        };
    }
    const list = Array.isArray(segments) ? segments : [];
    const markdown = new Set(list
        .filter((s) => s?.type === 'markdown')
        .map((s) => normalized(s.data?.text ?? s.data?.content))
        .filter(Boolean));
    const emitted = new Set();
    const atMap = new Map();
    const replyMap = new Map();
    const tasks = [];
    let hasReplySegment = false;
    for (const seg of list) {
        const d = seg?.data ?? {};
        if (seg?.type === 'at' && d.qq != null && d.qq !== 'all') {
            const qqKey = String(d.qq);
            if (resolveAtName && !atMap.has(qqKey)) {
                atMap.set(qqKey, null);
                tasks.push(Promise.resolve()
                    .then(() => resolveAtName(qqKey))
                    .then((name) => {
                    atMap.set(qqKey, name || null);
                })
                    .catch(() => {
                    atMap.set(qqKey, null);
                }));
            }
        }
        else if (seg?.type === 'reply') {
            hasReplySegment = true;
            if (includeReply && resolveReply && d.id != null) {
                const replyId = String(d.id);
                if (!replyMap.has(replyId)) {
                    replyMap.set(replyId, null);
                    tasks.push(Promise.resolve()
                        .then(() => resolveReply(replyId))
                        .then((info) => {
                        replyMap.set(replyId, info || null);
                    })
                        .catch(() => {
                        replyMap.set(replyId, null);
                    }));
                }
            }
        }
    }
    if (tasks.length > 0) {
        await Promise.all(tasks);
    }
    return renderIncoming(list, markdown, emitted, atMap, replyMap, includeReply, selfId, hasReplySegment);
}
export async function segmentsToText(segments, options = {}) {
    const parsed = await parseIncomingMessageSegments(segments, options);
    return parsed.textContent;
}
