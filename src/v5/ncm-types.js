import { spawn } from 'node:child_process';
export function isData(v) {
    return v !== null && typeof v === 'object';
}
export function message(err) {
    return err instanceof Error ? err.message : String(err);
}
