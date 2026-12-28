import { debuglog } from 'node:util';
const traceFallback = debuglog('hakimi');
import { request } from 'node:http';
export class PetRpcError extends Error {
    status;
    code;
    detail;
    constructor(method, status, text) {
        super(method + ' returned ' + status);
        this.status = status;
        try {
            const body = JSON.parse(text);
            if (body && typeof body === 'object') {
                if ('code' in body && typeof body.code === 'string')
                    this.code = body.code;
                if ('message' in body && typeof body.message === 'string')
                    this.detail = body.message;
            }
        }
        catch {
            /* Status alone is usable for non-JSON errors. */
            traceFallback('sidecars.pet.lib.host-client:lookup:PetRpcError.parse');
        }
    }
}
export function validateHostEndpoint(endpoint) {
    if (!['127.0.0.1', 'localhost', '::1'].includes(endpoint.hostname.toLowerCase()) ||
        !Number.isInteger(endpoint.port) ||
        endpoint.port < 1 ||
        endpoint.port > 65535 ||
        !endpoint.csrf ||
        /[\r\n]/.test(endpoint.csrf)) {
        throw new Error('Invalid local language server configuration');
    }
    return endpoint;
}
/** Only the endpoint explicitly supplied by the desktop host is used here. */
export function fromHost(env, transport) {
    const address = env.ANTIGRAVITY_LS_ADDRESS;
    const csrf = env.ANTIGRAVITY_CSRF_TOKEN;
    if (!address || !csrf)
        return null;
    const parts = /^(\[::1\]|localhost|127\.0\.0\.1|):(\d+)$/i.exec(address.trim());
    if (!parts)
        throw new Error('Invalid local language server address');
    const hostname = parts[1] === '[::1]' ? '::1' : parts[1] || '127.0.0.1';
    return new HostClient(validateHostEndpoint({ hostname, port: Number(parts[2]), csrf }), transport);
}
export const requestLocal = (endpoint, method, body, timeoutMs) => new Promise((resolve, reject) => {
    const { hostname, port, csrf } = validateHostEndpoint(endpoint);
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(method))
        throw new Error('Invalid RPC method');
    const payload = Buffer.from(JSON.stringify(body));
    const req = request({
        hostname,
        port,
        method: 'POST',
        path: '/exa.language_server_pb.LanguageServerService/' + method,
        headers: {
            'Content-Type': 'application/json',
            'Content-Length': payload.length,
            'Connect-Protocol-Version': '1',
            'x-codeium-csrf-token': csrf,
        },
    }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (part) => {
            text += part;
        });
        res.once('error', reject);
        res.once('aborted', () => reject(Object.assign(new Error(method + ' connection closed'), { code: 'ECONNRESET' })));
        res.once('end', () => {
            if (res.statusCode !== 200) {
                reject(new PetRpcError(method, res.statusCode ?? 0, text));
                return;
            }
            try {
                resolve(text ? JSON.parse(text) : {});
            }
            catch {
                reject(new Error(method + ' returned malformed JSON'));
            }
        });
    });
    req.once('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error(method + ' timed out')));
    req.end(payload);
});
export class HostClient {
    #resolve;
    #transport;
    #current;
    constructor(source, transport = requestLocal) {
        this.#transport = transport;
        if (typeof source === 'function')
            this.#resolve = source;
        else
            this.#current = Promise.resolve(validateHostEndpoint({ ...source }));
    }
    async call(method, body = {}, timeoutMs = 12000) {
        // Share a host-provided refresh across simultaneous quota, chat and monitoring requests.
        const pending = (this.#current ??= this.#resolve().then(validateHostEndpoint));
        let connected = false;
        try {
            const endpoint = await pending;
            connected = true;
            return await this.#transport(endpoint, method, body, timeoutMs);
        }
        catch (error) {
            const failure = error;
            if (this.#resolve &&
                this.#current === pending &&
                (!connected ||
                    failure?.status === 401 ||
                    failure?.code === 'ECONNREFUSED' ||
                    failure?.code === 'ECONNRESET')) {
                this.#current = undefined;
            }
            throw error;
        }
    }
}
