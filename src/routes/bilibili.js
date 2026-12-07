/**
 * Bilibili 扫码连接、配置管理与智能体代理 HTTP 路由模块 (src/routes/bilibili.js)
 */
import path from 'node:path';
import { parseRoamShareTargets } from '../bili-client.js';

/**
 * 创建 Bilibili 路由处理器。
 * @param {object} ctx
 */
export function createBilibiliRoutes(ctx) {
  const {
    getCfg,
    ROOT,
    readConfigObject,
    atomicWriteJson,
    biliClient,
    BiliAuthError,
    normalizeBiliConfig,
    getBiliShareCandidates,
    isSessionAllowedInCurrentMode,
    biliRuntime,
    scheduleBiliWatch,
    triggerBiliRoamShare,
    getAllowedBiliMids,
    resolveBiliStickerFilePath,
    SENSITIVE_RE,
    appendActivity,
    log,
  } = ctx;

  return async function handleBilibiliRoutes(req, _res, url, { readBody, sendJson }) {
    const cfg = getCfg();

    if (url.pathname.startsWith('/api/bili/admin/')) {
      if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该 B 站管理接口仅控制台管理员可用' }, 403);
        return true;
      }
      if (req.method === 'GET' && url.pathname === '/api/bili/admin/status') {
        try {
          const bCfg = normalizeBiliConfig(cfg.bilibili);
          const verifyOnline = url.searchParams.get('verify') === '1';
          const status = await biliClient.getStatus({
            verifyOnline,
            ownerMid: bCfg.ownerMid,
            dailyCommentLimit: bCfg.dailyCommentLimit,
          });
          sendJson({
            ok: true,
            config: bCfg,
            qqShareTargets: typeof getBiliShareCandidates === 'function' ? getBiliShareCandidates() : [],
            status,
            poller: {
              running: biliRuntime.running,
              lastPollAt: biliRuntime.lastPollAt,
              lastError: biliRuntime.lastError,
            },
          });
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 500, { safeError: true });
        }
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/api/bili/admin/config') {
        const body = await readBody();
        const incoming = (body && typeof body.config === 'object' && body.config) ? body.config : body;
        const shareRawInput = incoming?.roamShareTargets !== undefined
          ? incoming.roamShareTargets
          : incoming?.roamShareTarget;
        const nextBili = normalizeBiliConfig({ ...cfg.bilibili, ...incoming });
        const configFile = path.join(ROOT, 'config.json');
        const file = readConfigObject(configFile);
        file.bilibili = nextBili;
        atomicWriteJson(configFile, file);
        cfg.bilibili = nextBili;
        scheduleBiliWatch();
        log(`控制台：已保存 B 站接入配置 (enabled=${nextBili.enabled}, ownerMid=${nextBili.ownerMid || '未设'}, allowDm=${nextBili.allowSendDm}, allowComment=${nextBili.allowPublicComment}, shareTargets=${nextBili.roamShareTargets.join('|') || '默认B站私信'})`);
        const status = await biliClient.getStatus({
          verifyOnline: Boolean(nextBili.ownerMid),
          ownerMid: nextBili.ownerMid,
          dailyCommentLimit: nextBili.dailyCommentLimit,
        });
        const warnParts = [];
        if (status.loggedIn && nextBili.ownerMid && status.account?.mid === nextBili.ownerMid) {
          warnParts.push('你填写的主人 UID 与当前扫码登录的 B 站账号相同（B站不支持自己给自己发私信；如需私信互动请用猫猫小号扫码并在此填写你的大号 UID，仅在群聊看片则无需填主人 UID）。');
        }
        if (shareRawInput !== undefined) {
          const checked = parseRoamShareTargets(shareRawInput);
          for (const inv of checked.invalid) {
            warnParts.push(`分享目标「${inv.raw}」未生效：${inv.reason}`);
          }
          for (const t of checked.targets) {
            if ((t.startsWith('group:') || t.startsWith('private:')) && typeof isSessionAllowedInCurrentMode === 'function' && !isSessionAllowedInCurrentMode(t)) {
              warnParts.push(`分享目标「${t}」当前不在 QQ 白名单中（或已被关闭），投递时会被拦截`);
            } else if ((t === 'bili-dm' || t.startsWith('bili-dm:')) && (!nextBili.ownerMid && t === 'bili-dm' || !nextBili.allowSendDm)) {
              warnParts.push(`分享目标「${t}」需填写主人 B 站 UID 并开启「允许猫猫主动发送 B 站私信」`);
            }
          }
        }
        sendJson({
          ok: true,
          config: nextBili,
          qqShareTargets: typeof getBiliShareCandidates === 'function' ? getBiliShareCandidates() : [],
          status,
          warn: warnParts.join('；'),
          poller: { running: biliRuntime.running, lastPollAt: biliRuntime.lastPollAt, lastError: biliRuntime.lastError },
        });
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/api/bili/admin/qr/start') {
        try {
          const resQr = await biliClient.qrStart();
          sendJson({ ok: true, ...resQr });
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, err instanceof BiliAuthError ? 400 : 502, { safeError: true });
        }
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/api/bili/admin/qr/poll') {
        try {
          const body = await readBody();
          const resQr = await biliClient.qrPoll(String(body?.id || ''));
          if (resQr.status === 'success' && resQr.account) {
            log(`控制台：B站扫码登录成功 -> ${resQr.account.uname} (UID:${resQr.account.mid})`);
            appendActivity(`B站账号已扫码接入：${resQr.account.uname} (UID:${resQr.account.mid})`);
            scheduleBiliWatch();
          }
          sendJson({ ok: true, ...resQr });
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, err instanceof BiliAuthError ? 400 : 502, { safeError: true });
        }
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/api/bili/admin/qr/cancel') {
        const body = await readBody();
        sendJson({ ok: true, ...biliClient.qrCancel(String(body?.id || '')) });
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/api/bili/admin/cookie') {
        try {
          const body = await readBody();
          const account = await biliClient.loginWithCookie(body);
          log(`控制台：B站 Cookie 导入验证成功 -> ${account.uname} (UID:${account.mid})`);
          appendActivity(`B站账号已通过 Cookie 接入：${account.uname} (UID:${account.mid})`);
          scheduleBiliWatch();
          sendJson({ ok: true, account });
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
        }
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/api/bili/admin/logout') {
        biliClient.logout();
        log('控制台：已退出 B 站账号并清除本地凭据');
        appendActivity('B站账号已退出登录');
        sendJson({ ok: true });
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/api/bili/admin/test-dm') {
        try {
          const body = await readBody();
          const bCfg = normalizeBiliConfig(cfg.bilibili);
          const toMid = String(body?.toMid || bCfg.ownerMid || '').trim();
          const textMsg = String(body?.text || '哈喽！我是 AGY 哈基米，B 站私信通道已经打通啦～🐾').trim();
          if (!toMid) {
            sendJson({ ok: false, error: '请先填写主人 B 站 UID 或目标测试 UID' }, 400, { safeError: true });
            return true;
          }
          const r = await biliClient.sendDm({ toMid, text: textMsg });
          log(`控制台：向 B 站 UID:${toMid} 发送测试私信成功 (receipt=${r.receipts.join(',')})`);
          sendJson(r);
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
        }
        return true;
      }
      if (req.method === 'GET' && url.pathname === '/api/bili/admin/video-preview') {
        try {
          const target = String(url.searchParams.get('target') || '').trim();
          const visual = String(url.searchParams.get('visual') || 'auto').trim();
          const v = await biliClient.readVideo(target, { visual, maxSubtitleLines: 40, maxComments: 6 });
          sendJson(v);
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
        }
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/api/bili/admin/roam-now') {
        const bCfg = normalizeBiliConfig(cfg.bilibili);
        const r = await triggerBiliRoamShare(bCfg, { force: true });
        sendJson(r, r.ok ? 200 : 400, { safeError: true });
        return true;
      }
      sendJson({ ok: false, error: '未知的 B 站管理接口' }, 404);
      return true;
    }

    if (url.pathname.startsWith('/api/bili/agent/')) {
      const bCfg = normalizeBiliConfig(cfg.bilibili);
      if (req.method === 'GET' && url.pathname === '/api/bili/agent/status') {
        const st = await biliClient.getStatus({ verifyOnline: false, dailyCommentLimit: bCfg.dailyCommentLimit });
        sendJson({
          ok: true,
          loggedIn: st.loggedIn,
          account: st.account ? { mid: st.account.mid, uname: st.account.uname, level: st.account.level } : null,
          ownerMid: bCfg.ownerMid,
          ownerName: bCfg.ownerName,
          allowMids: getAllowedBiliMids(),
          allowSendDm: bCfg.allowSendDm,
          allowPublicComment: bCfg.allowPublicComment,
          quota: st.quota,
          ban: st.ban,
        });
        return true;
      }
      if (req.method === 'GET' && url.pathname === '/api/bili/agent/video') {
        try {
          const target = String(url.searchParams.get('target') || '').trim();
          const page = Number(url.searchParams.get('page')) || 0;
          const visual = String(url.searchParams.get('visual') || 'auto').trim();
          const includeSubtitles = url.searchParams.get('subtitles') !== '0';
          const includeComments = url.searchParams.get('comments') !== '0';
          const maxSubtitleLines = Number(url.searchParams.get('maxSubLines')) || 120;
          const maxComments = Number(url.searchParams.get('maxComments')) || 10;
          const resVideo = await biliClient.readVideo(target, {
            page,
            visual,
            includeSubtitles,
            includeComments,
            maxSubtitleLines,
            maxComments,
          });
          sendJson(resVideo);
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
        }
        return true;
      }
      if (req.method === 'GET' && url.pathname === '/api/bili/agent/search') {
        try {
          const kw = String(url.searchParams.get('keyword') || '').trim();
          const page = Number(url.searchParams.get('page')) || 1;
          const limit = Number(url.searchParams.get('limit')) || 10;
          const resSearch = await biliClient.searchVideos(kw, { page, limit });
          sendJson(resSearch);
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
        }
        return true;
      }
      if (req.method === 'GET' && url.pathname === '/api/bili/agent/inbox') {
        try {
          const kind = String(url.searchParams.get('kind') || 'all');
          const limit = Number(url.searchParams.get('limit')) || 15;
          const resInbox = await biliClient.getInbox({ kind, limit });
          sendJson(resInbox);
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
        }
        return true;
      }
      if (req.method === 'GET' && url.pathname === '/api/bili/agent/dm-history') {
        try {
          const talkerMid = String(url.searchParams.get('mid') || bCfg.ownerMid || '').trim();
          const allowedMids = getAllowedBiliMids();
          if (!allowedMids.includes(talkerMid)) {
            sendJson({ ok: false, error: `目标 UID (${talkerMid || '空'}) 不在允许的 B 站私信白名单内` }, 403, { safeError: true });
            return true;
          }
          const limit = Number(url.searchParams.get('limit')) || 20;
          const resHist = await biliClient.getDmHistory(talkerMid, { limit });
          sendJson(resHist);
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
        }
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/api/bili/agent/send-dm') {
        try {
          if (!bCfg.allowSendDm) {
            sendJson({ ok: false, error: '控制台当前已关闭「允许哈基米发送 B 站私信」开关' }, 403, { safeError: true });
            return true;
          }
          const body = await readBody();
          const toMid = String(body?.toMid || bCfg.ownerMid || '').trim();
          const textMsg = String(body?.text || '').trim();
          if (textMsg && SENSITIVE_RE.test(textMsg)) {
            sendJson({ ok: false, error: '安全审计拦截：消息包含疑似敏感凭据，已拒绝外发' }, 403, { safeError: true });
            return true;
          }
          const stickerPath = body?.stickerId ? resolveBiliStickerFilePath(body.stickerId) : '';
          if (body?.stickerId && !stickerPath) {
            sendJson({ ok: false, error: `未找到表情包 ID: ${body.stickerId}` }, 400, { safeError: true });
            return true;
          }
          const r = await biliClient.sendDm({
            toMid,
            text: textMsg,
            imagePath: stickerPath,
            allowedMids: getAllowedBiliMids(),
          });
          log(`[bili] 哈基米向 UID:${toMid} 发送 B 站私信: ${textMsg.slice(0, 60)}${stickerPath ? ' [+表情包]' : ''}`);
          appendActivity(`B站私信 → UID:${toMid}：${textMsg.slice(0, 60)}${stickerPath ? ' [+表情]' : ''}`);
          sendJson(r);
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
        }
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/api/bili/agent/send-comment') {
        try {
          if (!bCfg.allowPublicComment) {
            sendJson({ ok: false, error: '控制台默认关闭了「允许发表公开 B 站评论/回复」，如需使用请让主人在「B站接入」页开启' }, 403, { safeError: true });
            return true;
          }
          const body = await readBody();
          const msg = String(body?.message || '').trim();
          if (msg && SENSITIVE_RE.test(msg)) {
            sendJson({ ok: false, error: '安全审计拦截：评论包含疑似敏感凭据，已拒绝发送' }, 403, { safeError: true });
            return true;
          }
          const stickerPath = body?.stickerId ? resolveBiliStickerFilePath(body.stickerId) : '';
          const r = await biliClient.sendComment({
            bvid: body?.bvid,
            oid: body?.oid,
            type: body?.type ?? 1,
            root: body?.root,
            parent: body?.parent,
            message: msg,
            imagePath: stickerPath,
            dailyLimit: bCfg.dailyCommentLimit,
          });
          log(`[bili] 哈基米发表 B 站评论 (${r.bvid || r.oid} rpid=${r.rpid}): ${msg.slice(0, 60)}`);
          appendActivity(`B站评论 → ${r.bvid || r.oid} (rpid=${r.rpid})：${msg.slice(0, 60)}`);
          sendJson(r);
        } catch (err) {
          sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
        }
        return true;
      }
      sendJson({ ok: false, error: '未知的 B 站智能体接口' }, 404);
      return true;
    }

    return false;
  };
}
