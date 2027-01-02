import { openPolicy } from './plugin-services.js';
import { withTimeout } from './extension-definition.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';

const HOST_STYLES = new Set(['default', 'concise', 'suspense']);

export function applyTabletopHostStyle(directive, hostStyle = 'default') {
    const base = String(directive || '').trim();
    if (!base || !HOST_STYLES.has(hostStyle) || hostStyle === 'default')
        return base;
    if (hostStyle === 'concise') {
        return `${base}（主持风格偏好：判题尽量短促干脆，优先给出「是 / 不是 / 无关」结论与不超过一句话的必要提示，减少铺陈。）`;
    }
    if (hostStyle === 'suspense') {
        return `${base}（主持风格偏好：在不剧透汤底关键真相的前提下，可适度营造悬疑推理氛围感。）`;
    }
    return base;
}

export async function resolveTabletopPolicy(manager, flags = {}) {
    const base = {
        adopted: false,
        revoked: false,
        blockEntry: false,
        hostStyle: 'default',
    };
    if (!manager)
        return base;
    try {
        const policy = await openPolicy(manager, 'tabletop-policy');
        if (policy === undefined)
            return base;
        if (policy === null || !policy.current()) {
            return { ...base, adopted: true, revoked: true };
        }
        const payload = {
            isGroup: flags.isGroup === true,
            explicitPrefix: flags.explicitPrefix === true,
            isLookupCard: flags.isLookupCard === true,
        };
        const res = await withTimeout(policy.call('decide', payload), 600, 'tabletop-policy');
        if (!policy.current() || !res || typeof res !== 'object') {
            return { ...base, adopted: true };
        }
        const hostStyle = HOST_STYLES.has(res.hostStyle) ? res.hostStyle : 'default';
        const blockByScope = res.blockEntry === true && !payload.isLookupCard;
        return {
            adopted: true,
            revoked: false,
            blockEntry: blockByScope,
            hostStyle,
        };
    }
    catch (cause) {
        fallbackChannel.publish('v5.tabletop-plugin:resolveTabletopPolicy', cause);
        return base;
    }
}
