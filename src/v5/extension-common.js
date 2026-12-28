import { fallbackChannel } from '../runtime-error-telemetry.js';
import { isPlainObject } from '../extensions/loader-helpers.js';
export { fallbackChannel };
export const noSource = { receivedAt: NaN, messageId: '', current: () => false };
export function reason(err) {
    return err instanceof Error ? err.message : String(err);
}
export function codeOf(err) {
    return isPlainObject(err) ? err.code : undefined;
}
export const HOOK_TIMEOUT_MS = 3000;
export const ACTION_TIMEOUT_MS = 10_000;
