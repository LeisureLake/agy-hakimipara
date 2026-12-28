import { normalizeAttrName, cleanCardName, openStorage } from '../v5/trpg-store-and-sheets-services.js';
export { normalizeAttrName, cleanCardName, parseStAssignments, } from '../v5/trpg-store-and-sheets-services.js';
import { createTrpgDeckManager } from '../trpg-deck.js';
import { createTrpgLogManager } from '../trpg-log.js';
import { createTrpgHelpDocManager } from '../trpg-helpdoc.js';
import { createTabletopGameManager } from '../tabletop-games.js';
import { createRecords, createSheetEditor, createResources, createAdjustment, createDirectory, } from '../v5/trpg-sheet-records.js';
import { createPcCards, createImporter } from '../v5/trpg-pc-cards.js';
import { createTeams, createRoomSettings } from '../v5/trpg-sessions.js';
export function extractQqGroupIdFromSessionKey(sessionKey = '') {
    const m = /^(?:qq:)?group:(\d{4,20})$/i.exec(String(sessionKey || '').trim());
    return m ? m[1] : '';
}
function createDisplayNames({ data, save, sheetKey }, getSheet) {
    function setSnMode(sessionKey, userId, modeInput = 'coc') {
        const sk = sheetKey(sessionKey, userId);
        const raw = String(modeInput || '').trim();
        const low = raw.toLowerCase();
        if (!raw || low === 'none' || low === 'off' || low === 'clr' || low === 'clear') {
            const had = Boolean(data.snModes?.[sk]);
            if (had) {
                delete data.snModes[sk];
                save();
            }
            return { mode: 'none', template: '', cleared: had };
        }
        let rec;
        if (low === 'coc' || low === 'coc7' || low === 'cocl') {
            rec = { mode: 'coc', lower: low === 'cocl', template: '' };
        }
        else if (low === 'dnd' || low === 'dnd5e') {
            rec = { mode: 'dnd', lower: false, template: '' };
        }
        else {
            rec = { mode: 'custom', lower: false, template: raw.slice(0, 60) };
        }
        data.snModes[sk] = rec;
        save();
        return { ...rec };
    }
    function getSnMode(sessionKey, userId) {
        const sk = sheetKey(sessionKey, userId);
        return data.snModes?.[sk] ? { ...data.snModes[sk] } : null;
    }
    const { formatSnCard, buildGroupCardUpdate } = createGroupCardFormatter({ getSheet, getSnMode });
    return { setSnMode, getSnMode, formatSnCard, buildGroupCardUpdate };
}
function createGroupCardFormatter({ getSheet, getSnMode, }) {
    function formatSnCard(sessionKey, userId, fallbackName = '') {
        const sn = getSnMode(sessionKey, userId);
        if (!sn || sn.mode === 'none')
            return '';
        const sheet = getSheet(sessionKey, userId);
        const attrs = sheet?.attrs || {};
        const charName = cleanCardName(sheet?.customName || sheet?.name || fallbackName || userId || '调查员');
        if (sn.mode === 'coc') {
            const parts = [charName];
            if (attrs.hp !== undefined) {
                const hpTag = sn.lower ? 'hp' : 'HP';
                parts.push(attrs.maxhp !== undefined ? `${hpTag}${attrs.hp}/${attrs.maxhp}` : `${hpTag}${attrs.hp}`);
            }
            if (attrs.san !== undefined) {
                parts.push(`${sn.lower ? 'san' : 'SAN'}${attrs.san}`);
            }
            if (attrs.dex !== undefined) {
                parts.push(`${sn.lower ? 'dex' : 'DEX'}${attrs.dex}`);
            }
            return parts.join(' ').slice(0, 60);
        }
        if (sn.mode === 'dnd') {
            const parts = [charName];
            if (attrs.hp !== undefined) {
                const thpTag = Number(attrs.thp) > 0 ? `+${attrs.thp}` : '';
                parts.push(attrs.maxhp !== undefined ? `HP${attrs.hp}${thpTag}/${attrs.maxhp}` : `HP${attrs.hp}${thpTag}`);
            }
            if (attrs.ac !== undefined)
                parts.push(`AC${attrs.ac}`);
            if (attrs.dc !== undefined)
                parts.push(`DC${attrs.dc}`);
            if (attrs.pp !== undefined)
                parts.push(`PP${attrs.pp}`);
            return parts.join(' ').slice(0, 60);
        }
        const tpl = String(sn.template || '{name} HP{hp} SAN{san}');
        const rendered = tpl
            .replace(/\{([^{}\r\n]{1,32})\}/g, (_m, tokenRaw) => {
            const tok = String(tokenRaw || '').trim();
            if (/^(?:name|nick|\$t角色名|\$t玩家)$/i.test(tok))
                return charName;
            const norm = normalizeAttrName(tok);
            if (attrs[norm] !== undefined)
                return String(attrs[norm]);
            if (attrs[tok] !== undefined)
                return String(attrs[tok]);
            return '';
        })
            .replace(/\s{2,}/g, ' ')
            .trim();
        return (rendered || charName).slice(0, 60);
    }
    function buildGroupCardUpdate(sessionKey, userId, fallbackName = '') {
        const groupId = extractQqGroupIdFromSessionKey(sessionKey);
        if (!groupId || !/^\d{4,20}$/.test(String(userId || '').trim()))
            return null;
        const card = formatSnCard(sessionKey, userId, fallbackName);
        if (!card)
            return null;
        return { groupId, userId: String(userId).trim(), card };
    }
    return { formatSnCard, buildGroupCardUpdate };
}
/**
 * 持久化 TRPG 人物卡、武器宏、法术位、BUFF、小队、多骰避让、跨群 .pc 卡、.sn 名片、先攻表、房规、词典、牌堆与日志。
 */
export function createTrpgStoreWithDeps(stateDir, { rollDiceExpression }) {
    const storage = openStorage(stateDir, rollDiceExpression);
    const records = createRecords(storage);
    const { getSheet, getBoundPcName } = records;
    const editor = createSheetEditor(storage, records);
    const resources = createResources(storage, records);
    const adjustAttr = createAdjustment(storage, records, editor, resources);
    const cards = createPcCards(storage, records);
    const importSheetText = createImporter(storage, records, editor, cards);
    const directory = createDirectory(storage, records);
    const names = createDisplayNames(storage, getSheet);
    const teams = createTeams(storage);
    const settings = createRoomSettings(storage);
    const decks = createTrpgDeckManager(stateDir, { rollDiceExpression });
    const logs = createTrpgLogManager(stateDir);
    const docs = createTrpgHelpDocManager(stateDir);
    const tabletop = createTabletopGameManager(stateDir);
    return {
        decks,
        logs,
        docs,
        tabletop,
        getSheet,
        ...editor,
        ...resources,
        adjustAttr,
        importSheetText,
        ...directory,
        getBoundPcName,
        ...cards,
        ...names,
        ...teams,
        ...settings,
    };
}
