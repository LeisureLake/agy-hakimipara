// Per-engine bounded SQLite audit queue. Flush before reading or closing.
export function createRecallTraces({ db, metrics, isClosed }) {
  const traces = [];
  let traceTimer;
  function enqueueTrace(row) {
    if (traces.length >= 128) { traces.shift(); metrics.traceDrops++; }
    traces.push(row);
    traceTimer ??= setImmediate(flushTraces);
  }

  function flushTraces() {
    if (traceTimer) clearImmediate(traceTimer);
    traceTimer = null;
    if (!traces.length) return;
    try {
      db.exec('SAVEPOINT recall_trace');
      const insert = db.prepareCached('INSERT INTO memory_recalls(scope,speaker_id,query,hit_count,preview,created_at) VALUES (?,?,?,?,?,?)');
      for (const row of traces) insert.run(...row);
      db.exec('DELETE FROM memory_recalls WHERE id < (SELECT id FROM memory_recalls ORDER BY id DESC LIMIT 1 OFFSET 299)');
      db.exec('RELEASE recall_trace');
    } catch {
      try { db.exec('ROLLBACK TO recall_trace; RELEASE recall_trace'); } catch {}
      metrics.traceDrops += traces.length;
    }
    traces.length = 0;
  }

  function listRecentRecalls({ scope = '', limit = 40 } = {}) {
    if (isClosed()) return [];
    const lim = Math.min(100, Math.max(1, Math.trunc(Number(limit)) || 40));
    const sc = String(scope ?? '').trim();
    flushTraces();
    const rows = sc
      ? db.prepareCached(`SELECT * FROM memory_recalls WHERE scope = ? ORDER BY id DESC LIMIT ?`).all(sc, lim)
      : db.prepareCached(`SELECT * FROM memory_recalls ORDER BY id DESC LIMIT ?`).all(lim);
    return rows.map((r) => ({
      id: r.id,
      scope: r.scope || '',
      speakerId: r.speaker_id || '',
      query: r.query || '',
      hitCount: Number(r.hit_count) || 0,
      preview: r.preview || '',
      createdAt: Number(r.created_at) || 0,
    }));
  }

  return { enqueueTrace, flushTraces, listRecentRecalls };
}
