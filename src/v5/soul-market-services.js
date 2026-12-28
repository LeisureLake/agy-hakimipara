import { readJsonSafeLocal, computeCardBodyHash } from './soul-market-policy.js';
import { parseRoleFrontmatter } from '../role-card.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
export { fallbackChannel };
export function createLocalRoles({ listRoles, readRoleContent }, receiptsFile, atomicWriteJson) {
    function loadReceipts() {
        const raw = readJsonSafeLocal(receiptsFile, {});
        return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    }
    function saveReceipts(map) {
        atomicWriteJson(receiptsFile, map);
    }
    function inspectLocalAdoptionState(cardId, remoteVersion = '') {
        const receipts = loadReceipts();
        const existingRoles = new Set(typeof listRoles === 'function' ? listRoles() : []);
        for (const [rName, rec] of Object.entries(receipts)) {
            if (!rec || rec.cardId !== cardId)
                continue;
            if (!existingRoles.has(rName))
                continue;
            let locallyModified = false;
            try {
                const raw = readRoleContent(rName);
                const parsed = parseRoleFrontmatter(raw);
                const curBodyHash = computeCardBodyHash(parsed.body);
                if (rec.bodySha256 && curBodyHash !== rec.bodySha256) {
                    locallyModified = true;
                }
            }
            catch (cause) {
                fallbackChannel.publish('soul-market:lookup:inspectLocalAdoptionState.readRoleContent', cause);
            }
            const hasUpdate = Boolean(remoteVersion && rec.version && remoteVersion !== rec.version);
            return {
                adopted: true,
                adoptedRoleName: rName,
                installedLang: rec.lang || '',
                installedVersion: rec.version || '',
                hasUpdate,
                locallyModified,
            };
        }
        return {
            adopted: false,
            adoptedRoleName: '',
            installedLang: '',
            installedVersion: '',
            hasUpdate: false,
            locallyModified: false,
        };
    }
    function suggestUniqueCopyName(baseName) {
        const existing = new Set(typeof listRoles === 'function' ? listRoles() : []);
        for (let i = 2; i <= 50; i += 1) {
            const candidate = `${baseName.slice(0, 34)}-${i}`;
            if (!existing.has(candidate))
                return candidate;
        }
        return `${baseName.slice(0, 30)}-${Date.now().toString(36).slice(-4)}`;
    }
    return { loadReceipts, saveReceipts, inspectLocalAdoptionState, suggestUniqueCopyName };
}
