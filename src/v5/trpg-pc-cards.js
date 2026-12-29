import { extractStMacros } from '../trpg-dice-pools-and-copy.js';
export function createPcCards({ cleanCardName, data, normalizeAttrName, sheetKey, save }, { cloneSlots, getBoundPcName }) {
    function createOrUpdatePcCard(userId, rawCardName, attrsObj = {}, { bindSessionKey = '', replaceAttrs = false, macros = null, } = {}) {
        const uid = String(userId || '').trim();
        const cardName = cleanCardName(rawCardName);
        if (!uid || !cardName)
            throw new Error('角色卡名称不能为空');
        if (!data.pcCards[uid] || typeof data.pcCards[uid] !== 'object') {
            data.pcCards[uid] = {};
        }
        const existing = data.pcCards[uid][cardName];
        const nextAttrs = replaceAttrs ? {} : { ...(existing?.attrs || {}) };
        for (const [k, v] of Object.entries(attrsObj || {})) {
            const norm = normalizeAttrName(k);
            const n = Number(v);
            if (norm && Number.isFinite(n))
                nextAttrs[norm] = Math.round(n);
        }
        const nextMacros = replaceAttrs ? {} : { ...(existing?.macros || {}) };
        if (macros && typeof macros === 'object') {
            for (const [mk, mv] of Object.entries(macros)) {
                if (mk && mv)
                    nextMacros[String(mk).replace(/^&/, '').slice(0, 24)] = String(mv).slice(0, 64);
            }
        }
        data.pcCards[uid][cardName] = {
            userId: uid,
            name: cardName,
            attrs: nextAttrs,
            macros: nextMacros,
            buffs: replaceAttrs ? {} : { ...(existing?.buffs || {}) },
            spellSlots: replaceAttrs ? {} : cloneSlots(existing?.spellSlots),
            updatedAt: Date.now(),
        };
        if (bindSessionKey) {
            data.pcBindings[sheetKey(bindSessionKey, uid)] = cardName;
        }
        save();
        return {
            ...data.pcCards[uid][cardName],
            attrs: { ...nextAttrs },
            macros: { ...nextMacros },
        };
    }
    function getPcCard(userId, rawCardName) {
        const uid = String(userId || '').trim();
        const cardName = cleanCardName(rawCardName);
        const bucket = data.pcCards?.[uid];
        if (!bucket)
            return null;
        const hit = bucket[cardName] ||
            Object.values(bucket).find((c) => c?.name?.toLowerCase() === cardName.toLowerCase());
        return hit
            ? {
                ...hit,
                attrs: { ...(hit.attrs || {}) },
                macros: { ...(hit.macros || {}) },
                buffs: { ...(hit.buffs || {}) },
                spellSlots: cloneSlots(hit.spellSlots),
            }
            : null;
    }
    function bindPcCard(sessionKey, userId, rawCardName) {
        const uid = String(userId || '').trim();
        const card = getPcCard(uid, rawCardName);
        if (!card)
            return null;
        data.pcBindings[sheetKey(sessionKey, uid)] = card.name;
        save();
        return card;
    }
    function unbindPcCard(sessionKey, userId) {
        const sk = sheetKey(sessionKey, userId);
        const prev = data.pcBindings?.[sk] || '';
        if (prev) {
            delete data.pcBindings[sk];
            save();
        }
        return prev;
    }
    function listPcCards(userId = '', sessionKey = '') {
        const uidFilter = String(userId || '').trim();
        const boundHere = uidFilter && sessionKey ? getBoundPcName(sessionKey, uidFilter) : '';
        const out = [];
        for (const [uid, bucket] of Object.entries(data.pcCards || {})) {
            if (uidFilter && uid !== uidFilter)
                continue;
            for (const card of Object.values(bucket || {})) {
                if (!card || !card.name)
                    continue;
                const boundSessions = Object.entries(data.pcBindings || {})
                    .filter(([sk, cname]) => sk.endsWith(`::${uid}`) && cname === card.name)
                    .map(([sk]) => sk.slice(0, sk.lastIndexOf('::')));
                out.push({
                    userId: uid,
                    name: card.name,
                    attrs: { ...(card.attrs || {}) },
                    macros: { ...(card.macros || {}) },
                    updatedAt: card.updatedAt || 0,
                    isBoundCurrent: boundHere === card.name,
                    boundSessions,
                });
            }
        }
        return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }
    function deletePcCard(userId, rawCardName) {
        const uid = String(userId || '').trim();
        const card = getPcCard(uid, rawCardName);
        if (!card)
            return false;
        delete data.pcCards[uid][card.name];
        if (Object.keys(data.pcCards[uid]).length === 0)
            delete data.pcCards[uid];
        for (const [sk, cname] of Object.entries(data.pcBindings || {})) {
            if (sk.endsWith(`::${uid}`) && cname === card.name) {
                delete data.pcBindings[sk];
            }
        }
        save();
        return true;
    }
    return { createOrUpdatePcCard, getPcCard, bindPcCard, unbindPcCard, listPcCards, deletePcCard };
}
const sheetMetadataKeys = new Set(['name', 'userId', 'sessionKey', 'macros', 'buffs', 'spellSlots', 'updatedAt']);
export function createImporter({ cleanCardName, normalizeAttrName, parseStAssignments }, { getSheet }, { setSheetName, setAttrs, setMacros }, { createOrUpdatePcCard, getPcCard }) {
    function importSheetText(sessionKey, userId, rawContent, { playerName = '', asPcCard = false } = {}) {
        const uid = String(userId || '').trim();
        const sess = String(sessionKey || '').trim();
        if (!uid)
            throw new Error('userId 不能为空');
        if (!asPcCard && !sess)
            throw new Error('sessionKey 不能为空');
        const raw = String(rawContent || '').trim();
        if (!raw)
            throw new Error('导入人物卡内容不能为空');
        let attrs = {};
        let macros = {};
        let cardName = cleanCardName(playerName);
        if (raw.startsWith('{')) {
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                throw new Error('JSON 人物卡必须是对象格式');
            }
            if (parsed.name && !cardName)
                cardName = cleanCardName(parsed.name);
            const attrSrc = parsed.attrs && typeof parsed.attrs === 'object' ? parsed.attrs : parsed;
            for (const [k, v] of Object.entries(attrSrc)) {
                if (sheetMetadataKeys.has(k))
                    continue;
                if (typeof v === 'string' && k.startsWith('&')) {
                    macros[k.slice(1)] = v;
                    continue;
                }
                const n = Number(v);
                if (Number.isFinite(n))
                    attrs[normalizeAttrName(k)] = Math.round(n);
            }
            if (parsed.macros && typeof parsed.macros === 'object') {
                for (const [mk, mv] of Object.entries(parsed.macros)) {
                    if (mk && mv)
                        macros[String(mk).replace(/^&/, '')] = String(mv);
                }
            }
        }
        else {
            const body = raw.replace(/^[.。]\s*st\b\s*/i, '').trim();
            const extracted = extractStMacros(body);
            macros = extracted.macros;
            const parsedSt = parseStAssignments(extracted.remainingBody);
            for (const [k, v] of Object.entries(parsedSt.attrs)) {
                attrs[normalizeAttrName(k)] = v;
            }
        }
        const attrCount = Object.keys(attrs).length;
        const macroCount = Object.keys(macros).length;
        if (!attrCount && !macroCount) {
            throw new Error('未能从文本中解析出任何属性或武器宏（支持粘贴 `.st 力量60 侦查75 &手枪=1d10` 或 JSON 对象）');
        }
        if (asPcCard) {
            const targetPcName = cardName || `角色_${uid.slice(-4)}`;
            createOrUpdatePcCard(uid, targetPcName, attrs, {
                bindSessionKey: sess,
                replaceAttrs: false,
                macros,
            });
            return {
                mode: 'pc',
                sheet: sess ? getSheet(sess, uid) : getPcCard(uid, targetPcName),
                importedAttrCount: attrCount,
                importedMacroCount: macroCount,
            };
        }
        if (cardName)
            setSheetName(sess, uid, cardName);
        if (attrCount)
            setAttrs(sess, uid, attrs, { name: cardName || uid });
        if (macroCount)
            setMacros(sess, uid, macros, { name: cardName || uid });
        return {
            mode: 'sheet',
            sheet: getSheet(sess, uid),
            importedAttrCount: attrCount,
            importedMacroCount: macroCount,
        };
    }
    return importSheetText;
}
