/**
 * TRPG 跑团骰娘与 AI KP/DM 联动路由 (src/routes/trpg.js)
 */

import path from 'node:path';
import {
  DEFAULT_TRPG_CONFIG,
  judgeCoc7,
  normalizeTrpgConfig,
  rollDiceExpression,
} from '../trpg-dice.js';

export function createTrpgRoutes(ctx) {
  const getTrpgCfg = () => normalizeTrpgConfig(ctx.cfg?.socialV2?.trpg ?? DEFAULT_TRPG_CONFIG);

  const requireAdmin = (req, sendJson) => {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
      sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
      return false;
    }
    return true;
  };

  const requireAgentSession = (req, body, sendJson) => {
    const token = String(body?.token ?? req.headers['x-agent-token'] ?? '').trim();
    const key = String(body?.key ?? body?.target ?? '').trim();
    if (!key) {
      sendJson({ ok: false, error: 'key 不能为空（格式 group:群号 或 private:QQ号）' }, 400);
      return null;
    }
    if (ctx.currentMode !== 'reserved2') {
      sendJson({ ok: false, error: '该接口仅发言模式（reserved2）可用' }, 403);
      return null;
    }
    if (!token || !ctx.agentTokenOk?.(key, token)) {
      sendJson({ ok: false, error: 'agent token 无效' }, 403);
      return null;
    }
    if (!ctx.v2ToolEnabled?.('trpgDice') || getTrpgCfg().allowAiTools === false) {
      sendJson({ ok: false, error: 'TRPG 跑团 AI 工具已关闭' }, 403);
      return null;
    }
    if (!ctx.v2SessionAllowed?.(key)) {
      sendJson({ ok: false, error: '目标不在白名单允许范围内' }, 403);
      return null;
    }
    return key;
  };

  return async function handleTrpgRoutes(req, _res, url, { readBody, sendJson }) {
    // ── 控制台管理员接口 ─────────────────────────────────────────────────
    if (req.method === 'GET' && url.pathname === '/api/trpg/config') {
      if (!requireAdmin(req, sendJson)) return true;
      sendJson({ ok: true, config: getTrpgCfg() });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/trpg/config') {
      if (!requireAdmin(req, sendJson)) return true;
      const body = await readBody();
      const incoming = (body && typeof body.config === 'object' && body.config) ? body.config : body;
      const next = normalizeTrpgConfig(incoming, getTrpgCfg());
      const configFile = path.join(ctx.ROOT, 'config.json');
      const file = ctx.readConfigObject(configFile);
      file.socialV2 = file.socialV2 && typeof file.socialV2 === 'object' ? file.socialV2 : {};
      file.socialV2.trpg = next;
      ctx.atomicWriteJson(configFile, file);
      ctx.cfg.socialV2 = ctx.cfg.socialV2 && typeof ctx.cfg.socialV2 === 'object' ? ctx.cfg.socialV2 : {};
      ctx.cfg.socialV2.trpg = next;
      ctx.log?.(`控制台：已保存 TRPG 跑团骰娘配置 (enabled=${next.enabled}, ruleSet=${next.ruleSet}, roast=${next.personaRoastOnCrit})`);
      sendJson({ ok: true, config: next });
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/trpg/sheets') {
      if (!requireAdmin(req, sendJson)) return true;
      const sessionKey = String(url.searchParams.get('sessionKey') || '').trim();
      const items = ctx.trpgStore ? ctx.trpgStore.listSheets(sessionKey) : [];
      sendJson({ ok: true, items });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/trpg/sheets/delete') {
      if (!requireAdmin(req, sendJson)) return true;
      const body = await readBody();
      const sessionKey = String(body?.sessionKey || '').trim();
      const userId = String(body?.userId || '').trim();
      if (!sessionKey || !userId) {
        sendJson({ ok: false, error: 'sessionKey 与 userId 不能为空' }, 400);
        return true;
      }
      const deleted = ctx.trpgStore ? ctx.trpgStore.deleteSheet(sessionKey, userId) : false;
      sendJson({ ok: true, deleted });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/trpg/test-roll') {
      if (!requireAdmin(req, sendJson)) return true;
      const body = await readBody();
      const expr = String(body?.expr || '1d100').trim() || '1d100';
      try {
        const res = rollDiceExpression(expr);
        let judgement = null;
        if (body?.target !== undefined && body?.target !== null && Number.isFinite(Number(body.target)) && res.repeat === 1) {
          judgement = judgeCoc7(res.total, Number(body.target), getTrpgCfg().ruleSet);
        }
        sendJson({ ok: true, ...res, judgement });
      } catch (err) {
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400);
      }
      return true;
    }

    // ── Agent MCP 跑团工具接口 ─────────────────────────────────────────────
    if (req.method === 'POST' && url.pathname === '/api/socialV2/trpg/roll') {
      const body = await readBody();
      const key = requireAgentSession(req, body, sendJson);
      if (!key) return true;
      const expr = String(body?.expr || '1d100').trim() || '1d100';
      const reason = String(body?.reason || '').trim();
      const targetRaw = body?.target;
      const announce = body?.announce === true;
      const isHidden = body?.hidden === true;
      try {
        const rolled = rollDiceExpression(expr);
        let judgement = null;
        if (targetRaw !== undefined && targetRaw !== null && Number.isFinite(Number(targetRaw)) && rolled.repeat === 1) {
          judgement = judgeCoc7(rolled.total, Number(targetRaw), getTrpgCfg().ruleSet);
        }
        const summary = rolled.repeat === 1
          ? `${rolled.results[0].expr} = ${rolled.results[0].detail}${rolled.results[0].detail.includes('=') ? '' : ` = ${rolled.total}`}`
          : `${rolled.expr} -> [${rolled.total.join(', ')}]`;
        const judgeText = judgement ? ` / 目标 ${targetRaw} → ${judgement.label}` : '';
        const formatted = `🎲 ${reason ? `${reason}：` : ''}${summary}${judgeText}`;

        let announced = false;
        if (announce && !isHidden && !ctx.shouldBlockSilentReply?.(key)) {
          let allowed = true;
          const gm = /^(?:(?:qq|wechat):)?group:(\d+)$/i.exec(String(key || ''));
          if (gm && ctx.botPermissions) {
            const groupId = gm[1];
            const pTxt = ctx.botPermissions.evaluate({ action: 'sendText', actorRole: 'autonomous', groupId, sessionKey: key, commit: true });
            if (!pTxt.allowed) allowed = false;
          }
          if (allowed && typeof ctx.sendToQQ === 'function') {
            const sentOk = await ctx.sendToQQ(key, formatted, { ai: true });
            announced = sentOk !== false && (typeof ctx.lastSendSucceeded === 'function' ? Boolean(ctx.lastSendSucceeded(key)) : true);
          }
        }
        sendJson({ ok: true, ...rolled, judgement, formatted, announced });
      } catch (err) {
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400);
      }
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/socialV2/trpg/sheet') {
      const body = await readBody();
      const key = requireAgentSession(req, body, sendJson);
      if (!key) return true;
      if (!ctx.trpgStore) {
        sendJson({ ok: false, error: 'TRPG 人物卡存储未初始化' }, 503);
        return true;
      }
      const action = String(body?.action || 'get').trim().toLowerCase();
      const userId = String(body?.userId || '').trim();
      const name = String(body?.playerName || userId).trim();

      try {
        if (action === 'list') {
          sendJson({ ok: true, items: ctx.trpgStore.listSheets(key) });
          return true;
        }
        if (action === 'init_list') {
          sendJson({ ok: true, initiatives: ctx.trpgStore.listInitiative(key) });
          return true;
        }
        if (action === 'init_clear') {
          sendJson({ ok: true, initiatives: ctx.trpgStore.clearInitiative(key) });
          return true;
        }
        if (!userId) {
          sendJson({ ok: false, error: '操作个人人物卡必须提供 userId' }, 400);
          return true;
        }
        if (action === 'get') {
          sendJson({ ok: true, sheet: ctx.trpgStore.getSheet(key, userId) });
          return true;
        }
        if (action === 'set') {
          const attrs = body?.attrs && typeof body.attrs === 'object' ? body.attrs : {};
          const updated = ctx.trpgStore.setAttrs(key, userId, attrs, { name });
          sendJson({ ok: true, sheet: updated });
          return true;
        }
        if (action === 'adjust') {
          const attr = String(body?.attr || '').trim();
          const delta = String(body?.delta ?? '0').trim();
          const res = ctx.trpgStore.adjustAttr(key, userId, attr, delta, { name });
          sendJson({ ok: true, ...res });
          return true;
        }
        sendJson({ ok: false, error: `未知人物卡动作: ${action}` }, 400);
      } catch (err) {
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400);
      }
      return true;
    }

    return false;
  };
}
