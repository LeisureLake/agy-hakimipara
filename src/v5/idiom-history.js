import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
function atomicWriteJsonFile(filePath, data) {
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, filePath);
}
export function createIdiomHistoryStore(filePath, { maxRecords = 50 } = {}) {
    const load = () => {
        try {
            if (!fs.existsSync(filePath))
                return [];
            const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            return Array.isArray(parsed?.items) ? parsed.items : [];
        }
        catch {
            return [];
        }
    };
    let items = load();
    const persist = () => {
        try {
            atomicWriteJsonFile(filePath, { updatedAt: Date.now(), items });
        }
        catch (cause) {
            fallbackChannel.publish('v5.idiom-history:write:persist.atomicWriteJsonFile', cause);
        }
    };
    return {
        listRecords(limit = 30) {
            const n = Math.max(1, Math.min(maxRecords, Number(limit) || 30));
            return items.slice(0, n);
        },
        addRecord(entry = {}) {
            const rec = {
                ts: Date.now(),
                word: String(entry.word || '').slice(0, 40),
                sessionKey: String(entry.sessionKey || '').slice(0, 80),
                userId: String(entry.userId || '').slice(0, 32),
                sender: String(entry.sender || '').slice(0, 40),
                mode: String(entry.mode || 'local'),
                triggerMode: String(entry.triggerMode || ''),
                source: String(entry.source || ''),
                preview: String(entry.preview || '').slice(0, 320),
            };
            items = [rec, ...items].slice(0, maxRecords);
            persist();
            return rec;
        },
        clearRecords() {
            items = [];
            persist();
        },
    };
}
