import { readFileSync } from 'node:fs'

export function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) ?? {} }
  catch { return {} }
}

export const manifest = JSON.parse(readFileSync(new URL('../extension.json', import.meta.url), 'utf8'))
const fields = manifest.configSchema.properties
const defaults = readJson(new URL('../settings.json', import.meta.url))

function normalize(field, value, fallback) {
  if (field.type === 'boolean') return typeof value === 'boolean' ? value : fallback
  if (field.type === 'integer') {
    if (value == null || value === '' || !Number.isFinite(+value)) return fallback
    return Math.max(field.minimum, Math.min(field.maximum, Math.round(+value)))
  }
  if (typeof value !== 'string' || field.enum && !field.enum.includes(value)) return fallback
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\[CQ:/gi, '［CQ:').trim().slice(0, field.maxLength)
}

export const settings = Object.entries(fields).map(([key, field]) => ({
  key, label: field.title, description: field.description || '',
  default: normalize(field, defaults[key], field.default),
  type: field.enum ? 'select' : ({ string: 'text', integer: 'number' }[field.type] || field.type),
  ...(field.type === 'integer' ? { min: field.minimum, max: field.maximum, step: 1 } : {}),
  ...(field.enum ? { options: [{ value: 'session', label: '仅当前会话' }, { value: 'off', label: '不抑制' }] } : {}),
}))

export function options(config) {
  return Object.fromEntries(settings.map(s => [s.key, normalize(fields[s.key], config?.[s.key], s.default)]))
}

export function persona(cfg, role) {
  const title = cfg.dealerTitle || '庄家'
  const dealer = cfg.dealerName || title
  const player = cfg.playerPrefix + (cfg.playerName || '你')
  const code = cfg.imageCode.toUpperCase().replace(/[^A-Z0-9-]/g, '') || 'DEALER'
  return {
    dealer, player, title, code,
    // Change speaker labels only in engine output. Keep actionable commands literal.
    describe: text => text.replace(/\/射击庄家|庄家|你/g, word =>
      word === '庄家' ? dealer : word === '你' ? player : word),
    line(event, round) {
      const values = { dealer, title, player, round }
      return cfg[event + 'Line']?.replace(/\{(dealer|title|player|round)\}/g, (_, key) => values[key]) || ''
    },
  }
}
