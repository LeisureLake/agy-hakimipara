import { statfs } from 'node:fs/promises';
import { memoryReady } from '../v5/semantic-memory-channel.js';
import { memberRoleScope, memoryRoleName } from '../memory/text-and-member-heuristics.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
/**
 * 控制台登录壳层与一键体检/自愈路由处理器 (src/bridge/console-shell.js)
 *
 * 从 src/bridge.js startConsoleServer 剥离：
 * - Liquid Glass 控制台未授权登录页 HTML 渲染
 * - GET /api/doctor 与 POST /api/doctor/fix 一键诊断自愈处理器
 */
import { createMcpProbe } from '../auto-heal-watchdog.js';
import { runSystemDoctor } from '../doctor.js';
import { discoverClientLanguageServer, callClientLsRpc, ensureClientLsSlimMcpConfigSynced, } from '../client-ls-runner.js';
export function renderConsoleAuthHtml(suppliedToken = '') {
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>AGY哈基米控制台 · 访问验证</title>
<style>
  :root { color-scheme: light dark; }
  body {
    margin:0; min-height:100vh; min-height:100dvh; display:grid; place-items:center;
    padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px);
    box-sizing:border-box;
    font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display","PingFang SC","Segoe UI",sans-serif;
    background:
      radial-gradient(60vmax 55vmax at 15% 15%, rgba(0,122,255,.28), transparent 68%),
      radial-gradient(55vmax 50vmax at 85% 20%, rgba(255,55,95,.24), transparent 68%),
      radial-gradient(58vmax 55vmax at 75% 85%, rgba(90,200,250,.24), transparent 70%),
      #090d16;
    color:#f5f5f7;
  }
  .card {
    width:min(430px,calc(100vw - 32px));
    background:linear-gradient(160deg,rgba(255,255,255,.14) 0%,rgba(255,255,255,.04) 45%,rgba(255,255,255,.08) 100%),rgba(24,30,48,.52);
    backdrop-filter:blur(42px) saturate(195%); -webkit-backdrop-filter:blur(42px) saturate(195%);
    border:1px solid rgba(255,255,255,.18); border-radius:28px; padding:28px;
    box-shadow:inset 0 1.5px 1px rgba(255,255,255,.32),inset 0 -1px 1px rgba(255,255,255,.08),0 24px 60px rgba(0,0,0,.55);
  }
  .head { display:flex; align-items:center; gap:12px; margin-bottom:12px; }
  .head img { width:44px; height:44px; border-radius:14px; object-fit:cover; border:1.5px solid rgba(255,255,255,.5); }
  h1 { margin:0; font-size:18px; font-weight:700; letter-spacing:-.3px; }
  .sub { font-size:11.5px; color:#9aa6be; margin-top:2px; }
  p { margin:0 0 16px; font-size:13px; color:#c6d0e3; line-height:1.6; }
  .field { display:flex; gap:8px; margin-bottom:14px; }
  input {
    flex:1; min-width:0; padding:10px 14px; border-radius:14px;
    border:1px solid rgba(255,255,255,.16); background:rgba(8,12,22,.52);
    box-shadow:inset 0 1.5px 4px rgba(0,0,0,.45); color:#fff; font-size:16px; outline:none;
  }
  input:focus { border-color:#409cff; box-shadow:0 0 0 3px rgba(10,132,255,.28); }
  button {
    padding:10px 18px; border-radius:999px; border:1px solid rgba(255,255,255,.38);
    background:linear-gradient(180deg,rgba(64,160,255,.95),rgba(0,113,227,.96));
    box-shadow:inset 0 1.5px 1px rgba(255,255,255,.68),0 8px 20px -4px rgba(0,122,255,.45);
    color:#fff; font-size:13.5px; font-weight:600; cursor:pointer;
  }
  button.sec { background:rgba(255,255,255,.10); border-color:rgba(255,255,255,.18); box-shadow:inset 0 1px .5px rgba(255,255,255,.25); color:#e2e8f0; }
  .actions { display:flex; gap:8px; align-items:center; justify-content:space-between; flex-wrap:wrap; }
  @media (max-width:480px) { .card { padding:22px 18px; border-radius:22px; } }
  .err { min-height:18px; margin-top:10px; font-size:12px; color:#ff8f84; }
  code { background:rgba(0,0,0,.35); padding:2px 7px; border-radius:7px; font-size:12px; }
</style>
</head>
<body>
<form class="card" id="loginForm">
  <div class="head"><img src="/author-avatar.jpg?v=2" alt="陆嘉静"><div><h1>AGY哈基米控制台</h1><div class="sub">By Bilibili 陆嘉静 · Liquid Glass</div></div></div>
  <p>请输入访问令牌进入控制台（保存在 <code>state/console-token</code> 或 <code>config.json</code>）。</p>
  <div class="field">
    <input id="tok" type="password" placeholder="粘贴控制台访问令牌…" autocomplete="off" autofocus required>
    <button type="button" class="sec" id="toggleVis">显示</button>
  </div>
  <div class="actions">
    <span style="font-size:12px;color:#94a3b8">按 Enter 或点击右侧按钮登录</span>
    <button type="submit">进入控制台</button>
  </div>
  <div class="err" id="errMsg">${suppliedToken ? '令牌无效，请检查后重试。' : ''}</div>
</form>
<script>
(function(){
  const input = document.getElementById('tok');
  const toggle = document.getElementById('toggleVis');
  const err = document.getElementById('errMsg');
  const hash = location.hash || '';
  const hasBadQuery = new URLSearchParams(location.search).has('token');
  try {
    const saved = localStorage.getItem('qq_bridge_console_token');
    if (saved && !hasBadQuery) {
      location.replace('/?token=' + encodeURIComponent(saved) + hash);
      return;
    }
  } catch {}
  toggle.addEventListener('click', function(){
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    toggle.textContent = show ? '隐藏' : '显示';
  });
  document.getElementById('loginForm').addEventListener('submit', function(e){
    e.preventDefault();
    const t = String(input.value || '').trim();
    if (!t) { err.textContent = '请输入访问令牌'; return; }
    try { localStorage.setItem('qq_bridge_console_token', t); } catch {}
    location.href = '/?token=' + encodeURIComponent(t) + hash;
  });
})();
</script>
</body>
</html>`;
}
// Only return a storage band. Never include the data path or a raw filesystem error.
async function doctorStorageStatus(root) {
    try {
        const { bavail, bsize } = await statfs(root);
        const bytes = bavail * bsize;
        if (!Number.isFinite(bytes) || bytes < 0)
            return 'unknown';
        return bytes < 150 * 1024 * 1024 ? 'low' : 'ok';
    }
    catch (cause) {
        fallbackChannel.publish('bridge.console-shell:lookup:doctorStorageStatus', cause);
        return 'unknown';
    }
}
export async function handleConsoleDoctorRoutes(req, url, options) {
    const { sendJson, rootDir, cfg, isAgyBackend, api, getDshReady, isAgyEngineReady, onebotHealthSnapshot, getSelfUserId, boundBridgePort, getStateWritable, sqliteMemory, runtimeDb, slowWorkerPool, elasticRollover, extensionManager, botPermissions, autoHealWatchdog, } = options;
    if (req.method === 'GET' && url.pathname === '/api/doctor') {
        if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
            sendJson({ ok: false, error: '该体检接口仅控制台可用' }, 403);
            return true;
        }
        let agyLive = {};
        if (isAgyBackend) {
            try {
                await api.refreshClientLsStatus?.({ force: false });
            }
            catch (cause) {
                fallbackChannel.publish('bridge.console-shell:fallback:handleConsoleDoctorRoutes.refreshClientLsStatus', cause);
            }
            agyLive = (api.getLiveStatusAsync ? await api.getLiveStatusAsync() : api.getLiveStatus?.()) || {};
        }
        const dshReady = getDshReady();
        const engineReady = isAgyBackend ? dshReady || isAgyEngineReady(agyLive) : dshReady;
        const ob = onebotHealthSnapshot();
        const autoHealStatus = autoHealWatchdog?.getStatus?.() || null;
        const report = await runSystemDoctor({
            rootDir,
            cfg,
            sqliteMemory,
            runtimeDb,
            slowWorkerPool,
            elasticRollover,
            extensionManager,
            botPermissions,
            onebotConnected: Boolean(ob?.connected),
            onebotHealth: ob,
            selfUserId: String(getSelfUserId() || ob?.selfId || ''),
            boundBridgePort,
            stateWritable: getStateWritable(),
            agyLiveStatus: agyLive,
            engineReadyOverride: Boolean(engineReady),
            autoHealStatus,
        });
        sendJson({
            ...report,
            storageStatus: await doctorStorageStatus(rootDir),
            autoHealWatchdog: autoHealStatus,
            ok: true,
            healthy: report.ok,
        });
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/doctor/fix') {
        return handleDoctorFix(req, options);
    }
    return false;
}
async function handleDoctorFix(req, options) {
    const { readBody, sendJson, cfg, sqliteMemory, runtimeDb, semanticAux, drainSlowRuntimeQueue, discoverLsFn = discoverClientLanguageServer, callLsRpcFn = callClientLsRpc, } = options;
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该自愈接口仅控制台管理员可用' }, 403);
        return true;
    }
    const body = await readBody();
    const act = String(body?.action || 'auto_heal').trim();
    const autoHeal = act === 'auto_heal';
    const replayRequested = act === 'replay_dlq';
    const healed = [], issues = [];
    if (act === 'refresh_mcp' || autoHeal) {
        try {
            if (cfg?.socialV2?.fastPath?.clientLsSlimMcp !== false) {
                const syncRes = ensureClientLsSlimMcpConfigSynced();
                if (syncRes.patchedPaths.length > 0) {
                    healed.push(`已自动补齐 ${syncRes.patchedPaths.length} 处 MCP 配置的 QQ_MCP_HOST=client-ls`);
                }
            }
            const ep = await discoverLsFn({ force: true });
            if (ep) {
                const result = await createMcpProbe(ep, callLsRpcFn).refresh();
                healed.push(...result.healed);
                issues.push(...result.issues);
            }
            else
                issues.push('未检测到运行中的 Antigravity 客户端 Language Server');
        }
        catch (cause) {
            issues.push('未能确认 MCP 刷新后的服务状态');
            fallbackChannel.publish('bridge.console-shell:refresh-mcp', cause);
        }
    }
    if (replayRequested || autoHeal) {
        try {
            const hasPending = Number(sqliteMemory?.getDlqStats?.()?.pending) > 0;
            const ready = semanticAux && memoryReady({ ...cfg.semanticAux });
            if (!ready && replayRequested) {
                sendJson({ ok: false, error: '请先启用辅助模型或配置记忆专用模型，待重放记录已保留' }, 400);
                return true;
            }
            if (ready && (hasPending || replayRequested)) {
                const rep = await sqliteMemory.replayAllPendingDlq({
                    llmConsolidate: typeof semanticAux.consolidateEventsWithLlm === 'function'
                        ? (args) => semanticAux.consolidateEventsWithLlm({ ...args, roleName: memoryRoleName(options, args.scope) })
                        : null,
                    llmMemberConsolidate: typeof semanticAux.consolidateMemberProfileWithLlm === 'function'
                        ? (args) => semanticAux.consolidateMemberProfileWithLlm({
                            ...args,
                            roleName: memoryRoleName(options, memberRoleScope(args)),
                        })
                        : null,
                });
                healed.push(`记忆死信队列已重放 ${rep.replayed || 0} 条${rep.failed ? `（仍有 ${rep.failed} 条失败）` : ''}`);
            }
        }
        catch (err) {
            if (replayRequested) {
                sendJson({ ok: false, error: err?.message ?? String(err) }, 500);
                return true;
            }
            issues.push('记忆死信巡检失败');
        }
    }
    if (act === 'recover_tasks' || autoHeal) {
        try {
            let exhausted = 0;
            const rec = runtimeDb?.recoverStaleRunningTasks?.({
                staleAfterMs: 1000,
                onExhausted(task) {
                    exhausted++;
                    options.autoHealWatchdog?.onTaskExhausted?.(task);
                },
            }) || 0;
            const drained = await drainSlowRuntimeQueue();
            const wikiUpdated = sqliteMemory?.rebuildWikiPages?.() || 0;
            if (rec > 0 || exhausted > 0 || drained > 0 || act === 'recover_tasks') {
                healed.push(`慢任务恢复=${rec} · 重试耗尽=${exhausted} · 消费完成=${drained} · Wiki同步=${wikiUpdated}页`);
            }
        }
        catch (cause) {
            issues.push('慢任务巡检失败');
            fallbackChannel.publish('bridge.console-shell:fallback:handleConsoleDoctorRoutes.recoverStaleRunningTasks', cause);
        }
    }
    if (issues.length) {
        const message = [...issues, ...healed].join('；');
        sendJson({ ok: false, action: act, healed, issues, message, error: message }, 502);
        return true;
    }
    sendJson({
        ok: true,
        action: act,
        healed,
        message: healed.length ? healed.join('；') : '全链路状态良好，无需额外修复',
    });
    return true;
}
