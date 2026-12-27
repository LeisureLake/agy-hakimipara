// Data URIs are shared by the member list and star map. Keep at most
// 128 entries and four million encoded characters, including failed lookups.
const memAvatarDataUriCache = new Map();
const memAvatarInFlightMap = new Map();
const memAvatarRetryAt = new Map();
const memAvatarWaiters = [];
let memAvatarChars = 0;
let memAvatarActive = 0;

function forgetMemAvatar(uid) {
  memAvatarChars -= memAvatarDataUriCache.get(uid)?.length || 0;
  memAvatarDataUriCache.delete(uid);
  memAvatarRetryAt.delete(uid);
}

function readMemAvatar(uid) {
  const value = memAvatarDataUriCache.get(uid);
  if (value === 'ERR' && Date.now() >= memAvatarRetryAt.get(uid)) {
    forgetMemAvatar(uid);
    return;
  }
  if (value) {
    memAvatarDataUriCache.delete(uid);
    memAvatarDataUriCache.set(uid, value);
  }
  return value;
}

function cacheMemAvatar(uid, value) {
  forgetMemAvatar(uid);
  const budget = 4 * 1024 * 1024;
  if (value.length > budget) return;
  while (memAvatarDataUriCache.size && (memAvatarDataUriCache.size >= 128 || memAvatarChars + value.length > budget)) {
    forgetMemAvatar(memAvatarDataUriCache.keys().next().value);
  }
  if (value === 'ERR') memAvatarRetryAt.set(uid, Date.now() + 30000);
  memAvatarDataUriCache.set(uid, value);
  memAvatarChars += value.length;
}

async function requestMemAvatar(uid) {
  if (memAvatarActive >= 6) await new Promise(resolve => memAvatarWaiters.push(resolve));
  else memAvatarActive++;
  let value = 'ERR';
  try {
    const r = await api('/api/memory-v2/avatar?uid=' + encodeURIComponent(uid) + '&format=json');
    if (r?.ok && typeof r.dataUri === 'string' && r.dataUri) value = r.dataUri;
  } catch {
    // Keep the initial until the next retry window.
  } finally {
    const next = memAvatarWaiters.shift();
    if (next) next();
    else memAvatarActive--;
  }
  cacheMemAvatar(uid, value);
  return value;
}

function fetchMemAvatarDataUriMcp(uid) {
  const id = String(uid || '').trim();
  if (!id) return Promise.resolve('ERR');
  const cached = readMemAvatar(id);
  if (cached) return Promise.resolve(cached);
  if (!memAvatarInFlightMap.has(id)) {
    const task = requestMemAvatar(id).finally(() => memAvatarInFlightMap.delete(id));
    memAvatarInFlightMap.set(id, task);
  }
  return memAvatarInFlightMap.get(id);
}
function applyResolvedAvatarToImg(img, val) {
  if (!img || !img.isConnected) return;
  if (!val || val === 'ERR') {
    img.style.display = 'none';
    if (img.nextElementSibling) img.nextElementSibling.style.display = '';
  } else {
    img.src = val;
    img.style.display = 'block';
    if (img.nextElementSibling) img.nextElementSibling.style.display = 'none';
  }
}
function loadAvatarViaMcpProxy(img, uid) {
  if (!uid || !img || !img.isConnected) return;
  const cached = readMemAvatar(uid);
  if (cached) {
    applyResolvedAvatarToImg(img, cached);
    return;
  }
  void fetchMemAvatarDataUriMcp(uid).then((val) => {
    if (img.dataset.avatarUid === uid) applyResolvedAvatarToImg(img, val);
  });
}
function bindAvatarFallbacks(root) {
  if (!root) return;
  const isMcp = Boolean(window.__CAT_SIDECAR__?.mcpApp);
  root.querySelectorAll('img[data-avatar-fb]').forEach((img) => {
    const uid = String(img.dataset.avatarUid || '').trim();
    if (isMcp && uid) {
      loadAvatarViaMcpProxy(img, uid);
      return;
    }
    if (img.dataset.avatarBound) return;
    img.dataset.avatarBound = '1';
    img.addEventListener('error', () => {
      if (uid && !img.dataset.mcpTried) {
        img.dataset.mcpTried = '1';
        loadAvatarViaMcpProxy(img, uid);
        return;
      }
      img.style.display = 'none';
      if (img.nextElementSibling) img.nextElementSibling.style.display = '';
    });
  });
}
// 作用域解析、时间格式化与画像归并纯函数已拆至 public/views/memory-formatters.js
function renderMemAvatarHtml(uid, nickname, large = false, profile = null) {
  const initial = Array.from(String(nickname || uid || '?').trim())[0]?.toUpperCase() || '?';
  const rawUid = memAvatarUid(uid, profile);
  const cls = large ? 'mem-avatar-wrap is-lg' : 'mem-avatar-wrap';
  if (/^\d{5,12}$/.test(rawUid)) {
    const cached = readMemAvatar(rawUid);
    if (cached && cached !== 'ERR') {
      return `<div class="${cls}"><img class="mem-avatar-img" src="${cached}" alt="" data-avatar-fb data-avatar-uid="${esc(rawUid)}"><span style="display:none">${esc(initial)}</span></div>`;
    }
    if (window.__CAT_SIDECAR__?.mcpApp) {
      return `<div class="${cls}"><img class="mem-avatar-img" src="" alt="" data-avatar-fb data-avatar-uid="${esc(rawUid)}" style="display:none"><span>${esc(initial)}</span></div>`;
    }
    const src = `/api/memory-v2/avatar?uid=${encodeURIComponent(rawUid)}`;
    return `<div class="${cls}"><img class="mem-avatar-img" src="${src}" alt="" data-avatar-fb data-avatar-uid="${esc(rawUid)}"><span style="display:none">${esc(initial)}</span></div>`;
  }
  return `<div class="${cls}"><span>${esc(initial)}</span></div>`;
}
