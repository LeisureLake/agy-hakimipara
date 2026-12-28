import { fromHost, HostClient, validateHostEndpoint } from './host-client.mjs';
// Keep the legacy symbol without consulting the daemon directory or process list.
export async function discoverFromHub(source, _pids, _transport) {
    if (typeof source !== 'function')
        return null;
    return validateHostEndpoint(await source());
}
export class LanguageServer {
    #client;
    constructor({ env = process.env, host, discoverFn, transport } = {}) {
        this.#client =
            host ?? (discoverFn ? new HostClient(discoverFn, transport) : fromHost(env, transport));
    }
    async call(...args) {
        if (!this.#client)
            throw Object.assign(new Error('桌宠离线，请由已连接的宿主启动。'), {
                code: 'client_ls_host_unavailable',
            });
        return this.#client.call(...args);
    }
}
