export function createDelivery({ bot, draw, enabled }) {
  const queues = new Map()
  const jobs = new Set()

  function publish({ key, ob, frames = [], log, current = () => true,
    forwardText, directText, senderName = '庄家', senderUin = '10000' }) {
    const text = forwardText || directText
    if (!frames.length && !text) return false
    if (!bot?.available(key, ob)) {
      if (text) log?.('恶魔轮盘 OneBot 不可用，无法主动发送战报')
      return false
    }
    const queue = queues.get(key) ?? { depth: 0 }
    if (queue.depth >= 16 || jobs.size >= 128) {
      log?.('恶魔轮盘投递队列已满')
      return false
    }
    const busy = queue.depth >= 6 || jobs.size >= 32
    if (busy) {
      log?.('恶魔轮盘媒体繁忙，已保留文字战报')
      if (!text) return false
      frames = []
    }
    // Reports own their text even after a fast resign or restart. Only
    // standalone images can become obsolete when the table changes.
    const controller = new AbortController()
    const { signal } = controller
    const valid = () => !signal.aborted && enabled() && (Boolean(text) || current())
    async function send() {
      const segments = text ? [{ type: 'text', data: { text } }] : []
      for (const frame of frames) {
        if (!valid()) return false
        try {
          const jpg = await draw(frame, signal)
          if (!jpg?.startsWith('/9j/')) throw Error('不是 JPEG')
          segments.push({ type: 'image', data: { file: 'base64://' + jpg } })
        } catch {
          if (signal.aborted) return false
          log?.('恶魔轮盘渲染失败，已保留文字战报')
        }
      }
      if (!valid() || !segments.length) return false
      if (forwardText) {
        const name = senderName || '庄家'
        const uin = /^[1-9]\d*$/.test(senderUin) ? String(senderUin) : '10000'
        const nodes = segments.map(segment => ({
          type: 'node', data: { name, uin, content: [segment] },
        }))
        try {
          await bot.sendForward(key, nodes, ob, signal)
          return true
        } catch {
          if (!valid()) return false
          log?.('恶魔轮盘合并转发失败，降级发送普通消息')
        }
      }
      await bot.send(key, segments, ob, signal)
      return true
    }

    jobs.add(controller)
    queues.set(key, queue)
    queue.depth++
    queue.done = Promise.resolve(queue.done).then(send).catch(() => {
      log?.(text ? '恶魔轮盘战报发送失败' : '恶魔轮盘发图失败，已保留文字战报')
      return false
    }).finally(() => {
      jobs.delete(controller)
      if (--queue.depth === 0 && queues.get(key) === queue) queues.delete(key)
    })
    return queue.done
  }

  function clear() {
    for (const job of jobs) job.abort()
    queues.clear()
  }
  return { publish, clear }
}
