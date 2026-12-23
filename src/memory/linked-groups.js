/**
 * 跨平台联动群记忆共享（Issue #231）：规则归一化、方向解析、预算隔离召回与群黑话/近期原话互通
 * (src/memory/linked-groups.js)
 */

export function normalizeLinkedGroupsList(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    if (item.enabled === false) continue;
    const sourceScope = String(item.sourceScope || '').trim();
    const targetScope = String(item.targetScope || '').trim();
    if (!sourceScope || !targetScope || sourceScope === targetScope) continue;
    const rawDir = String(item.direction || 'both').trim().toLowerCase();
    const direction = (rawDir === 'source_to_target' || rawDir === 'target_to_source') ? rawDir : 'both';
    const maxPeerFacts = Math.max(1, Math.min(8, Number(item.maxPeerFacts) || 3));
    const maxPeerChars = Math.max(80, Math.min(400, Number(item.maxPeerChars) || 240));
    const peerRepeatCooldownMin = Math.max(0, Number(item.peerRepeatCooldownMin ?? 30) || 0);
    const memberAliases = Array.isArray(item.memberAliases)
      ? item.memberAliases.filter((a) => a && typeof a === 'object').map((a) => ({
          qqUserId: String(a.qqUserId || '').trim(),
          wxUserId: String(a.wxUserId || '').trim(),
          note: String(a.note || '').trim().slice(0, 40),
        }))
      : [];
    out.push({
      id: String(item.id || `${sourceScope}<->${targetScope}`).trim(),
      label: String(item.label || '').trim().slice(0, 32),
      sourceScope,
      targetScope,
      direction,
      maxPeerFacts,
      maxPeerChars,
      peerRepeatCooldownMin,
      shareSlang: item.shareSlang !== false,
      includePeerRecent: Boolean(item.includePeerRecent),
      memberAliases,
    });
  }
  return out;
}

export function resolveLinkedGroupPeers(scopeStr, linkedGroups, expandQqCompatibleScopes) {
  const cleanScope = String(scopeStr || '').trim();
  if (!cleanScope) return [];
  const rules = normalizeLinkedGroupsList(linkedGroups);
  const compat = typeof expandQqCompatibleScopes === 'function' ? expandQqCompatibleScopes(cleanScope) : [cleanScope];
  const peers = [];
  for (const r of rules) {
    const matchSrc = cleanScope === r.sourceScope || compat.includes(r.sourceScope);
    const matchDst = cleanScope === r.targetScope || compat.includes(r.targetScope);
    if (matchSrc && (r.direction === 'both' || r.direction === 'target_to_source')) {
      peers.push({ rule: r, peerScope: r.targetScope });
    } else if (matchDst && (r.direction === 'both' || r.direction === 'source_to_target')) {
      peers.push({ rule: r, peerScope: r.sourceScope });
    }
  }
  return peers;
}

export function appendLinkedGroupInjections({
  sc,
  query,
  maxChars,
  lines,
  renderedFacts,
  canonTrackScope,
  linkedGroups,
  nowMs,
}, {
  db,
  recall,
  peerInjectionCooldown,
  expandQqCompatibleScopes,
  resolveFactOwnerLabel,
  formatFactByClarity,
  sanitizeDisplayName,
  querySlangFn,
}) {
  const peerEntries = resolveLinkedGroupPeers(sc, linkedGroups, expandQqCompatibleScopes);
  if (!peerEntries.length) return;
  const currentChars = lines.reduce((acc, s) => acc + s.length + 1, 0);
  let remainingGlobal = Math.max(0, (Number(maxChars) || 640) - currentChars);
  const qLowPeer = String(query || '').trim().toLowerCase();

  for (const { rule, peerScope } of peerEntries) {
    if (remainingGlobal < 24) break;
    const peerBudget = Math.min(rule.maxPeerChars, remainingGlobal);
    let peerUsed = 0;
    const peerPrefix = rule.label ? `[联动群记忆·${rule.label}] ` : '[联动群记忆] ';

    const peerFacts = recall({
      scope: peerScope,
      query,
      limit: rule.maxPeerFacts,
      includeDm: false,
      includeNoInject: false,
      nowMs,
    });
    const cooldownMs = rule.peerRepeatCooldownMin * 60_000;
    for (const pf of peerFacts) {
      const peerCoolKey = `${canonTrackScope}|peer:${peerScope}|id:${pf.id}`;
      if (cooldownMs > 0) {
        const lastPeerAt = Number(peerInjectionCooldown.get(peerCoolKey) || 0);
        if (lastPeerAt > 0 && (nowMs - lastPeerAt) < cooldownMs) continue;
      }
      const pOwner = String(pf.owner_uid || '').trim();
      const aliasHit = pOwner ? rule.memberAliases.find((a) => a.qqUserId === pOwner || a.wxUserId === pOwner) : null;
      const baseOwnerNick = pOwner ? resolveFactOwnerLabel(pOwner, pf.scope || peerScope) : '';
      const ownerTag = pOwner
        ? (aliasHit?.note ? `[${baseOwnerNick}（${aliasHit.note}）] ` : `[${baseOwnerNick}] `)
        : '';
      const renderedPeer = formatFactByClarity(pf, nowMs, { dmTag: peerPrefix, ownerTag });
      if (!renderedPeer) continue;
      if (peerUsed + renderedPeer.length > peerBudget) break;
      lines.push(renderedPeer);
      renderedFacts.push({ line: renderedPeer, id: pf.id, updated_at: pf.updated_at, quoted: !!pf.quote, peerScope });
      if (cooldownMs > 0) {
        peerInjectionCooldown.set(peerCoolKey, nowMs);
        if (peerInjectionCooldown.size > 2000) {
          const oldest = peerInjectionCooldown.keys().next().value;
          if (oldest !== undefined) peerInjectionCooldown.delete(oldest);
        }
      }
      peerUsed += renderedPeer.length + 1;
      remainingGlobal -= renderedPeer.length + 1;
    }

    if (rule.shareSlang && qLowPeer && remainingGlobal > 20 && (peerBudget - peerUsed) > 20) {
      try {
        let candidates = [];
        if (typeof querySlangFn === 'function') {
          const res = querySlangFn(peerScope, query);
          if (Array.isArray(res)) candidates = res;
        }
        let slangShown = 0;
        for (const sl of candidates) {
          const t = String(sl?.content ?? sl?.term ?? '').trim();
          const meaning = String(sl?.meaning ?? '').trim();
          if (!t || !meaning || !qLowPeer.includes(t.toLowerCase())) continue;
          const slCoolKey = `${canonTrackScope}|peer:${peerScope}|slang:${t.toLowerCase()}`;
          if (cooldownMs > 0) {
            const lastSlAt = Number(peerInjectionCooldown.get(slCoolKey) || 0);
            if (lastSlAt > 0 && (nowMs - lastSlAt) < cooldownMs) continue;
          }
          const slLine = `- ${peerPrefix}黑话「${t}」：${meaning}`;
          if (peerUsed + slLine.length > peerBudget) break;
          lines.push(slLine);
          if (cooldownMs > 0) peerInjectionCooldown.set(slCoolKey, nowMs);
          peerUsed += slLine.length + 1;
          remainingGlobal -= slLine.length + 1;
          slangShown += 1;
          if (slangShown >= 2) break;
        }
      } catch {}
    }

    if (rule.includePeerRecent && remainingGlobal > 24 && (peerBudget - peerUsed) > 24) {
      try {
        const peerCompat = expandQqCompatibleScopes(peerScope);
        const holders = peerCompat.map(() => '?').join(', ');
        const recRows = db.prepareCached(`
          SELECT id, user_id, nickname, text FROM raw_events
          WHERE scope IN (${holders}) AND is_self = 0 AND created_at >= ?
          ORDER BY id DESC LIMIT 2
        `).all(...peerCompat, (Number(nowMs) || Date.now()) - 2 * 3600_000);
        for (const ev of recRows.reverse()) {
          const recCoolKey = `${canonTrackScope}|peer:${peerScope}|ev:${ev.id}`;
          if (cooldownMs > 0) {
            const lastEvAt = Number(peerInjectionCooldown.get(recCoolKey) || 0);
            if (lastEvAt > 0 && (nowMs - lastEvAt) < cooldownMs) continue;
          }
          const txt = String(ev.text || '').replace(/\s+/g, ' ').trim().slice(0, 72);
          if (!txt) continue;
          const who = sanitizeDisplayName(ev.nickname || ev.user_id || '群友', 18) || '群友';
          const recLine = `- ${peerPrefix}近期原话[${who}]：${txt}`;
          if (peerUsed + recLine.length > peerBudget) break;
          lines.push(recLine);
          if (cooldownMs > 0) peerInjectionCooldown.set(recCoolKey, nowMs);
          peerUsed += recLine.length + 1;
          remainingGlobal -= recLine.length + 1;
        }
      } catch {}
    }
  }
}
