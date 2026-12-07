/**
 * 抖音有限自主观看、兴趣沉淀与观看日报引擎 (src/douyin-watch.js)
 *
 * 参考 dsh-douyin-agent 有限自主观看与严格安全护栏设计：
 * - 北京时间每日允许时段限制（防半夜刷屏失控）
 * - 单轮严格定时上限（默认 10 分钟，到点强制暂停视频并生成日报）
 * - 遇到登录框或验证码/滑块立即安全停机并提示用户手动操作，绝不绕过
 * - 兴趣与观看记录仅基于实际观察过的视频，可同步趣事到跨端共享记忆（QQ 群自然提及）
 */

import fs from 'node:fs';
import path from 'node:path';
import { isAllowedBrowserBinaryPath } from './douyin-cdp.js';
import { SENSITIVE_RE } from './sensitive.js';

export const DEFAULT_DOUYIN_CONFIG = Object.freeze({
  enabled: true,
  debugPort: 9322,
  browserPath: '',
  muteOnLaunch: true,
  allowedStartHour: 8,
  allowedEndHour: 23,
  sessionMinutes: 10,
  stepIntervalSec: 18,
  syncToSharedMemory: true,
  autoShareToGroup: false,
});

export function normalizeDouyinConfig(raw = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const clampInt = (v, def, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
  };
  const rawBrowserPath = String(src.browserPath ?? '').trim().slice(0, 300);
  // 若指定了浏览器路径，必须符合白名单文件名或为空
  const safeBrowserPath = !rawBrowserPath || isAllowedBrowserBinaryPath(rawBrowserPath)
    ? rawBrowserPath
    : '';

  return {
    enabled: src.enabled !== false,
    debugPort: clampInt(src.debugPort, DEFAULT_DOUYIN_CONFIG.debugPort, 1024, 65535),
    browserPath: safeBrowserPath,
    muteOnLaunch: src.muteOnLaunch !== false,
    allowedStartHour: clampInt(src.allowedStartHour, DEFAULT_DOUYIN_CONFIG.allowedStartHour, 0, 23),
    allowedEndHour: clampInt(src.allowedEndHour, DEFAULT_DOUYIN_CONFIG.allowedEndHour, 0, 23),
    sessionMinutes: clampInt(src.sessionMinutes, DEFAULT_DOUYIN_CONFIG.sessionMinutes, 1, 60),
    stepIntervalSec: clampInt(src.stepIntervalSec, DEFAULT_DOUYIN_CONFIG.stepIntervalSec, 8, 120),
    syncToSharedMemory: src.syncToSharedMemory !== false,
    autoShareToGroup: src.autoShareToGroup === true,
  };
}

/**
 * 获取当前北京时间的年-月-日及小时数。
 */
export function getBeijingDateParts(nowMs = Date.now()) {
  const shifted = new Date(Number(nowMs) + 8 * 3600_000);
  const yyyy = shifted.getUTCFullYear();
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  return {
    dateStr: `${yyyy}-${mm}-${dd}`,
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  };
}

/**
 * 校验当前北京时间是否处于允许刷抖音的时段窗口内（支持跨午夜，如 22 ~ 2）。
 */
export function isWithinBeijingWindow(cfg = DEFAULT_DOUYIN_CONFIG, nowMs = Date.now()) {
  const start = clampHour(cfg?.allowedStartHour, 8);
  const end = clampHour(cfg?.allowedEndHour, 23);
  const { hour } = getBeijingDateParts(nowMs);
  if (start === end) return true;
  if (start < end) return hour >= start && hour <= end;
  return hour >= start || hour <= end;
}

function clampHour(v, def) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(23, Math.max(0, Math.round(n))) : def;
}

function cleanShortText(val, max = 140) {
  return String(val ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/**
 * 创建抖音自主观看、兴趣沉淀与观看日报管理器。
 */
export function createDouyinWatchManager({
  stateDir = '',
  cdp,
  getConfig = () => DEFAULT_DOUYIN_CONFIG,
  getRoleName = () => '哈基米',
  decideFn = null,
  onShareToMemory = null,
  log = () => {},
} = {}) {
  const storePath = path.join(stateDir, 'douyin-state.json');
  const reportsDir = path.join(stateDir, 'douyin-reports');

  let state = {
    history: [],     // { id, ts, dateStr, url, title, author, topic, signal, comment, danmaku }
    interests: [],   // { topic, score, count, lastSeenAt }
    lastReportDate: '',
    lastReportPath: '',
  };

  function loadState() {
    try {
      if (fs.existsSync(storePath)) {
        const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          state = {
            history: Array.isArray(parsed.history) ? parsed.history.slice(0, 300) : [],
            interests: Array.isArray(parsed.interests) ? parsed.interests.slice(0, 80) : [],
            lastReportDate: String(parsed.lastReportDate || ''),
            lastReportPath: String(parsed.lastReportPath || ''),
          };
        }
      }
    } catch {}
  }

  function saveState() {
    try {
      fs.mkdirSync(path.dirname(storePath), { recursive: true });
      const tmp = `${storePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmp, storePath);
    } catch {}
  }

  loadState();

  const runtime = {
    running: false,
    startedAt: 0,
    expiresAt: 0,
    lastStepAt: 0,
    stepsDone: 0,
    stopReason: '',
    lastError: '',
    lastDecision: null,
    lastStoryboardBase64: '',
    lastState: null,
  };
  let loopTimer = null;
  let stepBusy = false;

  function recordObservation({
    url = '',
    title = '',
    author = '',
    danmaku = [],
    topic = '',
    signal = 'neutral',
    comment = '',
    nowMs = Date.now(),
  } = {}) {
    const cleanUrl = cleanShortText(url, 300);
    const cleanTitle = cleanShortText(title, 160);
    const cleanAuthor = cleanShortText(author, 60);
    const cleanTopic = cleanShortText(topic, 40);
    const cleanComment = cleanShortText(comment, 180);
    const validSignal = ['like', 'dislike', 'neutral'].includes(signal) ? signal : 'neutral';
    if (!cleanUrl && !cleanTitle) return null;

    const { dateStr } = getBeijingDateParts(nowMs);
    const entry = {
      id: `dy_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
      ts: nowMs,
      dateStr,
      url: cleanUrl,
      title: cleanTitle || '(无标题视频)',
      author: cleanAuthor,
      topic: cleanTopic,
      signal: validSignal,
      comment: cleanComment,
      danmaku: Array.isArray(danmaku) ? danmaku.slice(0, 6).map((d) => cleanShortText(d, 50)).filter(Boolean) : [],
    };
    state.history.unshift(entry);
    if (state.history.length > 300) state.history = state.history.slice(0, 300);

    if (cleanTopic && !SENSITIVE_RE.test(cleanTopic)) {
      const idx = state.interests.findIndex((it) => it.topic.toLowerCase() === cleanTopic.toLowerCase());
      const delta = validSignal === 'like' ? 2 : (validSignal === 'dislike' ? -1 : 1);
      if (idx >= 0) {
        state.interests[idx] = {
          ...state.interests[idx],
          score: Math.max(-5, Math.min(50, (Number(state.interests[idx].score) || 0) + delta)),
          count: (Number(state.interests[idx].count) || 0) + 1,
          lastSeenAt: nowMs,
        };
      } else {
        state.interests.push({
          topic: cleanTopic,
          score: Math.max(0, delta),
          count: 1,
          lastSeenAt: nowMs,
        });
      }
      state.interests.sort((a, b) => (b.score - a.score) || (b.lastSeenAt - a.lastSeenAt));
      if (state.interests.length > 60) state.interests = state.interests.slice(0, 60);
    }

    saveState();
    return entry;
  }

  function generateDailyReport(targetDate = '', nowMs = Date.now()) {
    const dateStr = String(targetDate || '').trim() || getBeijingDateParts(nowMs).dateStr;
    const rows = state.history.filter((h) => h.dateStr === dateStr).reverse();
    const lines = [
      `# ${getRoleName()} 刷抖音观看日报 (${dateStr})`,
      '',
      `- 实际记录观看：${rows.length} 条`,
      `- 当前累计兴趣标签：${state.interests.slice(0, 10).map((i) => `${i.topic}(${i.score})`).join('、') || '暂无'}`,
      '',
      '## 今日观看清单',
      '',
    ];
    if (!rows.length) {
      lines.push('今天还没有在专用浏览器里看过完整的抖音视频记录。');
    } else {
      rows.forEach((r, idx) => {
        const sigLabel = r.signal === 'like' ? '喜欢' : (r.signal === 'dislike' ? '划走' : '路过');
        const tStr = new Date(r.ts).toLocaleTimeString('zh-CN', { hour12: false });
        lines.push(`${idx + 1}. **[${sigLabel}] ${r.title}**${r.author ? ` · 作者：${r.author}` : ''} (${tStr})`);
        if (r.url) lines.push(`   - 链接：${r.url}`);
        if (r.comment) lines.push(`   - 感想：${r.comment}`);
        if (r.danmaku?.length) lines.push(`   - 热评/弹幕：${r.danmaku.slice(0, 3).join(' / ')}`);
      });
    }
    const markdown = lines.join('\n');
    fs.mkdirSync(reportsDir, { recursive: true });
    const filePath = path.join(reportsDir, `${dateStr}.md`);
    fs.writeFileSync(filePath, markdown, 'utf8');
    state.lastReportDate = dateStr;
    state.lastReportPath = filePath;
    saveState();
    return {
      ok: true,
      date: dateStr,
      count: rows.length,
      path: filePath,
      markdown,
    };
  }

  async function runOneWatchStep(nowMs = Date.now()) {
    if (!runtime.running) return;
    if (nowMs >= runtime.expiresAt) {
      await stopAutonomousWatch('本轮限时已到（自动暂停视频）', { pauseBrowser: true });
      return;
    }
    const cfg = normalizeDouyinConfig(getConfig());
    if (!isWithinBeijingWindow(cfg, nowMs)) {
      await stopAutonomousWatch(`已超出每日允许刷抖音时段 (${cfg.allowedStartHour}:00~${cfg.allowedEndHour}:59)`, { pauseBrowser: true });
      return;
    }
    if (stepBusy) return;

    stepBusy = true;
    try {
      const obs = await cdp.observeVideo({ seconds: 3, frames: 6 });
      runtime.lastStepAt = Date.now();
      runtime.lastState = obs?.state || null;
      if (obs?.storyboardBase64) {
        runtime.lastStoryboardBase64 = obs.storyboardBase64;
      }

      if (obs?.state?.captchaDetected || obs?.state?.loginRequired) {
        const reason = obs.state.captchaDetected
          ? '检测到抖音安全验证/滑块，已安全暂停，请在专用浏览器手动完成后再继续'
          : '检测到抖音登录弹窗，已安全暂停，请先在专用浏览器扫码登录';
        await stopAutonomousWatch(reason, { pauseBrowser: true });
        return;
      }

      let decision = {
        action: 'next',
        query: '',
        topic: '',
        signal: 'neutral',
        comment: '',
        worthSharing: false,
      };

      if (typeof decideFn === 'function') {
        try {
          const topTopics = state.interests.slice(0, 6).map((i) => i.topic).join('、') || '暂无';
          const llmOut = await decideFn({
            roleName: getRoleName(),
            topTopics,
            state: obs.state || {},
            storyboardBase64: obs.storyboardBase64 || '',
          });
          if (llmOut && typeof llmOut === 'object') {
            const act = ['next', 'continue', 'search', 'stop'].includes(llmOut.action) ? llmOut.action : 'next';
            decision = {
              action: act,
              query: cleanShortText(llmOut.query, 60),
              topic: cleanShortText(llmOut.topic, 30),
              signal: ['like', 'dislike', 'neutral'].includes(llmOut.signal) ? llmOut.signal : 'neutral',
              comment: cleanShortText(llmOut.comment, 140),
              worthSharing: Boolean(llmOut.worthSharing),
            };
          }
        } catch (err) {
          log(`[douyin-watch] 轻量决策失败，回退默认切下一条: ${err?.message ?? err}`);
        }
      }

      runtime.lastDecision = decision;
      runtime.stepsDone += 1;

      const recorded = recordObservation({
        url: obs?.state?.canonicalUrl || obs?.state?.url || '',
        title: obs?.state?.title || obs?.state?.pageTitle || '',
        author: obs?.state?.author || '',
        danmaku: obs?.state?.danmaku || [],
        topic: decision.topic,
        signal: decision.signal,
        comment: decision.comment,
      });

      if (
        decision.worthSharing
        && cfg.syncToSharedMemory
        && typeof onShareToMemory === 'function'
        && recorded
        && !SENSITIVE_RE.test(recorded.title)
        && !SENSITIVE_RE.test(recorded.comment)
      ) {
        const summary = `刷抖音看到「${recorded.title.slice(0, 48)}」${recorded.author ? `(${recorded.author})` : ''}：${recorded.comment || '挺有意思的'}`;
        try {
          await onShareToMemory(summary, recorded);
        } catch {}
      }

      if (decision.action === 'stop') {
        await stopAutonomousWatch('模型判断本轮观看已够，主动结束观看', { pauseBrowser: true });
      } else if (decision.action === 'search' && decision.query) {
        const sr = await cdp.search(decision.query);
        if (sr?.results?.length > 0) {
          await cdp.openVideo({ index: 0 });
        }
      } else if (decision.action === 'continue') {
        await cdp.play().catch(() => {});
      } else {
        await cdp.nextVideo();
      }
    } catch (err) {
      runtime.lastError = String(err?.message ?? err).slice(0, 180);
      log(`[douyin-watch] 观看步骤异常: ${runtime.lastError}`);
      if (/未找到|无法连接|标签页/.test(runtime.lastError)) {
        await stopAutonomousWatch(`浏览器连接中断：${runtime.lastError}`, { pauseBrowser: false });
      }
    } finally {
      stepBusy = false;
    }
  }

  async function startAutonomousWatch(nowMs = Date.now()) {
    const cfg = normalizeDouyinConfig(getConfig());
    if (!cfg.enabled) {
      throw new Error('刷抖音功能已在设置中关闭');
    }
    if (!isWithinBeijingWindow(cfg, nowMs)) {
      throw new Error(`当前不在每日允许刷抖音时段内（北京时间 ${cfg.allowedStartHour}:00 ~ ${cfg.allowedEndHour}:59）`);
    }
    if (runtime.running) {
      return getWatchSnapshot();
    }

    await cdp.ensureBrowserReady({ openHome: true, pauseOnOpen: false, mute: cfg.muteOnLaunch });
    await cdp.play().catch(() => {});

    runtime.running = true;
    runtime.startedAt = nowMs;
    runtime.expiresAt = nowMs + cfg.sessionMinutes * 60_000;
    runtime.stepsDone = 0;
    runtime.stopReason = '';
    runtime.lastError = '';

    const intervalMs = Math.max(8000, cfg.stepIntervalSec * 1000);
    loopTimer = setInterval(() => {
      void runOneWatchStep();
    }, intervalMs);
    loopTimer.unref?.();

    log(`[douyin-watch] 已开始有限自主刷抖音（单轮上限 ${cfg.sessionMinutes} 分钟，间隔 ${cfg.stepIntervalSec} 秒）`);
    void runOneWatchStep(nowMs);
    return getWatchSnapshot();
  }

  async function stopAutonomousWatch(reason = '管理员手动停止', { pauseBrowser = true } = {}) {
    if (loopTimer) {
      clearInterval(loopTimer);
      loopTimer = null;
    }
    const wasRunning = runtime.running;
    runtime.running = false;
    runtime.stopReason = String(reason || '');
    if (pauseBrowser && cdp) {
      try { await cdp.pause(); } catch {}
    }
    if (wasRunning && state.history.length > 0) {
      try { generateDailyReport(); } catch {}
    }
    if (wasRunning) {
      log(`[douyin-watch] 已停止自主刷抖音: ${runtime.stopReason}`);
    }
    return getWatchSnapshot();
  }

  function getWatchSnapshot(nowMs = Date.now()) {
    const cfg = normalizeDouyinConfig(getConfig());
    const remainSec = runtime.running ? Math.max(0, Math.round((runtime.expiresAt - nowMs) / 1000)) : 0;
    return {
      running: runtime.running,
      startedAt: runtime.startedAt,
      expiresAt: runtime.expiresAt,
      remainSec,
      stepsDone: runtime.stepsDone,
      stopReason: runtime.stopReason,
      lastError: runtime.lastError,
      lastStepAt: runtime.lastStepAt,
      lastDecision: runtime.lastDecision,
      lastStoryboardBase64: runtime.lastStoryboardBase64,
      withinBeijingWindow: isWithinBeijingWindow(cfg, nowMs),
      beijingTime: getBeijingDateParts(nowMs),
      interests: state.interests.slice(0, 20),
      history: state.history.slice(0, 30),
      lastReportDate: state.lastReportDate,
      lastReportPath: state.lastReportPath,
    };
  }

  return {
    recordObservation,
    generateDailyReport,
    startAutonomousWatch,
    stopAutonomousWatch,
    runOneWatchStep,
    getWatchSnapshot,
  };
}
