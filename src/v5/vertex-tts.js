import { createHash, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { composeTtsSignal, raceWithAbortSignal } from './tts-runtime.js';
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
function wave(part) {
    const mime = String(part.mimeType || part.mime_type || '').toLowerCase();
    const pcm = Buffer.from(String(part.data || ''), 'base64');
    if (pcm.length < 256 || pcm.length > 16 * 1024 * 1024)
        throw new Error('Vertex AI 音频大小异常');
    const result = { buffer: pcm, ext: '.wav', mimeType: 'audio/wav' };
    if (pcm.toString('ascii', 0, 4) === 'RIFF' && pcm.toString('ascii', 8, 12) === 'WAVE')
        return result;
    const rate = Number(/rate=([0-9]+)/.exec(mime)?.[1] || 24000);
    if (!/^audio\/(l16|pcm|x-raw)(;|$)/.test(mime) || ![24000, 48000].includes(rate) || pcm.length % 2)
        throw new Error('Vertex AI 音频格式不支持');
    const wav = Buffer.alloc(44);
    wav.write('RIFF');
    wav.writeUInt32LE(36 + pcm.length, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24);
    wav.writeUInt32LE(rate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(pcm.length, 40);
    return { ...result, buffer: Buffer.concat([wav, pcm]) };
}
function vertexEndpoint(cfg, identity) {
    const location = cfg.geminiLocation || 'global';
    const model = cfg.geminiModel || 'gemini-3.8-flash-tts';
    if (!['global', 'us', 'eu'].includes(location) || !/^gemini-3\.8-flash(-lite)?-tts$/.test(model))
        throw new Error('Vertex AI 语音模型或区域不支持');
    const project = process.env.GOOGLE_CLOUD_PROJECT || identity.account.project_id;
    if (!project || !/^[a-z0-9-]{4,64}$/.test(project))
        throw new Error('Vertex AI 项目 ID 无效');
    const host = location === 'global' ? 'aiplatform.googleapis.com' : 'aiplatform.' + location + '.rep.googleapis.com';
    return 'https://' + host + '/v1/projects/' + project + '/locations/' + location +
        '/publishers/google/models/' + model + ':generateContent';
}
export async function vertexSpeech(text, cfg, transport, caller) {
    const signal = composeTtsSignal(caller, 45_000);
    const identity = await readAccount();
    const url = vertexEndpoint(cfg, identity);
    const body = JSON.stringify({ contents: [{ role: 'user', parts: [{ text }] }], generationConfig: {
            responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice: cfg.geminiVoice || 'Kore' } },
        } });
    for (let attempt = 0; attempt < 2; attempt++) {
        signal.throwIfAborted();
        const auth = await authorize(transport, identity, signal);
        signal.throwIfAborted();
        const response = await transport(url, { method: 'POST', redirect: 'error', signal, body,
            headers: { Authorization: 'Bearer ' + auth.value, 'Content-Type': 'application/json' } })
            .catch(() => { signal.throwIfAborted(); throw new Error('Vertex AI 语音网络错误'); });
        if (!response.ok) {
            await response.body?.cancel();
            if (response.status !== 401)
                throw new Error('Vertex AI 语音合成失败 HTTP ' + response.status);
            const cache = sessions.get(transport);
            if (cache?.token === auth)
                delete cache.token;
            continue;
        }
        const json = await response.json().catch(() => { throw new Error('Vertex AI 语音响应异常'); });
        const parts = json.candidates?.[0]?.content?.parts || [];
        const audio = parts.map(p => p.inlineData || p.inline_data).find(p => p?.data);
        if (!audio)
            throw new Error('Vertex AI 未返回语音');
        return wave(audio);
    }
    throw new Error('Vertex AI 授权已失效');
}
