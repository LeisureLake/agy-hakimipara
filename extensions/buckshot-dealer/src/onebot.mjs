import { isIP } from 'node:net'

// Only loopback may use plaintext HTTP.
// Pin localhost so the request never depends on name resolution.
export function localEndpoint(value) {
  try {
    const u = new URL(value)
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) return null
    if (u.hostname === 'localhost') u.hostname = '127.0.0.1'
    const host = u.hostname.replace(/^\[|\]$/g, '')
    const [a, b] = host.split('.').map(Number)
    const family = isIP(host)
    const loopback = family === 4 && a === 127 || host === '::1'
    if (!loopback && u.protocol !== 'https:') return null
    if (!(loopback || family === 4 && (a === 10 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168)
      || family === 6 && /^f[cd][\da-f]{2}:/.test(host))) return null
    return u.origin + u.pathname.replace(/\/+$/, '')
  } catch { return null }
}

export function targetOf(key) {
  const match = /^(?:qq:)?(group|private):([1-9]\d*)$/.exec(key)
  if (!match || !Number.isSafeInteger(+match[2])) return null
  return match[1] === 'group' ? { group_id: +match[2] } : { user_id: +match[2] }
}

export function createOneBot(readConfig, { timeoutMs = 5000 } = {}) {
  function endpoint(override) {
    let ob
    try { ob = override ?? readConfig()?.onebot } catch { return null }
    const url = localEndpoint(ob?.httpUrl)
    if (!url) return null
    return { url, token: String(ob.httpAccessToken || ob.accessToken || '').trim() }
  }
  async function post(method, body, override, signal, budget = timeoutMs) {
    const ob = endpoint(override)
    if (!ob) throw Error('OneBot 地址不可用')
    const headers = { 'content-type': 'application/json' }
    if (ob.token) headers.authorization = 'Bearer ' + ob.token
    const limit = AbortSignal.timeout(budget)
    const response = await fetch(ob.url + '/' + method, {
      method: 'POST', headers, body: JSON.stringify(body), redirect: 'error',
      signal: signal ? AbortSignal.any([limit, signal]) : limit,
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw Error('OneBot HTTP 请求失败')
    }
    const data = await response.json()
    if (!data || (data.status != null && data.status !== 'ok') ||
        (data.retcode != null && Number(data.retcode) !== 0) ||
        (data.status !== 'ok' && data.retcode !== 0)) throw Error('OneBot 未确认成功')
    return data.data
  }
  return {
    readSelfId(ob) {
      try { return (ob ?? readConfig()?.onebot)?.selfId } catch { return undefined }
    },
    available: (key, ob) => Boolean(targetOf(key) && endpoint(ob)),
    async send(key, message, ob, signal) {
      const target = targetOf(key)
      if (!target) throw Error('无效 QQ 会话')
      return post(target.group_id ? 'send_group_msg' : 'send_private_msg', { ...target, message }, ob, signal)
    },
    async sendForward(key, nodes, ob, signal) {
      const target = targetOf(key)
      if (!target?.group_id) throw Error('无效 QQ 群聊')
      return post('send_group_forward_msg', { group_id: target.group_id, messages: nodes }, ob, signal)
    },
    async members(key, ob, signal) {
      const target = targetOf(key)
      if (!target?.group_id) return []
      return post('get_group_member_list', { ...target, no_cache: true }, ob, signal, Math.min(650, timeoutMs))
    },
  }
}

function memberRole(list, uid) {
  const item = Array.isArray(list) && list.find(m => String(m?.userId ?? m?.user_id ?? m?.id) === uid)
  return String(item?.role || item?.groupRole || '').trim().toLowerCase()
}

export async function isAdmin(ctx, uid, bot, ob, signal) {
  if (ctx.isOwner === true) return true
  if (ctx.kind !== 'group') return false
  // Leave room for HTTP fallback within the shared worker's 1200 ms hook budget.
  let timer, role
  if (typeof ctx.getGroupMembers === 'function') {
    try {
      const limit = new Promise(resolve => { timer = setTimeout(resolve, 350) })
      role = memberRole(await Promise.race([ctx.getGroupMembers(), limit]), uid)
    } catch { /* missing roles are common on the public API */ }
    finally { clearTimeout(timer) }
  }
  if (!role && bot && !signal?.aborted) {
    try { role = memberRole(await bot.members(ctx.sessionKey, ob, signal), uid) }
    catch { return false }
  }
  return role === 'owner' || role === 'admin'
}
