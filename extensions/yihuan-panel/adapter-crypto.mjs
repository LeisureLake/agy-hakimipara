import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const GCM_PREFIX = 'gcm1:';

function runPsDpapi(mode, base64Input) {
  const script = mode === 'protect'
    ? [
        'Add-Type -AssemblyName System.Security',
        '$raw = [Console]::In.ReadToEnd().Trim()',
        '$bytes = [Convert]::FromBase64String($raw)',
        '$out = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
        '[Console]::Out.Write([Convert]::ToBase64String($out))',
      ].join('; ')
    : [
        'Add-Type -AssemblyName System.Security',
        '$raw = [Console]::In.ReadToEnd().Trim()',
        '$bytes = [Convert]::FromBase64String($raw)',
        '$out = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
        '[Console]::Out.Write([Convert]::ToBase64String($out))',
      ].join('; ');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
    {
      input: base64Input,
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
    },
  );
  if (res.status !== 0 || !res.stdout || !res.stdout.trim()) {
    throw new Error((res.stderr || res.error?.message || `exit=${res.status}`).trim().slice(0, 120));
  }
  return res.stdout.trim();
}

function loadOrCreateMasterKey(dataDir, { warn = () => {} } = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dpapiFile = path.join(dataDir, '.master.dpapi');
  const localKeyFile = path.join(dataDir, '.master.key');

  if (process.platform === 'win32') {
    try {
      if (fs.existsSync(dpapiFile)) {
        const blobB64 = fs.readFileSync(dpapiFile, 'utf8').trim();
        const plainB64 = runPsDpapi('unprotect', blobB64);
        const key = Buffer.from(plainB64, 'base64');
        if (key.length === 32) return { key, kind: 'win-dpapi+aes-256-gcm' };
      } else {
        const key = crypto.randomBytes(32);
        const protectedB64 = runPsDpapi('protect', key.toString('base64'));
        const tmp = `${dpapiFile}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, `${protectedB64}\n`, { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmp, dpapiFile);
        return { key, kind: 'win-dpapi+aes-256-gcm' };
      }
    } catch (err) {
      warn(`DPAPI 主密钥不可用，降级为本机密钥文件：${err?.message ?? err}`);
    }
  }

  try {
    if (fs.existsSync(localKeyFile)) {
      const key = Buffer.from(fs.readFileSync(localKeyFile, 'utf8').trim(), 'base64');
      if (key.length === 32) return { key, kind: 'local-key+aes-256-gcm' };
    }
    const key = crypto.randomBytes(32);
    const tmp = `${localKeyFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${key.toString('base64')}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, localKeyFile);
    return { key, kind: 'local-key+aes-256-gcm' };
  } catch (err) {
    warn(`本地加密密钥初始化失败：${err?.message ?? err}`);
    return null;
  }
}

/**
 * 创建用户态加密盒（Windows 下为 DPAPI 保护主密钥 + AES-256-GCM 密文）。
 * 兼容 yihuan-panel 的 secretBox = { encrypt(str) -> str, decrypt(str) -> str } 接口。
 */
export function createSecretBox({ dataDir, warn = () => {} } = {}) {
  const loaded = loadOrCreateMasterKey(dataDir, { warn });
  if (!loaded?.key) return null;
  const { key, kind } = loaded;
  return {
    kind,
    encrypt(plainText) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return GCM_PREFIX + Buffer.concat([iv, tag, enc]).toString('base64');
    },
    decrypt(payload) {
      const raw = String(payload || '').trim();
      if (!raw.startsWith(GCM_PREFIX)) {
        throw new Error('密文格式不是当前宿主加密版本（如从旧 Electron 环境迁移，请重新绑定一次）');
      }
      const buf = Buffer.from(raw.slice(GCM_PREFIX.length), 'base64');
      if (buf.length < 29) throw new Error('密文损坏（长度不足）');
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(12, 28);
      const ct = buf.subarray(28);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    },
  };
}
