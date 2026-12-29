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

export function parseSessionTarget(sessionKey) {
  const m = /^(?:qq:)?(private|group):([1-9]\d{3,19})$/i.exec(String(sessionKey || '').trim());
  if (!m) return null;
  return { kind: m[1].toLowerCase(), id: m[2] };
}

export function hasDeliveryChannel(ctx = {}) {
  if (typeof ctx?.replyToCommand === 'function') return true;
  const cfg = ctx?.config || {};
  if (cfg.enableOneBotFallback === false) return false;
  return isLoopbackHttpUrl(cfg.onebotHttpUrl);
}

function buildHeaders(accessToken) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  const tok = String(accessToken || '').trim();
  if (tok) headers.Authorization = `Bearer ${tok}`;
  return headers;
}

async function callOneBotApi(onebotHttpUrl, accessToken, action, payload = {}, timeoutMs = 15_000) {
  if (!isLoopbackHttpUrl(onebotHttpUrl)) {
    throw new Error('OneBot HTTP 地址仅允许本机回环地址（127.0.0.1 / localhost）');
  }
  const base = String(onebotHttpUrl).trim().replace(/\/+$/, '');
  const response = await fetch(`${base}/${action}`, {
    method: 'POST',
    redirect: 'error',
    headers: buildHeaders(accessToken),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const rawText = await response.text();
  let json = null;
  try { json = JSON.parse(rawText); } catch {}
  if (!response.ok) {
    throw new Error(`OneBot ${action} HTTP ${response.status}`);
  }
  if (json && (json.status === 'failed' || (typeof json.retcode === 'number' && json.retcode !== 0))) {
    throw new Error(`OneBot ${action} 失败（retcode=${json.retcode ?? 'unknown'}）`);
  }
  return json?.data ?? json ?? { ok: true };
}

/**
 * 兼容官方 4.9.10 宿主的本机 OneBot HTTP 回图 / 私聊投递通道。
 * 安全边界：
 * - 仅允许本机回环地址（127.0.0.1 / localhost / ::1）；
 * - options.private === true 时严格仅向 options.userId 发送私聊，绝不降级发往群聊。
 */
export async function deliverViaOneBot(ctx, message, options = {}) {
  const cfg = ctx?.config || {};
  if (cfg.enableOneBotFallback === false) {
    throw new Error('未启用本机 OneBot 兼容回图通道');
  }
  const onebotHttpUrl = String(cfg.onebotHttpUrl || '').trim();
  const accessToken = String(cfg.onebotAccessToken || '').trim();

  const segments = [];
  if (typeof message?.image === 'string' && message.image) {
    segments.push({ type: 'image', data: { file: `base64://${message.image}` } });
  } else if (typeof message?.text === 'string' && message.text.trim()) {
    segments.push({ type: 'text', data: { text: message.text } });
  } else {
    throw new Error('回复载荷为空');
  }

  if (options.private === true) {
    const uid = String(options.userId || '').trim();
    if (!/^[1-9]\d{3,19}$/.test(uid)) {
      throw new Error('私发目标 QQ 无效');
    }
    const data = await callOneBotApi(onebotHttpUrl, accessToken, 'send_private_msg', {
      user_id: Number(uid),
      message: segments,
    });
    return { ok: true, channel: 'onebot-private', messageId: data?.message_id ?? null };
  }

  const target = parseSessionTarget(ctx?.sessionKey);
  if (!target) {
    throw new Error('无法解析目标 QQ 会话');
  }
  if (target.kind === 'group') {
    const data = await callOneBotApi(onebotHttpUrl, accessToken, 'send_group_msg', {
      group_id: Number(target.id),
      message: segments,
    });
    return { ok: true, channel: 'onebot-group', messageId: data?.message_id ?? null };
  }
  const data = await callOneBotApi(onebotHttpUrl, accessToken, 'send_private_msg', {
    user_id: Number(target.id),
    message: segments,
  });
  return { ok: true, channel: 'onebot-private', messageId: data?.message_id ?? null };
}

export async function testOneBotHttp({ onebotHttpUrl, onebotAccessToken = '' } = {}) {
  const data = await callOneBotApi(onebotHttpUrl, onebotAccessToken, 'get_login_info', {}, 5000);
  return {
    ok: true,
    userId: data?.user_id ?? null,
    nickname: data?.nickname ?? '',
  };
}
