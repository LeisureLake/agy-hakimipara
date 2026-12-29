// Keep the Set API used by bridge cleanup. Re-adding a key starts a new lease.
export class PendingWakes extends Set {
    constructor(initial) {
        super();
        if (initial)
            for (const key of initial)
                this.add(key);
    }
    #owners = new Map();
    // Only in-flight deliveries need to distinguish a synchronous skip from a
    // replacement that has already finished. No history of completed keys is kept.
    #settling = new Map();
    trackSettlement(key) {
        const owner = this.owner(key);
        if (owner)
            this.#settling.set(key, owner);
        const current = () => !!owner && this.#settling.get(key) === owner;
        return Object.assign(current, {
            dispose: () => {
                if (current())
                    this.#settling.delete(key);
            },
        });
    }
    add(key) {
        this.#settling.delete(key);
        this.#owners.set(key, Symbol());
        return super.add(key);
    }
    delete(key) {
        this.#owners.delete(key);
        return super.delete(key);
    }
    clear() {
        this.#settling.clear();
        this.#owners.clear();
        super.clear();
    }
    owner(key) {
        return this.#owners.get(key);
    }
}
export function captureWake(keys, key, allowReleased = false) {
    if (keys instanceof PendingWakes && allowReleased)
        return keys.trackSettlement(key);
    const owner = keys instanceof PendingWakes ? keys.owner(key) : undefined;
    return Object.assign(() => !(keys instanceof PendingWakes) || owner === keys.owner(key), {
        dispose: () => undefined,
    });
}
// Cleanup after a delayed completion is scoped to the original registration.
export function registerWake(keys, key, arm) {
    keys.add(key);
    const owns = captureWake(keys, key);
    arm(key);
    return owns;
}
export function releaseWake(keys, key, disarm, owns) {
    if (owns && !owns())
        return false;
    keys.delete(key);
    disarm(key);
    return true;
}
