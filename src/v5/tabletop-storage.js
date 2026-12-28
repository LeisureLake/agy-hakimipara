import { fallbackChannel } from '../runtime-error-telemetry.js';
import { randomInt } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MAX_PACK_BYTES, SAFE_PACK_EXTS, parseTabletopPackDocument, sanitizePackFileName, } from './tabletop-packs.js';
import { BUILTIN_TURTLE_SOUPS, BUILTIN_UNDERCOVER_PAIRS } from '../tabletop-builtin-bank.js';
export function createTabletopPacks({ customPacks, packsDir, }) {
    function getAllSoups() {
        const custom = [...customPacks.values()].flatMap((p) => p.soups);
        return [...BUILTIN_TURTLE_SOUPS, ...custom];
    }
    function getAllPairs() {
        const custom = [...customPacks.values()].flatMap((p) => p.pairs);
        return [...BUILTIN_UNDERCOVER_PAIRS, ...custom];
    }
    function listPacks() {
        const builtin = {
            id: '__builtin__',
            fileName: 'builtin-starter-bank',
            title: '内置精选桌游大题库底座',
            builtin: true,
            soupCount: BUILTIN_TURTLE_SOUPS.length,
            pairCount: BUILTIN_UNDERCOVER_PAIRS.length,
            categories: [
                ...new Set([
                    ...BUILTIN_TURTLE_SOUPS.map((s) => s.category),
                    ...BUILTIN_UNDERCOVER_PAIRS.map((p) => p.category),
                ]),
            ],
        };
        const custom = [...customPacks.values()]
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
            .map((p) => ({
            id: p.id,
            fileName: p.fileName,
            title: p.title,
            builtin: false,
            soupCount: p.soups.length,
            pairCount: p.pairs.length,
            updatedAt: p.updatedAt,
        }));
        return [builtin, ...custom];
    }
    function savePackFile({ fileName, content }) {
        if (!packsDir)
            throw new Error('未配置桌游题包存储目录');
        const cleanName = sanitizePackFileName(fileName);
        const textContent = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
        const parsed = parseTabletopPackDocument(textContent, cleanName);
        fs.mkdirSync(packsDir, { recursive: true });
        const fullPath = path.join(packsDir, cleanName);
        const tmp = `${fullPath}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, textContent, 'utf8');
        fs.renameSync(tmp, fullPath);
        const rec = {
            id: cleanName,
            fileName: cleanName,
            title: parsed.title,
            soups: parsed.soups,
            pairs: parsed.pairs,
            updatedAt: Date.now(),
        };
        customPacks.set(cleanName, rec);
        return {
            id: rec.id,
            fileName: rec.fileName,
            title: rec.title,
            soupCount: rec.soups.length,
            pairCount: rec.pairs.length,
        };
    }
    function deletePackFile(id) {
        const cleanId = path.basename(String(id || '').trim());
        if (!cleanId || cleanId === '__builtin__') {
            throw new Error('内置题库底座不可删除');
        }
        const existed = customPacks.delete(cleanId);
        if (packsDir) {
            const fullPath = path.join(packsDir, cleanId);
            if (fs.existsSync(fullPath)) {
                try {
                    fs.unlinkSync(fullPath);
                }
                catch (cause) {
                    fallbackChannel.publish('tabletop-games:cleanup:deletePackFile.unlinkSync', cause);
                }
            }
        }
        return existed;
    }
    return { getAllSoups, getAllPairs, listPacks, savePackFile, deletePackFile };
}
export function createTabletopDraws({ getAllSoups, getAllPairs }, recentHistory) {
    function getSessionHistory(sessionKey) {
        let h = recentHistory.get(sessionKey);
        if (!h) {
            h = { soups: [], pairs: [] };
            recentHistory.set(sessionKey, h);
        }
        return h;
    }
    function pickSoup(sessionKey, filterKeyword = '') {
        const all = getAllSoups();
        const kw = String(filterKeyword || '')
            .trim()
            .toLowerCase();
        let pool = kw
            ? all.filter((s) => s.title.toLowerCase().includes(kw) ||
                s.category.toLowerCase().includes(kw) ||
                s.difficulty.toLowerCase().includes(kw) ||
                s.surface.toLowerCase().includes(kw))
            : all;
        if (!pool.length)
            pool = all;
        const hist = getSessionHistory(sessionKey);
        let fresh = pool.filter((s) => !hist.soups.includes(s.id));
        if (!fresh.length) {
            hist.soups = [];
            fresh = pool;
        }
        const picked = fresh[randomInt(0, fresh.length)];
        hist.soups.push(picked.id);
        if (hist.soups.length > 35)
            hist.soups.shift();
        return picked;
    }
    function pickUndercoverPair(sessionKey, filterCategory = '') {
        const all = getAllPairs();
        const kw = String(filterCategory || '')
            .trim()
            .toLowerCase();
        let pool = kw
            ? all.filter((p) => p.category.toLowerCase().includes(kw) ||
                p.civilian.toLowerCase().includes(kw) ||
                p.undercover.toLowerCase().includes(kw))
            : all;
        if (!pool.length)
            pool = all;
        const hist = getSessionHistory(sessionKey);
        let fresh = pool.filter((p) => !hist.pairs.includes(p.id));
        if (!fresh.length) {
            hist.pairs = [];
            fresh = pool;
        }
        const picked = fresh[randomInt(0, fresh.length)];
        hist.pairs.push(picked.id);
        if (hist.pairs.length > 60)
            hist.pairs.shift();
        const swap = randomInt(0, 2) === 1;
        return {
            id: picked.id,
            category: picked.category,
            civilianWord: swap ? picked.undercover : picked.civilian,
            undercoverWord: swap ? picked.civilian : picked.undercover,
        };
    }
    return { pickSoup, pickUndercoverPair };
}
export function createTabletopTimeout({ packsDir, customPacks, activeSnapshotFile, tables, }) {
    function loadCustomPacksFromDisk() {
        customPacks.clear();
        if (!packsDir || !fs.existsSync(packsDir))
            return;
        let names = [];
        try {
            names = fs.readdirSync(packsDir);
        }
        catch {
            return;
        }
        for (const name of names) {
            const ext = path.extname(name).toLowerCase();
            if (!SAFE_PACK_EXTS.has(ext))
                continue;
            const fullPath = path.join(packsDir, name);
            try {
                const st = fs.statSync(fullPath);
                if (!st.isFile() || st.size > MAX_PACK_BYTES)
                    continue;
                const raw = fs.readFileSync(fullPath, 'utf8');
                const parsed = parseTabletopPackDocument(raw, name);
                customPacks.set(name, {
                    id: name,
                    fileName: name,
                    title: parsed.title,
                    soups: parsed.soups,
                    pairs: parsed.pairs,
                    updatedAt: st.mtimeMs || Date.now(),
                });
            }
            catch (cause) {
                fallbackChannel.publish('tabletop-games:lookup:loadCustomPacksFromDisk.statSync', cause);
            }
        }
    }
    function persistActiveTables() {
        if (!activeSnapshotFile)
            return;
        try {
            if (tables.size === 0) {
                if (fs.existsSync(activeSnapshotFile)) {
                    try {
                        fs.unlinkSync(activeSnapshotFile);
                    }
                    catch (cause) {
                        fallbackChannel.publish('tabletop-games:cleanup:persistActiveTables.unlinkSync', cause);
                    }
                }
                return;
            }
            const serialized = [];
            for (const t of tables.values()) {
                const { idleTimer: _timer, seatedPlayers, votes, ...rest } = t;
                serialized.push({
                    ...rest,
                    seatedPlayers: [...(seatedPlayers?.values() || [])],
                    votes: votes instanceof Map ? [...votes.entries()] : [],
                });
            }
            fs.mkdirSync(path.dirname(activeSnapshotFile), { recursive: true });
            const tmp = `${activeSnapshotFile}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify({ version: 1, savedAt: Date.now(), tables: serialized }), 'utf8');
            fs.renameSync(tmp, activeSnapshotFile);
        }
        catch (cause) {
            fallbackChannel.publish('tabletop-games:write:persistActiveTables.mkdirSync', cause);
        }
    }
    function clearTableTimer(table) {
        if (table?.idleTimer) {
            clearTimeout(table.idleTimer);
            table.idleTimer = null;
        }
    }
    function formatTimeoutDisbandReply(table) {
        const mins = Math.max(1, Math.round((table.idleTimeoutMs || 900_000) / 60_000));
        const idleLabel = Number(table.idleTimeoutMs) < 60_000
            ? `${Math.max(1, Math.round(Number(table.idleTimeoutMs) / 1000))} 秒`
            : `${mins} 分钟`;
        if (table.gameType === 'turtle_soup' && table.soup) {
            return [
                `⏰【自动散桌】本桌海龟汤《${table.soup.title}》已连续 ${idleLabel} 无有效互动，牌桌自动解散（入座分流已解除，群聊恢复常态）。`,
                `📖 未完汤底揭晓：${table.soup.bottom}`,
            ].join('\n');
        }
        if (table.gameType === 'undercover') {
            const lines = [
                `⏰【自动散桌】本桌「谁是卧底」已连续 ${idleLabel} 无操作，牌桌自动解散（入座分流已解除）。`,
            ];
            if (table.phase !== 'lobby' && table.pair) {
                lines.push(`🔑 本局词底：平民词【${table.pair.civilianWord}】｜卧底词【${table.pair.undercoverWord}】`);
                const roleLines = [...table.seatedPlayers.values()]
                    .sort((a, b) => a.seatNo - b.seatNo)
                    .map((p) => `#${p.seatNo} ${p.name}：${p.role === 'undercover' ? '卧底' : p.role === 'blank' ? '白板' : '平民'}`);
                lines.push(`🎭 身份揭晓：${roleLines.join(' · ')}`);
            }
            return lines.join('\n');
        }
        if (table.gameType === 'number_bomb') {
            return `⏰【自动散桌】本桌「数字炸弹」已连续 ${idleLabel} 无操作自动解散（隐藏炸弹数字为：【${table.bombNumber}】，入座分流已解除）。`;
        }
        return '⏰【自动散桌】桌游牌桌已超时自动解散。';
    }
    return { loadCustomPacksFromDisk, persistActiveTables, clearTableTimer, formatTimeoutDisbandReply };
}
