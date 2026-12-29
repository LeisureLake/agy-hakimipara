import { safeParseJsonArray } from './profile-json.js';
const boundary = /[a-z0-9_]/;
// Match literal names, without compiling a regular expression from profile content.
function matches(query, name) {
    const word = name.toLowerCase();
    if ([...word].length < 2)
        return false;
    if (!/^[\x20-\x7e]+$/.test(word))
        return query.includes(word);
    for (let pos = query.indexOf(word); pos >= 0; pos = query.indexOf(word, pos + 1)) {
        if (!boundary.test(query[pos - 1] ?? '') && !boundary.test(query[pos + word.length] ?? ''))
            return true;
    }
    return false;
}
function publicField(value, uid, length) {
    if (typeof value !== 'string')
        return '';
    const text = value.normalize('NFKC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>\[\]]/gu, '').trim();
    if (text.toLowerCase().includes(uid.toLowerCase()) || /wxid_|\d{5,}/i.test(text))
        return '';
    return [...text].slice(0, length).join('');
}
function matchMember(row, query) {
    const clean = (text, max = 40) => publicField(text, row.user_id, max);
    const nick = clean(row.nickname);
    const aliases = safeParseJsonArray(row.aliases_json, 12).map(item => clean(item)).filter(Boolean);
    let score = 0;
    for (const name of [nick, ...aliases]) {
        if (matches(query, name))
            score = Math.max(score, [...name].length);
    }
    if (!score)
        return;
    const details = [
        aliases.length ? '称呼:' + aliases.slice(0, 4).join('/') : '',
        clean(row.relation) ? '关系:' + clean(row.relation) : '',
        clean(row.summary, 60),
    ].filter(Boolean);
    if (details.length)
        return { score, line: '- [提及群友] ' + [nick || '群友', ...details].join(' · ') };
}
export function mentionedMemberHints(db, { sc, query, cleanSpeaker }) {
    const group = /^(?:(qq|wechat):)?group:(\d+)$/i.exec(sc);
    if (!group || !cleanSpeaker || !query)
        return [];
    const text = query.trim().slice(0, 1024).normalize('NFKC').toLowerCase();
    if (text.length < 2)
        return [];
    const gid = (group[1]?.toLowerCase() === 'wechat' ? 'wechat:' : '') + group[2];
    // Read only this group's public columns, never DM overrides, linked identities or cached snapshots.
    // Rank row ids with the existing group index before reading any profile bodies.
    // Keep sqlite_master identical to the 4.9.10 schema.
    const rows = db.prepareCached(`
    WITH recent AS MATERIALIZED (
      SELECT rowid AS rid, updated_at FROM member_profiles
      WHERE group_id = ? AND user_id <> ? AND user_id <> ''
      ORDER BY updated_at DESC, rowid DESC LIMIT 200
    )
    SELECT user_id, substr(nickname,1,96) AS nickname, substr(aliases_json,1,1024) AS aliases_json,
           substr(relation,1,128) AS relation, substr(summary,1,256) AS summary
    FROM recent JOIN member_profiles p ON p.rowid = recent.rid
    ORDER BY recent.updated_at DESC, recent.rid DESC
  `).all(gid, cleanSpeaker);
    const hits = [];
    for (const row of rows) {
        const hit = matchMember(row, text);
        if (hit)
            hits.push(hit);
    }
    // Stable sort preserves recency on ties.
    return hits.sort((a, b) => b.score - a.score).slice(0, 2).map(hit => hit.line);
}
