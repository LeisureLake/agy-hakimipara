import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { getBeijingDateKey } from './imagegen-policy.js';
import { writeSync } from './atomic-json-writer.js';

export const novelDefaults = Object.freeze({
    enabled: false, model: 'nai-diffusion-4-5-curated', shape: 'portrait',
    sampler: 'k_euler_ancestral', steps: 23, scale: 5, rescale: 0, seed: null,
    schedule: 'karras', prefix: '', suffix: '', negative: '', dailyLimit: 10, cooldown: 15,
});

export const shapes = Object.freeze({ portrait: [832, 1216], square: [1024, 1024], landscape: [1216, 832] });
const choices = {
    model: ['nai-diffusion-4-5-curated', 'nai-diffusion-4-5-full', 'nai-diffusion-5-curated', 'nai-diffusion-5-full'],
    sampler: ['k_euler_ancestral', 'k_euler', 'k_dpmpp_2m'],
    schedule: ['karras', 'exponential'],
    shape: Object.keys(shapes),
};

// Only errors constructed here or by the renderer are safe to display.
export class NovelError extends Error {}

function validate(settings) {
    const range = (n, min, max, factor = 1) =>
        typeof n === 'number' && n >= min && n <= max && Math.round(n * factor) / factor === n;
    if (!settings || Object.keys(settings).some(k => !Object.hasOwn(novelDefaults, k)) ||
        typeof settings.enabled !== 'boolean' ||
        Object.entries(choices).some(([key, list]) => !list.includes(settings[key])) ||
        !range(settings.steps, 1, 50) || !range(settings.scale, 1, 10, 10) || !range(settings.rescale, 0, 1, 100) ||
        !range(settings.dailyLimit, 1, 100) || !range(settings.cooldown, 5, 600) ||
        (settings.seed !== null && !range(settings.seed, 0, 0xffffffff)) ||
        ['prefix', 'suffix', 'negative'].some(k => typeof settings[k] !== 'string' ||
            settings[k].length > (k === 'negative' ? 3000 : 1000) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(settings[k])))
        throw new NovelError('请检查 NovelAI 参数范围。');
    return { ...settings, prefix: settings.prefix.trim(), suffix: settings.suffix.trim(), negative: settings.negative.trim() };
}

function systemVault(file) {
    const { Entry } = createRequire(import.meta.url)('@napi-rs/keyring');
    const id = createHash('sha256').update(path.resolve(file)).digest('hex');
    return new Entry('AGY-Hakimi-NovelAI', id, { linux: { store: 'secret-service' } });
}

const vaultError = () => new NovelError('请检查系统凭据库是否已解锁，必要时重新保存 NovelAI 令牌。');
const validToken = token => typeof token === 'string' && /^[\x21-\x7e]{12,2048}$/.test(token);

// Keep the key out of JSON, backup snapshots, API responses and chat. Lazy-load
// the OS vault only for explicit changes or an admitted generation.
export function createNovelStore(stateDir, vault = systemVault, write = writeSync) {
    const file = path.join(stateDir, 'novelai.json');
    function read() {
        try {
            const data = JSON.parse(readFileSync(file, 'utf8'));
            if (typeof data.revision !== 'string' || !data.revision || typeof data.hasToken !== 'boolean')
                throw new Error();
            return { revision: data.revision, hasToken: data.hasToken, settings: validate(data.settings) };
        } catch (err) {
            if (err?.code === 'ENOENT')
                return { revision: '', hasToken: false, settings: { ...novelDefaults } };
            throw new NovelError('无法读取 NovelAI 设置，请检查本机配置文件。');
        }
    }
    function token() {
        try {
            const value = vault(file).getPassword();
            if (validToken(value)) return value;
        } catch { /* Do not expose a native keychain exception. */ }
        throw vaultError();
    }
    function save({ revision, settings, token: replacement = '', forget = false }) {
        const prior = read();
        if (prior.revision !== revision)
            throw new NovelError('设置已在别处更改，请重新载入。');
        const clean = validate(settings);
        if (typeof forget !== 'boolean' || (replacement !== '' && !validToken(replacement)) ||
            (forget && (replacement || clean.enabled)))
            throw new NovelError('请检查令牌，清除前请关闭点单。');
        const hasToken = !forget && (!!replacement || prior.hasToken);
        if (clean.enabled && !hasToken) throw new NovelError('请先填入 NovelAI 持久令牌。');
        const next = { revision: randomUUID(), settings: clean, hasToken };
        if (!replacement && !forget) {
            if (clean.enabled) token();
            write(file, next);
            return next;
        }
        let entry, old, changed = false;
        try {
            entry = vault(file);
            old = entry.getPassword() || '';
            changed = old !== replacement;
            if (changed) {
                if (forget) entry.deleteCredential();
                else entry.setPassword(replacement);
            }
            if ((entry.getPassword() || '') !== replacement) throw vaultError();
            write(file, next);
            return next;
        } catch {
            if (changed) {
                try {
                    if (old) entry.setPassword(old);
                    else entry.deleteCredential();
                } catch {
                    throw new NovelError('凭据回退失败，请检查系统凭据库并重新设置令牌。');
                }
            }
            throw vaultError();
        }
    }
    return { read, save, token };
}

// Count dispatched requests, not successful QQ deliveries. A lost response may
// already have been billed. No user IDs, prompts, message IDs or seeds on disk.
export function novelUsage(dir, now) {
    const file = path.join(dir, 'novelai-usage.json');
    let state = { lastAt: 0, lastEvent: 0, used: 0 };
    try {
        state = JSON.parse(readFileSync(file, 'utf8'));
        if (![state.lastAt, state.lastEvent, state.used].every(n => Number.isSafeInteger(n) && n >= 0))
            throw new Error();
    } catch (err) {
        if (err?.code !== 'ENOENT') throw new NovelError('无法核对今日点单次数，已暂停 NovelAI。');
    }
    const used = getBeijingDateKey(now) === getBeijingDateKey(state.lastAt) ? state.used : 0;
    return {
        used, lastEvent: state.lastEvent, lastAt: state.lastAt,
        charge(eventTime) {
            writeSync(file, { lastAt: now, lastEvent: eventTime, used: used + 1 });
        },
    };
}
