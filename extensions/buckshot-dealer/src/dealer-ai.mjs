import { randomInt } from 'node:crypto'
import { rules } from './config.mjs'

export function decide(view, rand = randomInt) {
  const { items, hp, cut, live, blank, known, canCuff, saw, rivalHp } = view
  const has = item => items.includes(item)
  if (!cut && hp < rules.hp && has('cig')) return 'cig'
  const p = known ? Number(known === 'live') : live / (live + blank)
  if (p > 0 && p < 1 && has('magnifier')) return 'magnifier'
  if (p >= 0.65) {
    const lethal = p === 1 && rivalHp <= (saw || has('saw') ? 2 : 1)
    if (canCuff && has('cuffs') && live + blank > 1 && !lethal) return 'cuffs'
    if (!saw && has('saw') && rivalHp >= 2) return 'saw'
    return 'other'
  }
  if (p <= 0.30) return 'self'
  if (has('beer') && (hp <= 2 || live + blank <= 3 || rand(100) < 35)) return 'beer'
  if (canCuff && has('cuffs') && p >= 0.5) return 'cuffs'
  if (hp === 1 || rivalHp === 1 || saw) return 'other'
  return rand(100) < Math.round(p * 100 + 17) ? 'other' : 'self'
}
