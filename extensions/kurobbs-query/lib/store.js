// 渲染结果的落盘与清理。
//
// 为什么要落盘而不是把 base64 直接塞给协议端：
//   sender.sendImage 支持 { file } 走本地路径 —— 协议端自己读磁盘，HTTP body
//   从 MB 级降到百字节级。图内联成 base64 时一张 1MB 的卡会变成 1.4MB 的 body，
//   经常走不完 onebot 那个 15 秒超时，表现成「图渲染好了但发不出去」。
//
// 文件名每次都带时间戳：sender 内部按「文件路径」做发送指纹去重，
// 固定文件名会让第二次查询被静默跳过（用户看到的是「机器人没反应」）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const OUT_DIR = path.join(os.homedir(), 'kurobbs-query', 'cards');

const KEEP_FILES = 40;

/** 把 PNG 写进运行目录，返回绝对路径 */
export function saveImage(buffer, prefix = 'kurobbs') {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const rand = Math.random().toString(36).slice(2, 6);
  const file = path.join(OUT_DIR, `${prefix}-${stamp}-${rand}.png`);
  fs.writeFileSync(file, buffer);
  prune();
  return file;
}

/** 只保留最近 N 张，避免长期运行把磁盘塞满 */
export function prune(keep = KEEP_FILES) {
  try {
    const files = fs.readdirSync(OUT_DIR)
      .filter((f) => f.endsWith('.png'))
      .map((f) => {
        const full = path.join(OUT_DIR, f);
        return { full, mtime: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
    for (const f of files.slice(keep)) {
      try { fs.unlinkSync(f.full); } catch { /* 删不掉不影响本次发送 */ }
    }
  } catch { /* 目录还不存在等情况，无需处理 */ }
}

export const outputDir = OUT_DIR;
