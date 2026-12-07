/**
 * 抖音专用浏览器、有限自主观看与每日日报 HTTP 路由模块 (src/routes/douyin.js)
 */
import path from 'node:path';
import { normalizeDouyinConfig as defaultNormalizeDouyinConfig } from '../douyin-watch.js';

/**
 * 创建抖音管理与智能体代理路由处理器。
 * @param {object} ctx
 */
export function createDouyinRoutes(ctx) {
  const {
    getCfg = () => ({}),
    ROOT,
    readConfigObject,
    atomicWriteJson,
    douyinCdp,
    douyinWatch,
    normalizeDouyinConfig = defaultNormalizeDouyinConfig,
    appendActivity,
    log,
  } = ctx || {};

  function ensureEnabled(cfg, sendJson) {
    if (cfg?.douyin?.enabled === false) {
      sendJson({ ok: false, error: '刷抖音功能已在设置中关闭' }, 403);
      return false;
    }
    return true;
  }

  return async function handleDouyinRoutes(req, _res, url, { readBody, sendJson }) {
    if (!url?.pathname?.startsWith('/api/douyin/')) {
      return false;
    }
    const normFn = typeof normalizeDouyinConfig === 'function' ? normalizeDouyinConfig : defaultNormalizeDouyinConfig;
    const cfg = getCfg() || {};
    const dCfg = normFn(cfg.douyin ?? {});

    // ── 控制台管理员接口 (/api/douyin/*，拒绝智能体越权调用) ────────────────
    if (url.pathname.startsWith('/api/douyin/') && !url.pathname.startsWith('/api/douyin/agent/')) {
      if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该抖音管理接口仅控制台管理员可用' }, 403);
        return true;
      }

      if (req.method === 'GET' && url.pathname === '/api/douyin/status') {
        try {
          const runtime = await douyinCdp.getRuntimeStatus();
          const watch = douyinWatch.getWatchSnapshot();
          sendJson({ ok: true, config: dCfg, runtime, watch });
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 500, { safeError: true });
        }
        return true;
      }

      if (req.method === 'POST' && url.pathname === '/api/douyin/config') {
        const body = await readBody();
        const incoming = (body && typeof body.config === 'object' && body.config) ? body.config : body;
        const nextDouyin = normFn({ ...dCfg, ...incoming });
        const configFile = path.join(ROOT, 'config.json');
        const file = readConfigObject(configFile);
        file.douyin = nextDouyin;
        atomicWriteJson(configFile, file);
        cfg.douyin = nextDouyin;
        log?.(`控制台：已保存刷抖音配置 (enabled=${nextDouyin.enabled}, port=${nextDouyin.debugPort}, window=${nextDouyin.allowedStartHour}:00~${nextDouyin.allowedEndHour}:59, session=${nextDouyin.sessionMinutes}m)`);
        const runtime = await douyinCdp.getRuntimeStatus();
        const watch = douyinWatch.getWatchSnapshot();
        sendJson({ ok: true, config: nextDouyin, runtime, watch });
        return true;
      }

      if (req.method === 'POST' && url.pathname === '/api/douyin/open') {
        if (!ensureEnabled({ douyin: dCfg }, sendJson)) return true;
        try {
          const body = await readBody();
          const res = await douyinCdp.ensureBrowserReady({
            openHome: true,
            pauseOnOpen: body?.pauseOnOpen !== false,
            mute: body?.mute !== undefined ? Boolean(body.mute) : dCfg.muteOnLaunch,
          });
          appendActivity?.('已打开专用抖音浏览器（请按需扫码登录或完成验证）');
          const runtime = await douyinCdp.getRuntimeStatus();
          sendJson({ ok: true, ...res, runtime });
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 500, { safeError: true });
        }
        return true;
      }

      if (req.method === 'POST' && url.pathname === '/api/douyin/close') {
        try {
          await douyinWatch.stopAutonomousWatch('管理员关闭专用浏览器', { pauseBrowser: false });
          await douyinCdp.closeBrowser();
          const runtime = await douyinCdp.getRuntimeStatus();
          sendJson({ ok: true, runtime, watch: douyinWatch.getWatchSnapshot() });
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 500, { safeError: true });
        }
        return true;
      }

      if (req.method === 'POST' && url.pathname === '/api/douyin/action') {
        if (!ensureEnabled({ douyin: dCfg }, sendJson)) return true;
        try {
          const body = await readBody();
          const action = String(body?.action || '').trim();
          let result;
          if (action === 'next') result = await douyinCdp.nextVideo();
          else if (action === 'previous') result = await douyinCdp.previousVideo();
          else if (action === 'pause') result = await douyinCdp.pause();
          else if (action === 'play') result = await douyinCdp.play();
          else if (action === 'mute') result = await douyinCdp.setMuted(true);
          else if (action === 'unmute') result = await douyinCdp.setMuted(false);
          else if (action === 'search') result = await douyinCdp.search(String(body?.query || ''));
          else if (action === 'open_video') result = await douyinCdp.openVideo({ index: body?.index, url: body?.url });
          else if (action === 'observe') {
            result = await douyinCdp.observeVideo({
              seconds: body?.seconds ?? 3,
              frames: body?.frames ?? 6,
            });
            if (result?.state && (result.state.title || result.state.url)) {
              douyinWatch.recordObservation({
                url: result.state.canonicalUrl || result.state.url,
                title: result.state.title || result.state.pageTitle,
                author: result.state.author,
                danmaku: result.state.danmaku,
                signal: 'neutral',
              });
            }
          } else {
            sendJson({ ok: false, error: `未知抖音动作: ${action}` }, 400);
            return true;
          }
          sendJson({ ok: true, action, result, watch: douyinWatch.getWatchSnapshot() });
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
        }
        return true;
      }

      if (req.method === 'POST' && url.pathname === '/api/douyin/watch/start') {
        if (!ensureEnabled({ douyin: dCfg }, sendJson)) return true;
        try {
          const watch = await douyinWatch.startAutonomousWatch();
          appendActivity?.(`开始有限自主刷抖音（上限 ${dCfg.sessionMinutes} 分钟）`);
          sendJson({ ok: true, watch });
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
        }
        return true;
      }

      if (req.method === 'POST' && url.pathname === '/api/douyin/watch/stop') {
        try {
          const watch = await douyinWatch.stopAutonomousWatch('管理员手动停止', { pauseBrowser: true });
          sendJson({ ok: true, watch });
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 500, { safeError: true });
        }
        return true;
      }

      if (req.method === 'POST' && url.pathname === '/api/douyin/report/generate') {
        try {
          const body = await readBody();
          const report = douyinWatch.generateDailyReport(String(body?.date || '').trim());
          sendJson({ ok: true, report });
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 500, { safeError: true });
        }
        return true;
      }

      if (req.method === 'GET' && url.pathname === '/api/douyin/report') {
        try {
          const date = String(url.searchParams.get('date') || '').trim();
          const report = douyinWatch.generateDailyReport(date);
          sendJson({ ok: true, report });
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 500, { safeError: true });
        }
        return true;
      }
    }

    // ── 智能体 / MCP 安全代理接口 (/api/douyin/agent/*) ──────────────────────
    if (url.pathname.startsWith('/api/douyin/agent/')) {
      if (!ensureEnabled({ douyin: dCfg }, sendJson)) return true;

      if (req.method === 'GET' && url.pathname === '/api/douyin/agent/status') {
        try {
          const runtime = await douyinCdp.getRuntimeStatus();
          const watch = douyinWatch.getWatchSnapshot();
          const { lastStoryboardBase64: _dropImg, ...watchLite } = watch;
          sendJson({
            ok: true,
            config: {
              enabled: dCfg.enabled,
              allowedStartHour: dCfg.allowedStartHour,
              allowedEndHour: dCfg.allowedEndHour,
              sessionMinutes: dCfg.sessionMinutes,
              syncToSharedMemory: dCfg.syncToSharedMemory,
            },
            runtime: {
              connected: runtime.connected,
              browserAvailable: runtime.browserAvailable,
              state: runtime.state,
            },
            watch: watchLite,
          });
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 500, { safeError: true });
        }
        return true;
      }

      if (req.method === 'POST' && url.pathname === '/api/douyin/agent/open') {
        try {
          const res = await douyinCdp.ensureBrowserReady({
            openHome: true,
            pauseOnOpen: true,
            mute: dCfg.muteOnLaunch,
          });
          sendJson({ ok: true, ...res, message: '已打开专用抖音浏览器推荐流（默认暂停，如遇登录或验证码需用户手动处理）' });
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 500, { safeError: true });
        }
        return true;
      }

      if (req.method === 'POST' && url.pathname === '/api/douyin/agent/search') {
        try {
          const body = await readBody();
          const res = await douyinCdp.search(String(body?.query || ''));
          sendJson(res);
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
        }
        return true;
      }

      if (req.method === 'POST' && url.pathname === '/api/douyin/agent/open-video') {
        try {
          const body = await readBody();
          const state = await douyinCdp.openVideo({ index: body?.index, url: body?.url });
          sendJson({ ok: true, state });
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
        }
        return true;
      }

      if (req.method === 'POST' && url.pathname === '/api/douyin/agent/control') {
        try {
          const body = await readBody();
          const action = String(body?.action || '').trim();
          let state;
          if (action === 'next') state = await douyinCdp.nextVideo();
          else if (action === 'previous') state = await douyinCdp.previousVideo();
          else if (action === 'pause') state = await douyinCdp.pause();
          else if (action === 'play') state = await douyinCdp.play();
          else {
            sendJson({ ok: false, error: `不支持的抖音控制动作: ${action}` }, 400);
            return true;
          }
          sendJson({ ok: true, action, state });
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
        }
        return true;
      }

      if (req.method === 'POST' && url.pathname === '/api/douyin/agent/observe') {
        try {
          const body = await readBody();
          const obs = await douyinCdp.observeVideo({
            seconds: body?.seconds ?? 3,
            frames: body?.frames ?? 6,
          });
          if (obs?.state && (obs.state.title || obs.state.url)) {
            douyinWatch.recordObservation({
              url: obs.state.canonicalUrl || obs.state.url,
              title: obs.state.title || obs.state.pageTitle,
              author: obs.state.author,
              danmaku: obs.state.danmaku,
              signal: 'neutral',
            });
          }
          sendJson(obs);
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
        }
        return true;
      }

      if (req.method === 'POST' && url.pathname === '/api/douyin/agent/watch') {
        try {
          const body = await readBody();
          const action = String(body?.action || '').trim();
          if (action === 'start') {
            const watch = await douyinWatch.startAutonomousWatch();
            const { lastStoryboardBase64: _dropImg, ...watchLite } = watch;
            sendJson({ ok: true, watch: watchLite });
          } else if (action === 'stop') {
            const watch = await douyinWatch.stopAutonomousWatch('智能体请求停止观看', { pauseBrowser: true });
            const { lastStoryboardBase64: _dropImg, ...watchLite } = watch;
            sendJson({ ok: true, watch: watchLite });
          } else if (action === 'report') {
            const report = douyinWatch.generateDailyReport(String(body?.date || '').trim());
            sendJson({ ok: true, report });
          } else {
            sendJson({ ok: false, error: `不支持的自主观看动作: ${action}` }, 400);
          }
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
        }
        return true;
      }

      if (req.method === 'GET' && url.pathname === '/api/douyin/agent/report') {
        try {
          const date = String(url.searchParams.get('date') || '').trim();
          const report = douyinWatch.generateDailyReport(date);
          sendJson({ ok: true, report });
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 500, { safeError: true });
        }
        return true;
      }
    }

    return false;
  };
}
