import { HABIT_CORRECTION_CUE, shortHabitEnding } from '../memory/sleep-consolidation.js';
function privateTopic(row, ending = false) {
    if (!row)
        return '';
    const uid = /^(?:(?:qq|wechat):)?private:(\d{1,24})$/.exec(row?.scope)?.[1];
    if (!uid ||
        uid !== row.owner_uid ||
        row.visibility !== 'dm' ||
        row.kind !== 'habit' ||
        row.category !== '候选习惯' ||
        row.archived ||
        row.topic_blocked ||
        !row.no_inject ||
        !String(row.fact_key).startsWith('habit-candidate.'))
        return '';
    if (ending)
        return /短句末尾使用「([咯喽啦哒])」/u.exec(row.content)?.[1] || '';
    return /提到「([\p{L}\p{N}]{2,16})」/u.exec(row.content)?.[1] || '';
}
export function createPrivateTopics({ db, isClosed, writeAudit, growth }) {
    function hasTopicEvidence(row) {
        return (db
            .prepareCached(`SELECT COUNT(DISTINCT event_date) AS days FROM memory_facts
      WHERE rolled_into = ? AND scope = ? AND owner_uid = ? AND visibility = 'dm'
        AND kind = 'episodic' AND archived = 0 AND no_inject = 0 AND superseded_by = 0`)
            .get(row.id, row.scope, row.owner_uid).days >= 3);
    }
    function reviewPrivateHabit(id, action, nowMs = Date.now()) {
        if (isClosed() || !Number.isSafeInteger(id) || id <= 0)
            return false;
        const row = db.prepareCached('SELECT * FROM memory_facts WHERE id = ?').get(id);
        if (!row)
            return false;
        if (action === 'reset_feedback' && privateTopic(row) && row.topic_approved) {
            db.prepareCached('UPDATE memory_facts SET topic_echo_at = 0, topic_sent_at = 0 WHERE id = ?').run(id);
            writeAudit(action, 'fact', row.scope, String(id), '清除单项反馈，保留主题授权', nowMs);
            return true;
        }
        if (!privateTopic(row, true) || !['allow_ending', 'revoke_ending'].includes(action))
            return false;
        const allow = action === 'allow_ending';
        if (allow && !hasTopicEvidence(row))
            return false;
        db.prepareCached('UPDATE memory_facts SET ending_approved = ?, updated_at = ? WHERE id = ?').run(Number(allow), nowMs, id);
        writeAudit(action, 'fact', row.scope, String(id), allow ? '允许同一私聊句尾联想' : '撤销句尾联想', nowMs);
        return true;
    }
    function privateInteractionHint(scope, msg, nowMs = Date.now()) {
        const uid = /^(?:(?:qq|wechat):)?private:(\d{1,24})$/.exec(scope)?.[1];
        if (isClosed() ||
            !uid ||
            uid !== String(msg?.userId) ||
            msg.isSelf ||
            !Number.isSafeInteger(msg.time) ||
            msg.time > nowMs ||
            nowMs - msg.time > 10 * 60_000 ||
            HABIT_CORRECTION_CUE.test(msg.plain))
            return '';
        const ending = shortHabitEnding(msg.plain);
        const lines = [];
        if (ending &&
            !growth.snapshot(scope, nowMs)?.blocked.includes('俏皮句尾') &&
            db
                .prepareCached(`SELECT 1 FROM raw_events WHERE scope = ? AND user_id = ?
      AND created_at = ? AND is_self = 0 AND habit_evidence = 1 AND text = ? LIMIT 1`)
                .get(scope, uid, msg.time, msg.plain)) {
            const row = db
                .prepareCached(`SELECT * FROM memory_facts WHERE scope = ? AND owner_uid = ?
        AND ending_approved = 1 AND archived = 0 AND content LIKE ? LIMIT 1`)
                .get(scope, uid, '%短句末尾使用「' + ending + '」%');
            if (row && privateTopic(row, true) === ending && hasTopicEvidence(row)) {
                lines.push(`本私聊里对方常用「${ending}」收尾，这次也用了。可自然呼应或只聊正题，不要编造具体往事。`);
            }
        }
        const recent = db
            .prepareCached(`SELECT * FROM memory_facts WHERE scope = ? AND owner_uid = ?
      AND topic_approved = 1 AND archived = 0 AND topic_sent_at BETWEEN ? AND ?
      ORDER BY topic_sent_at DESC LIMIT 1`)
            .get(scope, uid, nowMs - 7200000, msg.time);
        if (recent && privateTopic(recent) && hasTopicEvidence(recent)) {
            if (recent.topic_echo_at > recent.topic_sent_at && recent.topic_echo_at <= msg.time) {
                lines.push('对方刚接过之前的话题，语气可以轻快些，跟随对方现在的兴趣。');
            }
            else if (msg.time - recent.topic_sent_at >= 30 * 60000) {
                lines.push('上个主动话题暂时没接上，语气放缓，先回应眼前的消息，不追问旧话题。');
            }
        }
        return lines.join('\n');
    }
    function setTopicApproval(id, enabled, nowMs = Date.now()) {
        if (isClosed() || !Number.isSafeInteger(id) || id <= 0 || typeof enabled !== 'boolean')
            return false;
        const row = db.prepareCached('SELECT * FROM memory_facts WHERE id = ?').get(id);
        if (!row || !privateTopic(row))
            return false;
        if (row.topic_approved === Number(enabled))
            return true;
        db.prepareCached('UPDATE memory_facts SET topic_approved = ?, updated_at = ?, topic_sent_at = 0, topic_echo_at = 0 WHERE id = ?').run(Number(enabled), nowMs, id);
        writeAudit(enabled ? 'topic_approve' : 'topic_revoke', 'fact', row.scope, String(id), enabled ? '允许本私聊主动搭话使用主题词' : '撤销主动话题', nowMs);
        return true;
    }
    function recordTopicSent(scope, theme, nowMs = Date.now()) {
        if (isClosed() || !theme || !scope)
            return false;
        const row = db
            .prepareCached(`SELECT * FROM memory_facts WHERE scope = ? AND archived = 0
      AND topic_approved = 1 AND content LIKE ? LIMIT 1`)
            .get(scope, '%提到「' + theme + '」%');
        if (!row || privateTopic(row) !== theme)
            return false;
        db.prepareCached('UPDATE memory_facts SET topic_sent_at = ? WHERE id = ?').run(nowMs, row.id);
        growth.consumeTopic(scope, theme);
        writeAudit('topic_sent', 'fact', scope, String(row.id), '主动消息包含核准主题词，暂缓重复提起', nowMs);
        return true;
    }
    function approvedPrivateTopic(scope, nowMs = Date.now()) {
        if (isClosed() || !scope)
            return '';
        const rows = db
            .prepareCached(`SELECT * FROM memory_facts WHERE scope = ? AND archived = 0
      AND topic_approved = 1 AND topic_blocked = 0
      AND (topic_sent_at = 0 OR topic_sent_at <= ?)
      ORDER BY CASE WHEN topic_echo_at > topic_sent_at AND topic_echo_at BETWEEN ? AND ? THEN 1 ELSE 0 END DESC,
        topic_sent_at ASC, updated_at DESC, id DESC LIMIT 12`)
            .all(scope, nowMs - 2 * 3600_000, nowMs - 7 * 86400_000, nowMs);
        const approved = [];
        for (const row of rows) {
            const theme = privateTopic(row);
            if (theme && hasTopicEvidence(row))
                approved.push(theme);
        }
        return growth.rankTopics(scope, approved, nowMs)[0] || '';
    }
    return {
        privateTopic,
        reviewPrivateHabit,
        privateInteractionHint,
        setTopicApproval,
        recordTopicSent,
        approvedPrivateTopic,
    };
}
