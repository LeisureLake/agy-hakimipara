import { createHash } from 'node:crypto';
// Do not retain removed plaintext. Preserve meaningful internal numbers and
// punctuation while normalizing case, width, whitespace and sentence endings.
export function memoryTextDigest(text) {
    const canonical = String(text ?? '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/\s+/gu, ' ')
        .trim()
        .replace(/[。！？；，、.!?;,]+$/u, '')
        .trim();
    return canonical ? createHash('sha256').update(canonical).digest('hex') : '';
}
export function blockedProfileText(db, gid, uid, kind) {
    return new Set(db
        .prepareCached(`SELECT digest FROM profile_text_erasure WHERE group_id=? AND user_id=? AND kind=?`)
        .all(gid, uid, kind)
        .map((r) => r.digest));
}
export function noteProfileTextEdit(db, gid, uid, kind, previous, next) {
    const retained = new Set(next.map(memoryTextDigest).filter(Boolean));
    for (const text of previous) {
        const digest = memoryTextDigest(text);
        if (digest && !retained.has(digest))
            db.prepareCached(`INSERT OR IGNORE INTO profile_text_erasure(group_id,user_id,kind,digest) VALUES(?,?,?,?)`).run(gid, uid, kind, digest);
    }
    for (const digest of retained)
        db.prepareCached(`DELETE FROM profile_text_erasure WHERE group_id=? AND user_id=? AND kind=? AND digest=?`).run(gid, uid, kind, digest);
}
