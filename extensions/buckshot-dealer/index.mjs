import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { createPlugin } from './src/router.mjs'
import { createOneBot } from './src/onebot.mjs'
import { manifest, settings, readJson } from './src/settings.mjs'

// The loader runs a snapshot under <extension>/.hakimi-cache/<stamp>/.
const here = fileURLToPath(new URL('.', import.meta.url))
const root = path.basename(path.dirname(here)) === '.hakimi-cache' ? path.resolve(here, '../..') : here
const home = process.env.HOME || process.env.USERPROFILE || ''
const sandbox = path.basename(home) === 'plugin-sandbox-home'
const data = sandbox ? path.resolve(home, '../..')
  : path.basename(path.dirname(root)) === 'extensions' ? path.resolve(root, '../..') : null
const state = file => data ? readJson(path.join(data, 'state', file)) : {}
const bot = createOneBot(() => data && readJson(path.join(data, 'config.json')))
function readRole(key) {
  const { role, overrides } = state('current-role.json')
  const name = overrides?.[key.startsWith('wechat:') ? key : 'qq:' + key] || overrides?.[key] || role
  return name === '__builtin_hakimi__' ? '哈基米' : name
}

function enabled() {
  return existsSync(path.join(root, 'extension.json')) &&
    state('extensions-state.json').disabled?.includes?.(manifest.id) !== true
}

// Shared workers can disable a plugin without unloading the module. Only watch
// while tables exist. A fresh snapshot also retires the previous instance.
let watcher
function onActivity(active) {
  if (!active) {
    clearInterval(watcher)
    watcher = undefined
  } else if (!watcher) {
    watcher = setInterval(() => { if (!enabled()) plugin.clear() }, 1000)
    watcher.unref()
  }
}
const slot = Symbol.for('buckshot-dealer.dispose:' + path.resolve(root))
globalThis[slot]?.()
const plugin = createPlugin({
  bot, enabled, onActivity, readRole,
  seenFile: sandbox ? path.join(home, 'buckshot-dealer-seen.json') : '',
})
globalThis[slot] = plugin.dispose

export default { ...manifest, settings, ...plugin }
