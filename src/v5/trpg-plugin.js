import { openPolicy } from './plugin-services.js';
import { withTimeout } from './extension-definition.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';

const CRIT_SCOPES = new Set(['all', 'fumble_only', 'off']);

export function evaluateLocalTrpgCritRoast(critKind, scope = 'all') {
    if (scope === 'off')
        return false;
    if (scope === 'fumble_only')
        return String(critKind || '').includes('fumble');
    return true;
}

export async function resolveTrpgPolicy(manager, flags = {}) {
    const base = {
        adopted: false,
        revoked: false,
        allowCritRoast: true,
        suppressPublicOnHidden: false,
        skipLogOnHidden: false,
    };
    if (!manager)
        return base;
    try {
        const policy = await openPolicy(manager, 'trpg-dice-policy');
        if (policy === undefined)
            return base;
        if (policy === null || !policy.current()) {
            return { ...base, adopted: true, revoked: true, allowCritRoast: false };
        }
        const payload = {
            isGroup: flags.isGroup === true,
            hasCrit: flags.hasCrit === true,
            critKind: typeof flags.critKind === 'string' ? flags.critKind.slice(0, 32) : '',
            hasPrivateReply: flags.hasPrivateReply === true,
            isRecordingLog: flags.isRecordingLog === true,
        };
        const res = await withTimeout(policy.call('decide', payload), 600, 'trpg-dice-policy');
        if (!policy.current() || !res || typeof res !== 'object') {
            return { ...base, adopted: true };
        }
        const scope = CRIT_SCOPES.has(res.critRoastScope) ? res.critRoastScope : 'all';
        const allowCritRoast = typeof res.allowCritRoast === 'boolean'
            ? res.allowCritRoast
            : evaluateLocalTrpgCritRoast(payload.critKind, scope);
        return {
            adopted: true,
            revoked: false,
            allowCritRoast,
            suppressPublicOnHidden: res.suppressPublicOnHidden === true,
            skipLogOnHidden: res.skipLogOnHidden === true,
        };
    }
    catch (cause) {
        fallbackChannel.publish('v5.trpg-plugin:resolveTrpgPolicy', cause);
        return base;
    }
}
