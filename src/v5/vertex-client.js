import { createHash, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { raceWithAbortSignal } from './tts-runtime.js';
const tokenUrl = 'https://oauth2.googleapis.com/token';
// Keep only the most recently selected account per transport. No credential path is accepted over HTTP.
const sessions = new WeakMap();
async function readAccount() {
    try {
        const file = process.env.GOOGLE_APPLICATION_CREDENTIALS;
        if (!file || !isAbsolute(file))
            throw Error();
        const raw = await readFile(file, 'utf8');
        const account = JSON.parse(raw);
        if (account.type !== 'service_account' || !account.client_email || !account.private_key)
            throw Error();
        return { account, id: createHash('sha256').update(raw).digest('hex') };
    }
    catch {
        throw new Error('请在桥接进程的 GOOGLE_APPLICATION_CREDENTIALS 设置服务账号 JSON 的绝对路径');
    }
}
function encode(value) {
    return Buffer.from(JSON.stringify(value)).toString('base64url');
}
async function exchange(account, transport) {
    const issued = Math.floor(Date.now() / 1000);
    const claims = encode({ iss: account.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform',
        aud: tokenUrl, iat: issued, exp: issued + 3600 });
    const body = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + claims;
    try {
        const assertion = body + '.' + sign('RSA-SHA256', Buffer.from(body), account.private_key).toString('base64url');
        const response = await transport(tokenUrl, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12_000),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
        });
        if (!response.ok) {
            await response.body?.cancel();
            throw Error();
        }
        const data = await response.json();
        if (typeof data.access_token !== 'string' || !data.access_token || !Number.isFinite(data.expires_in))
            throw Error();
        const seconds = Math.min(Number(data.expires_in), 3600) - 120;
        return { value: data.access_token, validUntil: (issued + seconds) * 1000 };
    }
    catch {
        throw new Error('Vertex AI 服务账号授权失败，请检查密钥、系统时间和网络');
    }
}
async function authorize(transport, identity, signal) {
    let session = sessions.get(transport);
    if (session?.id !== identity.id) {
        session = { id: identity.id };
        sessions.set(transport, session);
    }
    if (!session.token || session.token.validUntil <= Date.now()) {
        const cache = session;
        cache.pending ??= exchange(identity.account, transport)
            .then(auth => cache.token = auth)
            .finally(() => { delete cache.pending; });
        return raceWithAbortSignal(cache.pending, signal);
    }
    return session.token;
}
export async function vertexContent(model, location, body, transport, signal, kind, active = () => true) {
    const check = () => {
        signal.throwIfAborted();
        if (!active())
            throw new DOMException('请求已取消', 'AbortError');
    };
    check();
    if (!/^[a-zA-Z0-9.-]+$/.test(model) || !['global', 'us', 'eu'].includes(location))
        throw Error('Vertex AI 模型或区域不支持');
    const identity = await readAccount();
    const project = process.env.GOOGLE_CLOUD_PROJECT || identity.account.project_id;
    if (!project || !/^[a-z0-9-]{4,64}$/.test(project))
        throw new Error('Vertex AI 项目 ID 无效');
    const host = location === 'global' ? 'aiplatform.googleapis.com' : 'aiplatform.' + location + '.rep.googleapis.com';
    const url = 'https://' + host + '/v1/projects/' + project + '/locations/' + location +
        '/publishers/google/models/' + model + ':generateContent';
    for (let attempt = 0; attempt < 2; attempt++) {
        check();
        const auth = await authorize(transport, identity, signal);
        check();
        const response = await transport(url, { method: 'POST', redirect: 'error', signal, body,
            headers: { Authorization: 'Bearer ' + auth.value, 'Content-Type': 'application/json' } })
            .catch(() => { check(); throw new Error('Vertex AI ' + kind + '网络错误'); });
        if (!response.ok) {
            await response.body?.cancel();
            if (response.status !== 401)
                throw new Error('Vertex AI ' + kind + '失败 HTTP ' + response.status);
            const cache = sessions.get(transport);
            if (cache?.token === auth)
                delete cache.token;
            continue;
        }
        return response;
    }
    throw new Error('Vertex AI 授权已失效');
}
