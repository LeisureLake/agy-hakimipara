// Serialize annotations per endpoint/conversation. No titles, ids or tokens enter metrics.
const lanes = new Map();
const superseded = { ok: false, superseded: true };

export function archiveWriter(write, { merge = true, timeline = {} } = {}) {
  let lane, key, generation;
  const current = () => lane && lane.generation === generation;
  function release() {
    if (!lane) return;
    lane.users--;
    if (!lane.users && !lane.tail) lanes.delete(key);
    lane = null;
  }
  function bind(endpoint, id) {
    const next = JSON.stringify([endpoint.address, id]);
    if (lane && next === key) return;
    release();
    key = next;
    lane = lanes.get(key) ?? { generation: 0, version: 0, users: 0 };
    lanes.set(key, lane);
    lane.users++;
    generation = ++lane.generation;
  }

  function update(endpoint, id, archived, options = {}, reapply = false) {
    bind(endpoint, id);
    if (!current()) return Promise.resolve(superseded);
    const owner = lane;
    const epoch = generation;
    const signature = JSON.stringify([epoch, archived, options.title, options.tags]);
    if (merge && !reapply && owner.tail && owner.signature === signature) {
      timeline.mergedWrites = (timeline.mergedWrites || 0) + 1;
      return owner.tail;
    }
    const version = ++owner.version;
    const valid = () => owner.generation === epoch && owner.version === version;
    const perform = async () => {
      if (!valid()) return superseded;
      const start = Date.now();
      timeline.archiveWrites = (timeline.archiveWrites || 0) + 1;
      let result;
      try {
        result = await write(endpoint, id, archived, options, valid);
      } catch {
        result = { ok: false };
      } finally {
        timeline.archiveMs = (timeline.archiveMs || 0) + Date.now() - start;
      }
      if (valid() && !result?.ok) timeline.archiveFailures = (timeline.archiveFailures || 0) + 1;
      timeline.refreshStats?.();
      if (!valid()) return superseded;
      return result;
    };
    const nextKey = key;
    const pending = (owner.tail || Promise.resolve()).then(perform).finally(() => {
      if (owner.tail !== pending) return;
      owner.tail = null;
      if (!owner.users) lanes.delete(nextKey);
    });
    owner.signature = signature;
    owner.tail = pending;
    return pending;
  }
  return { bind, update, release, current };
}

// Diagnostic only. A disk append must identify the exact new USER_INPUT and its response.
// No callbacks, cursor advancement, extra model requests or tool dispatch during submission.
export function observePendingSubmit({ baseline, read, watch, prompt, cancelled, timeline }) {
  const from = baseline.length;
  const previous = baseline.at(-1);
  if (!previous || !prompt) return () => {};
  let closed = false, invalid = false, observedAt = 0, candidate, watcher;
  const inspect = () => {
    if (invalid || cancelled()) return;
    const entries = read();
    if (entries !== baseline || entries.length < from || entries[from - 1] !== previous) {
      invalid = true;
      return;
    }
    const input = entries[from];
    if (!input) return;
    if (input.type !== 'USER_INPUT' || input.content !== prompt
      || !(Number(input.step_index) > Number(previous.step_index))) {
      invalid = true;
      return;
    }
    for (let i = from + 1; i < entries.length; i++) {
      const row = entries[i];
      if (row.type === 'USER_INPUT' || row.type === 'ERROR_MESSAGE') {
        invalid = true;
        return;
      }
      if (!observedAt && row.type === 'PLANNER_RESPONSE' && !row.tool_calls?.length
        && Number(row.step_index) > Number(input.step_index) && typeof row.content === 'string' && row.content.trim()) {
        observedAt = Date.now();
        candidate = row;
      }
    }
    if (candidate && !entries.includes(candidate, from + 1)) invalid = true;
  };
  const timer = setTimeout(async () => {
    try {
      watcher = watch();
      while (!closed && !invalid && !cancelled()) {
        inspect();
        if (invalid || observedAt) break;
        await watcher.wait(150);
      }
    } catch { invalid = true; }
    finally { watcher?.close(); }
  }, 80);
  return confirmedAt => {
    closed = true;
    clearTimeout(timer);
    watcher?.close();
    if (!confirmedAt || cancelled() || !observedAt || observedAt >= confirmedAt) return;
    try { inspect(); } catch { return; }
    if (invalid) return;
    timeline.observed = 1;
    timeline.observedLeadMs = confirmedAt - observedAt;
  };
}

// Only the turn that created the disposable session may remove it. Never
// enumerate user history or infer ownership from a conversation title.
export async function cleanupSemanticTurn({ enabled, fresh, sessionKey, id, current, rpc }) {
  if (enabled !== true || !fresh || sessionKey !== 'semantic-aux' || !id || !current()) return false;
  try {
    const info = await rpc('product.v1.ConversationService/GetConversation', { conversationId: id });
    const conv = info?.conversation ?? info;
    const annotations = conv?.annotations;
    const tags = annotations?.tags;
    if ((conv?.conversationId ?? conv?.id ?? id) !== id
      || (info?.state?.runState ?? conv?.state?.runState) !== 'RUN_STATE_IDLE'
      || annotations?.archived !== true || annotations.title !== '[QQ猫猫] semantic-aux'
      || !Array.isArray(tags) || tags.length !== 2
      || !tags.includes('qq-cat') || !tags.includes('semantic-aux') || !current()) return false;
    await rpc('exa.language_server_pb.LanguageServerService/DeleteCascadeTrajectory', { cascadeId: id });
    return true;
  } catch {
    // Older clients may not expose conversation metadata. Keep the archive.
    return false;
  }
}

export function selectOverflowRotatedIds(ids, keepCount = 3) {
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const keep = Number.isFinite(Number(keepCount)) ? Math.max(0, Math.min(20, Math.round(Number(keepCount)))) : 3;
  if (ids.length <= keep) return [];
  return ids.slice(0, ids.length - keep);
}

export function normalizeRotatedArchiveIds(raw, maxTracked = 50) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((x) => String(x || '').trim()).filter((x) => x && !x.startsWith('ext-')))].slice(-maxTracked);
}

export function appendRotatedArchiveId(session, convId, maxTracked = 50) {
  const cid = String(convId || '').trim();
  if (!session || !cid || cid.startsWith('ext-')) return false;
  if (!Array.isArray(session.rotatedArchiveIds)) session.rotatedArchiveIds = [];
  const idx = session.rotatedArchiveIds.indexOf(cid);
  if (idx !== -1) session.rotatedArchiveIds.splice(idx, 1);
  session.rotatedArchiveIds.push(cid);
  if (session.rotatedArchiveIds.length > maxTracked) {
    session.rotatedArchiveIds.splice(0, session.rotatedArchiveIds.length - maxTracked);
  }
  return true;
}

export function isProtectedSessionConversation(convId, sessions, standbyMap) {
  const cid = String(convId || '').trim();
  if (!cid) return true;
  if (sessions) {
    for (const s of sessions.values()) {
      if (s?.conversationId === cid) return true;
    }
  }
  if (standbyMap) {
    for (const st of standbyMap.values()) {
      if (st?.cascadeId === cid) return true;
    }
  }
  return false;
}

export function scheduleSessionRotatedArchivePrune({
  session,
  getContextGuard,
  isProtected,
  pruneFn,
  fetchImpl,
  homeDir,
  log,
  saveState,
}) {
  if (!session || getContextGuard?.()?.pruneRotatedArchives !== true || typeof pruneFn !== 'function') {
    return Promise.resolve();
  }
  const prev = session._rotatePruneChain || Promise.resolve();
  const run = prev.catch(() => {}).then(async () => {
    const cg = getContextGuard?.();
    if (cg?.pruneRotatedArchives !== true) return;
    const ids = Array.isArray(session.rotatedArchiveIds) ? session.rotatedArchiveIds : [];
    const overflow = selectOverflowRotatedIds(ids, cg.keepRotatedArchives ?? 3);
    if (overflow.length === 0) return;
    let changed = false;
    for (const cid of overflow) {
      if (isProtected(cid)) continue;
      const res = await pruneFn(cid, { enabled: true, isProtected, fetchImpl, homeDir, log });
      if (res?.deleted || res?.gone) {
        const pos = session.rotatedArchiveIds.indexOf(cid);
        if (pos !== -1) {
          session.rotatedArchiveIds.splice(pos, 1);
          changed = true;
        }
      }
    }
    if (changed) saveState?.();
  });
  session._rotatePruneChain = run;
  return run;
}

export function archiveAndPruneRotatedSession({
  session,
  convId,
  archiveFn,
  pruneFn,
  getContextGuard,
  isProtected,
  fetchImpl,
  homeDir,
  log,
  saveState,
}) {
  return Promise.resolve(archiveFn(convId, { fetchImpl, homeDir })).then((ok) => {
    if (!ok || !appendRotatedArchiveId(session, convId)) return undefined;
    saveState?.();
    return getContextGuard?.()?.pruneRotatedArchives === true
      ? scheduleSessionRotatedArchivePrune({ session, getContextGuard, isProtected, pruneFn, fetchImpl, homeDir, log, saveState })
      : undefined;
  }).catch(() => {});
}

// Only remove conversation IDs explicitly registered by this plugin during
// context-guard rotation. Never enumerate user history; verify archived +
// exact ['qq-cat', 'rotated'] tags + RUN_STATE_IDLE before deleting.
export async function cleanupRotatedArchive({ enabled, id, isProtected, rpc }) {
  const cid = String(id || '').trim();
  if (enabled !== true || !cid || typeof rpc !== 'function' || isProtected?.(cid)) {
    return { deleted: false, gone: false };
  }
  let info;
  try {
    info = await rpc('product.v1.ConversationService/GetConversation', { conversationId: cid });
  } catch (err) {
    const msg = String(err?.message || err || '');
    const unsupported = /unimplemented|unknown\s+service|method\s+not\s+found|405/i.test(msg);
    const notFound = !unsupported && /\b404\b|not[_\s-]?found|no\s+such\s+conversation/i.test(msg);
    return { deleted: false, gone: notFound };
  }
  const conv = info?.conversation ?? info;
  const annotations = conv?.annotations;
  const tags = annotations?.tags;
  if ((conv?.conversationId ?? conv?.id ?? cid) !== cid
    || (info?.state?.runState ?? conv?.state?.runState) !== 'RUN_STATE_IDLE'
    || annotations?.archived !== true
    || !Array.isArray(tags) || tags.length !== 2
    || !tags.includes('qq-cat') || !tags.includes('rotated')
    || isProtected?.(cid)) {
    return { deleted: false, gone: false };
  }
  try {
    await rpc('exa.language_server_pb.LanguageServerService/DeleteCascadeTrajectory', { cascadeId: cid });
    return { deleted: true, gone: true };
  } catch {
    return { deleted: false, gone: false };
  }
}
