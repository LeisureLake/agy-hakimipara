import { openPolicy } from './plugin-services.js';
import { withTimeout } from './extension-definition.js';
import { specialistAllowed } from '../reverse-image-routing.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';

const VALID_HINTS = new Set(['', '动漫', '插画', '通用']);

export async function resolveImageSearchPolicy(manager, settings, flags = {}) {
    const rawHint = VALID_HINTS.has(flags.hint) ? flags.hint : '';
    const base = {
        adopted: false,
        revoked: false,
        allow: true,
        hint: rawHint,
    };
    if (!manager)
        return base;
    try {
        const policy = await openPolicy(manager, 'image-search-policy');
        if (policy === undefined)
            return base;
        if (policy === null || !policy.current()) {
            return { ...base, adopted: true, revoked: true };
        }
        const payload = {
            isGroup: flags.isGroup === true,
            natural: flags.natural === true,
            hint: rawHint,
        };
        const res = await withTimeout(policy.call('plan', payload), 600, 'image-search-policy');
        if (!policy.current() || !res || typeof res !== 'object') {
            return { ...base, adopted: true };
        }
        if (res.allow === false) {
            return { adopted: true, revoked: false, allow: false, hint: rawHint };
        }
        let nextHint = rawHint;
        const candidate = typeof res.hint === 'string' ? res.hint.trim() : '';
        if (!rawHint && candidate && VALID_HINTS.has(candidate)) {
            if (candidate === '通用' || specialistAllowed(settings, candidate)) {
                nextHint = candidate;
            }
        }
        return {
            adopted: true,
            revoked: false,
            allow: true,
            hint: nextHint,
        };
    }
    catch (cause) {
        fallbackChannel.publish('v5.image-search-plugin:resolveImageSearchPolicy', cause);
        return base;
    }
}
