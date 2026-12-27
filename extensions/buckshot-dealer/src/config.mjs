export const rules = Object.freeze({
  hp: 6, cut: 2, capacity: 6, deal: 4, duplicates: 2, timeout: 120,
  voiceLimit: 5, cooldownMs: 20000, statusMs: 3000,
  requireSlash: true,
  chambers: { 4: 5, 5: 13, 6: 32, 7: 28, 8: 22 },
  maxVisibleCasings: 4,
  // 实弹过半概率整体下降，5～8 发依次为 45%、24%、25%、20%。
  liveWeights: {
    4: { 2: 100 },
    5: { 2: 55, 3: 45 },
    6: { 2: 28, 3: 48, 4: 24 },
    7: { 2: 18, 3: 57, 4: 20, 5: 5 },
    8: { 3: 42, 4: 38, 5: 15, 6: 5 },
  },
  items: { magnifier: 20, beer: 20, saw: 20, cuffs: 20, cig: 20 },
})

export const aliases = {
  start: ['恶魔轮盘', '开始游戏', '开始轮盘', '挑战庄家', '自定义轮盘', '自定义恶魔轮盘', 'PVE轮盘'],
  other: ['射击庄家', '打庄家', '打他'],
  self: ['射击自己', '打自己', '自射'],
  magnifier: ['放大镜', '镜子'],
  beer: ['啤酒', '喝酒'],
  saw: ['手锯', '锯子'],
  cuffs: ['手铐', '铐庄家'],
  cig: ['香烟', '抽烟'],
  status: ['战局', '桌面', '庄家战局', '庄家桌面'],
  rules: ['规则', '道具', '庄家规则', '自定义轮盘规则'],
  resign: ['认输', '投降', '向庄家认输'],
  abort: ['终止轮盘', '结束轮盘', '结束游戏'],
}
const commands = new Map(Object.entries(aliases).flatMap(([key, names]) => names.map(n => [n, key])))
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export const stripLeadMeta = (s, mentions = []) => {
  let out = String(s ?? '').trimStart()
  const selfNames = Array.isArray(mentions)
    ? mentions.filter(m => m?.isSelf === true && m.name).map(m => String(m.name)).sort((a, b) => b.length - a.length)
    : []
  let changed = true
  while (changed) {
    changed = false
    for (const nm of selfNames) {
      const next = out.replace(new RegExp(`^@${escapeRe(nm)}(?=\\s|/|$)\\s*`), '')
      if (next !== out) { out = next; changed = true }
    }
    const next = out.replace(/^(?:\s*(?:\[CQ:(?:reply|at)[^\]]*\]|\[回复[^\]]*\]|@[^\s]+))+\s*/i, '')
    if (next !== out) { out = next; changed = true }
  }
  return out.trim()
}
function splitCommands(source, tolerant = false) {
  const parts = source.replace(/^\//, '').split('/').map(part => part.trim())
  const actions = (tolerant ? parts.filter(Boolean) : parts).map(token => commands.get(token))
  return actions.every(Boolean) ? actions : []
}

function commandSource(text, rawText, mentions = []) {
  const cleanText = stripLeadMeta(text, mentions)
  const cleanRaw = stripLeadMeta(rawText, mentions)
  if (!cleanText) return cleanRaw
  if (!cleanText.startsWith('/') && cleanRaw.startsWith('/')) {
    const a = splitCommands(cleanText), b = splitCommands(cleanRaw, true)
    if (a.length && a.length === b.length && a.every((v, i) => v === b[i])) {
      return cleanRaw
    }
  }
  return cleanText
}

export function parseCommands(text, rawText = '', { requireSlash = rules.requireSlash, mentions = [] } = {}) {
  const source = commandSource(text, rawText, mentions)
  if (requireSlash && !source.startsWith('/')) return []
  return splitCommands(source)
}

export function detectSlashTypo(text, rawText = '', { mentions = [] } = {}) {
  const source = commandSource(text, rawText, mentions)
  if (!/\/\s*\/|\/$/.test(source) || !splitCommands(source, true).length) return null
  return '/' + source.split('/').map(part => part.trim()).filter(Boolean).join('/')
}

export function command(text, rawText = '', options) {
  const actions = parseCommands(text, rawText, options)
  return actions.length === 1 ? actions[0] : undefined
}
export const name = { dealer: '庄家', player: '你' }
export const itemList = ids => ids.map(x => x === 'cuffs' ? '手铐' : aliases[x][0]).join('、') || '无'
