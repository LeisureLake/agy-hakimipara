export const QUOTA_PRESETS = {
  saver: {
    key: 'saver',
    label: '省流档',
    desc: '每 2 小时最多抓 1 次 · 每天顺口提 3 次 / 提示 2 次 / 工具查 4 次',
    fetchIntervalMs: 2 * 3600000,
    cardsPerGroupDay: 2,
    tellPerDay: 3,
    tellBatch: 1,
    hintPerDay: 2,
    mcpPerDay: 4,
  },
  standard: {
    key: 'standard',
    label: '标准档',
    desc: '每 1 小时最多抓 1 次 · 每天顺口提 6 次 / 提示 4 次 / 工具查 8 次',
    fetchIntervalMs: 3600000,
    cardsPerGroupDay: 3,
    tellPerDay: 6,
    tellBatch: 2,
    hintPerDay: 4,
    mcpPerDay: 8,
  },
  active: {
    key: 'active',
    label: '积极档',
    desc: '每 30 分钟最多抓 1 次 · 每天顺口提 12 次 / 提示 8 次 / 工具查 16 次',
    fetchIntervalMs: 1800000,
    cardsPerGroupDay: 5,
    tellPerDay: 12,
    tellBatch: 2,
    hintPerDay: 8,
    mcpPerDay: 16,
  },
};

export const SOURCE_META = [
  { id: 'ithome', label: 'IT之家', note: '数码科技' },
  { id: 'chinanews', label: '中新网', note: '国内综合' },
  { id: 'sports', label: '中新网体育', note: '体育赛事' },
  { id: 'kr36', label: '36氪', note: '商业互联网' },
  { id: 'steam', label: 'Steam 官方公告', note: '11 款常聊游戏' },
];

export const normText = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');

export function parseWordList(raw) {
  const seen = new Set();
  const out = [];
  for (const part of String(raw || '').split(/[,，、;；\n\r]+/)) {
    const clean = part.trim().replace(/^[《「#]+|[》」#]+$/g, '').trim();
    const n = normText(clean);
    if (n.length >= 2 && n.length <= 24 && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
    if (out.length >= 20) break;
  }
  return out;
}

export function isMutedText(raw, mutedList = []) {
  if (!mutedList.length) return false;
  const n = normText(raw);
  return mutedList.some((w) => w && n.includes(w));
}

export function buildDefaultControls(groups = [], legacyPaused = false) {
  const groupOn = {};
  for (const g of groups) {
    groupOn[g.key] = Boolean(g.defaultOn);
  }
  const sourceOn = {};
  for (const s of SOURCE_META) {
    sourceOn[s.id] = true;
  }
  return {
    enabled: !legacyPaused,
    tellCat: true,
    autoTrack: true,
    wakeHint: true,
    mcpQuery: true,
    quotaMode: 'standard',
    groupOn,
    sourceOn,
    targetGroups: '',
    pinnedTopics: '',
    mutedWords: '',
  };
}

export function normalizeControls(raw, groups = [], legacyPaused = false) {
  const base = buildDefaultControls(groups, legacyPaused);
  if (!raw || typeof raw !== 'object') return base;
  const out = {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    tellCat: typeof raw.tellCat === 'boolean' ? raw.tellCat : base.tellCat,
    autoTrack: typeof raw.autoTrack === 'boolean' ? raw.autoTrack : base.autoTrack,
    wakeHint: typeof raw.wakeHint === 'boolean' ? raw.wakeHint : base.wakeHint,
    mcpQuery: typeof raw.mcpQuery === 'boolean' ? raw.mcpQuery : base.mcpQuery,
    quotaMode: Object.hasOwn(QUOTA_PRESETS, raw.quotaMode) ? raw.quotaMode : base.quotaMode,
    groupOn: { ...base.groupOn },
    sourceOn: { ...base.sourceOn },
    targetGroups: typeof raw.targetGroups === 'string' ? raw.targetGroups.slice(0, 400) : base.targetGroups,
    pinnedTopics: typeof raw.pinnedTopics === 'string' ? raw.pinnedTopics.slice(0, 300) : base.pinnedTopics,
    mutedWords: typeof raw.mutedWords === 'string' ? raw.mutedWords.slice(0, 300) : base.mutedWords,
  };
  if (raw.groupOn && typeof raw.groupOn === 'object') {
    for (const g of groups) {
      if (typeof raw.groupOn[g.key] === 'boolean') out.groupOn[g.key] = raw.groupOn[g.key];
    }
  }
  if (raw.sourceOn && typeof raw.sourceOn === 'object') {
    for (const s of SOURCE_META) {
      if (typeof raw.sourceOn[s.id] === 'boolean') out.sourceOn[s.id] = raw.sourceOn[s.id];
    }
  }
  return out;
}

export function getControls(db, groups = []) {
  const saved = db.get('controls', null);
  const legacyPaused = Boolean(db.get('paused', false));
  if (!saved) {
    const init = buildDefaultControls(groups, legacyPaused);
    db.put('controls', init);
    return init;
  }
  return normalizeControls(saved, groups, legacyPaused);
}

export function saveControls(db, patch, groups = []) {
  const cur = getControls(db, groups);
  const next = normalizeControls({
    ...cur,
    ...patch,
    groupOn: { ...cur.groupOn, ...(patch?.groupOn || {}) },
    sourceOn: { ...cur.sourceOn, ...(patch?.sourceOn || {}) },
  }, groups, !cur.enabled);
  db.put('controls', next);
  db.put('paused', !next.enabled);
  return next;
}

export function syncHostSettings(db, hostCfg, groups = []) {
  if (!hostCfg || typeof hostCfg !== 'object') return getControls(db, groups);
  const snap = db.get('hostCfgSnap', {});
  const patch = {};
  let changed = false;
  for (const key of ['targetGroups', 'pinnedTopics', 'mutedWords']) {
    if (typeof hostCfg[key] === 'string' && hostCfg[key] !== snap[key]) {
      patch[key] = hostCfg[key];
      snap[key] = hostCfg[key];
      changed = true;
    }
  }
  if (!changed) return getControls(db, groups);
  db.put('hostCfgSnap', snap);
  return saveControls(db, patch, groups);
}

export function getQuotaPreset(controls) {
  return QUOTA_PRESETS[controls?.quotaMode] || QUOTA_PRESETS.standard;
}

export function activeGroups(controls, groups = []) {
  return groups.filter((g) => controls?.groupOn?.[g.key] !== false);
}

export function activeScope(controls, groups = []) {
  return activeGroups(controls, groups).map((g) => g.hash);
}

export function peekSpend(db, key, interval, now = Date.now()) {
  return db.get('limit:' + key, []).filter((t) => now - t < interval).length;
}

export function resetLimits(db) {
  for (const k of ['tell', 'hint', 'mcp', 'fetch', 'forceFetch']) {
    db.put('limit:' + k, []);
  }
}

export function applyPinnedTopics(db, hashes, pinnedRaw, games = [], now = Date.now()) {
  const words = parseWordList(pinnedRaw);
  const wordSet = new Set(words);
  for (const h of hashes) {
    const tKey = 'topics:' + h;
    const data = db.get(tKey, { list: [], links: [] });
    let tDirty = false;
    for (const item of data.list) {
      if (item.pinned && !wordSet.has(item.n)) {
        delete item.pinned;
        tDirty = true;
      }
    }
    const gKey = 'g' + h;
    const gData = db.get(gKey, { items: {} });
    let gDirty = false;

    for (const w of words) {
      const hitGame = games.find(([, name, re]) => normText(name) === w || re.test(w));
      if (hitGame) {
        const [gid] = hitGame;
        const x = (gData.items[gid] ??= { users: {}, wait: {}, shared: {} });
        if (!x.active || !x.pinned) {
          x.active = true;
          x.pinned = true;
          x.at = now;
          if (!Object.keys(x.wait || {}).length) x.wait = { 更新: now };
          gDirty = true;
        } else if (now - (x.at || 0) > 3 * 86400000) {
          x.at = now;
          gDirty = true;
        }
      } else {
        let x = data.list.find((v) => v.n === w);
        if (!x) {
          x = { n: w, users: {}, at: now, since: now - 3600000, pinned: true };
          data.list.unshift(x);
          tDirty = true;
        } else if (!x.since || !x.pinned) {
          x.since = x.since || (now - 3600000);
          x.at = now;
          x.pinned = true;
          tDirty = true;
        }
      }
    }
    if (tDirty) {
      data.list.sort((a, b) => Number(!!b.since) - Number(!!a.since) || b.at - a.at);
      db.put(tKey, data);
    }
    if (gDirty) db.put(gKey, gData);
  }
}

export function removeTrackedTopic(db, hashes, rawWord, games = []) {
  const target = normText(String(rawWord || '').replace(/^[《「#]+|[》」#]+$/g, ''));
  if (!target) return false;
  let removed = false;
  for (const h of hashes) {
    const tKey = 'topics:' + h;
    const data = db.get(tKey, null);
    if (data && Array.isArray(data.list)) {
      const before = data.list.length;
      data.list = data.list.filter((x) => normText(x.n) !== target);
      if (data.list.length !== before) {
        db.put(tKey, data);
        removed = true;
      }
    }
    const gKey = 'g' + h;
    const gData = db.get(gKey, null);
    if (gData && gData.items) {
      for (const [gid, name, re] of games) {
        if (normText(name) === target || normText(name).includes(target) || re.test(rawWord)) {
          if (gData.items[gid]) {
            delete gData.items[gid];
            db.put(gKey, gData);
            removed = true;
          }
        }
      }
    }
  }
  return removed;
}

export function skipPendingItem(db, kind, url) {
  if (!kind || !url || (!kind.startsWith('cards:') && kind !== 'drafts')) return false;
  const arr = db.get(kind, []);
  let hit = false;
  const next = arr.map((v) => {
    if (v.url === url) {
      hit = true;
      return { ...v, told: 99, skipped: true };
    }
    return v;
  });
  if (hit) db.put(kind, next);
  return hit;
}
