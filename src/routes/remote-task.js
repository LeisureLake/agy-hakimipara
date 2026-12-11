/**
 * 原生远程派活 HTTP 子路由 (src/routes/remote-task.js)
 *
 * - POST /api/remote-task/agent/call : 供 qq_remote_task MCP 工具调用（总开关关闭即物理 403，开启后强制校验单次 rtk_* taskToken）
 * - GET  /api/remote-task/config     : 读取控制台远程派活配置与运行快照
 * - POST /api/remote-task/config     : 持久化物理总开关与配置，触发一键物理断电/预热及客户端 MCP 热挂载/热卸载
 * - GET  /api/remote-task/status     : 读取运行中/近期远程任务、预热池与挂起拍板状态
 * - POST /api/remote-task/prewarm    : 手动触发备用任务会话预热
 * - POST /api/remote-task/cancel     : 从控制台一键中止运行中的远程任务
 */
import fs from 'node:fs';
import path from 'node:path';
import { refreshClientLsOnebotMcp } from '../client-ls-runner.js';
import { normalizeRemoteTaskConfig } from '../remote-task-runner.js';

export function createRemoteTaskRoutes(ctx) {
  return async function handleRemoteTaskRoutes(req, res, url, { readBody, sendJson }) {
    const runner = ctx.remoteTaskRunner;
    if (!runner) return false;

    if (req.method === 'POST' && url.pathname === '/api/remote-task/agent/call') {
      if (!runner.isEnabled()) {
        sendJson({ ok: false, error: '物理关闭拦截：远程派活总开关已在控制台关闭' }, 403, { safeError: true });
        return true;
      }
      const body = await readBody();
      const headerTok = String(req.headers['x-remote-task-token'] ?? '').trim();
      const bodyTok = String(body?.taskToken ?? '').trim();
      const taskToken = headerTok || bodyTok;
      if (!taskToken) {
        sendJson({ ok: false, error: '缺少远程任务专属令牌 taskToken' }, 403, { safeError: true });
        return true;
      }
      try {
        const result = await runner.handleMcpAction(taskToken, body);
        sendJson(result, 200);
      } catch (err) {
        const code = Number(err?.statusCode) || 500;
        sendJson(
          { ok: false, error: String(err?.message ?? err) },
          code,
          { safeError: code >= 400 && code < 500 },
        );
      }
      return true;
    }

    // 以下管理端接口严禁带 x-agent-call 的智能体调用
    if (url.pathname.startsWith('/api/remote-task/') && req.headers['x-agent-call'] !== undefined) {
      sendJson({ ok: false, error: '该接口仅限管理端访问' }, 403, { safeError: true });
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/remote-task/config') {
      const liveCfg = typeof ctx.getCfg === 'function' ? ctx.getCfg() : (ctx.cfg || {});
      sendJson({
        ok: true,
        config: normalizeRemoteTaskConfig(liveCfg?.remoteTask),
        status: runner.getStatusSnapshot(),
      });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/remote-task/config') {
      const body = await readBody();
      const liveCfg = typeof ctx.getCfg === 'function' ? ctx.getCfg() : (ctx.cfg || {});
      const prevCfg = normalizeRemoteTaskConfig(liveCfg?.remoteTask);
      const mergedInput = {
        ...prevCfg,
        ...(body && typeof body === 'object' ? body : {}),
      };
      const nextCfg = normalizeRemoteTaskConfig(mergedInput);

      if (typeof ctx.readConfigObject === 'function' && typeof ctx.atomicWriteJson === 'function' && ctx.ROOT) {
        const configFile = path.join(ctx.ROOT, 'config.json');
        const fileObj = ((ctx.readConfigObject.length >= 1 && !fs.existsSync(configFile))
          ? {}
          : ctx.readConfigObject(configFile)) || {};
        fileObj.remoteTask = nextCfg;
        ctx.atomicWriteJson(configFile, fileObj);
      }
      if (liveCfg && typeof liveCfg === 'object') {
        liveCfg.remoteTask = nextCfg;
      }

      let shutdownInfo = null;
      if (prevCfg.enabled && !nextCfg.enabled) {
        shutdownInfo = await runner.shutdownPhysical('管理员已在控制台物理关闭远程派活总开关');
        ctx.appendActivity?.('控制台已物理关闭反重力远程派活（已清空预热池、吊销任务令牌并卸载 MCP 工具）');
      } else if (!prevCfg.enabled && nextCfg.enabled) {
        ctx.appendActivity?.(`控制台已开启反重力远程派活（模型=${nextCfg.model}，微信=${nextCfg.allowWechat ? '开' : '关'}）`);
        if (nextCfg.bootPrewarm !== false) {
          void runner.prewarmStandby(nextCfg.model).catch(() => {});
        }
      }

      let mcpRefresh = null;
      if (prevCfg.enabled !== nextCfg.enabled) {
        mcpRefresh = await refreshClientLsOnebotMcp({
          fetchImpl: ctx.fetchImpl || fetch,
          log: ctx.log || (() => {}),
        }).catch(() => ({ ok: false }));
      }

      sendJson({
        ok: true,
        config: nextCfg,
        shutdownInfo,
        mcpRefreshed: Boolean(mcpRefresh?.ok),
        status: runner.getStatusSnapshot(),
      });
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/remote-task/status') {
      const liveCfg = typeof ctx.getCfg === 'function' ? ctx.getCfg() : (ctx.cfg || {});
      sendJson({
        ok: true,
        config: normalizeRemoteTaskConfig(liveCfg?.remoteTask),
        ...runner.getStatusSnapshot(),
      });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/remote-task/prewarm') {
      if (!runner.isEnabled()) {
        sendJson({ ok: false, error: '请先开启远程派活物理总开关后再预热备用会话' }, 400, { safeError: true });
        return true;
      }
      const body = await readBody();
      const entry = await runner.prewarmStandby(body?.model || '');
      sendJson({ ok: Boolean(entry?.cascadeId), cascadeId: entry?.cascadeId || '', status: runner.getStatusSnapshot() });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/remote-task/cancel') {
      const body = await readBody();
      const cancelled = await runner.cancelTask(String(body?.taskId || '').trim());
      sendJson({
        ok: Boolean(cancelled),
        cancelledTaskId: cancelled?.taskId || '',
        ...(cancelled ? {} : { error: '未找到匹配的可中止运行中任务' }),
        status: runner.getStatusSnapshot(),
      });
      return true;
    }

    return false;
  };
}
