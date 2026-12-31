import { createForwardCache } from './v5-wake-forward-cache.js';
import { createTextChecks } from './v5-wake-text-checks.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { expandRoleMacros, extractRoleMetadata, synthesizeFallbackRoleAnchor } from '../role-card.js';
const WAKE_TRIGGER_KEYS = Object.freeze(['atMention', 'nameMention', 'speakerIds', 'keywords', 'question', 'poke', 'anyMessage', 'probability']);
const EXPLICIT_END_RE = /(?:不聊了|不说了|晚安|睡了|先睡了|下了|先下了|拜拜|再见|走了|先走|撤了|去忙|忙了|下次再聊|下次聊|散了吧|结束|就到这|先这样|就这样吧|886|88|睡觉了|下班了|去洗澡|去吃饭了)/i;
function setupWake({ ROLES_DIR, ROLE_STATE_FILE, ROLE_INJECT_FILE, SESSION_WAKE_PRESETS, getCfg, getSocialV2, seenForwardIds, forwardMediaRefs, getRoleInjectMaxChars, sanitizeForwardId, canonicalV2Key, parsePlatformKey, resolveSessionPlatform, normalizeOwnerProactiveState, rememberAgentToken, saveSocialV2State, cancelReplyCheckV2, cancelProactiveCheckV2, scheduleProactiveCheckV2, setupSleepTimerV2, selectHybridMemories, sanitizeUntrustedText, readRoleState, resolveSessionRole, sanitizeRoleName, selectRoleText, truncateText, atomicWriteJson, }) {
    return {
        sanitizeForwardId,
        seenForwardIds,
        canonicalV2Key,
        forwardMediaRefs,
        getCfg,
        SESSION_WAKE_PRESETS,
        getSocialV2,
        saveSocialV2State,
        cancelReplyCheckV2,
        cancelProactiveCheckV2,
        scheduleProactiveCheckV2,
        parsePlatformKey,
        resolveSessionPlatform,
        normalizeOwnerProactiveState,
        rememberAgentToken,
        setupSleepTimerV2,
        selectHybridMemories,
        sanitizeUntrustedText,
        readRoleState,
        sanitizeRoleName,
        ROLES_DIR,
        ROLE_STATE_FILE,
        selectRoleText,
        getRoleInjectMaxChars,
        truncateText,
        resolveSessionRole,
        ROLE_INJECT_FILE,
        atomicWriteJson,
    };
}
function createSessionDefaults({ canonicalV2Key, getCfg, SESSION_WAKE_PRESETS, }) {
    function normalizeSpeakerIdsV2(value) {
        if (value === undefined || value === null)
            return [];
        const rawList = Array.isArray(value) ? value : String(value).split(/[,，\s]+/);
        const seen = new Set();
        const clean = [];
        for (const v of rawList) {
            const s = String(v ?? '').trim();
            if (!/^[1-9]\d*$/.test(s))
                continue;
            if (seen.has(s))
                continue;
            seen.add(s);
            clean.push(s);
            if (clean.length >= 20)
                break;
        }
        return clean;
    }
    function pickWakeTriggersV2(source, fallback = {}) {
        const out = {};
        const src = source && typeof source === 'object' ? source : {};
        const fb = fallback && typeof fallback === 'object' ? fallback : {};
        for (const name of WAKE_TRIGGER_KEYS) {
            const value = Object.prototype.hasOwnProperty.call(src, name) ? src[name] : fb[name];
            if (value !== undefined)
                out[name] = value;
        }
        return out;
    }
    function findRawSessionWakeEntryV2(key) {
        const canonical = canonicalV2Key(key) || String(key ?? '').trim();
        if (!canonical)
            return null;
        const rawMap = getCfg().socialV2?.wake?.sessionWakeOverrides;
        if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap))
            return null;
        if (rawMap[canonical])
            return rawMap[canonical];
        for (const [k, v] of Object.entries(rawMap)) {
            if ((canonicalV2Key(k) || k) === canonical)
                return v;
        }
        return null;
    }
    function resolveSessionWakeOverrideV2(key) {
        const rawEntry = findRawSessionWakeEntryV2(key);
        if (!rawEntry)
            return null;
        const preset = typeof rawEntry === 'string' ? rawEntry.trim() : String(rawEntry?.preset || '').trim();
        if (!preset || !Object.hasOwn(SESSION_WAKE_PRESETS, preset))
            return null;
        return { preset, ...SESSION_WAKE_PRESETS[preset] };
    }
    function resolveSessionWakeCustomV2(key) {
        const rawEntry = findRawSessionWakeEntryV2(key);
        if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry))
            return null;
        const out = {};
        if (rawEntry.maxWakePerHour !== undefined && rawEntry.maxWakePerHour !== null && rawEntry.maxWakePerHour !== '') {
            const h = Number(rawEntry.maxWakePerHour);
            if (Number.isFinite(h) && h > 0) {
                out.maxWakePerHour = Math.min(200, Math.max(1, Math.round(h)));
            }
        }
        if (rawEntry.probability !== undefined && rawEntry.probability !== null && rawEntry.probability !== '') {
            const p = Number(rawEntry.probability);
            if (Number.isFinite(p) && p >= 0) {
                out.probability = Math.min(1, Math.max(0, p));
            }
        }
        return Object.keys(out).length > 0 ? out : null;
    }
    return { resolveSessionWakeOverrideV2, resolveSessionWakeCustomV2, normalizeSpeakerIdsV2, pickWakeTriggersV2, findRawSessionWakeEntryV2 };
}
function createWakePresets({ getCfg }, { resolveSessionWakeOverrideV2, resolveSessionWakeCustomV2, }) {
    function applySessionWakePresetToConfig(baseWake, ovSpec, globalWake = {}) {
        if (!ovSpec)
            return baseWake;
        const globalKw = Array.isArray(globalWake.recommendedKeywords) ? globalWake.recommendedKeywords.map(String) : [];
        return {
            ...baseWake,
            mode: ovSpec.mode === 'active' ? 'active' : 'diving',
            infinite: true,
            sleepUntil: null,
            triggers: {
                ...(baseWake.triggers || {}),
                atMention: ovSpec.atMention === true,
                nameMention: ovSpec.nameMention === true,
                speakerIds: Array.isArray(baseWake.triggers?.speakerIds) ? baseWake.triggers.speakerIds : [],
                keywords: ovSpec.keywordsFromGlobal ? globalKw : [],
                question: ovSpec.question === true,
                poke: ovSpec.poke === true,
                anyMessage: ovSpec.anyMessage === true,
                probability: Math.min(1, Math.max(0, Number(ovSpec.probability) || 0)),
            },
            confirmedBy: 'session_preset_admin',
            presetLocked: ovSpec.preset,
        };
    }
    function defaultWakeConfigV2(key = '') {
        const w = getCfg().socialV2?.wake ?? {};
        const defaultMode = w.defaultMode === 'active' ? 'active' : 'diving';
        const base = {
            mode: defaultMode,
            infinite: true,
            sleepUntil: null,
            triggers: {
                atMention: w.recommendedAtMention !== false,
                nameMention: w.recommendedNameMention !== false,
                speakerIds: [],
                keywords: Array.isArray(w.recommendedKeywords) ? w.recommendedKeywords.map(String) : [],
                question: w.recommendedQuestion !== false,
                poke: w.recommendedPoke !== false,
                anyMessage: defaultMode === 'active',
                probability: Math.min(1, Math.max(0, Number(w.recommendedProbability) || 0)),
            },
            batchWindowMs: Math.max(1000, Number(w.batchWindowMs) || 8000),
            directBatchWindowMs: Math.max(300, Math.min(8000, Number(w.directBatchWindowMs) || 1500)),
            lastWakeAt: 0,
            wakeCount: 0,
            noActionCount: 0,
            confirmedAt: 0,
            confirmedBy: 'default',
        };
        const ov = key ? resolveSessionWakeOverrideV2(key) : null;
        const custom = key ? resolveSessionWakeCustomV2(key) : null;
        const resolved = ov ? applySessionWakePresetToConfig(base, ov, w) : base;
        if (custom) {
            if (custom.maxWakePerHour && custom.maxWakePerHour > 0) {
                resolved.maxWakePerHour = custom.maxWakePerHour;
            }
            if (custom.probability !== undefined && ov?.preset !== 'at_only') {
                resolved.triggers = {
                    ...(resolved.triggers || {}),
                    probability: custom.probability,
                };
                if (!ov)
                    resolved.confirmedBy = 'set_wake_config_admin';
            }
        }
        return resolved;
    }
    return { defaultWakeConfigV2, applySessionWakePresetToConfig };
}
function createDefaultRefresh({ getCfg, getSocialV2, saveSocialV2State }, { resolveSessionWakeOverrideV2, resolveSessionWakeCustomV2, }, { defaultWakeConfigV2 }) {
    const RUNTIME_AUTO_CONFIRMED_BY = new Set([
        '',
        'default',
        'mark_read',
        'send_message_through_seq',
        'send_poke_through_seq',
        'speak_through_seq',
        'send_message_hidden_tag_skip',
    ]);
    function isFollowingGlobalWakeDefaultV2(wc) {
        if (!wc || typeof wc !== 'object')
            return true;
        const by = String(wc.confirmedBy || 'default').trim();
        if (RUNTIME_AUTO_CONFIRMED_BY.has(by))
            return true;
        // 无独立 sessionWakeOverrides 残留的旧锁定标记应自动回归全局默认
        if (by === 'session_preset_admin')
            return true;
        // 开启「锁定档位」时，AI 回合末调用的 set_wake_config 同样应跟随控制台全局唤醒参数同步
        if (by === 'set_wake_config' && getCfg().socialV2?.wake?.lockAgentWakeOverride !== false)
            return true;
        return false;
    }
    function refreshDefaultWakeConfigV2(st, key = '') {
        if (!st || !st.wakeConfig)
            return false;
        const old = st.wakeConfig;
        const keptMaxWakePerHour = Number(old.maxWakePerHour) > 0 ? Math.min(200, Math.round(Number(old.maxWakePerHour))) : 0;
        const ov = key ? resolveSessionWakeOverrideV2(key) : null;
        const custom = key ? resolveSessionWakeCustomV2(key) : null;
        const effectiveMaxWakePerHour = custom?.maxWakePerHour || keptMaxWakePerHour;
        if (ov) {
            const defOv = defaultWakeConfigV2(key);
            st.wakeConfig = {
                ...defOv,
                ...(effectiveMaxWakePerHour > 0 ? { maxWakePerHour: effectiveMaxWakePerHour } : {}),
                lastWakeAt: old.lastWakeAt || 0,
                wakeCount: old.wakeCount || 0,
                noActionCount: old.noActionCount || 0,
                confirmedAt: old.confirmedAt || Date.now(),
            };
            return true;
        }
        if (!isFollowingGlobalWakeDefaultV2(old)) {
            const w = getCfg().socialV2?.wake ?? {};
            old.batchWindowMs = Math.max(1000, Number(w.batchWindowMs) || 8000);
            old.directBatchWindowMs = Math.max(300, Math.min(8000, Number(w.directBatchWindowMs) || 1500));
            return false;
        }
        const def = defaultWakeConfigV2(key);
        st.wakeConfig = {
            ...def,
            ...(effectiveMaxWakePerHour > 0 ? { maxWakePerHour: effectiveMaxWakePerHour } : {}),
            lastWakeAt: old.lastWakeAt || 0,
            wakeCount: old.wakeCount || 0,
            noActionCount: old.noActionCount || 0,
            confirmedAt: old.confirmedAt || 0,
            confirmedBy: custom?.probability !== undefined ? 'set_wake_config_admin' : 'default',
        };
        return true;
    }
    function refreshAllDefaultWakeConfigsV2() {
        let changed = false;
        for (const [key, st] of getSocialV2().conversations.entries()) {
            if (refreshDefaultWakeConfigV2(st, key))
                changed = true;
        }
        if (changed)
            saveSocialV2State();
        return changed;
    }
    return { refreshDefaultWakeConfigV2, refreshAllDefaultWakeConfigsV2 };
}
function createWakeOverride({ canonicalV2Key, getSocialV2, cancelReplyCheckV2, cancelProactiveCheckV2, scheduleProactiveCheckV2, saveSocialV2State, }, { resolveSessionWakeOverrideV2, resolveSessionWakeCustomV2, normalizeSpeakerIdsV2, }, { defaultWakeConfigV2 }) {
    function applySessionWakeOverrideNowV2(key) {
        const canonical = canonicalV2Key(key);
        if (!canonical)
            return false;
        const st = getSocialV2().conversations.get(canonical);
        if (!st)
            return false;
        const ov = resolveSessionWakeOverrideV2(canonical);
        const custom = resolveSessionWakeCustomV2(canonical);
        const old = st.wakeConfig || {};
        const keptMaxWakePerHour = custom?.maxWakePerHour || (Number(old.maxWakePerHour) > 0 ? Math.min(200, Math.round(Number(old.maxWakePerHour))) : 0);
        st.wakeConfig = {
            ...defaultWakeConfigV2(canonical),
            ...(keptMaxWakePerHour > 0 ? { maxWakePerHour: keptMaxWakePerHour } : {}),
            lastWakeAt: old.lastWakeAt || 0,
            wakeCount: old.wakeCount || 0,
            noActionCount: 0,
            confirmedAt: Date.now(),
        };
        if (ov?.preset === 'at_only') {
            if (st.sleepTimer) {
                clearTimeout(st.sleepTimer);
                st.sleepTimer = null;
            }
            cancelReplyCheckV2(canonical);
            cancelProactiveCheckV2(canonical);
            if (Array.isArray(st.pendingWakeReasons)) {
                st.pendingWakeReasons = st.pendingWakeReasons.filter((e) => e?.reason === 'atMention' || e?.reason === 'fact_check');
                if (st.pendingWakeReasons.length === 0 && st.pendingWakeTimer) {
                    clearTimeout(st.pendingWakeTimer);
                    st.pendingWakeTimer = null;
                }
            }
        }
        if (ov?.proactiveDisabled && st.proactiveTimer) {
            clearTimeout(st.proactiveTimer);
            st.proactiveTimer = null;
        }
        else if (!ov?.proactiveDisabled) {
            scheduleProactiveCheckV2(canonical);
        }
        saveSocialV2State();
        return true;
    }
    function hasExplicitEndV2(st) {
        const recent = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
        const last = [...recent].reverse().find((m) => m && !m.isSelf);
        if (!last)
            return false;
        return EXPLICIT_END_RE.test(String(last.tail || last.plain || last.text || ''));
    }
    function isSleepingConfigV2(wc) {
        if (!wc)
            return false;
        if (wc.mode === 'active' || wc.triggers?.anyMessage)
            return false;
        return true;
    }
    function computeWakeSafetyV2(wc) {
        const tr = wc?.triggers || {};
        const hard = wc?.mode === 'active' ||
            tr.anyMessage ||
            tr.atMention ||
            tr.nameMention ||
            tr.question ||
            tr.poke ||
            (Array.isArray(tr.keywords) && tr.keywords.length > 0) ||
            normalizeSpeakerIdsV2(tr.speakerIds).length > 0;
        const timed = !wc?.infinite && wc?.sleepUntil && Date.parse(String(wc.sleepUntil)) > Date.now();
        const soft = Number(tr.probability) > 0;
        const guaranteed = hard || timed || soft;
        const confirmedNum = Number(wc?.confirmedAt);
        const stale = !wc?.confirmedAt || !Number.isFinite(confirmedNum) || Date.now() - confirmedNum > 24 * 60 * 60 * 1000;
        return { hard, timed, soft, guaranteed, stale };
    }
    return { applySessionWakeOverrideNowV2, hasExplicitEndV2, isSleepingConfigV2, computeWakeSafetyV2 };
}
function createLiveState({ getSocialV2, canonicalV2Key, parsePlatformKey, resolveSessionPlatform, normalizeOwnerProactiveState, rememberAgentToken, scheduleProactiveCheckV2, setupSleepTimerV2, }, { defaultWakeConfigV2 }) {
    function findSocialV2StateReadOnly(rawKey) {
        const socialV2 = getSocialV2();
        const canonical = canonicalV2Key(rawKey);
        if (!canonical)
            return null;
        if (canonical === 'desktop:pet')
            return socialV2.conversations.get('desktop:pet') || null;
        const parsed = parsePlatformKey(canonical);
        if (!parsed)
            return socialV2.conversations.get(canonical) || null;
        const bareKey = `${parsed.kind}:${parsed.id}`;
        if (parsed.explicit) {
            const exact = socialV2.conversations.get(canonical);
            if (exact)
                return exact;
            if (parsed.platform === 'qq' && !socialV2.conversations.has(`wechat:${bareKey}`)) {
                const resolved = resolveSessionPlatform(bareKey);
                if (!resolved?.ambiguous && (!resolved?.ok || resolved.platform === 'qq')) {
                    return socialV2.conversations.get(bareKey) || null;
                }
            }
            return null;
        }
        const resolved = resolveSessionPlatform(bareKey);
        if (resolved?.ambiguous)
            return null;
        if (resolved?.ok && resolved.key) {
            const hit = socialV2.conversations.get(resolved.key);
            if (hit)
                return hit;
            if (resolved.platform === 'qq')
                return socialV2.conversations.get(bareKey) || null;
            return null;
        }
        const hasQq = socialV2.conversations.has(`qq:${bareKey}`);
        const hasWx = socialV2.conversations.has(`wechat:${bareKey}`);
        if (hasQq && hasWx)
            return null;
        if (hasQq)
            return socialV2.conversations.get(`qq:${bareKey}`) || null;
        if (hasWx)
            return null;
        return socialV2.conversations.get(bareKey) || null;
    }
    function getSocialV2State(key) {
        const socialV2 = getSocialV2();
        const canonical = canonicalV2Key(key);
        if (!canonical) {
            const err = new Error(`无效的会话 key：${String(key ?? '')}`);
            Object.assign(err, { statusCode: 400 });
            throw err;
        }
        key = canonical;
        const parsedStKey = parsePlatformKey(key);
        if (parsedStKey && !parsedStKey.explicit) {
            const resolvedPlat = resolveSessionPlatform(key);
            if (resolvedPlat?.ok && resolvedPlat.key) {
                key = resolvedPlat.key;
            }
            else if (socialV2.conversations.has(`qq:${key}`) && !socialV2.conversations.has(`wechat:${key}`)) {
                key = `qq:${key}`;
            }
        }
        let st = socialV2.conversations.get(key);
        if (!st) {
            st = {
                wakeConfig: defaultWakeConfigV2(key),
                recentMessages: [],
                unread: [],
                lastWakeReason: '',
                lastAiReplyAt: 0,
                lastActionAt: 0,
                agentToken: crypto.randomBytes(16).toString('hex'),
                bootstrapSent: false,
                wakeTimes: [],
                sendTimes: [],
                stickerCollectTimes: [],
                pendingWakeTimer: null,
                pendingWakeFirstAt: 0,
                pendingWakeDeadlineAt: 0,
                pendingWakeImmediateDeadlineAt: 0,
                sleepTimer: null,
                replyCheckTimer: null,
                proactiveTimer: null,
                ownerWakeUpTimer: null,
                ownerProactive: normalizeOwnerProactiveState(),
                rateLimitRetryTimer: null,
                lastIncomingAt: 0,
                preSleepWaitSatisfiedAt: 0,
                preSleepWaitObservedAt: 0,
                preSleepWaitAccumMs: 0,
                lastUnreadSeq: 0,
                lastReadThroughSeq: 0,
                modelSeenSeqs: new Set(),
                activeTopics: [],
                pendingThoughts: [],
                memberImpressions: {},
                mutedUntil: 0,
                postMuteWaitExplicitAt: false,
            };
            rememberAgentToken(key, st.agentToken);
            socialV2.conversations.set(key, st);
            scheduleProactiveCheckV2(key);
            setupSleepTimerV2(key);
        }
        return st;
    }
    return { findSocialV2StateReadOnly, getSocialV2State };
}
function createMemoryFormat({ getCfg, selectHybridMemories, sanitizeUntrustedText, }) {
    function extractContextQueryV2(st) {
        if (!st)
            return '';
        const unreadTexts = (Array.isArray(st.unread) ? st.unread : []).slice(-8).map((m) => `${m?.sender || ''} ${m?.plain || m?.text || ''}`);
        const recentTexts = (Array.isArray(st.recentMessages) ? st.recentMessages : [])
            .slice(-4)
            .map((m) => `${m?.sender || ''} ${m?.plain || m?.text || ''}`);
        return [...unreadTexts, ...recentTexts].join(' ').slice(0, 600);
    }
    function formatMemoryV2(st, contextQuery = '', shortHistory = null, identity) {
        if (!st || getCfg?.()?.socialV2?.memoryV2?.enabled === false)
            return '';
        const queryStr = String(contextQuery || extractContextQueryV2(st) || '').trim();
        const lines = [];
        // 先沿用原来的筛选、排序和净化；仅裁掉排序靠后的非置顶历史，保留整行。
        const omit = shortHistory ? new Set() : null;
        const topicIdentity = new Map();
        const topicNow = Date.now();
        const topics = Array.isArray(st.activeTopics) ? st.activeTopics.filter((t) => t && t.text) : [];
        if (topics.length) {
            const pickedTopics = selectHybridMemories(topics, {
                queryText: queryStr,
                limit: 8,
                getDocumentKey: (t) => t,
                getText: (t) => `${t.text} ${t.pendingQuestion || ''}`,
                isPinned: () => false,
                getTime: (t) => Number(t.lastMentionAt) || 0,
            });
            lines.push('【进行中的话题】');
            let staleCount = 0;
            for (const t of pickedTopics) {
                const elapsed = topicNow - Number(t.lastMentionAt || topicNow);
                const ago = Math.round(elapsed / 60000);
                const stale = elapsed > 2 * 60 * 60 * 1000 ? '（已搁置）' : '';
                if (omit && stale && !t.pendingQuestion && !t.pinned && ++staleCount > 1)
                    omit.add(lines.length);
                topicIdentity.set(lines.length, JSON.stringify([t.text, t.lastMentionAt, stale, t.pendingQuestion]));
                lines.push(`- ${sanitizeUntrustedText(t.text)}${stale}（${ago > 0 ? ago + '分钟前' : '刚刚'}）${t.pendingQuestion ? `；待追问：${sanitizeUntrustedText(t.pendingQuestion)}` : ''}`);
            }
        }
        const thoughts = Array.isArray(st.pendingThoughts)
            ? st.pendingThoughts.filter((t) => t && t.text && (!t.expiresAt || topicNow < t.expiresAt))
            : [];
        if (thoughts.length) {
            const pickedThoughts = selectHybridMemories(thoughts, {
                queryText: queryStr,
                limit: 8,
                getDocumentKey: (t) => t,
                getText: (t) => `${t.text} ${t.motivation || ''}`,
                isPinned: () => false,
                getTime: (t) => Number(t.createdAt || 0),
            });
            lines.push('【你想说但还没说的】');
            for (const t of pickedThoughts) {
                lines.push(`- ${sanitizeUntrustedText(t.text)}${t.motivation ? `（${sanitizeUntrustedText(t.motivation)}）` : ''}`);
            }
        }
        const impressions = st.memberImpressions && typeof st.memberImpressions === 'object' ? st.memberImpressions : {};
        const names = Object.keys(impressions);
        if (names.length) {
            const activeSenders = new Set([...(Array.isArray(st.unread) ? st.unread : []), ...(Array.isArray(st.recentMessages) ? st.recentMessages.slice(-6) : [])]
                .map((m) => String(m?.sender || '').trim())
                .filter(Boolean));
            const impItems = names.map((name) => {
                const im = impressions[name] || {};
                const traits = Array.isArray(im.traits) ? im.traits : [];
                return {
                    name,
                    im,
                    traits,
                    activeNow: activeSenders.has(name),
                    updatedAt: Number(im.updatedAt || im.interactionCount || 0),
                };
            });
            const pickedImps = selectHybridMemories(impItems, {
                queryText: queryStr,
                limit: 10,
                getDocumentKey: (it) => it.im,
                getText: (it) => `${it.name} ${it.traits.join(' ')}`,
                isPinned: (it) => it.activeNow,
                getTime: (it) => it.updatedAt,
            });
            lines.push('【对群友的印象】');
            let inactiveCount = 0;
            const currentUid = shortHistory ? String(st.unread?.[0]?.userId || '') : '';
            for (const it of pickedImps) {
                if (omit &&
                    !it.activeNow &&
                    !it.im.pinned &&
                    !it.im.isOwner &&
                    it.name !== currentUid &&
                    String(it.im.userId ?? '') !== currentUid &&
                    ++inactiveCount > 1)
                    omit.add(lines.length);
                lines.push(`- ${sanitizeUntrustedText(it.name)}：${it.traits.length ? sanitizeUntrustedText(it.traits.join('、')) : '暂无记录'}（互动 ${Number(it.im.interactionCount) || 0} 次）`);
            }
        }
        // Keep elapsed time in the displayed lines, never in the identity of the underlying topic.
        lines.forEach((line, index) => identity?.push(topicIdentity.get(index) ?? line));
        if (shortHistory && omit?.size)
            shortHistory.text = lines.filter((_, i) => !omit.has(i)).join('\n');
        return lines.join('\n');
    }
    return { extractContextQueryV2, formatMemoryV2 };
}
function ownerPrivateAddress(key, id) {
    const owner = String(id ?? '').trim();
    return /^\d+$/.test(owner) && key === 'qq:private:' + owner;
}
function createRoleHints({ readRoleState, sanitizeRoleName, ROLES_DIR, getCfg, selectRoleText, getRoleInjectMaxChars, truncateText, resolveSessionRole, }, { findSocialV2StateReadOnly }) {
    // Cache only the card text. Role selection and per-session macros must stay live.
    const roleHintCache = new Map();
    function roleRawContent(roleNameOverride = undefined) {
        try {
            const targetRole = roleNameOverride !== undefined ? roleNameOverride : readRoleState().role;
            if (!targetRole)
                return '';
            const safeName = sanitizeRoleName(targetRole);
            if (!safeName || safeName.includes('..'))
                return '';
            const roleFile = path.join(ROLES_DIR, safeName + '.md');
            const resolved = path.resolve(roleFile);
            if (!resolved.startsWith(path.resolve(ROLES_DIR) + path.sep))
                return '';
            const stat = fs.statSync(resolved, { bigint: true, throwIfNoEntry: false });
            const cached = roleHintCache.get(resolved);
            roleHintCache.delete(resolved);
            if (!stat?.isFile())
                return '';
            const signature = `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`;
            if (cached?.signature === signature) {
                roleHintCache.set(resolved, cached);
                return cached.raw;
            }
            const raw = fs.readFileSync(resolved, 'utf8');
            if (raw.length <= 256 * 1024) {
                const oldest = roleHintCache.keys().next();
                if (roleHintCache.size >= 8 && !oldest.done)
                    roleHintCache.delete(oldest.value);
                roleHintCache.set(resolved, { signature, raw });
            }
            return raw;
        }
        catch {
            return '';
        }
    }
    function resolveRoleMacroVars(sessionKey = null, targetRole = '', rawContent = '') {
        const meta = extractRoleMetadata(rawContent, targetRole);
        const charName = meta.name || targetRole || '当前角色';
        const cfgObj = typeof getCfg === 'function' ? getCfg() : {};
        const explicitUser = String(cfgObj?.role?.userName || '').trim();
        if (explicitUser)
            return { charName, userName: explicitUser, meta };
        const ownerChat = ownerPrivateAddress(sessionKey, cfgObj.ownerQQ);
        let userName = '';
        if (sessionKey) {
            const st = findSocialV2StateReadOnly(sessionKey);
            const pool = [...(Array.isArray(st?.unread) ? st.unread : []), ...(Array.isArray(st?.recentMessages) ? st.recentMessages.slice(-6) : [])];
            for (let i = pool.length - 1; i >= 0; i -= 1) {
                const m = pool[i];
                if (!m || m.isSelf)
                    continue;
                const sName = String(m.sender || '').trim();
                if (sName && !/^(?:\d+|主人)$/.test(sName)) {
                    userName = sName;
                    break;
                }
            }
        }
        return { charName, userName: userName || (ownerChat ? '主人' : '你'), meta };
    }
    function roleHintForMode(mode, roleNameOverride = undefined, sessionKey = null) {
        const targetRole = roleNameOverride !== undefined ? roleNameOverride : readRoleState().role;
        const raw = roleRawContent(targetRole ?? null);
        if (!raw)
            return '';
        const { charName, userName } = resolveRoleMacroVars(sessionKey, String(targetRole || ''), raw);
        const selected = selectRoleText(raw, mode, { charName, userName });
        if (!selected)
            return '';
        const maxChars = getRoleInjectMaxChars();
        return selected.length > maxChars ? truncateText(selected, maxChars) : selected;
    }
    function resolveRoleAnchorText(roleNameOverride = undefined, sessionKey = null) {
        const targetRole = roleNameOverride !== undefined ? roleNameOverride : readRoleState().role;
        const raw = roleRawContent(targetRole ?? null);
        if (!raw)
            return '';
        const { charName, userName, meta } = resolveRoleMacroVars(sessionKey, String(targetRole || ''), raw);
        const baseAnchor = meta.anchor || synthesizeFallbackRoleAnchor(raw, String(targetRole || ''));
        if (!baseAnchor)
            return '';
        return expandRoleMacros(baseAnchor, { charName, userName });
    }
    function currentRoleHint(key = null) {
        const targetRole = key ? resolveSessionRole(key) : readRoleState().role;
        return roleHintForMode('v1', targetRole, key);
    }
    return { roleRawContent, roleHintForMode, resolveRoleAnchorText, currentRoleHint };
}
function createRoleInjections({ readRoleState, sanitizeRoleName, ROLES_DIR, ROLE_INJECT_FILE, atomicWriteJson, }) {
    function roleCardSignature(roleNameOverride = undefined) {
        const targetRole = roleNameOverride !== undefined ? roleNameOverride : readRoleState().role;
        if (!targetRole)
            return '';
        const safeName = sanitizeRoleName(targetRole);
        if (!safeName)
            return '';
        try {
            const st = fs.statSync(path.join(ROLES_DIR, safeName + '.md'));
            return `${safeName}:${Math.round(st.mtimeMs)}:${st.size}`;
        }
        catch {
            return `${safeName}:missing`;
        }
    }
    let roleInjectMap = null;
    let roleInjectWritable = false;
    function roleInjectStore() {
        if (roleInjectMap)
            return roleInjectMap;
        try {
            const parsed = JSON.parse(fs.readFileSync(ROLE_INJECT_FILE, 'utf8'));
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
                throw new TypeError('Invalid role injection cache');
            roleInjectMap = parsed;
            roleInjectWritable = true;
        }
        catch (cause) {
            roleInjectWritable = cause?.code === 'ENOENT';
            if (!roleInjectWritable)
                fallbackChannel.publish('bridge.role-inject:lookup:protected', cause);
            roleInjectMap = {};
        }
        return roleInjectMap;
    }
    let roleInjectSaveTimer = null;
    function flushRoleInjectStoreSync() {
        if (roleInjectSaveTimer) {
            clearTimeout(roleInjectSaveTimer);
            roleInjectSaveTimer = null;
        }
        try {
            atomicWriteJson(ROLE_INJECT_FILE, roleInjectMap ?? {});
        }
        catch (cause) {
            fallbackChannel.publish('bridge.social-v2-wake-and-role-helpers:write:flushRoleInjectStoreSync.atomicWriteJson', cause);
        }
    }
    function saveRoleInjectStore({ immediate = false } = {}) {
        if (!roleInjectWritable)
            return;
        if (immediate) {
            flushRoleInjectStoreSync();
            return;
        }
        if (roleInjectSaveTimer)
            return;
        roleInjectSaveTimer = setTimeout(() => {
            roleInjectSaveTimer = null;
            flushRoleInjectStoreSync();
        }, 250);
        roleInjectSaveTimer.unref?.();
    }
    globalThis.__qqCatFlushRoleInjectStore = () => {
        if (roleInjectSaveTimer)
            flushRoleInjectStoreSync();
    };
    return { roleCardSignature, roleInjectStore, saveRoleInjectStore };
}
export function createWakeAndRoleHelpers(options) {
    const input = setupWake(options);
    const forwardCache = createForwardCache(input);
    const sessionDefaults = createSessionDefaults(input);
    const wakePresets = createWakePresets(input, sessionDefaults);
    const defaultRefresh = createDefaultRefresh(input, sessionDefaults, wakePresets);
    const wakeOverride = createWakeOverride(input, sessionDefaults, wakePresets);
    const liveState = createLiveState(input, wakePresets);
    const memoryFormat = createMemoryFormat(input);
    const roleHints = createRoleHints(input, liveState);
    const textChecks = createTextChecks();
    const roleInjections = createRoleInjections(input);
    return {
        WAKE_TRIGGER_KEYS,
        rememberSeenForwardIds: forwardCache.rememberSeenForwardIds,
        forwardMediaKey: forwardCache.forwardMediaKey,
        rememberForwardMedia: forwardCache.rememberForwardMedia,
        normalizeSpeakerIdsV2: sessionDefaults.normalizeSpeakerIdsV2,
        pickWakeTriggersV2: sessionDefaults.pickWakeTriggersV2,
        findRawSessionWakeEntryV2: sessionDefaults.findRawSessionWakeEntryV2,
        resolveSessionWakeOverrideV2: sessionDefaults.resolveSessionWakeOverrideV2,
        resolveSessionWakeCustomV2: sessionDefaults.resolveSessionWakeCustomV2,
        applySessionWakePresetToConfig: wakePresets.applySessionWakePresetToConfig,
        defaultWakeConfigV2: wakePresets.defaultWakeConfigV2,
        refreshDefaultWakeConfigV2: defaultRefresh.refreshDefaultWakeConfigV2,
        refreshAllDefaultWakeConfigsV2: defaultRefresh.refreshAllDefaultWakeConfigsV2,
        applySessionWakeOverrideNowV2: wakeOverride.applySessionWakeOverrideNowV2,
        hasExplicitEndV2: wakeOverride.hasExplicitEndV2,
        isSleepingConfigV2: wakeOverride.isSleepingConfigV2,
        computeWakeSafetyV2: wakeOverride.computeWakeSafetyV2,
        findSocialV2StateReadOnly: liveState.findSocialV2StateReadOnly,
        getSocialV2State: liveState.getSocialV2State,
        extractContextQueryV2: memoryFormat.extractContextQueryV2,
        formatMemoryV2: memoryFormat.formatMemoryV2,
        roleRawContent: roleHints.roleRawContent,
        roleHintForMode: roleHints.roleHintForMode,
        resolveRoleAnchorText: roleHints.resolveRoleAnchorText,
        currentRoleHint: roleHints.currentRoleHint,
        isCjkLikeChar: textChecks.isCjkLikeChar,
        convertExampleSpacesToComma: textChecks.convertExampleSpacesToComma,
        findCjkSpaceWarning: textChecks.findCjkSpaceWarning,
        findSplitBoundaryWarning: textChecks.findSplitBoundaryWarning,
        roleCardSignature: roleInjections.roleCardSignature,
        roleInjectStore: roleInjections.roleInjectStore,
        saveRoleInjectStore: roleInjections.saveRoleInjectStore,
    };
}
