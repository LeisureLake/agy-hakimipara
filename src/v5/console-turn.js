import { AsyncLocalStorage } from 'node:async_hooks';
import { parseV2FastEnvelope } from './fast-envelope.js';
const jobs = new AsyncLocalStorage();
const events = new WeakMap();
const running = new WeakMap();
export function runControl(sessionId, job, run) {
    const control = job.consoleControl?.();
    if (!control)
        return jobs.run(undefined, run);
    const scope = { sessionId, control, signal: job.recallSignal, consumed: false };
    const table = controlTable(control);
    if (!control.current() || scope.signal?.aborted)
        return Promise.resolve();
    table?.set(control.key, scope);
    return jobs.run(scope, async () => run()).finally(() => {
        if (table?.get(control.key) === scope)
            table.delete(control.key);
    });
}
const owners = new WeakMap();
function controlTable(control) {
    const owner = owners.get(control);
    if (!owner)
        return;
    let table = running.get(owner);
    if (!table)
        running.set(owner, table = new Map());
    return table;
}
export function bindControl(owner, control) {
    owners.set(control, owner);
    return () => control;
}
export function consolePolicy(owner, key, lease) {
    const scope = running.get(owner)?.get(key);
    if (!scope)
        return lease;
    const { control } = scope;
    const live = !scope.signal?.aborted && !scope.consumed && control.current();
    if (live && control.mode === 'tools')
        return lease;
    return { enforceTextReadOnly: true, enforceActionGate: true, allowedCategories: live && control.mode === 'tags' ? control.actions ?? [] : [] };
}
export function markControlEvent(sessionId, event) {
    const scope = jobs.getStore();
    if (scope?.sessionId === sessionId)
        events.set(event, scope);
}
export function controlEvent(event) { return events.get(event); }
export function takeReply(scope, key, text) {
    if (scope.consumed)
        return;
    scope.consumed = true;
    if (scope.control.mode !== 'tags' || scope.signal?.aborted || scope.control.key !== key || !scope.control.current())
        return;
    const parsed = parseV2FastEnvelope(text);
    if (parsed?.kind === 'reply')
        return parsed.messages.join('\n');
}
