import { maxOfflineBundleBytes, validateRole } from './migration-files.js';
export const MIGRATION_BUNDLE_FORMAT = 'agy-hakimipara-migration-v1';
function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
// Decode only selected sections. No lock, snapshot or disk mutation until the plan is valid.
export function planImport(bundle, absDataDir, { applyConfig, applyRoles, applySlang }) {
    const names = new Set();
    let roleCount = 0;
    let hasSlang = false;
    if (!isPlainObject(bundle) || bundle.format !== MIGRATION_BUNDLE_FORMAT) {
        throw new Error('迁移包格式无效，仅支持 agy-hakimipara-migration-v1');
    }
    if (applyConfig && !isPlainObject(bundle.config)) {
        throw new Error('迁移包缺少有效的 config 对象');
    }
    const selected = {
        config: applyConfig ? bundle.config : undefined,
        roles: applyRoles ? bundle.roles : undefined,
        slang: applySlang ? bundle.slang : undefined,
    };
    if (Buffer.byteLength(JSON.stringify(selected)) > maxOfflineBundleBytes)
        throw Error('迁移内容超过 128 MiB');
    const pending = [];
    if (applyRoles && bundle.roles !== undefined) {
        if (!absDataDir || !isPlainObject(bundle.roles))
            throw Error('角色目录或角色数据无效');
        for (const [name, content] of Object.entries(bundle.roles)) {
            validateRole(name, content);
            const id = name.normalize('NFC').toLowerCase();
            if (names.has(id))
                throw Error('迁移文件重名：' + name);
            names.add(id);
            pending.push({ target: name, text: content });
            roleCount++;
        }
    }
    if (applySlang && bundle.slang !== undefined) {
        if (!absDataDir || (!Array.isArray(bundle.slang) && !isPlainObject(bundle.slang)))
            throw Error('黑话目录或黑话数据无效');
        pending.push({
            target: 'slang',
            text: JSON.stringify(bundle.slang, null, 2) + '\n',
        });
        hasSlang = true;
    }
    return { pending, roleCount, hasSlang, config: selected.config };
}
