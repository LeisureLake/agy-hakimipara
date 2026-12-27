import { rules } from './config.mjs'

const sakiko = /祥子|丰川箱子|丰川祥子|sakiko|oblivionis/i
export const isSakikoRole = role => sakiko.test(String(role))
const roles = [
  [sakiko, 'OBLIVIONIS'], [/睦|mutsumi/i, 'MORTIS'],
  [/初华|初華|uika/i, 'DOLORIS'], [/若麦|若麥|nyamu/i, 'AMORIS'],
  [/海铃|海鈴|umiri/i, 'TIMORIS'], [/哈基米/, 'HAKIMI'],
]
export function roleCode(role = '') {
  const text = role == null ? '' : String(role).trim()
  const known = roles.find(([pattern]) => pattern.test(text))
  if (known) return known[1]
  const latin = text.match(/[a-z][a-z0-9-]*/i)?.[0]
  if (latin) return latin.toUpperCase().slice(0, 14)
  // 无拉丁名的角色用稳定短码，避免把原名直接送入绘图进程。
  return text ? 'D-' + [...text].slice(0, 3).map(c => c.codePointAt(0).toString(36)).join('').toUpperCase() : 'DEALER'
}

export function voicePlanner() {
  let count = 0, last = -Infinity
  return (events, state, now, opts = {}) => {
    const voiceMoment = ['end', 'start', 'comeback', 'cut', 'lead'].find(e => events.includes(e))
    if (!voiceMoment) return null
    const allowVoice = opts.voiceEnabled === true && count < rules.voiceLimit && (
      voiceMoment === 'start' || voiceMoment === 'end' ||
      (count < rules.voiceLimit - 1 && now - last >= rules.cooldownMs)
    )
    if (allowVoice) {
      last = now
      count++
    }
    const summary = (opts.lines ?? []).map(line => String(line)
      .replace(/你查看了枪膛，本发为[实空]弹/g, '你查看了枪膛')
      .replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n').slice(0, 360)
    const winner = state.result?.winner
    const isComebackEnd = voiceMoment === 'end' && events.includes('comeback')
    const firstTime = Boolean(voiceMoment === 'start' && opts.firstTime)
    const ahead = state.dealer.hp > state.player.hp
    const cue = {
      start: firstTime ? '初见的礼貌与试探，空气渐渐紧绷' : '熟悉的对峙悄然开始，静待交锋',
      lead: ahead ? '从容占据上风，隐约透出压迫感' : '对方气势正盛，压力下仍保持镇定',
      cut: state.dealer.wireCut && state.player.wireCut
        ? '双方线路皆断，胜负一线之间，空气凝固'
        : state.dealer.wireCut
          ? '自身线路骤断，局势紧逼，仍强撑从容'
          : '对方线路骤断，步步紧逼，稳握主动',
      comeback: ahead ? '局势骤然扭转，重拾从容' : '风向突变，对方反客为主，掩住惊讶',
      end: winner === 'dealer'
        ? (isComebackEnd ? '逆势取胜，掩住释然的笑意' : '胜局已定，从容收场')
        : winner === 'player'
          ? (isComebackEnd ? '意外落败，向对方的韧性致意' : '坦然惜败，向对方致意')
          : '相持戛然而止，余韵未散',
    }[voiceMoment]
    return {
      matchId: opts.matchId, seq: opts.seq, moment: voiceMoment, events: [...new Set(events)], cue, summary,
      round: state.round, dealerCut: state.dealer.wireCut, playerCut: state.player.wireCut,
      allowVoice, voiceMoment, firstTime, dealer: state.dealer.hp, player: state.player.hp,
    }
  }
}

const ttlMs = 25000
const moments = { start: '开局', lead: '拉开差距', cut: '断线绝境', comeback: '反超', end: '终局' }

// Only a real self mention survives the non-owner slash gate in group chat.
export function canWake(ctx) {
  if (ctx.sessionKey.startsWith('wechat:')) return false
  if (ctx.isOwner === true) return true
  return ctx.kind === 'group' && String(ctx.text).trimStart().startsWith('@') &&
    Array.isArray(ctx.mentions) && ctx.mentions.some(m => m?.isSelf === true)
}

function trace(event, action) {
  try {
    event.log?.(`[buckshot-dealer/voice] ${action} 局=${event.matchId.slice(0, 8)} 序=${event.seq} 节点=${event.moment}`)
  } catch { /* 日志不可影响战报 */ }
}

// The host supplies recentUserText, not the originating message ID. Keep only
// the latest successful action per session, including a short-lived end cue.
export function createVoiceWakes({ now, schedule, cancel, onEmpty }) {
  const pending = new Map()

  function drop(key, reason) {
    const event = pending.get(key)
    if (!event) return
    pending.delete(key)
    cancel(event.timer)
    trace(event, reason)
    if (!pending.size) onEmpty()
  }

  function clear(reason, privateOnly = false) {
    for (const key of pending.keys()) {
      if (!privateOnly || key.startsWith('private:')) drop(key, reason)
    }
  }

  function register(key, ctx, plan, eligible) {
    const { matchId, seq, moment, cue } = plan
    const event = { matchId, seq, moment, cue, log: ctx.log }
    trace(event, '生成关键事件')
    if (!plan.allowVoice) {
      trace(event, eligible ? '跳过：冷却或名额限制' : '跳过：未满足唤醒条件')
      return false
    }
    // Targeted slash dispatch may remove the slash from text, leaving rawText intact.
    const raw = String(ctx.rawText ?? '').trim()
    event.text = raw.startsWith('/') ? raw : String(ctx.text).trim()
    event.expires = now() + ttlMs
    pending.set(key, event)
    event.timer = schedule(() => {
      if (pending.get(key) === event) drop(key, '过期丢弃')
    }, ttlMs)
    event.timer?.unref?.()
    trace(event, '登记并放行唤醒')
    return true
  }

  function consume(key, room, ctx) {
    const event = pending.get(key)
    if (!event) return
    if (now() >= event.expires) return drop(key, '过期丢弃')
    if (room ? room.matchId !== event.matchId || room.seq !== event.seq : event.moment !== 'end') {
      return drop(key, '换局或行动已更新，丢弃')
    }
    if (ctx.reason && !/^(?:bootstrap|private|atMention|nameMention|direct|anyMessage|speaker|keyword|question|probability)(?:[:@]|$)/.test(ctx.reason)) return
    if (ctx.recentUserText != null) {
      const recent = String(ctx.recentUserText).trim()
      if (recent !== event.text && !recent.endsWith('\n' + event.text)) return
    }
    drop(key, '命中 onBeforeWake，消费并注入')
    // Only fixed game cues enter the prompt. Never interpolate a report, template or user text.
    const extraPrompt = `【庄家轮盘·${moments[event.moment]}】${event.cue}。按当前角色卡人设和语音语言要求，以庄家口吻给一句简短氛围调侃。先调用一次 qq_speak 发语音（不传 throughSeq）；若语音成功且未降级，再串行调用一次 qq_send_message 发一句同氛围中文短播报（外语语音配自然中文翻译，中文语音换措辞呼应，二十字以内，传本轮 throughSeq）；若无法发语音且未自动降级文字，直接用 qq_send_message 发这句中文短播报。严禁复述战报数值、道具操作或未公开信息，勿用普通回复或标签代替发送工具，完成后仅输出「。」收尾。`
    return { skip: false, extraPrompt: extraPrompt.slice(0, 500) }
  }

  return { register, consume, drop, clear, get size() { return pending.size } }
}
