import { normalizeJoinRequestsConfig, fallbackChannel, } from './join-policy.js';
import { DatabaseSync } from 'node:sqlite';
import { EventEmitter } from 'node:events';
export function openJoinRequestStore({ runtimeDb = null, dbPath = ':memory:', getCfg = () => ({}), getBot = () => null, botPermissions = null, allowedGroupCheck = null, isOwnerUser = null, sendToQQ = async () => true, getSelfUserId = () => '', appendActivity = () => { }, } = {}) {
    const sharedDb = runtimeDb?.getRawDb?.() || null;
    const ownDb = sharedDb ? null : new DatabaseSync(dbPath || ':memory:');
    const db = sharedDb || ownDb;
    const bus = new EventEmitter();
    db.exec(`
    CREATE TABLE IF NOT EXISTS join_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      short_code TEXT NOT NULL DEFAULT '',
      flag TEXT NOT NULL UNIQUE,
      req_kind TEXT NOT NULL DEFAULT 'group_add',
      sub_type TEXT NOT NULL DEFAULT 'add',
      group_id TEXT NOT NULL DEFAULT '',
      group_name TEXT NOT NULL DEFAULT '',
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL DEFAULT '',
      invitor_id TEXT NOT NULL DEFAULT '',
      invitor_name TEXT NOT NULL DEFAULT '',
      comment TEXT NOT NULL DEFAULT '',
      qq_level INTEGER DEFAULT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      decision_source TEXT NOT NULL DEFAULT '',
      operator_id TEXT NOT NULL DEFAULT '',
      reject_reason TEXT NOT NULL DEFAULT '',
      friend_remark TEXT NOT NULL DEFAULT '',
      error_msg TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'ws',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      handled_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_join_req_status_time ON join_requests(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_join_req_group_user ON join_requests(group_id, user_id, status);
    CREATE INDEX IF NOT EXISTS idx_join_req_code ON join_requests(short_code);
  `);
    function isEnabled() {
        return getCfg()?.joinRequests?.enabled === true;
    }
    function getPolicy() {
        return normalizeJoinRequestsConfig(getCfg()?.joinRequests);
    }
    function isGroupAllowed(groupId) {
        const gid = String(groupId ?? '').replace(/\D/g, '');
        if (!gid)
            return false;
        if (typeof allowedGroupCheck === 'function') {
            return Boolean(allowedGroupCheck(gid, getCfg()));
        }
        const cfg = getCfg();
        const deny = (cfg?.deny?.groups || []).map(String);
        if (deny.includes(gid) || deny.includes(`qq:${gid}`))
            return false;
        const allow = (cfg?.allow?.groups || []).map(String);
        if (allow.length > 0) {
            return allow.includes(gid) || allow.includes(`qq:${gid}`) || allow.includes(`qq:group:${gid}`);
        }
        return cfg?.allowAllWhenEmpty === true;
    }
    function formatRow(r) {
        if (!r)
            return null;
        return {
            id: Number(r.id),
            shortCode: String(r.short_code || `J${r.id}`),
            flag: String(r.flag),
            reqKind: String(r.req_kind),
            subType: String(r.sub_type),
            groupId: String(r.group_id || ''),
            groupName: String(r.group_name || ''),
            userId: String(r.user_id || ''),
            userName: String(r.user_name || ''),
            invitorId: String(r.invitor_id || ''),
            invitorName: String(r.invitor_name || ''),
            comment: String(r.comment || ''),
            qqLevel: r.qq_level == null ? null : Number(r.qq_level),
            status: String(r.status),
            decisionSource: String(r.decision_source || ''),
            operatorId: String(r.operator_id || ''),
            rejectReason: String(r.reject_reason || ''),
            friendRemark: String(r.friend_remark || ''),
            errorMsg: String(r.error_msg || ''),
            source: String(r.source || 'ws'),
            createdAt: Number(r.created_at) || 0,
            updatedAt: Number(r.updated_at) || 0,
            handledAt: Number(r.handled_at) || 0,
        };
    }
    return {
        getBot,
        db,
        formatRow,
        getPolicy,
        bus,
        appendActivity,
        isEnabled,
        isGroupAllowed,
        getCfg,
        sendToQQ,
        getSelfUserId,
        isOwnerUser,
        botPermissions,
        ownDb,
    };
}
export function createRequestWriter({ getBot, db, formatRow }) {
    async function enrichMetadataFromOneBot({ reqKind, groupId, userId, groupName = '', userName = '', qqLevel = null, }) {
        let gName = String(groupName || '').trim();
        let uName = String(userName || '').trim();
        let lvl = qqLevel != null && Number.isFinite(Number(qqLevel)) ? Number(qqLevel) : null;
        const bot = getBot?.();
        if (!bot || typeof bot.call !== 'function') {
            return { groupName: gName, userName: uName, qqLevel: lvl };
        }
        const tasks = [];
        if (reqKind !== 'friend_add' && groupId && !gName) {
            tasks.push(bot
                .call('get_group_info', { group_id: Number(groupId) }, { timeoutMs: 3000 })
                .then((data) => {
                const info = data;
                if (info?.group_name)
                    gName = String(info.group_name).trim();
            })
                .catch((cause) => fallbackChannel.publish('v5.join-storage:fallback:enrichMetadataFromOneBot.then', cause)));
        }
        if (userId && (!uName || lvl == null)) {
            tasks.push(bot
                .call('get_stranger_info', { user_id: Number(userId) }, { timeoutMs: 3000 })
                .then((data) => {
                const info = data;
                if (!uName && info?.nickname)
                    uName = String(info.nickname).trim();
                const rawL = info?.qqLevel ?? info?.level;
                if (lvl == null && rawL != null && Number.isFinite(Number(rawL)))
                    lvl = Number(rawL);
            })
                .catch((cause) => fallbackChannel.publish('v5.join-storage:fallback:enrichMetadataFromOneBot.then', cause)));
        }
        if (tasks.length > 0)
            await Promise.all(tasks);
        return { groupName: gName, userName: uName, qqLevel: lvl };
    }
    function upsertRequestRecord({ flag, reqKind = 'group_add', subType = 'add', groupId = '', groupName = '', userId = '', userName = '', invitorId = '', invitorName = '', comment = '', qqLevel = null, source = 'ws', }) {
        const cleanFlag = String(flag ?? '').trim();
        const cleanUid = String(userId ?? '').trim();
        if (!cleanFlag || !cleanUid) {
            throw new Error('申请记录缺少有效的 flag 或 user_id');
        }
        const cleanGid = String(groupId ?? '').replace(/\D/g, '');
        const cleanComment = String(comment ?? '')
            .trim()
            .slice(0, 1000);
        const now = Date.now();
        db.exec('BEGIN IMMEDIATE');
        try {
            const existing = db.prepare('SELECT * FROM join_requests WHERE flag = ?').get(cleanFlag);
            if (existing) {
                const mergedGName = groupName || existing.group_name || '';
                const mergedUName = userName || existing.user_name || '';
                const mergedInv = invitorId || existing.invitor_id || '';
                const mergedInvName = invitorName || existing.invitor_name || '';
                const mergedComment = cleanComment || existing.comment || '';
                const mergedLvl = qqLevel != null ? Number(qqLevel) : (existing.qq_level ?? null);
                db.prepare(`
          UPDATE join_requests
          SET group_name = ?, user_name = ?, invitor_id = ?, invitor_name = ?, comment = ?, qq_level = ?, updated_at = ?
          WHERE id = ?
        `).run(mergedGName, mergedUName, mergedInv, mergedInvName, mergedComment, mergedLvl, now, existing.id);
                const updated = db.prepare('SELECT * FROM join_requests WHERE id = ?').get(existing.id);
                db.exec('COMMIT');
                return { item: formatRow(updated), isNew: false };
            }
            const ins = db
                .prepare(`
        INSERT INTO join_requests (
          short_code, flag, req_kind, sub_type, group_id, group_name,
          user_id, user_name, invitor_id, invitor_name, comment, qq_level,
          status, source, created_at, updated_at
        ) VALUES ('', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
      `)
                .run(cleanFlag, reqKind, subType, cleanGid, String(groupName || '').slice(0, 80), cleanUid, String(userName || '').slice(0, 80), String(invitorId || '').slice(0, 32), String(invitorName || '').slice(0, 80), cleanComment, qqLevel != null && Number.isFinite(Number(qqLevel)) ? Number(qqLevel) : null, source, now, now);
            const rowId = Number(ins.lastInsertRowid);
            const shortCode = `J${rowId}`;
            db.prepare('UPDATE join_requests SET short_code = ? WHERE id = ?').run(shortCode, rowId);
            const created = db.prepare('SELECT * FROM join_requests WHERE id = ?').get(rowId);
            db.exec('COMMIT');
            return { item: formatRow(created), isNew: true };
        }
        catch (err) {
            try {
                db.exec('ROLLBACK');
            }
            catch (cause) {
                fallbackChannel.publish('join-requests:fallback:upsertRequestRecord.exec', cause);
            }
            throw err;
        }
    }
    return { enrichMetadataFromOneBot, upsertRequestRecord };
}
export function createRequestLookup({ db, formatRow }) {
    function locateRequest(identifier, { statusFilter = '', groupId = '' } = {}) {
        const raw = String(identifier ?? '')
            .trim()
            .replace(/^#/, '');
        if (!raw) {
            const where = [];
            const args = [];
            if (statusFilter) {
                where.push('status = ?');
                args.push(statusFilter);
            }
            if (groupId) {
                where.push('group_id = ?');
                args.push(String(groupId));
            }
            const sql = `SELECT * FROM join_requests ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT 5`;
            const rows = db
                .prepare(sql)
                .all(...args)
                .map((row) => formatRow(row));
            if (rows.length === 1)
                return { item: rows[0] };
            if (rows.length > 1)
                return { ambiguous: rows };
            return { item: null };
        }
        if (/^J\d{1,8}$/i.test(raw)) {
            const row = db.prepare('SELECT * FROM join_requests WHERE short_code = ?').get(raw.toUpperCase());
            return { item: formatRow(row) };
        }
        if (/^\d{1,4}$/.test(raw)) {
            const row = db.prepare('SELECT * FROM join_requests WHERE id = ?').get(Number(raw));
            if (row)
                return { item: formatRow(row) };
        }
        const byFlag = db.prepare('SELECT * FROM join_requests WHERE flag = ?').get(raw);
        if (byFlag)
            return { item: formatRow(byFlag) };
        if (/^\d{5,15}$/.test(raw)) {
            const where = ['user_id = ?'];
            const args = [raw];
            if (statusFilter) {
                where.push('status = ?');
                args.push(statusFilter);
            }
            if (groupId) {
                where.push('group_id = ?');
                args.push(String(groupId));
            }
            const row = db
                .prepare(`SELECT * FROM join_requests WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 1`)
                .get(...args);
            return { item: formatRow(row) };
        }
        return { item: null };
    }
    function renderFriendRemark(template, item, explicitRemark = '') {
        const direct = String(explicitRemark ?? '').trim();
        if (direct)
            return direct.slice(0, 64);
        const tpl = String(template ?? '').trim();
        if (!tpl)
            return '';
        return tpl
            .replace(/\{nickname\}/gi, item.userName || item.userId)
            .replace(/\{qq\}/gi, item.userId)
            .trim()
            .slice(0, 64);
    }
    return { locateRequest, renderFriendRemark };
}
