import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { settings } from './chat-bots.js';
const require = createRequire(import.meta.url);
function systemEntry(file) {
    // Load the native module only for installations that use a Bot Token.
    const { Entry } = require('@napi-rs/keyring');
    const id = createHash('sha256').update(path.resolve(file)).digest('hex');
    return new Entry('AGY-Hakimi-Bots', id, { linux: { store: 'secret-service' } });
}
export function botConfigStore({ readConfigObject, atomicWriteJson, botEntry = systemEntry }) {
    function save(file, config) {
        const { token, ...rest } = config;
        const previous = fs.existsSync(file) ? readConfigObject(file) : {};
        const disk = { ...rest, tokenStored: Boolean(token) };
        if (!token && !previous.tokenStored && !previous.token)
            return atomicWriteJson(file, disk);
        try {
            const entry = botEntry(file);
            const old = entry.getPassword();
            const changed = (old || '') !== token;
            try {
                if (changed) {
                    if (token)
                        entry.setPassword(token);
                    else
                        entry.deleteCredential();
                    if ((entry.getPassword() || '') !== token)
                        throw Error();
                }
                atomicWriteJson(file, disk);
            }
            catch {
                if (changed) {
                    if (old)
                        entry.setPassword(old);
                    else
                        entry.deleteCredential();
                }
                throw Error();
            }
        }
        catch {
            throw Error('Bot 凭据保存失败，请检查系统凭据库和配置目录权限');
        }
    }
    function load(file, platform, { replaceToken = false } = {}) {
        const raw = fs.existsSync(file) ? readConfigObject(file) : {};
        if (replaceToken)
            return settings(platform, { ...raw, enabled: false, token: '' });
        if (raw.tokenStored) {
            try {
                raw.token = botEntry(file).getPassword();
                if (!raw.token)
                    throw Error();
            }
            catch {
                throw Error('无法读取 Bot 凭据，请解锁系统凭据库或重新填写 Token');
            }
        }
        const config = settings(platform, raw);
        if (raw.token && !raw.tokenStored)
            save(file, config);
        return config;
    }
    return { load, save };
}
