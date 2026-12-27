import { randomInt } from 'node:crypto'
import { rules, aliases, name, itemList } from './config.mjs'

function weighted(entries, rand) {
  let n = rand(entries.reduce((sum, [, w]) => sum + w, 0))
  for (const [value, w] of entries) if ((n -= w) < 0) return value
  throw new RangeError('权重或随机数越界')
}

export function buildChamber(round, rand = randomInt) {
  const size = round === 1 ? 3 + rand(2) : Number(weighted(Object.entries(rules.chambers), rand))
  const live = round === 1
    ? size - 2
    : Number(weighted(Object.entries(rules.liveWeights[size]), rand))
  const shells = Array.from({ length: size }, (_, i) => i < live ? 'live' : 'blank')
  for (let i = size - 1; i > 0; i--) {
    const j = rand(i + 1)
    ;[shells[i], shells[j]] = [shells[j], shells[i]]
  }
  return { shells, live, blank: size - live }
}

export function dealItems(held, rand = randomInt) {
  const drawn = []
  for (let i = 0; i < rules.deal; i++) {
    const pool = Object.entries(rules.items).filter(([id]) =>
      drawn.filter(x => x === id).length < rules.duplicates)
    drawn.push(weighted(pool, rand))
  }
  const room = Math.max(0, rules.capacity - held.length)
  const received = drawn.slice(0, room)
  return { items: held.concat(received), received, discarded: drawn.slice(room) }
}

const sides = ['dealer', 'player']
const opposite = who => who === 'player' ? 'dealer' : 'player'
const fresh = () => ({ hp: rules.hp, wireCut: false, items: [] })
const label = shell => shell === 'live' ? '实弹' : '空弹'

function reload(s, rand, lines) {
  const { shells, live, blank } = buildChamber(++s.round, rand)
  Object.assign(s, { shells, initial: { live, blank }, ejectedShells: [], saw: false, dealerPeek: null })
  lines.push(`第${s.round}轮装填 ${live}实 ${blank}空`)
  if (s.round === 1) return
  for (const who of sides) {
    const deal = dealItems(s[who].items, rand)
    s[who].items = deal.items
    lines.push(`${name[who]}获得 ${itemList(deal.received)}` +
      (deal.discarded.length ? `，溢出丢弃 ${itemList(deal.discarded)}` : ''))
  }
}

export function newMatch(rand = randomInt) {
  const state = {
    player: fresh(), dealer: fresh(), round: 0, turn: 'player', cuffed: null,
    cooling: false, leadSide: null, maxDeficit: { player: 0, dealer: 0 },
    comebackSeen: { player: false, dealer: false }, result: null,
  }
  const lines = ['庄家入座。你先手，发送「/射击庄家」或「/射击自己」。']
  reload(state, rand, lines)
  return { state, lines, events: ['start'], loaded: true }
}

// 只从公开记录计算余量。禁止用剩余弹序、玩家动作日志构造决策输入。
export function counts(s) {
  const left = { ...s.initial }
  for (const shell of s.ejectedShells) left[shell]--
  return left
}
export function dealerView(s) {
  return { ...counts(s), known: s.dealerPeek, hp: s.dealer.hp, cut: s.dealer.wireCut,
    rivalHp: s.player.hp, items: [...s.dealer.items], saw: s.saw, canCuff: !s.cuffed && !s.cooling }
}

export function snapshot(s, mode = 'table') {
  const { live, blank } = s.initial
  return { mode, player: structuredClone(s.player), dealer: structuredClone(s.dealer),
    saw: s.saw, casings: s.ejectedShells.slice(-rules.maxVisibleCasings),
    load: s.ejectedShells.length ? [] : [...Array(live).fill('live'), ...Array(blank).fill('blank')] }
}

function itemError(s, id) {
  const me = s[s.turn]
  if (!Object.hasOwn(rules.items, id)) return '行动无效'
  if (!me.items.includes(id)) return '没有' + aliases[id][0]
  if (id === 'cig' && !me.wireCut && me.hp >= rules.hp) return '已满血，香烟保留'
  if (id === 'saw' && s.saw) return '枪管已锯短'
  if (id === 'cuffs' && s.cuffed) return '对方已被铐住'
  if (id === 'cuffs' && s.cooling) return '手铐冷却中，须间隔一个回合'
}

function changeTurn(s, lines) {
  if (s.cuffed) {
    lines.push(name[s.cuffed] + '跳过本回合，手铐解开')
    s.cuffed = null
    s.cooling = true
  } else {
    s.cooling = false
    s.turn = opposite(s.turn)
  }
}

function checkLead(s, events, lines) {
  const diff = s.player.hp - s.dealer.hp
  if (diff < 0) s.maxDeficit.player = Math.max(s.maxDeficit.player, -diff)
  if (diff > 0) s.maxDeficit.dealer = Math.max(s.maxDeficit.dealer, diff)
  if (diff > 0 && s.maxDeficit.player >= 2 && !s.comebackSeen.player) {
    s.comebackSeen.player = true
    events.push('comeback')
  } else if (diff < 0 && s.maxDeficit.dealer >= 2 && !s.comebackSeen.dealer) {
    s.comebackSeen.dealer = true
    events.push('comeback')
  }
  if (Math.abs(diff) >= 3) {
    const leader = diff > 0 ? 'player' : 'dealer'
    if (s.leadSide !== leader) {
      s.leadSide = leader
      events.push('lead')
      lines.push((leader === 'player' ? '你' : '庄家') + '领先至少 3 血')
    }
  }
}

export function step(state, action, rand = randomInt) {
  const reject = error => ({ state, error, lines: [error], events: [] })
  if (state.result) return reject('本局已结束')
  const s = structuredClone(state)
  const who = s.turn, me = s[who], rival = opposite(who)
  const lines = [], events = []
  const out = { state: s, lines, events, loaded: false }
  function finish(winner, reason) {
    s.result = { winner, reason, round: s.round, playerHp: s.player.hp, dealerHp: s.dealer.hp }
    if ((winner === 'player' || winner === 'dealer') && s.maxDeficit[winner] >= 2 && !s.comebackSeen[winner]) {
      s.comebackSeen[winner] = true
      events.push('comeback')
    }
    lines.push(reason + (winner ? '，' + name[winner] + '获胜' : '，本局无胜负'))
    events.push('end')
    return out
  }
  if (action === 'resign') return finish('dealer', '你认输了')
  if (action === 'abort') return finish(null, '管理员终止轮盘')
  if (action === 'timeout') return finish(rival, name[who] + '行动超时')
  const shooting = action === 'self' || action === 'other'
  if (!shooting) {
    const error = itemError(s, action)
    if (error) return reject(error)
    me.items.splice(me.items.indexOf(action), 1)
    switch (action) {
      case 'cig':
        if (me.wireCut) lines.push('线路已剪断，香烟无效，空耗 1 盒香烟')
        else {
          out.hpChanged = true
          me.hp++
          lines.push(name[who] + '使用香烟，回复 1 血')
          checkLead(s, events, lines)
        }
        break
      case 'magnifier':
        if (who === 'dealer') {
          s.dealerPeek = s.shells[0]
          lines.push('庄家砸碎放大镜看了一眼枪膛……')
        } else lines.push('你查看了枪膛，本发为' + label(s.shells[0]))
        break
      case 'saw':
        s.saw = true
        lines.push(name[who] + '锯短了枪管')
        break
      case 'cuffs':
        s.cuffed = rival
        lines.push(name[who] + '铐住了' + name[rival])
        break
    }
    if (action !== 'beer') return out
  }

  const shell = s.shells.shift()
  s.ejectedShells.push(shell)
  s.dealerPeek = null
  if (shooting) {
    const target = action === 'self' ? who : rival
    const victim = s[target]
    const damage = shell === 'live' ? (s.saw ? 2 : 1) : 0
    s.saw = false
    lines.push(`${name[who]}朝${who === target ? '自己' : name[target]}开枪，${label(shell)}` +
      (damage ? `，扣 ${damage} 血` : ''))
    out.hpChanged = damage > 0
    victim.hp = Math.max(0, victim.hp - damage)
    if (damage === 2) events.push('critical')
    if (victim.hp <= rules.cut && !victim.wireCut) {
      victim.wireCut = true
      lines.push(name[target] + '的起搏器线路被剪断')
      events.push('cut')
    }
    checkLead(s, events, lines)
    if (!victim.hp) return finish(opposite(target), name[target] + '出局')
    if (s.shells.length && (action !== 'self' || damage)) changeTurn(s, lines)
  } else lines.push(name[who] + '用啤酒退出一发' + label(shell))
  if (!s.shells.length) {
    reload(s, rand, lines)
    s.cuffed = null
    s.cooling = false
    if (shooting) s.turn = 'player'
    out.loaded = true
  }
  return out
}

// 结算副作用放在状态转移之外，每个会话只创建一次。
export function createMatch({ rand = randomInt, onMatchEnd = () => {} } = {}) {
  let current = newMatch(rand)
  return {
    get current() { return current },
    act(action) {
      const next = step(current.state, action, rand)
      if (!next.error) {
        current = next
        if (next.state.result) {
          try { Promise.resolve(onMatchEnd({ ...next.state.result })).catch(() => {}) }
          catch { /* 外部记分异常不能阻止清桌 */ }
        }
      }
      return next
    },
  }
}
