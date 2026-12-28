export function createRecords({ sheetKey, data }) {
    function resolveBoundPcRecord(sessionKey, userId) {
        const uid = String(userId || '').trim();
        const sk = sheetKey(sessionKey, uid);
        const boundName = data.pcBindings?.[sk];
        if (!boundName)
            return null;
        const bucket = data.pcCards?.[uid];
        const card = bucket && bucket[boundName];
        if (!card) {
            delete data.pcBindings[sk];
            return null;
        }
        return { boundName, card };
    }
    function ensureLocalSheetRecord(sessionKey, userId, fallbackName = '') {
        const uid = String(userId || '').trim();
        const sk = sheetKey(sessionKey, uid);
        if (!data.sheets[sk]) {
            data.sheets[sk] = {
                sessionKey: String(sessionKey),
                userId: uid,
                name: String(fallbackName || uid),
                attrs: {},
                macros: {},
                buffs: {},
                spellSlots: {},
                updatedAt: Date.now(),
            };
        }
        const rec = data.sheets[sk];
        if (!rec.attrs || typeof rec.attrs !== 'object')
            rec.attrs = {};
        if (!rec.macros || typeof rec.macros !== 'object')
            rec.macros = {};
        if (!rec.buffs || typeof rec.buffs !== 'object')
            rec.buffs = {};
        if (!rec.spellSlots || typeof rec.spellSlots !== 'object')
            rec.spellSlots = {};
        return rec;
    }
    function resolveMutableCardTarget(sessionKey, userId, fallbackName = '') {
        const bound = resolveBoundPcRecord(sessionKey, userId);
        if (bound) {
            if (!bound.card.attrs || typeof bound.card.attrs !== 'object')
                bound.card.attrs = {};
            if (!bound.card.macros || typeof bound.card.macros !== 'object')
                bound.card.macros = {};
            if (!bound.card.buffs || typeof bound.card.buffs !== 'object')
                bound.card.buffs = {};
            if (!bound.card.spellSlots || typeof bound.card.spellSlots !== 'object')
                bound.card.spellSlots = {};
            return bound.card;
        }
        return ensureLocalSheetRecord(sessionKey, userId, fallbackName);
    }
    function cloneSlots(slots = {}) {
        const out = {};
        for (const [k, v] of Object.entries(slots || {})) {
            if (v && typeof v === 'object')
                out[k] = { cur: Number(v.cur) || 0, max: Number(v.max) || 0 };
        }
        return out;
    }
    function getBoundPcName(sessionKey, userId) {
        return resolveBoundPcRecord(sessionKey, userId)?.boundName || '';
    }
    function getSheet(sessionKey, userId) {
        const uid = String(userId || '').trim();
        const sk = sheetKey(sessionKey, uid);
        const bound = resolveBoundPcRecord(sessionKey, uid);
        if (bound) {
            return {
                sessionKey: String(sessionKey),
                userId: uid,
                name: bound.card.name,
                customName: bound.card.name,
                boundPcName: bound.boundName,
                attrs: { ...(bound.card.attrs || {}) },
                macros: { ...(bound.card.macros || {}) },
                buffs: { ...(bound.card.buffs || {}) },
                spellSlots: cloneSlots(bound.card.spellSlots),
                updatedAt: bound.card.updatedAt || 0,
            };
        }
        const s = data.sheets[sk];
        return s
            ? {
                ...s,
                attrs: { ...(s.attrs || {}) },
                macros: { ...(s.macros || {}) },
                buffs: { ...(s.buffs || {}) },
                spellSlots: cloneSlots(s.spellSlots),
            }
            : null;
    }
    return {
        ensureLocalSheetRecord,
        getSheet,
        resolveBoundPcRecord,
        resolveMutableCardTarget,
        cloneSlots,
        getBoundPcName,
    };
}
export function createSheetEditor({ cleanCardName, save, normalizeAttrName }, records) {
    const { ensureLocalSheetRecord, getSheet, resolveBoundPcRecord, resolveMutableCardTarget } = records;
    function setSheetName(sessionKey, userId, customName = '') {
        const uid = String(userId || '').trim();
        const clean = cleanCardName(customName);
        const rec = ensureLocalSheetRecord(sessionKey, uid, uid);
        rec.customName = clean;
        rec.name = clean || rec.name || uid;
        rec.updatedAt = Date.now();
        save();
        return getSheet(sessionKey, uid);
    }
    function setAttrs(sessionKey, userId, attrsObj, { name = '' } = {}) {
        const uid = String(userId || '').trim();
        const bound = resolveBoundPcRecord(sessionKey, uid);
        const target = resolveMutableCardTarget(sessionKey, uid, name);
        for (const [k, v] of Object.entries(attrsObj || {})) {
            const norm = normalizeAttrName(k);
            const n = Number(v);
            if (!norm || !Number.isFinite(n))
                continue;
            target.attrs[norm] = Math.round(n);
        }
        if (!bound && !target.customName && name) {
            target.name = String(name);
        }
        target.updatedAt = Date.now();
        save();
        return getSheet(sessionKey, uid);
    }
    function setMacros(sessionKey, userId, macrosObj, { name = '' } = {}) {
        const uid = String(userId || '').trim();
        const target = resolveMutableCardTarget(sessionKey, uid, name);
        for (const [k, v] of Object.entries(macrosObj || {})) {
            const cleanK = String(k || '')
                .trim()
                .replace(/^&/, '')
                .slice(0, 24);
            const cleanV = String(v || '')
                .trim()
                .slice(0, 64);
            if (!cleanK || !cleanV)
                continue;
            target.macros[cleanK] = cleanV;
        }
        target.updatedAt = Date.now();
        save();
        return getSheet(sessionKey, uid);
    }
    function deleteMacro(sessionKey, userId, rawMacroName) {
        const cleanK = String(rawMacroName || '')
            .trim()
            .replace(/^&/, '');
        if (!cleanK)
            return false;
        const sheet = getSheet(sessionKey, userId);
        if (!sheet)
            return false;
        const target = resolveMutableCardTarget(sessionKey, userId);
        const hitKey = Object.keys(target.macros || {}).find((k) => k.toLowerCase() === cleanK.toLowerCase());
        if (!hitKey)
            return false;
        delete target.macros[hitKey];
        target.updatedAt = Date.now();
        save();
        return true;
    }
    function setBuff(sessionKey, userId, attrRaw, val) {
        const norm = normalizeAttrName(attrRaw);
        if (!norm)
            return null;
        const target = resolveMutableCardTarget(sessionKey, userId);
        const n = Math.round(Number(val) || 0);
        if (n === 0)
            delete target.buffs[norm];
        else
            target.buffs[norm] = n;
        target.updatedAt = Date.now();
        save();
        return { ...target.buffs };
    }
    function removeBuff(sessionKey, userId, attrRaw) {
        const norm = normalizeAttrName(attrRaw);
        const sheet = getSheet(sessionKey, userId);
        if (!norm || !sheet?.buffs || sheet.buffs[norm] === undefined)
            return false;
        const target = resolveMutableCardTarget(sessionKey, userId);
        delete target.buffs[norm];
        target.updatedAt = Date.now();
        save();
        return true;
    }
    function clearBuffs(sessionKey, userId) {
        const sheet = getSheet(sessionKey, userId);
        if (!sheet)
            return;
        const target = resolveMutableCardTarget(sessionKey, userId);
        target.buffs = {};
        target.updatedAt = Date.now();
        save();
    }
    return { setSheetName, setAttrs, setMacros, deleteMacro, setBuff, removeBuff, clearBuffs };
}
export function createResources({ save, normalizeAttrName, sheetKey, data }, records) {
    const { getSheet, resolveMutableCardTarget, cloneSlots, resolveBoundPcRecord } = records;
    function getSpellSlots(sessionKey, userId) {
        return getSheet(sessionKey, userId)?.spellSlots || {};
    }
    function setSpellSlotLevel(sessionKey, userId, level, cur, max) {
        const lvl = String(Math.max(1, Math.min(9, Number(level) || 1)));
        const m = Math.max(0, Math.min(20, Math.round(Number(max) || 0)));
        const c = Math.max(0, Math.min(m, Math.round(Number(cur) || 0)));
        const target = resolveMutableCardTarget(sessionKey, userId);
        if (m === 0)
            delete target.spellSlots[lvl];
        else
            target.spellSlots[lvl] = { cur: c, max: m };
        target.updatedAt = Date.now();
        save();
        return cloneSlots(target.spellSlots);
    }
    function restoreAllSpellSlots(sessionKey, userId) {
        const sheet = getSheet(sessionKey, userId);
        if (!sheet || !Object.keys(sheet.spellSlots || {}).length)
            return {};
        const target = resolveMutableCardTarget(sessionKey, userId);
        for (const rec of Object.values(target.spellSlots)) {
            if (rec && typeof rec === 'object' && Number(rec.max) > 0) {
                rec.cur = Number(rec.max);
            }
        }
        target.updatedAt = Date.now();
        save();
        return cloneSlots(target.spellSlots);
    }
    function clearSpellSlots(sessionKey, userId) {
        const sheet = getSheet(sessionKey, userId);
        if (!sheet)
            return;
        const target = resolveMutableCardTarget(sessionKey, userId);
        target.spellSlots = {};
        target.updatedAt = Date.now();
        save();
    }
    function deleteAttr(sessionKey, userId, attrRaw) {
        const attr = normalizeAttrName(attrRaw);
        if (!attr)
            return false;
        const uid = String(userId || '').trim();
        const bound = resolveBoundPcRecord(sessionKey, uid);
        if (bound) {
            if (!bound.card.attrs || !Object.prototype.hasOwnProperty.call(bound.card.attrs, attr))
                return false;
            delete bound.card.attrs[attr];
            bound.card.updatedAt = Date.now();
            save();
            return true;
        }
        const sk = sheetKey(sessionKey, uid);
        const cur = data.sheets[sk];
        if (!cur || !cur.attrs || !Object.prototype.hasOwnProperty.call(cur.attrs, attr)) {
            return false;
        }
        delete cur.attrs[attr];
        cur.updatedAt = Date.now();
        save();
        return true;
    }
    return { getSpellSlots, setSpellSlotLevel, restoreAllSpellSlots, clearSpellSlots, deleteAttr };
}
export function createAdjustment({ normalizeAttrName, rollDiceExpression }, { getSheet }, { setAttrs }, { deleteAttr }) {
    function adjustAttr(sessionKey, userId, attrRaw, deltaExpr, { name = '', bypassTempHp = false } = {}) {
        const attr = normalizeAttrName(attrRaw);
        if (!attr)
            throw new Error('属性名不能为空');
        const sheet = getSheet(sessionKey, userId);
        const curVal = Number(sheet?.attrs?.[attr] ?? 0);
        const curThp = Number(sheet?.attrs?.thp ?? 0);
        const rawStr = String(deltaExpr || '').trim();
        let delta = 0;
        let rollDetail = '';
        if (/^[+-]?\d+$/.test(rawStr)) {
            delta = Number(rawStr);
        }
        else {
            const rolled = rollDiceExpression(rawStr);
            delta = Number(rolled.total) || 0;
            rollDetail = rolled.results?.[0]?.detail || '';
        }
        if (attr === 'hp' && delta < 0 && !bypassTempHp && curThp > 0) {
            const loss = Math.abs(delta);
            const absorbed = Math.min(curThp, loss);
            const remLoss = loss - absorbed;
            const nextThp = curThp - absorbed;
            const nextHp = Math.max(0, curVal - remLoss);
            setAttrs(sessionKey, userId, { hp: nextHp }, { name });
            if (nextThp > 0)
                setAttrs(sessionKey, userId, { thp: nextThp }, { name });
            else
                deleteAttr(sessionKey, userId, 'thp');
            return {
                attr,
                before: curVal,
                delta,
                after: nextHp,
                absorbed,
                thpBefore: curThp,
                thpAfter: nextThp,
                rollDetail,
                sheet: getSheet(sessionKey, userId),
            };
        }
        let nextVal = Math.max(0, curVal + delta);
        if (attr === 'hp' && delta > 0 && sheet?.attrs?.maxhp !== undefined && Number(sheet.attrs.maxhp) > 0) {
            nextVal = Math.min(Number(sheet.attrs.maxhp), nextVal);
        }
        const updated = setAttrs(sessionKey, userId, { [attr]: nextVal }, { name });
        return { attr, before: curVal, delta, after: nextVal, absorbed: 0, rollDetail, sheet: updated };
    }
    return adjustAttr;
}
export function createDirectory({ sheetKey, data, save }, { cloneSlots }) {
    function deleteSheet(sessionKey, userId) {
        const uid = String(userId || '').trim();
        const sk = sheetKey(sessionKey, uid);
        let existed = Boolean(data.sheets[sk]);
        delete data.sheets[sk];
        if (data.pcBindings?.[sk]) {
            delete data.pcBindings[sk];
            existed = true;
        }
        if (existed)
            save();
        return existed;
    }
    function listSheets(sessionKey = '') {
        const targetSession = String(sessionKey || '').trim();
        const prefix = targetSession ? `${targetSession}::` : '';
        const outMap = new Map();
        for (const [sk, s] of Object.entries(data.sheets)) {
            if (prefix && !sk.startsWith(prefix))
                continue;
            outMap.set(sk, {
                ...s,
                attrs: { ...(s.attrs || {}) },
                macros: { ...(s.macros || {}) },
                buffs: { ...(s.buffs || {}) },
                spellSlots: cloneSlots(s.spellSlots),
            });
        }
        for (const [sk, cardName] of Object.entries(data.pcBindings || {})) {
            if (prefix && !sk.startsWith(prefix))
                continue;
            const sepIdx = sk.lastIndexOf('::');
            if (sepIdx <= 0)
                continue;
            const sess = sk.slice(0, sepIdx);
            const uid = sk.slice(sepIdx + 2);
            const card = data.pcCards?.[uid]?.[cardName];
            if (!card)
                continue;
            outMap.set(sk, {
                sessionKey: sess,
                userId: uid,
                name: card.name,
                customName: card.name,
                boundPcName: card.name,
                attrs: { ...(card.attrs || {}) },
                macros: { ...(card.macros || {}) },
                buffs: { ...(card.buffs || {}) },
                spellSlots: cloneSlots(card.spellSlots),
                updatedAt: card.updatedAt || 0,
            });
        }
        return [...outMap.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }
    return { deleteSheet, listSheets };
}
