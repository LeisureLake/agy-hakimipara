import { fallbackChannel } from '../runtime-error-telemetry.js';
import { buildOwnerRecentCrossChannelDialog, DESKTOP_PET_SESSION_KEY, parsePetReplyEmotion, resolveOwnerChannelPersonaSignature, } from '../desktop-pet.js';
import { buildPrivateCrossGroupMemory } from '../bm25-search.js';
import { isGroupSessionKey, parsePlatformKey } from '../platform-key.js';
import { cleanRoleCardForDesktopPet } from '../../sidecars/pet/lib/persona.mjs';
function persistPetSharedMemories(ctx, { userText = '', replyText = '', explicitMemories = [], now = Date.now(), ownerUidStr = 'desktop_owner', } = {}) {
    const extracted = [];
    const pushMem = (raw) => {
        const s = String(raw ?? '')
            .replace(/[\r\n]+/g, ' ')
            .trim()
            .slice(0, 260);
        if (s.length >= 2 && extracted.length < 3 && !extracted.includes(s))
            extracted.push(s);
    };
    if (Array.isArray(explicitMemories)) {
        for (const m of explicitMemories)
            pushMem(m);
    }
    const memTagRe = /[\[【]\s*(?:记住|记下来|共享记忆|remember|memory)\s*[:：]\s*([^\]】\r\n]{2,260})\s*[\]】]/gi;
    const cleanReply = String(replyText ?? '')
        .replace(memTagRe, (_full, inner) => {
        pushMem(inner);
        return '';
    })
        .trim();
    if (extracted.length === 0 && userText) {
        const uMatch = /^(?:[\s，,。！!~～]*(?:猫猫|哈基米|宝贝|老婆|小猫)?[\s，,]*)(?:请|帮我|麻烦你|一定要|记得)?(?:记住|记一下|记下来|记好|备忘一下|别忘了)[:：，,\s]*(.{3,240})$/iu.exec(userText.trim());
        if (uMatch && !/[?？]$/.test(uMatch[1].trim())) {
            const clause = uMatch[1].trim().replace(/[。！!~～]+$/u, '');
            const normalized = /^我/.test(clause) ? `主人${clause.slice(1)}` : clause;
            pushMem(normalized);
        }
    }
    const saved = [];
    for (const fact of extracted) {
        const isPref = /(?:喜欢|讨厌|不吃|爱吃|不喝|爱喝|不加|无糖|少糖|忌口|最爱|偏好|习惯|过敏|称呼|叫我)/.test(fact);
        const isEvent = /(?:明天|后天|下周|周[一二三四五六日天]|月|号|点|出差|开会|考试|生日|航班|日程)/.test(fact);
        const smCat = isPref ? 'preference' : isEvent ? 'event' : 'note';
        try {
            if (typeof ctx.sharedMemory?.upsert === 'function') {
                ctx.sharedMemory.upsert({
                    content: fact,
                    visibility: 'owner',
                    category: smCat,
                    source: 'desktop:pet',
                    canWriteOwner: true,
                });
            }
        }
        catch (cause) {
            fallbackChannel.publish('routes.desktop-pet:write:persistPetSharedMemories.upsert', cause);
        }
        try {
            if (typeof ctx.sqliteMemory?.addFact === 'function' && ctx.cfg?.socialV2?.memoryV2?.enabled !== false) {
                ctx.sqliteMemory.addFact({
                    scope: DESKTOP_PET_SESSION_KEY,
                    kind: isPref ? 'preference' : 'fact',
                    category: '主人备忘',
                    ownerUid: ownerUidStr,
                    visibility: 'dm',
                    content: fact,
                    importance: 4,
                    nowMs: now,
                    source: 'desktop_pet',
                });
            }
        }
        catch (cause) {
            fallbackChannel.publish('routes.desktop-pet:fallback:persistPetSharedMemories.addFact', cause);
        }
        saved.push(fact);
    }
    return { cleanReply, saved };
}
function appendLongTermMemory(ctx, query, ownerInterop, lines) {
    try {
        if (typeof ctx.sharedMemory?.buildPromptInjection === 'function') {
            const sharedBlock = String(ctx.sharedMemory.buildPromptInjection({
                isOwnerSession: true,
                isGroupSession: false,
                contextQuery: query,
            }) || '').trim();
            if (sharedBlock) {
                const sharedRows = sharedBlock
                    .split('\n')
                    .map((s) => s.trim())
                    .filter((s) => s && !s.startsWith('【'))
                    .slice(0, 3);
                for (const row of sharedRows) {
                    lines.push(`[共享记忆] ${row.replace(/^[-*]\s*/, '').slice(0, 140)}`);
                }
            }
        }
    }
    catch (cause) {
        fallbackChannel.publish('routes.desktop-pet:fallback:handleDesktopPetRoutes.buildPromptInjection', cause);
    }
    try {
        if (ctx.sqliteMemory && ctx.cfg?.socialV2?.memoryV2?.enabled !== false) {
            const hits = ctx.sqliteMemory.recall({
                scope: DESKTOP_PET_SESSION_KEY,
                query: query || '主人 偏好 约定 近期',
                limit: 5,
                ownerUid: ownerInterop.ownerQq || 'desktop_owner',
                ownerInterop,
            });
            for (const h of Array.isArray(hits) ? hits : []) {
                const c = String(h?.content || '').trim();
                if (c)
                    lines.push(`[猫的记忆·${h.category || '记录'}] ${c.slice(0, 140)}`);
            }
            if (typeof ctx.sqliteMemory.buildRoleBondPromptLines === 'function') {
                const petRole = typeof ctx.resolveSessionRole === 'function' ? ctx.resolveSessionRole(DESKTOP_PET_SESSION_KEY) : '';
                const bondLines = ctx.sqliteMemory.buildRoleBondPromptLines({
                    roleName: petRole,
                    scope: DESKTOP_PET_SESSION_KEY,
                    isPrivate: true,
                    ownerInterop,
                });
                for (const bl of bondLines)
                    lines.push(bl.replace(/^-\s*/, ''));
            }
        }
    }
    catch (cause) {
        fallbackChannel.publish('routes.desktop-pet:fallback:handleDesktopPetRoutes.recall', cause);
    }
}
function appendCrossGroupMemory(ctx, query, ownerInterop, lines, petPersonaSig, resolveChannelPersona) {
    try {
        if (ctx.socialV2?.conversations instanceof Map) {
            const groupEntries = [];
            const privateEntries = [];
            for (const [gKey, gState] of ctx.socialV2.conversations.entries()) {
                if (!gState || gKey === DESKTOP_PET_SESSION_KEY)
                    continue;
                if (isGroupSessionKey(gKey)) {
                    const gp = parsePlatformKey(gKey);
                    if (gp && typeof ctx.allowed === 'function' && ctx.allowed('group', gp.id, ctx.cfg, gp.platform)) {
                        groupEntries.push({ key: gKey, state: gState });
                    }
                }
                else if ((ownerInterop.ownerQq &&
                    (gKey === `private:${ownerInterop.ownerQq}` || gKey === `qq:private:${ownerInterop.ownerQq}`)) ||
                    (ownerInterop.ownerWechatId && gKey === `wechat:private:${ownerInterop.ownerWechatId}`)) {
                    if (!petPersonaSig || !resolveChannelPersona || resolveChannelPersona(gKey) === petPersonaSig) {
                        privateEntries.push({ key: gKey, state: gState, isOwner: true });
                    }
                }
            }
            const cross = buildPrivateCrossGroupMemory({
                privateKey: DESKTOP_PET_SESSION_KEY,
                isOwner: true,
                ownerQQ: ownerInterop.ownerQq,
                ownerWechatId: ownerInterop.ownerWechatId,
                groupEntries,
                privateEntries,
                allowCrossPlatformForOwner: true,
                contextQuery: query,
                maxGroups: 3,
                maxChars: 420,
            });
            if (cross) {
                for (const row of cross
                    .split('\n')
                    .map((s) => s.trim())
                    .filter(Boolean)
                    .slice(0, 4)) {
                    lines.push(row.slice(0, 150));
                }
            }
        }
    }
    catch (cause) {
        fallbackChannel.publish('routes.desktop-pet:lookup:handleDesktopPetRoutes.parsePlatformKey', cause);
    }
}
export async function recallPetMemory({ readBody, petRuntime, ctx, sendJson }) {
    const body = await readBody();
    const petCfg = petRuntime.readConfig();
    let persona = null;
    try {
        const roleName = String(typeof ctx.resolveSessionRole === 'function'
            ? ctx.resolveSessionRole(DESKTOP_PET_SESSION_KEY) || ''
            : ctx.readRoleState?.()?.role || '').trim();
        const rawHint = roleName
            ? String((typeof ctx.currentRoleHintV2 === 'function'
                ? ctx.currentRoleHintV2(DESKTOP_PET_SESSION_KEY)
                : '') ||
                (typeof ctx.currentRoleHint === 'function' ? ctx.currentRoleHint(DESKTOP_PET_SESSION_KEY) : '') ||
                '')
            : '';
        const roleCard = cleanRoleCardForDesktopPet(rawHint, 1400);
        if (roleCard) {
            const customPetName = String(petCfg?.petName || '').trim();
            persona = {
                roleName,
                displayName: customPetName && customPetName !== '哈基米' ? customPetName : roleName || customPetName,
                ownerName: '主人',
                roleCard,
            };
        }
    }
    catch (cause) {
        fallbackChannel.publish('routes.desktop-pet:lookup:handleDesktopPetRoutes.readRoleState', cause);
    }
    if (petCfg.syncMemoryWithChat === false) {
        sendJson({ ok: true, syncEnabled: false, lines: [], persona });
        return true;
    }
    const query = String(body?.query ?? '')
        .trim()
        .slice(0, 400);
    const snap = petRuntime.getStatus();
    const ownerInterop = {
        syncEnabled: true,
        ownerQq: snap?.interop?.ownerQq || String(ctx.cfg?.ownerQQ || '').trim(),
        ownerWechatId: snap?.interop?.ownerWechatId || String(ctx.cfg?.wechat?.ownerWechatId || '').trim(),
    };
    const resolveChannelPersona = typeof ctx.resolveSessionRole === 'function' ||
        typeof ctx.readRoleState === 'function' ||
        ctx.ownerContext
        ? (chKey) => resolveOwnerChannelPersonaSignature(chKey, {
            resolveSessionRole: ctx.resolveSessionRole,
            readRoleState: ctx.readRoleState ?? null,
            ownerContext: ctx.ownerContext,
        })
        : null;
    const petPersonaSig = resolveChannelPersona ? resolveChannelPersona(DESKTOP_PET_SESSION_KEY) : '';
    const lines = [];
    try {
        if (ctx.socialV2?.conversations instanceof Map) {
            const recentOwner = buildOwnerRecentCrossChannelDialog({
                socialV2: ctx.socialV2,
                currentKey: DESKTOP_PET_SESSION_KEY,
                ownerQq: ownerInterop.ownerQq,
                ownerWechatId: ownerInterop.ownerWechatId,
                isOwnerPrivateSessionKey: ctx.isOwnerPrivateSessionKey,
                resolveChannelPersona,
                sanitize: typeof ctx.sanitizeUntrustedText === 'function'
                    ? ctx.sanitizeUntrustedText
                    : (s) => String(s ?? ''),
                maxPerChannel: 5,
                maxTotal: 6,
                maxChars: 560,
            });
            for (const row of recentOwner.lines)
                lines.push(row);
        }
    }
    catch (cause) {
        fallbackChannel.publish('routes.desktop-pet:fallback:handleDesktopPetRoutes.buildOwnerRecentCrossChannelDialog', cause);
    }
    appendLongTermMemory(ctx, query, ownerInterop, lines);
    appendCrossGroupMemory(ctx, query, ownerInterop, lines, petPersonaSig, resolveChannelPersona);
    sendJson({ ok: true, syncEnabled: true, lines: lines.slice(0, 14), persona });
    return true;
}
export async function recordPetDialog({ readBody, petRuntime, sendJson, ctx }) {
    const body = await readBody();
    const petCfg = petRuntime.readConfig();
    const userText = String(body?.userText ?? '')
        .trim()
        .slice(0, 800);
    const rawReplyText = String(body?.replyText ?? '')
        .trim()
        .slice(0, 1200);
    const explicitMemories = Array.isArray(body?.memories) ? body.memories : [];
    const hadImage = body?.hadImage === true;
    const effectiveUser = userText || (hadImage ? '[分享了当前桌面屏幕截图]' : '');
    if (!effectiveUser && !rawReplyText && explicitMemories.length === 0) {
        sendJson({ ok: false, error: '内容为空' }, 400);
        return true;
    }
    const now = Date.now();
    const ownerUidStr = String(ctx.cfg?.ownerQQ || '').trim() || 'desktop_owner';
    let replyText = rawReplyText;
    let savedMemories = [];
    if (petCfg.syncMemoryWithChat !== false) {
        if (typeof ctx.sqliteMemory?.applyRoleBondTagsForSession === 'function') {
            const petRole = typeof ctx.resolveSessionRole === 'function' ? ctx.resolveSessionRole(DESKTOP_PET_SESSION_KEY) : '';
            ctx.sqliteMemory.applyRoleBondTagsForSession(DESKTOP_PET_SESSION_KEY, rawReplyText, {
                roleName: petRole,
                nowMs: now,
            });
        }
        const cleanedRawReply = String(rawReplyText)
            .replace(/\s*[\[【]\s*(?:手账|角色手账|角色日记|羁绊印象|专属称呼|diary|impression)\s*[:：]\s*[^\]】\r\n]{2,280}\s*[\]】]\s*/gi, ' ')
            .trim();
        const memOut = persistPetSharedMemories(ctx, {
            userText,
            replyText: cleanedRawReply,
            explicitMemories,
            now,
            ownerUidStr,
        });
        replyText = memOut.cleanReply || (rawReplyText ? '好呀，我已经帮你记下来啦！' : '');
        savedMemories = memOut.saved;
    }
    if (effectiveUser)
        petRuntime.pushBubble({ sender: 'owner', channel: 'desktop', text: effectiveUser });
    if (replyText)
        petRuntime.pushBubble({ sender: 'pet', channel: 'desktop', text: replyText, emotion: 'confident' });
    if (petCfg.syncMemoryWithChat !== false) {
        const recentLimit = Number(ctx.cfg?.socialV2?.context?.recentLimit) || 100;
        if (typeof ctx.getSocialV2State === 'function') {
            const petSt = ctx.getSocialV2State(DESKTOP_PET_SESSION_KEY);
            if (effectiveUser) {
                petSt.lastUnreadSeq = (petSt.lastUnreadSeq || 0) + 1;
                petSt.lastIncomingAt = now;
                petSt.recentMessages.push({
                    seq: petSt.lastUnreadSeq,
                    sender: '主人',
                    userId: ownerUidStr,
                    text: effectiveUser,
                    plain: effectiveUser,
                    isOwner: true,
                    isSelf: false,
                    time: now,
                });
            }
            if (replyText) {
                petSt.lastAiReplyAt = now + 1;
                petSt.recentMessages.push({
                    sender: '我',
                    text: replyText,
                    plain: replyText,
                    isOwner: false,
                    isSelf: true,
                    time: now + 1,
                });
            }
            if (petSt.recentMessages.length > recentLimit) {
                petSt.recentMessages.splice(0, petSt.recentMessages.length - recentLimit);
            }
            ctx.saveSocialV2State?.();
        }
        if (ctx.sqliteMemory && ctx.cfg?.socialV2?.memoryV2?.enabled !== false) {
            if (effectiveUser) {
                ctx.sqliteMemory.recordEvent({
                    scope: DESKTOP_PET_SESSION_KEY,
                    userId: ownerUidStr,
                    nickname: '主人',
                    text: effectiveUser,
                    isSelf: false,
                    isDirectToBot: true,
                    ts: now,
                });
            }
            if (replyText) {
                ctx.sqliteMemory.recordEvent({
                    scope: DESKTOP_PET_SESSION_KEY,
                    userId: 'desktop_pet',
                    nickname: '哈基米桌宠',
                    text: replyText,
                    isSelf: true,
                    ts: now + 1,
                });
            }
        }
    }
    sendJson({ ok: true, savedMemories });
    return true;
}
export async function chatWithPet({ petRuntime, sendJson, readBody, ctx }) {
    if (petRuntime.readConfig().enabled === false) {
        sendJson({
            ok: false,
            disabled: true,
            error: '桌宠总开关当前已关闭，请先开启上方「启用哈基米桌宠」总开关',
        }, 409);
        return true;
    }
    const body = await readBody();
    const text = String(body?.text ?? '')
        .trim()
        .slice(0, 800);
    if (!text) {
        sendJson({ ok: false, error: '请输入要对桌宠说的话' }, 400);
        return true;
    }
    if (typeof ctx.chatWithDesktopPet !== 'function') {
        sendJson({ ok: false, error: '桌宠对话引擎尚未就绪' }, 503);
        return true;
    }
    petRuntime.pushBubble({ sender: 'owner', channel: 'desktop', text });
    petRuntime.setWorkStatus('thinking', { emotion: 'curious' });
    try {
        const chatRes = await ctx.chatWithDesktopPet(text, {
            ...(body?.wantVoice !== undefined ? { wantVoice: Boolean(body.wantVoice) } : {}),
        });
        const parsed = parsePetReplyEmotion(chatRes?.rawReply ?? chatRes?.reply ?? '', chatRes?.emotion || 'confident');
        let replyText = parsed.text || '喵？（歪头看着你）';
        if (petRuntime.readConfig().syncMemoryWithChat !== false) {
            const ownerUidStr = String(ctx.cfg?.ownerQQ || '').trim() || 'desktop_owner';
            const memOut = persistPetSharedMemories(ctx, { userText: text, replyText, ownerUidStr });
            if (memOut.cleanReply)
                replyText = memOut.cleanReply;
        }
        const emotion = chatRes?.emotion && parsed.explicitTag === false ? chatRes.emotion : parsed.emotion;
        petRuntime.setWorkStatus('speaking', { emotion });
        const bubble = petRuntime.pushBubble({
            sender: 'pet',
            channel: 'desktop',
            text: replyText,
            emotion,
            audioBase64: chatRes?.audioBase64 || '',
            audioMimeType: chatRes?.audioMimeType || '',
        });
        setTimeout(() => {
            if (petRuntime.getStatus().workStatus === 'speaking') {
                petRuntime.setWorkStatus('idle');
            }
        }, Math.min(8000, Math.max(1800, replyText.length * 110))).unref?.();
        sendJson({
            ok: true,
            reply: replyText,
            emotion,
            bubble,
            audioBase64: chatRes?.audioBase64 || '',
            audioMimeType: chatRes?.audioMimeType || '',
            voiceEngine: chatRes?.voiceEngine || '',
            memoryInterop: chatRes?.memoryInterop || null,
            status: petRuntime.getStatus(),
        });
    }
    catch (err) {
        petRuntime.setWorkStatus('idle', { emotion: 'shocked' });
        sendJson({ ok: false, error: `桌宠回复失败：${err?.message ?? err}` }, 500);
    }
    return true;
}
