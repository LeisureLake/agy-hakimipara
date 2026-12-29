import { PetHostBinding, HostClient, validateHostEndpoint } from './host-client.mjs';
// Keep the legacy symbol without consulting the daemon directory or process list.
export async function discoverFromHub(source, _pids, _transport) {
    if (typeof source !== 'function')
        return null;
    return validateHostEndpoint(await source());
}
export class LanguageServer extends PetHostBinding {
    constructor({ env = process.env, host, discoverFn, transport } = {}) {
        super(env, transport, host ?? (discoverFn ? new HostClient(discoverFn, transport) : undefined));
    }
}
