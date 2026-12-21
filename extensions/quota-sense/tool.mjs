import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { SNAPSHOT_FILE, readQuotaSnapshot, requestQuotaRefresh, formatRelativeRemaining } from './index.mjs';

const run = promisify(execFile);

const fmtUk = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Europe/London',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const fmtCn = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function fmtPct(frac) {
  const p = Number(frac) * 100;
  if (!Number.isFinite(p) || p < 0) return { pct: 0, text: '0' };
  if (p === 0) return { pct: 0, text: '0' };
  if (p < 0.001) return { pct: p, text: '不到 0.001' };
  return { pct: Number(p.toFixed(3)), text: p.toFixed(p < 1 ? 3 : 2) };
}

async function fetchLiveFallback() {
  const agyBin = path.join(os.homedir(), '.local', 'bin', 'agy');
  const env = {
    ...process.env,
    SSH_CONNECTION: process.env.SSH_CONNECTION || '127.0.0.1 0 127.0.0.1 22',
    SSH_CLIENT: process.env.SSH_CLIENT || '127.0.0.1 0 22',
  };
  const { stdout } = await run(agyBin, ['usage', '--json'], { timeout: 10_000, maxBuffer: 1048576, env });
  const parsed = JSON.parse(stdout);
  const buckets = (parsed?.command?.data?.groups || []).flatMap((g) => g?.buckets || []);
  const b5 = buckets.find((b) => b?.id === 'gemini-5h');
  const bw = buckets.find((b) => b?.id === 'gemini-weekly');
  if (!b5 || !bw) throw new Error('missing gemini quota buckets');
  const f5 = fmtPct(b5.remaining_fraction);
  const fw = fmtPct(bw.remaining_fraction);
  const d5 = new Date(b5.reset_time);
  const dw = new Date(bw.reset_time);
  const snap = {
    fiveHourPct: f5.pct,
    fiveHourText: f5.text,
    fiveHourResetIso: b5.reset_time,
    fiveHourUk: fmtUk.format(d5),
    fiveHourCn: fmtCn.format(d5),
    weeklyPct: fw.pct,
    weeklyText: fw.text,
    weeklyResetIso: bw.reset_time,
    weeklyUk: fmtUk.format(dw),
    weeklyCn: fmtCn.format(dw),
    updatedAt: Date.now(),
  };
  try {
    fs.mkdirSync(path.dirname(SNAPSHOT_FILE), { recursive: true });
    const tmp = `${SNAPSHOT_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(snap, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, SNAPSHOT_FILE);
  } catch {}
  return snap;
}

export function register(server, z) {
  server.registerTool(
    'check_my_quota',
    {
      description:
        '查看猫猫自己当前的实时 Gemini 5小时与本周剩余额度比例及回满时间（含北京时间与英国时间）。当有人问你还剩多少额度、猫粮够不够、什么时候回满而你上下文里还没有最新数字时调用，拿到后用你平时的猫娘口吻自然说出来，不要套用列表或播报模板。',
      inputSchema: z.object({}).strict(),
    },
    async () => {
      let snap = readQuotaSnapshot();
      const now = Date.now();
      if (!snap || now - (snap.updatedAt || 0) > 60_000) {
        try {
          snap = await fetchLiveFallback();
        } catch {
          requestQuotaRefresh();
        }
      }
      if (!snap) {
        return {
          content: [{ type: 'text', text: '暂时没读到实时额度快照，请用自己的口吻告诉对方稍后再问。' }],
        };
      }
      const payload = {
        fiveHourRemaining: `${snap.fiveHourText}%`,
        fiveHourResetBeijingTime: snap.fiveHourCn,
        fiveHourResetUkTime: snap.fiveHourUk,
        fiveHourResetIn: formatRelativeRemaining(snap.fiveHourResetIso, Date.now()),
        weeklyRemaining: `${snap.weeklyText}%`,
        weeklyResetBeijingTime: snap.weeklyCn,
        weeklyResetUkTime: snap.weeklyUk,
        weeklyResetIn: formatRelativeRemaining(snap.weeklyResetIso, Date.now()),
        note: '请用你自己的猫娘语气自然聊天回答，不要照念字段名或使用固定播报模板。',
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      };
    },
  );
}
