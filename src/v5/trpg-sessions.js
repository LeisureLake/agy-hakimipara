import { TRPG_COPY_PRESETS } from '../trpg-dice-pools-and-copy.js';
export function createTeams({ data, save }) {
    function addTeamMember(sessionKey, { userId, name = '' }) {
        const sk = String(sessionKey || '').trim();
        const uid = String(userId || '').trim();
        if (!sk || !uid)
            return [];
        if (!Array.isArray(data.teams[sk]))
            data.teams[sk] = [];
        const existing = data.teams[sk].find((m) => m.userId === uid);
        if (existing) {
            if (name)
                existing.name = String(name).slice(0, 32);
        }
        else {
            data.teams[sk].push({ userId: uid, name: String(name || uid).slice(0, 32), joinedAt: Date.now() });
        }
        save();
        return [...data.teams[sk]];
    }
    function removeTeamMember(sessionKey, userId) {
        const sk = String(sessionKey || '').trim();
        const uid = String(userId || '').trim();
        const list = data.teams?.[sk];
        if (!Array.isArray(list))
            return null;
        const idx = list.findIndex((m) => m.userId === uid);
        if (idx < 0)
            return null;
        const removed = list.splice(idx, 1)[0];
        if (!list.length)
            delete data.teams[sk];
        save();
        return removed;
    }
    function listTeamMembers(sessionKey) {
        const sk = String(sessionKey || '').trim();
        return Array.isArray(data.teams?.[sk]) ? data.teams[sk].map((m) => ({ ...m })) : [];
    }
    function clearTeam(sessionKey) {
        const sk = String(sessionKey || '').trim();
        if (data.teams?.[sk]) {
            delete data.teams[sk];
            save();
        }
    }
    function addBotListEntry(sessionKey, botUserId, name = '') {
        const sk = String(sessionKey || '').trim();
        const uid = String(botUserId || '').trim();
        if (!sk || !uid)
            return [];
        if (!Array.isArray(data.botLists[sk]))
            data.botLists[sk] = [];
        const existing = data.botLists[sk].find((b) => b.userId === uid);
        if (existing) {
            if (name)
                existing.name = String(name).slice(0, 32);
        }
        else {
            data.botLists[sk].push({ userId: uid, name: String(name || '').slice(0, 32), addedAt: Date.now() });
        }
        save();
        return [...data.botLists[sk]];
    }
    function removeBotListEntry(sessionKey, botUserId) {
        const sk = String(sessionKey || '').trim();
        const uid = String(botUserId || '').trim();
        const list = data.botLists?.[sk];
        if (!Array.isArray(list))
            return false;
        const idx = list.findIndex((b) => b.userId === uid);
        if (idx < 0)
            return false;
        list.splice(idx, 1);
        if (!list.length)
            delete data.botLists[sk];
        save();
        return true;
    }
    function listBotList(sessionKey) {
        const sk = String(sessionKey || '').trim();
        return Array.isArray(data.botLists?.[sk]) ? data.botLists[sk].map((b) => ({ ...b })) : [];
    }
    function isBotListed(sessionKey, userId) {
        const sk = String(sessionKey || '').trim();
        const uid = String(userId || '').trim();
        if (!sk || !uid)
            return false;
        const list = data.botLists?.[sk];
        return Array.isArray(list) && list.some((b) => b.userId === uid);
    }
    function clearBotList(sessionKey) {
        const sk = String(sessionKey || '').trim();
        if (data.botLists?.[sk]) {
            delete data.botLists[sk];
            save();
        }
    }
    return {
        addTeamMember,
        removeTeamMember,
        listTeamMembers,
        clearTeam,
        addBotListEntry,
        removeBotListEntry,
        listBotList,
        isBotListed,
        clearBotList,
    };
}
export function createRoomSettings({ data, save }) {
    function getSessionCopyPreset(sessionKey) {
        const sk = String(sessionKey || '').trim();
        return sk && data.copyPresets?.[sk] ? String(data.copyPresets[sk]) : '';
    }
    function setSessionCopyPreset(sessionKey, preset = '') {
        const sk = String(sessionKey || '').trim();
        if (!sk)
            return '';
        if (!preset) {
            delete data.copyPresets[sk];
        }
        else if (TRPG_COPY_PRESETS.includes(preset)) {
            data.copyPresets[sk] = preset;
        }
        save();
        return getSessionCopyPreset(sk);
    }
    function setInitiative(sessionKey, actorName, score) {
        const sk = String(sessionKey || '').trim();
        if (!data.initiatives[sk])
            data.initiatives[sk] = [];
        const list = data.initiatives[sk].filter((x) => x.name !== actorName);
        list.push({ name: String(actorName), score: Number(score) || 0, updatedAt: Date.now() });
        list.sort((a, b) => b.score - a.score);
        data.initiatives[sk] = list;
        save();
        return [...list];
    }
    function listInitiative(sessionKey) {
        const sk = String(sessionKey || '').trim();
        return [...(data.initiatives[sk] || [])].sort((a, b) => b.score - a.score);
    }
    function getInitiativeCursor(sessionKey) {
        const sk = String(sessionKey || '').trim();
        const list = listInitiative(sk);
        if (!list.length)
            return null;
        const raw = data.initiativeCursors?.[sk];
        if (!raw || typeof raw !== 'object')
            return null;
        const idx = Math.max(0, Math.min(list.length - 1, Number(raw.index) || 0));
        const round = Math.max(1, Number(raw.round) || 1);
        return {
            index: idx,
            round,
            current: list[idx],
            next: list.length > 1 ? list[(idx + 1) % list.length] : null,
            total: list.length,
        };
    }
    function advanceInitiative(sessionKey) {
        const sk = String(sessionKey || '').trim();
        const list = listInitiative(sk);
        if (!list.length)
            return null;
        if (!data.initiativeCursors || typeof data.initiativeCursors !== 'object') {
            data.initiativeCursors = {};
        }
        const prev = data.initiativeCursors[sk];
        let nextIdx = 0;
        let round = 1;
        if (prev && typeof prev === 'object') {
            const curIdx = Number(prev.index) || 0;
            round = Math.max(1, Number(prev.round) || 1);
            nextIdx = curIdx + 1;
            if (nextIdx >= list.length) {
                nextIdx = 0;
                round += 1;
            }
        }
        data.initiativeCursors[sk] = { index: nextIdx, round };
        save();
        return {
            index: nextIdx,
            round,
            current: list[nextIdx],
            next: list.length > 1 ? list[(nextIdx + 1) % list.length] : null,
            initiatives: list,
        };
    }
    function clearInitiative(sessionKey) {
        const sk = String(sessionKey || '').trim();
        delete data.initiatives[sk];
        if (data.initiativeCursors)
            delete data.initiativeCursors[sk];
        save();
        return [];
    }
    function getRoomRule(sessionKey) {
        const sk = String(sessionKey || '').trim();
        return sk && data.roomRules?.[sk] ? String(data.roomRules[sk]) : '';
    }
    function setRoomRule(sessionKey, ruleKey) {
        const sk = String(sessionKey || '').trim();
        if (!sk)
            return '';
        if (!data.roomRules || typeof data.roomRules !== 'object')
            data.roomRules = {};
        if (!ruleKey) {
            delete data.roomRules[sk];
        }
        else {
            data.roomRules[sk] = String(ruleKey);
        }
        save();
        return getRoomRule(sk);
    }
    function isSessionBotMuted(sessionKey) {
        const sk = String(sessionKey || '').trim();
        return Boolean(sk && data.botMutedSessions?.[sk]);
    }
    function setSessionBotMuted(sessionKey, muted = false) {
        const sk = String(sessionKey || '').trim();
        if (!sk)
            return false;
        if (!data.botMutedSessions || typeof data.botMutedSessions !== 'object') {
            data.botMutedSessions = {};
        }
        if (muted)
            data.botMutedSessions[sk] = true;
        else
            delete data.botMutedSessions[sk];
        save();
        return isSessionBotMuted(sk);
    }
    return {
        getSessionCopyPreset,
        setSessionCopyPreset,
        setInitiative,
        listInitiative,
        getInitiativeCursor,
        advanceInitiative,
        clearInitiative,
        getRoomRule,
        setRoomRule,
        isSessionBotMuted,
        setSessionBotMuted,
    };
}
