import { options, persona } from './settings.mjs'
import { createDelivery } from './delivery.mjs'
import { isAdmin } from './onebot.mjs'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { aliases, stripLeadMeta, detectSlashTypo, parseCommands, itemList, rules } from './config.mjs'
import { createMatch, dealerView, snapshot } from './game-engine.mjs'
import { decide } from './dealer-ai.mjs'
import { canWake, createVoiceWakes, isSakikoRole, voicePlanner } from './voice-bridge.mjs'
import { render } from './render.mjs'

const pass = { block: false }
const comboActions = new Set(['cig', 'magnifier', 'beer', 'saw', 'cuffs', 'other', 'self'])
const say = (reply, historySummary = '') => historySummary
  ? ({ block: true, reply, recordToHistory: true, recordUserMessage: false, historySummary })
  : ({ block: true, reply, recordToHistory: false })
const buildHistorySummary = (state, events = []) => {
  const { winner, reason } = state.result || {}
  const comeback = events.includes('comeback')
  const resultText = winner === 'player'
    ? (comeback ? '玩家逆转翻盘击败了庄家' : '玩家击败了庄家')
    : winner === 'dealer'
      ? (comeback ? '庄家逆转翻盘击败了玩家' : `庄家击败了玩家（原因：${reason}）`)
      : `对局提前中止（${reason}）`
  return `【恶魔轮盘·剧目结算】共${state.round}轮，${resultText}（终局 庄家${state.dealer.hp}血 vs 玩家${state.player.hp}血）。`.slice(0, 200)
}
const sakikoBusyLines = [
  '今宵的剧目尚未落幕，闲话请留到谢幕之后吧（发 /射击庄家、/射击自己 或 /规则 继续，想离席请发 /认输）',
  '幕布既已拉开，便没有中途离席的道理。请回到您的位置，发 /射击庄家 或 /射击自己',
  '眼下正是余兴正酣的时刻，琐事稍后再议。轮到您出手了（发 /战局 查看桌面，或 /认输 散场）',
  '忘却的舞台上不容分心，有话等这一幕落幕再谈吧（发送 /射击庄家、/射击自己 或 /认输）',
]
const genericBusyLines = [
  '今宵这出戏还没演完，闲话等落幕后再聊吧（发 /射击庄家、/射击自己 或 /认输）',
  '舞台正酣，稍后再叙。请发 /射击庄家、/射击自己 或 /战局 继续',
]
function inGameBusyReply(room) {
  const pool = isSakikoRole(room.role) ? sakikoBusyLines : genericBusyLines
  const line = pool[room.busyIdx % pool.length]
  room.busyIdx += 1
  return line
}
const groupKey = key => String(key).replace(/^qq:/, '')
const guide = [
  '【恶魔轮盘 · 游戏规则】双方各 6 血，你先手。',
  '首轮无道具热身；第 2 轮起每次换弹各发 4 件道具（最多持 6 格，满格按序溢出丢弃）。空弹打自己保留回合，开枪打空弹仓后新一轮由你先手。跌至 ≤2 血起搏器剪断电缆，永久禁回血。',
  '支持连招（最多 8 步）：/手铐 /手锯 /放大镜 或 /香烟/手锯/射击庄家。',
  '道具：/放大镜 验当前这 1 发｜/啤酒 退掉当前这 1 发｜/手锯 下枪实弹 2 伤（未开枪前退弹保留）｜/手铐 跳过庄家下回合（庄家下次行动后冷却，换弹不保留手铐）｜/香烟 回 1 血（满血或断线时仍消耗 1 盒，不回血）。',
  '开局：/恶魔轮盘 或 /开始游戏。私聊限机器人管理员，群聊按设置直接发送或 @ 我。',
  '指令：/射击庄家｜/射击自己｜/战局｜/规则｜/认输；管理员可 /终止轮盘。',
].join('\n')

function loadSeen(seenFile) {
  if (!seenFile) return new Set()
  try {
    const arr = JSON.parse(fs.readFileSync(seenFile, 'utf8'))
    return new Set(Array.isArray(arr) ? arr.map(String) : [])
  } catch { return new Set() }
}

function saveSeen(seenFile, seen) {
  if (!seenFile) return
  try { fs.writeFileSync(seenFile, JSON.stringify([...seen])) } catch {}
}

function status(s, actor) {
  const panel = (who, label) => `${label} ${s[who].hp}血${s[who].wireCut ? '（断线）' : ''} · ${itemList(s[who].items)}`
  return [`第${s.round}轮` + (s.saw ? ' · 已锯短' : '') +
    (s.cuffed ? ' · 庄家被铐' : s.cooling ? ' · 手铐冷却' : ''),
    panel('dealer', actor.dealer === actor.title ? actor.title : actor.title + '·' + actor.dealer), panel('player', actor.player), '轮到' + actor.player + '行动'].join('\n')
}

export function createPlugin({ rand, onMatchEnd, now = Date.now, draw = render,
  schedule = setTimeout, cancel = clearTimeout, seenFile = '', bot, readRole = () => '',
  enabled = () => true, onActivity = () => {}, deliver } = {}) {
  const active = new Map(), outbox = new Map()
  const wakes = createVoiceWakes({ now, schedule, cancel, onEmpty: () => {
    if (!active.size) onActivity(false)
  } })
  const seen = loadSeen(seenFile)
  const delivery = deliver ?? createDelivery({ bot, draw, enabled })
  let closed = false

  function clearTimers(room) {
    if (room.timer != null) cancel(room.timer)
    if (room.reminder != null) cancel(room.reminder)
    room.timer = room.reminder = null
    room.generation++
  }
  function finish(key, room, keepEnd = false) {
    clearTimers(room)
    if (!keepEnd) wakes.drop(key, '清桌丢弃')
    active.delete(key)
    if (!active.size && !wakes.size) onActivity(false)
  }
  function clear() {
    wakes.clear('停用或清桌丢弃')
    for (const room of active.values()) clearTimers(room)
    active.clear()
    outbox.clear()
    delivery.clear()
    onActivity(false)
  }
  function dispose() {
    closed = true
    clear()
  }
  // Store only text, never commands. A completion owns exactly its batch,
  // even if another match times out in the same session while it is sending.
  function remember(key, entry) {
    const entries = outbox.get(key) ?? new Set()
    entries.add(entry)
    outbox.delete(key)
    outbox.set(key, entries)
    if (outbox.size > 256) outbox.delete(outbox.keys().next().value)
    return entry
  }
  function ready(key) {
    return [...(outbox.get(key) ?? [])].filter(entry => !entry.pending)
  }
  function acknowledge(key, batch) {
    const entries = outbox.get(key)
    if (!entries) return
    for (const entry of batch) entries.delete(entry)
    if (!entries.size) outbox.delete(key)
  }
  function track(key, batch, deliveryResult) {
    for (const entry of batch) entry.pending = true
    Promise.resolve(deliveryResult).catch(() => false).then(sent => {
      if (sent) acknowledge(key, batch)
      else for (const entry of batch) entry.pending = false
    })
  }
  async function announce(key, room, text) {
    const forward = key.startsWith('group:') && room.cfg.forwardCard
    return delivery.publish({ key, ob: room.ob, log: room.log, frames: [],
      senderName: room.actor.dealer, senderUin: room.senderUin,
      ...(forward ? { forwardText: text } : { directText: text }) })
  }
  function expire(key, room, proactive = false) {
    if (active.get(key) !== room || now() < room.deadline) return
    finish(key, room)
    const out = room.match.act('timeout')
    const notice = {
      text: room.actor.describe(out.lines.join('\n')) + '\n本局已清桌。',
      historySummary: buildHistorySummary(out.state, out.events),
    }
    remember(key, notice)
    if (proactive && bot?.available(key, room.ob)) {
      track(key, [notice], announce(key, room, notice.text))
    }
  }
  function arm(key, room) {
    clearTimers(room)
    const generation = room.generation
    room.deadline = now() + room.period
    const current = () => active.get(key) === room && room.generation === generation
    function timeout() {
      if (!current()) return
      if (!enabled()) return clear()
      const left = room.deadline - now()
      if (left <= 0) return expire(key, room, true)
      room.timer = schedule(timeout, left)
      room.timer?.unref?.()
    }
    timeout()
    const lead = room.cfg.reminderSec * 1000
    if (!lead || lead >= room.period) return
    room.reminder = schedule(() => {
      if (!current() || now() >= room.deadline) return
      if (!enabled()) return clear()
      const left = Math.ceil((room.deadline - now()) / 1000)
      void announce(key, room, room.actor.player + '，还剩 ' + left + ' 秒，请 /射击庄家 或 /射击自己。')
    }, room.period - lead)
    room.reminder?.unref?.()
  }

  async function onMessage(ctx) {
    if (closed) return pass
    const uid = String(ctx.userId ?? '').trim()
    const key = groupKey(ctx.sessionKey)
    const group = ctx.kind === 'group' && /^(?:wechat:)?group:[1-9]\d*$/.test(key)
    const priv = ctx.kind === 'private' && ctx.isOwner === true &&
      /^(?:wechat:)?private:[1-9]\d*$/.test(key) && key.split(':').at(-1) === uid
    if ((!group && !priv) || !uid) return pass
    const cfg = options(ctx.config)
    if (!cfg.voice) wakes.drop(key, '语音关闭丢弃')
    if (priv && !cfg.allowOwnerPrivate) return pass
    const actions = parseCommands(ctx.text, ctx.rawText, { requireSlash: cfg.requireSlash, mentions: ctx.mentions })
    const action = actions[0]
    const directed = priv || ctx.quoteTargetIsSelf === true || ctx.mentions?.some(m => m?.isSelf)
    const bypass = ctx.isOwner === true && action === 'abort' && actions.length === 1
    if (group && !directed && !bypass && (cfg.requireReplyToBot || ctx.mentions?.length)) return pass
    let room = active.get(key)
    const ob = ctx.onebot ?? ctx.config?.onebot
    const senderUin = ctx.selfId || ob?.selfId || room?.senderUin ||
      (group && action && cfg.forwardCard && bot?.readSelfId?.(ob)) || '10000'
    function report(original, frames = [], { narration = null, summary = '', release = false, committed = false } = {}) {
      const batch = action ? ready(key) : []
      let text = original
      if (batch.length) {
        text = [...batch.map(entry => entry.text), text].filter(Boolean).join('\n')
        const notice = batch.find(entry => entry.historySummary)
        if (!summary && notice) {
          summary = notice.historySummary
          delete notice.historySummary
        }
      }
      const result = say(text, summary)
      let accepted = false
      const endpoint = ob ?? room?.ob
      const forward = group && key.startsWith('group:') && cfg.forwardCard && bot?.available(key, endpoint)
      if ((outbox.get(key)?.size ?? 0) < 16 && (forward || release || frames.length || narration)) {
        const actor = room?.actor ?? persona(cfg)
        const completed = Boolean(room?.match.current.state.result)
        const current = () => !closed && (completed ? !active.has(key) : active.get(key) === room)
        accepted = delivery.publish({ key, ob: endpoint, log: ctx.log, current, narration,
          senderName: actor.dealer, senderUin,
          forwardText: forward ? text : undefined,
          directText: release && !forward ? text : undefined,
          frames: cfg.images ? frames.map(frame => ({ ...frame, code: actor.code })) : [] })
      }
      if ((forward || release) && accepted) {
        delete result.reply
        if (committed) batch.push(remember(key, { text: original }))
        if (batch.length) track(key, batch, accepted)
      } else if (batch.length) {
        // The host takes ownership of the synchronous text reply.
        acknowledge(key, batch)
      }
      if (release) result.block = false
      return result
    }
    if (!action) {
      const suggestion = detectSlashTypo(ctx.text, ctx.rawText, { mentions: ctx.mentions })
      if (suggestion) return report('检测到多余的 /，请用单斜杠发送，例如：' + suggestion)
      const cur = active.get(key)
      if (!cur || cur.uid !== uid || !directed || cfg.suppression === 'off') return pass
      // Leave other commands (including a simultaneous PVP game) entirely alone.
      const text = stripLeadMeta(ctx.text, ctx.mentions) || stripLeadMeta(ctx.rawText, ctx.mentions)
      if (parseCommands(text, '', { requireSlash: false }).length) return pass
      if (/^(?:[/.]|决斗|恶魔轮盘|轮盘)/.test(text) ||
          /^(?:接战|拒绝|取消决斗|同意取消|使用道具|打他|打自己|认输|战局|催一下|规则|道具|道具说明|终止决斗|饮料|锯子|手铐|华子|逆转)$/.test(text)) return pass
      expire(key, cur)
      if (!active.has(key)) return pass
      if (priv || now() - cur.lastBusyReply >= 15000) {
        cur.lastBusyReply = now()
        return report(inGameBusyReply(cur))
      }
      return { block: true, recordToHistory: false }
    }
    if (room) expire(key, room)
    room = active.get(key)
    if (!room && (action !== 'start' || actions.length > 1) &&
        ready(key).length) {
      return report('')
    }
    if (actions.length > 1) {
      if (actions.length > 8) return report('连招最多 8 步，请拆分发送')
      if (actions.some(a => !comboActions.has(a))) return report('连招只能使用道具或射击，其他指令请单独发送')
      if (!room) return report('请先单独发送 /恶魔轮盘 开局，再使用连招')
      if (uid !== room.uid) return pass
      if (room.match.current.state.turn !== 'player') return report('请轮到你行动时再使用连招')
    }
    if (action === 'rules') return report(guide)
    let out
    let firstTime = false
    if (action === 'start') {
      if (room) return report(priv ? '当前会话已有一局，请等本局结束' : '本群已有一局，请等本局结束')
      firstTime = !seen.has(uid)
      if (firstTime) { seen.add(uid); saveSeen(seenFile, seen) }
      const seconds = cfg.turnTimeoutSec
      const match = createMatch({ rand, onMatchEnd: result => onMatchEnd?.({ ...result, key, userId: uid }) })
      const role = ctx.roleName || readRole(key)
      room = { uid, role, senderUin, log: ctx.log, match, matchId: randomUUID(), seq: 0, period: seconds * 1000,
        plan: voicePlanner(), lastStatus: -Infinity, busyIdx: 0, lastBusyReply: -Infinity, generation: 0,
        actor: persona(cfg, role), ob, cfg }
      active.set(key, room)
      onActivity(true)
      out = match.current
    } else {
      if (!room) return pass
      if (action === 'status') {
        const current = room.match.current.state
        if (now() - room.lastStatus >= rules.statusMs) {
          room.lastStatus = now()
          return report(status(current, room.actor), [snapshot(current), snapshot(current, 'defib')])
        }
        return report(status(current, room.actor))
      }
      if (action === 'abort') {
        const previousConfig = room.cfg
        const admin = await isAdmin(ctx, uid, bot, ob ?? room.ob, ctx.signal)
        if (ctx.signal?.aborted) return pass
        expire(key, room)
        if (active.get(key) !== room) return report('原对局已结束')
        if (!admin) return report('只有机器人管理员、群主或群管理员可以终止轮盘')
        // A settings update can disable voice while the member lookup is pending.
        if (room.cfg !== previousConfig && !room.cfg.voice) cfg.voice = false
      } else if (uid !== room.uid) return pass
      out = room.match.act(action)
      if (out.error) return report(out.error)
    }

    const lines = [], events = [], frames = []
    let hpChanged = false, usedItem = false, fired = false
    function collect(out, move) {
      usedItem ||= Object.hasOwn(rules.items, move)
      fired ||= move === 'self' || move === 'other'
      lines.push(...out.lines)
      events.push(...out.events)
      hpChanged ||= !!out.hpChanged
      if (out.loaded) frames.push(snapshot(out.state))
    }
    collect(out, action)
    for (let i = 1; i < actions.length; i++) {
      if (out.state.result || out.state.turn !== 'player') {
        lines.push(out.state.result ? '对局已结束，后续指令未执行' : '回合已移交庄家，后续指令未执行')
        break
      }
      const next = room.match.act(actions[i])
      if (next.error) {
        lines.push(`第${i + 1}步「${aliases[actions[i]][0]}」未执行：${next.error}，后续指令已中止`)
        break
      }
      out = next
      collect(out, actions[i])
    }
    for (let n = 0; !out.state.result && out.state.turn !== 'player'; n++) {
      const move = n >= 64 ? 'abort' : decide(dealerView(out.state), rand)
      out = room.match.act(move)
      if (n >= 64) {
        out.lines = ['庄家行动超出安全上限，本局中止']
      }
      collect(out, move)
    }
    const s = out.state
    const actor = room.actor
    wakes.drop(key, action === 'start' ? '换局丢弃' : s.result ? '终局清理丢弃' : '行动更新丢弃')
    const eligible = cfg.voice && canWake(ctx)
    const narration = room.plan(events, s, now(), { firstTime, lines,
      voiceEnabled: eligible, matchId: room.matchId, seq: ++room.seq })
    const release = cfg.voice && narration && wakes.register(key, ctx, narration, eligible)
    const dialogue = []
    if (action === 'start') dialogue.push(actor.line('opening', s.round))
    if (usedItem) dialogue.push(actor.line('item', s.round))
    if (fired) dialogue.push(actor.line('shot', s.round))
    if (s.result?.winner) dialogue.push(actor.line(s.result.winner === 'dealer' ? 'win' : 'loss', s.round))
    const reportLines = lines.map(actor.describe)
    for (const line of dialogue.filter(Boolean)) reportLines.push(actor.dealer + '「' + line + '」')
    room.cfg = cfg
    room.ob = ob ?? room.ob
    room.senderUin = senderUin
    if (s.result) finish(key, room, release)
    else {
      arm(key, room)
      reportLines.push(status(s, actor))
      if (action === 'start') {
        const send = group && cfg.requireReplyToBot ? '请 @ 我发' : '发'
        reportLines.push((firstTime ? '初次入席？' : '') + '每次行动限 ' + room.period / 1000 + ' 秒，' + send + '「/规则」查看道具说明')
      }
    }
    if (!out.loaded && !s.result) frames.push(snapshot(s))
    if (hpChanged || s.result) frames.push(snapshot(s, 'defib'))
    return report(reportLines.join('\n'), frames, {
      committed: true, narration, release, summary: s.result ? buildHistorySummary(s, events) : '',
    })
  }

  function onBeforeWake(ctx = {}) {
    const key = groupKey(ctx.sessionKey)
    const room = active.get(key)
    if (room) expire(key, room, true)
    if (wakes.size) {
      if (ctx.config && !options(ctx.config).voice) wakes.drop(key, '语音关闭丢弃')
      const wake = wakes.consume(key, active.get(key), ctx)
      if (wake) return wake
    }
    return { skip: active.has(key) && (ctx.config?.suppression ?? room.cfg.suppression) !== 'off' }
  }

  function onConfigChange({ config }) {
    const cfg = options(config)
    if (!cfg.voice) wakes.clear('语音关闭丢弃')
    else if (!cfg.allowOwnerPrivate) wakes.clear('关闭私聊丢弃', true)
    for (const [key, room] of active) {
      if (key.includes('private:') && !cfg.allowOwnerPrivate) finish(key, room)
      else room.cfg = cfg
    }
  }
  return { hooks: { onMessage, onBeforeWake }, onConfigChange, clear, dispose }
}
