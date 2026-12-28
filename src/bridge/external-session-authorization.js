// External chat deliberately has no operator credential. These routes still
// apply their ordinary per-session, mode and tool checks after ingress.
const SOCIAL_SESSION_WRITES = new Set([
    '/api/socialV2/collect-sticker',
    '/api/socialV2/sticker-note',
    '/api/socialV2/send-sticker',
    '/api/socialV2/send-bili-digest-forward',
]);
const BILI_READS = new Set(['/api/bili/agent/video', '/api/bili/agent/search']);
export function classifyExternalSessionRequest(req, pathname, { isLoopback, isSidecarReq, lookupSocialSession, lookupBiliSession }) {
    const externalCall = isLoopback &&
        !isSidecarReq &&
        req.headers['x-agent-call'] === '1' &&
        req.headers['x-hakimi-external-turn'] === '1';
    const externalBiliDm = externalCall && req.method === 'POST' && pathname === '/api/bili/agent/send-dm';
    const token = req.headers['x-agent-token'];
    if (!externalCall || typeof token !== 'string' || !token)
        return { allowed: false, externalBiliDm };
    if (externalBiliDm) {
        return { allowed: /^bili-dm:\d{1,20}$/.test(lookupBiliSession(token)?.[0] ?? ''), externalBiliDm };
    }
    const socialRoute = (req.method === 'GET' && pathname === '/api/socialV2/sticker-list') ||
        (req.method === 'POST' && SOCIAL_SESSION_WRITES.has(pathname));
    if (socialRoute)
        return { allowed: Boolean(lookupSocialSession(token)), externalBiliDm };
    const biliRead = req.method === 'GET' && BILI_READS.has(pathname);
    return {
        allowed: Boolean(biliRead && (lookupSocialSession(token) || lookupBiliSession(token))),
        externalBiliDm,
    };
}
