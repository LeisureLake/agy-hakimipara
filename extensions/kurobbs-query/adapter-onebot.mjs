import fs from 'node:fs';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopbackHttpUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return LOOPBACK_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function parseSessionKey(sessionKey) {
  const raw = String(sessionKey || '').trim();
  const m = /^(?:qq:)?(group|private):(\d+)$/i.exec(raw);
  if (!m) return null;
  return {
    kind: m[1].toLowerCase(),
    id: Number(m[2]),
    idStr: m[2],
  };
}

function buildHeaders(accessToken) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  const tok = String(accessToken || '').trim();
  if (tok) headers.Authorization = `Bearer ${tok}`;
  return headers;
}

export async function callOneBot(onebotHttpUrl, accessToken, action, payload = {}, timeoutMs = 15_000) {
  if (!isLoopbackHttpUrl(onebotHttpUrl)) {
    throw new Error('OneBot HTTP 地址仅允许本机回环地址（127.0.0.1 / localhost）');
  }
  const base = String(onebotHttpUrl).trim().replace(/\/+$/, '');
  const resp = await fetch(`${base}/${action}`, {
    method: 'POST',
    redirect: 'error',
    headers: buildHeaders(accessToken),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await resp.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  if (!resp.ok) {
    throw new Error(`OneBot ${action} HTTP ${resp.status}${json?.message ? `: ${json.message}` : ''}`);
  }
  if (json && (json.status === 'failed' || (typeof json.retcode === 'number' && json.retcode !== 0))) {
    throw new Error(`OneBot ${action} 失败: ${json.wording || json.message || `retcode=${json.retcode}`}`);
  }
  return json?.data ?? json ?? { ok: true };
}

export async function sendOneBotImage({ onebotHttpUrl, accessToken = '', sessionKey, filePath = '', buffer = null }) {
  const target = parseSessionKey(sessionKey);
  if (!target) throw new Error(`不支持的 QQ 会话标识: ${sessionKey}`);
  const imgBuf = Buffer.isBuffer(buffer) ? buffer : fs.readFileSync(filePath);
  const seg = [{ type: 'image', data: { file: `base64://${imgBuf.toString('base64')}` } }];
  if (target.kind === 'group') {
    return await callOneBot(onebotHttpUrl, accessToken, 'send_group_msg', {
      group_id: target.id,
      message: seg,
    });
  }
  return await callOneBot(onebotHttpUrl, accessToken, 'send_private_msg', {
    user_id: target.id,
    message: seg,
  });
}

export async function sendOneBotText({ onebotHttpUrl, accessToken = '', sessionKey, text }) {
  const target = parseSessionKey(sessionKey);
  if (!target) throw new Error(`不支持的 QQ 会话标识: ${sessionKey}`);
  const msg = String(text || '').trim();
  if (!msg) return null;
  const seg = [{ type: 'text', data: { text: msg } }];
  if (target.kind === 'group') {
    return await callOneBot(onebotHttpUrl, accessToken, 'send_group_msg', {
      group_id: target.id,
      message: seg,
    });
  }
  return await callOneBot(onebotHttpUrl, accessToken, 'send_private_msg', {
    user_id: target.id,
    message: seg,
  });
}

export async function testOneBotConnection({ onebotHttpUrl, accessToken = '' }) {
  return await callOneBot(onebotHttpUrl, accessToken, 'get_login_info', {}, 5000);
}
