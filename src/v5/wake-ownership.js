// Keep the Set API used by bridge cleanup. Re-adding a key starts a new lease.
export class PendingWakes extends Set {
    constructor(initial) {
        super();
        if (initial)
            for (const key of initial)
                this.add(key);
    }
    #owners = new Map();
    add(key) {
        this.#owners.set(key, Symbol());
        return super.add(key);
    }
    delete(key) {
        this.#owners.delete(key);
        return super.delete(key);
    }
    clear() {
        this.#owners.clear();
        super.clear();
    }
    owner(key) {
        return this.#owners.get(key);
    }
}
export function captureWake(keys, key, allowReleased = false) {
    const owner = keys instanceof PendingWakes ? keys.owner(key) : undefined;
    return () => !(keys instanceof PendingWakes) || (allowReleased && !keys.has(key)) || owner === keys.owner(key);
}
// Cleanup after a delayed completion is scoped to the original registration.
export function registerWake(keys, key, arm) {
    keys.add(key);
    const owner = keys instanceof PendingWakes ? keys.owner(key) : undefined;
    arm(key);
    return () => !(keys instanceof PendingWakes) || owner === keys.owner(key);
}
export function releaseWake(keys, key, disarm, owns) {
    if (owns && !owns())
        return false;
    keys.delete(key);
    disarm(key);
    return true;
}
