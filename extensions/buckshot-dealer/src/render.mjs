import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const file = fileURLToPath(new URL('../assets/render_buckshot.py', import.meta.url))
let running = 0
const waiting = []

function python(data) {
  return new Promise((resolve, reject) => {
    const env = { PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' }
    for (const k of ['PATH', 'SYSTEMROOT', 'WINDIR', 'TMP', 'TEMP', 'HOME', 'USERPROFILE']) {
      if (process.env[k]) env[k] = process.env[k]
    }
    const proc = spawn('python', [file], { env, windowsHide: true, timeout: 6000, stdio: ['pipe', 'pipe', 'pipe'] })
    const chunks = []
    const stderr = Buffer.alloc(300)
    let bytes = 0
    proc.stderr.on('data', chunk => {
      if (bytes < stderr.length) bytes += chunk.copy(stderr, bytes)
    })
    proc.once('error', reject)
    proc.stdin.on('error', reject)
    proc.stdout.on('data', data => chunks.push(data))
    proc.once('close', code => {
      const jpg = Buffer.concat(chunks).toString('ascii')
      if (code === 0 && jpg.startsWith('/9j/') && jpg.length < 480000) resolve(jpg)
      else reject(new Error('渲染失败或输出超限：' + stderr.toString('utf8', 0, bytes).trim()))
    })
    proc.stdin.end(JSON.stringify(data))
  })
}

export async function render(data) {
  if (running >= 2) await new Promise(resolve => waiting.push(resolve))
  else running++
  try { return await python(data) }
  finally {
    if (waiting.length) waiting.shift()()
    else running--
  }
}
