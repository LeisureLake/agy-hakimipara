import { fallbackChannel } from '../runtime-error-telemetry.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
export function createVisionServices(ports) {
    const { STATE_DIR, toModelMedia = null } = ports;
    const visionDescCache = new Map();
    const MAX_VISION_DESC_CACHE = 128;
    const VISION_BLIND_FALLBACK_RE = /(?:qq_get_message_images|无法查看图片|看不到图片|未收到图片|没有看到图片|请提供图片路径|缺少会话令牌|agent\s*token)/i;
    function cleanVisionModelText(raw) {
        let s = String(raw || '').trim();
        if (!s)
            return '';
        const replyMatches = [...s.matchAll(/<cat-reply\b[^>]*>([\s\S]*?)<\/cat-reply>/gi)];
        if (replyMatches.length > 0) {
            s = replyMatches
                .map((m) => String(m[1] || '').trim())
                .filter(Boolean)
                .join(' ');
        }
        s = s
            .replace(/<\/?cat-reply\b[^>]*>/gi, '')
            .replace(/<cat-silent\b[^>]*\/?>/gi, '')
            .replace(/<lookup\b[^>]*\/?>/gi, '')
            .replace(/^\s*\[(?:SILENT|SKIP|NO_REPLY)\]\s*$/i, '')
            .trim();
        if (!s || /^[。\.…·\s]+$/.test(s) || VISION_BLIND_FALLBACK_RE.test(s))
            return '';
        return s;
    }
    function stageWhaleVisionMediaCacheFile(buf, mimeType, shaHex) {
        const cacheDir = path.join(STATE_DIR, 'media-cache');
        fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
        const mimeLower = String(mimeType || '').toLowerCase();
        const ext = mimeLower.includes('png')
            ? '.png'
            : mimeLower.includes('webp')
                ? '.webp'
                : mimeLower.includes('gif')
                    ? '.gif'
                    : '.jpg';
        const safeHex = /^[0-9a-f]{12,64}$/i.test(String(shaHex || ''))
            ? String(shaHex).toLowerCase().slice(0, 24)
            : crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24);
        const filePath = path.join(cacheDir, `img_${safeHex}${ext}`);
        if (!fs.existsSync(filePath)) {
            const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
            fs.writeFileSync(tmp, buf, { mode: 0o600 });
            fs.renameSync(tmp, filePath);
        }
        try {
            const entries = fs
                .readdirSync(cacheDir)
                .filter((n) => /^img_[0-9a-f]{12,40}\.(?:png|jpe?g|webp|gif)$/i.test(n));
            if (entries.length > 160) {
                const sorted = entries
                    .map((n) => {
                    const fp = path.join(cacheDir, n);
                    let mtimeMs = 0;
                    try {
                        mtimeMs = fs.statSync(fp).mtimeMs;
                    }
                    catch (cause) {
                        fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:lookup:stageWhaleVisionMediaCacheFile.statSync', cause);
                    }
                    return { fp, mtimeMs };
                })
                    .sort((a, b) => a.mtimeMs - b.mtimeMs);
                for (let i = 0; i < sorted.length - 120; i += 1) {
                    try {
                        fs.unlinkSync(sorted[i].fp);
                    }
                    catch (cause) {
                        fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:cleanup:stageWhaleVisionMediaCacheFile.unlinkSync', cause);
                    }
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:cleanup:stageWhaleVisionMediaCacheFile.unlinkSync', cause);
        }
        return filePath;
    }
    return {
        stageInboundImageFn: async ({ buf, base64, mimeType, sha256 }) => {
            const rawBuf = Buffer.isBuffer(buf)
                ? buf
                : base64
                    ? Buffer.from(String(base64).trim(), 'base64')
                    : null;
            if (!rawBuf || !rawBuf.length)
                return '';
            let normBuf = rawBuf;
            let normMime = mimeType || 'image/png';
            if (typeof toModelMedia === 'function') {
                try {
                    const prep = await toModelMedia(rawBuf, normMime, '微信识图');
                    if (prep?.ok && Buffer.isBuffer(prep.buffer) && prep.buffer.length > 0) {
                        normBuf = prep.buffer;
                        normMime = prep.mimeType || normMime;
                    }
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:fallback:stageInboundImageFn.toModelMedia', cause);
                }
            }
            return stageWhaleVisionMediaCacheFile(normBuf, normMime, sha256);
        },
        describeImageFn: makeDescriptionHandler(ports, visionDescCache, MAX_VISION_DESC_CACHE, cleanVisionModelText, stageWhaleVisionMediaCacheFile),
    };
}
function makeDescriptionHandler(ports, visionDescCache, MAX_VISION_DESC_CACHE, cleanVisionModelText, stageWhaleVisionMediaCacheFile) {
    const { getCfg, getDshReady, getApi, genericChannelLocks, learnerSessions, learnerCollectors, waitLearnerTurn, ensureChatModel, toModelMedia = null, semanticAux, } = ports;
    return async ({ base64, mimeType, prompt, sha256 }) => {
        const cleanB64 = String(base64 || '').trim();
        if (!cleanB64)
            return '';
        const rawBuf = Buffer.from(cleanB64, 'base64');
        if (!rawBuf.length)
            return '';
        const imgSha = /^[0-9a-f]{16,64}$/i.test(String(sha256 || ''))
            ? String(sha256).toLowerCase()
            : crypto.createHash('sha256').update(rawBuf).digest('hex');
        const taskPrompt = String(prompt || '简短描述这张微信图片或表情包的主体、情绪和文字，看不清请直说。')
            .trim()
            .slice(0, 400);
        const cacheKey = `${imgSha}:${crypto.createHash('sha1').update(taskPrompt).digest('hex').slice(0, 10)}`;
        const cachedHit = visionDescCache.get(cacheKey);
        if (cachedHit) {
            visionDescCache.delete(cacheKey);
            visionDescCache.set(cacheKey, cachedHit);
            return cachedHit;
        }
        const rememberCache = (desc) => {
            const cleaned = cleanVisionModelText(desc);
            if (!cleaned)
                return '';
            visionDescCache.set(cacheKey, cleaned);
            while (visionDescCache.size > MAX_VISION_DESC_CACHE) {
                const oldest = visionDescCache.keys().next().value;
                if (oldest === undefined)
                    break;
                visionDescCache.delete(oldest);
            }
            return cleaned;
        };
        let normBuf = rawBuf;
        let normMime = mimeType || 'image/png';
        if (typeof toModelMedia === 'function') {
            try {
                const prep = await toModelMedia(rawBuf, normMime, '微信识图');
                if (prep?.ok && Buffer.isBuffer(prep.buffer) && prep.buffer.length > 0) {
                    normBuf = prep.buffer;
                    normMime = prep.mimeType || normMime;
                }
            }
            catch (cause) {
                fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:fallback:describeImageFn.toModelMedia', cause);
            }
        }
        try {
            const aux = await semanticAux?.describeImageWithLlm?.({
                base64Data: normBuf.toString('base64'),
                mimeType: normMime,
                contextText: taskPrompt,
                timeoutMs: 20_000,
            });
            const cachedAux = rememberCache(aux);
            if (cachedAux)
                return cachedAux;
        }
        catch (cause) {
            fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:fallback:describeImageFn.describeImageWithLlm', cause);
        }
        if (!getDshReady() || typeof waitLearnerTurn !== 'function')
            return '';
        const stagedPath = stageWhaleVisionMediaCacheFile(normBuf, normMime, imgSha);
        const sid = 'whale-wx:vision';
        const prevLock = genericChannelLocks?.get?.(sid) || Promise.resolve();
        let releaseVisionLock;
        const nextLock = new Promise((r) => {
            releaseVisionLock = r;
        });
        const lockChain = prevLock.then(() => nextLock);
        genericChannelLocks?.set?.(sid, lockChain);
        await prevLock;
        try {
            const recheck = visionDescCache.get(cacheKey);
            if (recheck)
                return recheck;
            const api = getApi();
            const cfg = getCfg() || {};
            learnerSessions.add(sid);
            await api.sessions.create({ sessionId: sid, agentPreset: cfg.slang?.learnerPreset || 'qq-chat' });
            api.events.follow?.(sid);
            try {
                api.rotateSessionConversation?.(sid, 'whale_vision_stateless');
            }
            catch (cause) {
                fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:fallback:describeImageFn.rotateSessionConversation', cause);
            }
            await ensureChatModel(sid, '');
            learnerCollectors.delete(sid);
            const visionPrompt = api.backendMode === 'codex-cli'
              ? '【微信图片/表情包客观识图任务】根据随消息附带的图片输出纯文本客观描述。未收到图片请回复“无法查看图片”。\n' + taskPrompt
              : [
                '<!-- qq-cat-sandbox -->',
                '【微信图片/表情包客观识图任务】',
                `受控图片路径：${stagedPath}`,
                `若当前请求尚未直接内联附带图片画面，请立即调用一次 \`read_file\`（参数 \`Path\`: ${JSON.stringify(stagedPath)}）查看该图片文件；严禁调用任何 \`qq_*\` 工具，严禁输出 \`<cat-reply>\` 或 \`<cat-silent/>\` 等 XML 标签。`,
                `看完画面后，请直接输出纯文本客观描述（包含主体、表情动作与图中可见文字）：${taskPrompt}`,
            ].join('\n');
            const wp = waitLearnerTurn(sid, 45_000);
            const acc = await api.sessions.prompt({
                sessionId: sid,
                mode: 'queue',
                rawEnvelope: true,
                registerSandbox: true,
                promptPreview: `[微信4.x·识图] ${path.basename(stagedPath)}`,
                ...(api.backendMode === 'codex-cli' && { codexImages: [{ filePath: stagedPath }] }),
                content: [{ type: 'text', text: visionPrompt }],
            });
            if (!acc?.result?.ok) {
                wp.cancel?.('vision rejected');
                wp.catch((cause) => fallbackChannel.publish('bridge.v5-whale-vision:fallback:makeDescriptionHandler', cause));
                return '';
            }
            const rawOut = await wp;
            try {
                api.rotateSessionConversation?.(sid, 'whale_vision_done');
            }
            catch (cause) {
                fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:fallback:describeImageFn.rotateSessionConversation', cause);
            }
            return rememberCache(rawOut);
        }
        finally {
            releaseVisionLock?.();
            if (genericChannelLocks?.get?.(sid) === lockChain) {
                genericChannelLocks.delete(sid);
            }
        }
    };
}
