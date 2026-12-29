const clean = (x) => String(x ?? '').trim();
export function storedContactId(row) {
    return String(row.id ?? row.user_id ?? '');
}
export function storedMessageSender(row) {
    return String(row.userId ?? row.senderId ?? '');
}
export function storedIdentityFields(raw) {
    return {
        qq: raw.qq ?? raw.qqId ?? raw.qqUid ?? '',
        wechat: raw.wechat ?? raw.wechatId ?? raw.wx ?? raw.wxId ?? '',
        label: raw.label ?? raw.name ?? raw.remark ?? '',
    };
}
export function matchesStoredWechatRef(row, lowerRef) {
    const alias = clean(row.wechatId ?? row.alias ?? row.account);
    const wxid = clean(row.wxid);
    return alias.toLowerCase() === lowerRef || wxid.toLowerCase() === lowerRef;
}
// History identifiers are opaque digit strings. The legacy reader retains
// leading zeros, unlike the strict live route and SQL storage validators.
export function parseHistoryKey(key, kind) {
    const match = /^(?:(qq|wechat):)?(group|private):(\d+)$/i.exec(key);
    if (!match || match[2].toLowerCase() !== kind)
        return null;
    return { platform: (match[1] || 'qq').toLowerCase(), id: match[3] };
}
// Keep unknown on-disk fields outside the public Entry model. Object identity
// prevents duplicate IDs from moving metadata between different visibility tiers.
export function createLedgerCodec(normalizeEntry, sightingFingerprint) {
    const isRecord = (raw) => raw !== null && typeof raw === 'object';
    let envelope = {};
    const extras = new WeakMap();
    function decode(raw, readIndex) {
        const wrapped = isRecord(raw) && !Array.isArray(raw) && Array.isArray(raw.entries);
        const rows = Array.isArray(raw) ? raw : wrapped ? raw.entries : [];
        envelope = {};
        if (wrapped) {
            const { entries: _rows, ...metadata } = raw;
            envelope = metadata;
        }
        const index = !isRecord(raw) || raw.qzoneIndexVersion == null ? readIndex() : null;
        const entries = [];
        for (const row of rows) {
            if (!isRecord(row))
                continue;
            const entry = normalizeEntry(row);
            if (!entry)
                continue;
            if (row.category === 'note' && index?.has(sightingFingerprint(entry)))
                entry.category = 'qzone';
            const extra = Object.keys(row).filter(key => !Object.hasOwn(entry, key));
            if (extra.length)
                extras.set(entry, Object.fromEntries(extra.map(key => [key, row[key]])));
            entries.push(entry);
        }
        return entries;
    }
    function inherit(previous, updated) {
        const fields = extras.get(previous);
        if (fields)
            extras.set(updated, fields);
    }
    function encode(entries) {
        return {
            ...envelope, version: 1, qzoneIndexVersion: 1, updatedAt: Date.now(),
            entries: entries.map(entry => extras.has(entry) ? { ...extras.get(entry), ...entry } : entry),
        };
    }
    return { decode, encode, inherit };
}
