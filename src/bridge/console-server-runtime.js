import { consolePolicy } from '../v5/console-turn.js';
import { suspendedByMode } from '../v5/lite-runtime-mode.js';
function describeError(e) {
  return e && typeof e === 'object' && 'message' in e ? (e.message ?? String(e)) : String(e);
}
function errorStatus(e) {
  return Number(e && typeof e === 'object' && 'statusCode' in e ? e.statusCode : undefined) || 500;
}
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { verifyExtensionVoiceDeliveryTicket } from '../v5/delivery-guards.js';
import { classifyExternalSessionRequest } from './external-session-authorization.js';
import http from 'node:http';
import crypto from 'node:crypto';
import { assembleConsoleRoutes, routeDomains } from './v5-console-context.js';
import { capture } from './v5-console-bindings.js';
import { serveStatic, serveAvatar, openRequest } from './v5-console-response.js';
import { serveConsolePage, serveStatus, listenConsoleServer } from './v5-console-pages.js';
export {
  getCachedConsoleIndexPayload,
  ifNoneMatchHit,
  selectPrecompressedConsolePayload,
  negotiateGzipPayload,
  negotiateGzipPayloadAsync,
  readStaticAssetWithGzipCache,
} from './v5-console-response.js';
export function startConsoleServerRuntime(bindings, services) {
  const deps = services ? { ...services, ...bindings } : bindings;
  let activeServer;
  const identity = createConsoleIdentity(deps);
  const routes = capture(deps, identity, () => activeServer);
  const bridgeRouter = assembleConsoleRoutes({
    createBridgeRouter: routes.createBridgeRouter,
    domains: routeDomains.map((project) => project(routes)),
  });
  const { access, session, status } = runtimeBindings(deps);
  const ports = createHttpPorts({ access, session, status }, identity, bridgeRouter);
  const server = createConsoleHttpServer((req, res, current) => openRequest({ req, res }, current, ports));
  activeServer = server;
  return listenConsoleServer(deps, server);
}
function createConsoleIdentity(deps) {
  const {
    tokenEq,
    desktopOwnerToken,
    hasActiveNonOwnerCatTurn,
    getCfg,
    getCurrentMode,
    socialV2,
    biliRuntime,
    isOwnerBiliSessionKey,
    isOwnerQqSessionKey,
    isOwnerChatSessionKey = isOwnerQqSessionKey,
    isSessionAllowedInCurrentMode,
    allowed,
    parsePlatformKey,
  } = deps;
  const v2AgentTokenIndex = new Map();
  const biliAgentTokenIndex = new Map();
  const lookupV2SessionByAgentToken = (token) => {
    if (typeof token !== 'string' || !token) return null;
    const cachedKey = v2AgentTokenIndex.get(token);
    if (cachedKey) {
      const st = socialV2.conversations.get(cachedKey);
      if (st?.agentToken && tokenEq(token, st.agentToken)) {
        return [cachedKey, st];
      }
      v2AgentTokenIndex.delete(token);
    }
    v2AgentTokenIndex.clear();
    let matched = null;
    for (const [k, st] of socialV2.conversations.entries()) {
      if (st?.agentToken) {
        v2AgentTokenIndex.set(st.agentToken, k);
        if (!matched && tokenEq(token, st.agentToken)) matched = [k, st];
      }
    }
    return matched;
  };
  const lookupBiliSessionByAgentToken = (token) => {
    if (typeof token !== 'string' || !token) return null;
    const cachedBKey = biliAgentTokenIndex.get(token);
    if (cachedBKey) {
      const bTok = biliRuntime.sessionTokens.get(cachedBKey);
      if (bTok && tokenEq(token, bTok)) return [cachedBKey, bTok];
      biliAgentTokenIndex.delete(token);
    }
    biliAgentTokenIndex.clear();
    let matched = null;
    for (const [bKey, bTok] of biliRuntime.sessionTokens.entries()) {
      if (bTok) {
        biliAgentTokenIndex.set(bTok, bKey);
        if (!matched && tokenEq(token, bTok)) matched = [bKey, bTok];
      }
    }
    return matched;
  };
  const isLiveAgentToken = (token) => Boolean(lookupV2SessionByAgentToken(token) || lookupBiliSessionByAgentToken(token));
  const isBiliAgentToken = (token) => Boolean(lookupBiliSessionByAgentToken(token));
  return createConsolePolicy({
    lookupV2SessionByAgentToken,
    isOwnerChatSessionKey,
    isOwnerQqSessionKey,
    lookupBiliSessionByAgentToken,
    tokenEq,
    isOwnerBiliSessionKey,
    biliRuntime,
    desktopOwnerToken,
    hasActiveNonOwnerCatTurn,
    isSessionAllowedInCurrentMode,
    getCurrentMode,
    parsePlatformKey,
    allowed,
    getCfg,
    isLiveAgentToken,
    isBiliAgentToken,
  });
}
function createConsolePolicy({
  lookupV2SessionByAgentToken,
  isOwnerChatSessionKey,
  isOwnerQqSessionKey,
  lookupBiliSessionByAgentToken,
  tokenEq,
  isOwnerBiliSessionKey,
  biliRuntime,
  desktopOwnerToken,
  hasActiveNonOwnerCatTurn,
  isSessionAllowedInCurrentMode,
  getCurrentMode,
  parsePlatformKey,
  allowed,
  getCfg,
  isLiveAgentToken,
  isBiliAgentToken,
}) {
  const resolveAgentTokenIdentity = (token) => {
    if (typeof token !== 'string' || !token) {
      return { valid: false, kind: 'unknown', key: '', mid: '' };
    }
    const v2Hit = lookupV2SessionByAgentToken(token);
    if (v2Hit) {
      const [k] = v2Hit;
      const isOwnerChat = typeof isOwnerChatSessionKey === 'function' ? isOwnerChatSessionKey(k) : isOwnerQqSessionKey(k);
      return {
        valid: true,
        kind: isOwnerChat ? 'qq-owner' : 'qq-other',
        channel: String(k).startsWith('wechat:') ? 'wechat' : 'qq',
        key: k,
        mid: '',
      };
    }
    const biliHit = lookupBiliSessionByAgentToken(token);
    for (const [bKey, bTok] of biliHit ? [biliHit] : []) {
      if (bTok && tokenEq(token, bTok)) {
        const dmMatch = /^bili-dm:(\d{1,20})$/.exec(bKey);
        if (dmMatch) {
          return {
            valid: true,
            kind: isOwnerBiliSessionKey(bKey) ? 'bili-owner-dm' : 'bili-friend-dm',
            key: bKey,
            mid: dmMatch[1],
          };
        }
        const inboxMatch = /^bili-inbox:(\d{1,20})$/.exec(bKey);
        if (inboxMatch) {
          const now = Date.now();
          const allowedCommentTargets = (biliRuntime.commentTargets.get(bKey) || []).filter((t) => now - t.createdAt < 2 * 3600_000);
          return {
            valid: true,
            kind: 'bili-inbox',
            key: bKey,
            mid: inboxMatch[1],
            allowedCommentTargets,
          };
        }
        if (bKey === 'bili-roam' || bKey === 'bili-roam-comment') {
          const now = Date.now();
          const targets = [...(biliRuntime.commentTargets.get('bili-roam') || []), ...(biliRuntime.commentTargets.get('bili-roam-comment') || [])].filter(
            (t) => now - t.createdAt < 2 * 3600_000,
          );
          return {
            valid: true,
            kind: 'bili-roam',
            key: 'bili-roam',
            mid: '',
            allowedCommentTargets: targets,
          };
        }
        return { valid: false, kind: 'unknown', key: bKey, mid: '' };
      }
    }
    return { valid: false, kind: 'unknown', key: '', mid: '' };
  };
  const verifyDesktopOwnerCall = (reqObj) => {
    if (!reqObj || !reqObj.headers) return false;
    if (reqObj.headers['x-agent-self-key']) return false;
    const dTok = String(reqObj.headers['x-desktop-token'] || '').trim();
    if (!desktopOwnerToken || !dTok || !tokenEq(dTok, desktopOwnerToken)) return false;
    if (hasActiveNonOwnerCatTurn()) return false;
    return true;
  };
  const isOwnerAgentToken = (token) => {
    const info = resolveAgentTokenIdentity(token);
    return Boolean(info.valid && (info.kind === 'qq-owner' || info.kind === 'bili-owner-dm'));
  };
  const v2SessionAllowed = (key) => {
    if (!isSessionAllowedInCurrentMode(key)) return false;
    if (getCurrentMode() !== 'closed-agent') return true;
    const parsed = parsePlatformKey(key);
    return Boolean(parsed && allowed(parsed.kind, parsed.id, getCfg(), parsed.platform));
  };
  const agentMemberView = (value, agentCall) => {
    if (!agentCall || getCfg().socialV2?.privacy?.exposeUserId === true) return value;
    if (Array.isArray(value)) return value.map((item) => agentMemberView(item, true));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value)
        .filter(([name]) => !['userId', 'user_id', 'isOwner'].includes(name))
        .map(([name, child]) => [name, agentMemberView(child, true)]),
    );
  };
  return {
    isOwnerAgentToken,
    v2SessionAllowed,
    resolveAgentTokenIdentity,
    verifyDesktopOwnerCall,
    agentMemberView,
    lookupV2SessionByAgentToken,
    lookupBiliSessionByAgentToken,
    isLiveAgentToken,
    isBiliAgentToken,
  };
}
function runtimeBindings(deps) {
  const {
    PLUGIN_VERSION,
    ROOT,
    CODE_ROOT,
    STATE_DIR,
    port,
    tokenEq,
    getConsoleToken,
    adminOnlyV2Paths,
    tokenlessAgentAllowedPrefixes,
    isBlockedAvatarUid,
    guardResponseAlive,
    markConnectionClose,
    proxyAwareFetch,
    handleConsoleDoctorRoutes,
    evaluateScopedMcpAccess,
    probeFfmpegExecutable,
    renderConsoleAuthHtml,
    getConsoleAssetVer,
    isVirtualSystemFriend,
    getCfg,
    getState,
    resolveSessionPlatform,
    getStateWritable,
    getApi,
    getIsAgyBackend,
    getDshReady,
    getCurrentMode,
    getClosedAgentPreset,
    getSelfUserId,
    resolveSessionRole,
    getSelfDisplayName,
    getStickerStoreWritable,
    getSlangStoreWritable,
    socialV2,
    biliRuntime,
    activeTurnReadOnlyLeases,
    pendingWakeKeys = null,
    activeWaits = null,
    botPermissions,
    silenceJudge,
    sqliteMemory,
    semanticAux,
    genericAdapter,
    whaleWechatAdapter = null,
    biliClient,
    runtimeDb,
    slowWorkerPool,
    elasticRollover,
    runtimeMetrics,
    extensionManager,
    autoHealWatchdog,
    drainSlowRuntimeQueue,
    canonicalV2Key,
    onebotHealthSnapshot,
    wechatHealthSnapshot,
    isAgyEngineReady,
    getLocalVersionInfo,
    readActivityTail,
    log,
    readRoleState,
    maskTtsConfig,
  } = deps;
  return {
    access: {
      PLUGIN_VERSION,
      ROOT,
      CODE_ROOT,
      STATE_DIR,
      port,
      tokenEq,
      getConsoleToken,
      adminOnlyV2Paths,
      tokenlessAgentAllowedPrefixes,
      isBlockedAvatarUid,
      guardResponseAlive,
      markConnectionClose,
      proxyAwareFetch,
      handleConsoleDoctorRoutes,
      evaluateScopedMcpAccess,
      probeFfmpegExecutable,
      renderConsoleAuthHtml,
      getConsoleAssetVer,
      isVirtualSystemFriend,
    },
    session: {
      getCfg,
      getState,
      ...(resolveSessionPlatform ? { resolveSessionPlatform } : {}),
      getStateWritable,
      getApi,
      getIsAgyBackend,
      getDshReady,
      getCurrentMode,
      getClosedAgentPreset,
      getSelfUserId,
      resolveSessionRole,
      getSelfDisplayName,
      getStickerStoreWritable,
      getSlangStoreWritable,
      socialV2,
      biliRuntime,
      activeTurnReadOnlyLeases,
      pendingWakeKeys,
      activeWaits,
      botPermissions,
      silenceJudge,
      sqliteMemory,
      semanticAux,
      genericAdapter,
    },
    status: {
      whaleWechatAdapter,
      biliClient,
      runtimeDb,
      slowWorkerPool,
      elasticRollover,
      runtimeMetrics,
      extensionManager,
      autoHealWatchdog,
      drainSlowRuntimeQueue,
      canonicalV2Key,
      onebotHealthSnapshot,
      wechatHealthSnapshot,
      isAgyEngineReady,
      getLocalVersionInfo,
      readActivityTail,
      log,
      readRoleState,
      maskTtsConfig,
    },
  };
}
function createHttpPorts({ access, session, status }, identity, bridgeRouter) {
  const { resolveAgentTokenIdentity, lookupV2SessionByAgentToken, lookupBiliSessionByAgentToken, isLiveAgentToken, isBiliAgentToken } = identity;
  const qqAvatarCache = new Map();
  const runtimeSidecarToken =
    String(
      process.env.QQ_CAT_SIDECAR_TOKEN ||
        process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN ||
        process.env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN ||
        process.env.ANTIGRAVITY_SIDECAR_WEB_TOKEN ||
        '',
    ).trim() || crypto.randomBytes(24).toString('hex');
  const readBridgeCookie = (reqObj, name) => {
    const rawCookie = String(reqObj?.headers?.cookie || '');
    if (!rawCookie) return '';
    for (const part of rawCookie.split(';')) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      if (part.slice(0, eq).trim() === name) {
        try {
          return decodeURIComponent(part.slice(eq + 1).trim());
        } catch {
          return part.slice(eq + 1).trim();
        }
      }
    }
    return '';
  };
  return {
    ...access,
    ...session,
    ...status,
    resolveAgentTokenIdentity,
    lookupV2SessionByAgentToken,
    lookupBiliSessionByAgentToken,
    isLiveAgentToken,
    isBiliAgentToken,
    bridgeRouter,
    qqAvatarCache,
    runtimeSidecarToken,
    readBridgeCookie,
  };
}
function createConsoleHttpServer(beginRequest) {
  const server = http.createServer(async (req, res) => {
    const input = beginRequest(req, res, server);
    if (!input || (await serveStatic(input))) return;
    const {
      isWallpaperWebSiteReq,
      sendJson,
      bridgeRouter,
      url,
      readBody,
      isLoopback,
      getConsoleToken,
      isSidecarReq,
      readBridgeCookie,
      tokenEq,
      runtimeSidecarToken,
      genericAdapter,
      isWhaleReq,
      whaleWechatAdapter,
    } = input;
    if (req.method === 'GET' && url.pathname === '/api/memory-v2/avatar') {
      return serveAvatar(input);
    }
    // Web 交互壁纸能力隔离静态站点（sandbox="allow-scripts" 内子资源无控制台令牌，由 192-bit 随机能力令牌与工程目录围栏保护）
    if (isWallpaperWebSiteReq) {
      if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return;
      }
      if (await bridgeRouter(req, res, url, { readBody, sendJson, closedAgentMedia: false, isLoopback })) {
        return;
      }
      sendJson({ ok: false, error: '无效或已过期的 Web 壁纸访问会话' }, 404);
      return;
    }
    const consoleToken = getConsoleToken();
    const queryToken = url.searchParams.get('token');
    const suppliedSidecarToken = String(
      req.headers['x-sidecar-token'] ??
        url.searchParams.get('sidecarToken') ??
        (isSidecarReq ? queryToken : '') ??
        readBridgeCookie(req, '__cat_sidecar_tok') ??
        '',
    ).trim();
    const sidecarShellGet = isSidecarReq && req.method === 'GET' && ['/', '/index.html', '/preload.js'].includes(url.pathname);
    const sidecarAuthOk = isSidecarReq && (sidecarShellGet || tokenEq(suppliedSidecarToken, runtimeSidecarToken));
    const allowReadCookie =
      !isSidecarReq &&
      (req.method === 'GET' || req.method === 'HEAD') &&
      req.headers['x-agent-call'] === undefined &&
      req.headers['x-agent-token'] === undefined &&
      String(req.headers['sec-fetch-site'] || '').toLowerCase() !== 'cross-site';
    const cookieConsoleTok = allowReadCookie ? readBridgeCookie(req, '__cat_console_tok') : '';
    const suppliedToken = String(queryToken ?? req.headers['x-console-token'] ?? cookieConsoleTok ?? '');
    const tokenMatches =
      sidecarAuthOk ||
      (() => {
        if (!consoleToken) return false;
        const a = Buffer.from(suppliedToken, 'utf8');
        const b = Buffer.from(consoleToken, 'utf8');
        if (a.length !== b.length) return false;
        return crypto.timingSafeEqual(a, b);
      })();
    if (suspendedByMode(url.pathname)) {
      sendJson({ ok: false, error: '服务暂停，请切回完整模式并重启后使用' }, 503);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/generic/v1/message') {
      const ctype = String(req.headers['content-type'] ?? '');
      if (!ctype.toLowerCase().includes('application/json')) {
        sendJson({ ok: false, error: '请求必须是 application/json' }, 415);
        return;
      }
      await genericAdapter.handleHttpMessage(req, res, url, readBody, sendJson);
      return;
    }
    if (isWhaleReq) {
      if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '禁止内部会话代理调用外部微信桥接网关端点' }, 403);
        return;
      }
      if (req.method !== 'GET') {
        const hasBody = req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0;
        const ctype = String(req.headers['content-type'] ?? '');
        if (hasBody && !ctype.toLowerCase().includes('application/json')) {
          sendJson({ ok: false, error: '请求必须是 application/json' }, 415);
          return;
        }
      }
      try {
        const handled = await whaleWechatAdapter.handleHttpRequest(req, res, url, {
          readBody,
          sendJson,
          isLoopback,
        });
        if (!handled) sendJson({ ok: false, error: 'not found' }, 404);
      } catch (err) {
        sendJson({ ok: false, error: describeError(err) }, errorStatus(err), { safeError: true });
      }
      return;
    }
    if (!allowConsoleRequest(input, { consoleToken, tokenMatches, suppliedToken })) return;
    return routeConsole(input, tokenMatches);
  });
  return server;
}
function allowConsoleRequest(input, { consoleToken, tokenMatches, suppliedToken }) {
  const {
    req,
    url,
    isLoopback,
    isSidecarReq,
    lookupV2SessionByAgentToken,
    lookupBiliSessionByAgentToken,
    socialV2,
    sendJson,
    res,
    SECURITY_HEADERS,
    renderConsoleAuthHtml,
    isLiveAgentToken,
    tokenlessAgentAllowedPrefixes,
    isTrustedPluginOrigin,
    boundPort,
  } = input;
  const { allowed: externalSessionAuth, externalBiliDm } = classifyExternalSessionRequest(req, url.pathname, {
    isLoopback,
    isSidecarReq,
    lookupSocialSession: lookupV2SessionByAgentToken,
    lookupBiliSession: lookupBiliSessionByAgentToken,
  });
  if (externalBiliDm && (socialV2.paused || !externalSessionAuth)) {
    sendJson({ ok: false, error: '当前不允许通过备用模型回复 B 站私信' }, 403);
    return false;
  }
  const extVoiceTicketAuth =
    isLoopback &&
    req.method === 'POST' &&
    url.pathname === '/api/socialV2/ext-deliver-voice' &&
    Boolean(req.headers['x-ext-delivery-ticket']) &&
    verifyExtensionVoiceDeliveryTicket(String(req.headers['x-ext-delivery-ticket']), { consume: false }).ok;
  if (consoleToken && !tokenMatches && !externalSessionAuth && !extVoiceTicketAuth) {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/pet' || url.pathname === '/pet.html')) {
      res.writeHead(401, { 'content-type': 'text/html; charset=utf-8', ...SECURITY_HEADERS });
      res.end(renderConsoleAuthHtml(suppliedToken));
    } else {
      sendJson({ ok: false, error: '未授权：请提供控制台访问令牌' }, 401);
    }
    return false;
  }
  if (req.headers['x-agent-call'] !== undefined) {
    const agentToken = req.headers['x-agent-token'];
    const hasToken = typeof agentToken === 'string' && agentToken !== '';
    if (hasToken && !isLiveAgentToken(agentToken)) {
      sendJson({ ok: false, error: '未授权：智能体调用携带的会话令牌无效' }, 403);
      return false;
    }
    if (!hasToken) {
      const prefixes = Array.isArray(tokenlessAgentAllowedPrefixes) ? tokenlessAgentAllowedPrefixes : [];
      const tokenlessAgentAllowed = url.pathname === '/api/status' || prefixes.some((pfx) => url.pathname.startsWith(pfx));
      if (!tokenlessAgentAllowed) {
        sendJson({ ok: false, error: '未授权：该接口的智能体调用必须携带有效的会话令牌' }, 403);
        return false;
      }
    }
  }
  if (req.method !== 'GET') {
    const ctype = String(req.headers['content-type'] ?? '');
    if (!ctype.toLowerCase().includes('application/json')) {
      sendJson({ ok: false, error: '请求必须是 application/json' }, 415);
      return false;
    }
    const origin = req.headers['origin'];
    if (origin && !isSidecarReq && !isTrustedPluginOrigin) {
      let originHost = '';
      try {
        originHost = new URL(String(origin)).host;
      } catch (cause) {
        fallbackChannel.publish('bridge.console-server-runtime:lookup:createConsoleHttpServer.URL', cause);
      }
      if (![`127.0.0.1:${boundPort}`, `localhost:${boundPort}`, `[::1]:${boundPort}`].includes(originHost)) {
        sendJson({ ok: false, error: '跨站请求被拒绝' }, 403);
        return false;
      }
    }
  }
  return true;
}
function agentAccess(input, cfg, currentMode) {
  const {
    url,
    isBiliAgentToken,
    req,
    sendJson,
    socialV2,
    resolveAgentTokenIdentity,
    canonicalV2Key,
    activeTurnReadOnlyLeases,
    pendingWakeKeys,
    activeWaits,
    evaluateScopedMcpAccess,
    adminOnlyV2Paths,
  } = input;
  const closedAgentMedia =
    currentMode === 'closed-agent' &&
    [
      '/api/socialV2/sticker-list',
      '/api/socialV2/sticker-image',
      '/api/socialV2/send-sticker',
      '/api/socialV2/self-image',
      '/api/socialV2/shared-memory',
      '/api/socialV2/shared-memory-add',
      '/api/socialV2/qq-faces',
    ].includes(url.pathname);
  const biliSharedMemPass =
    (url.pathname === '/api/socialV2/shared-memory' || url.pathname === '/api/socialV2/shared-memory-add') &&
    isBiliAgentToken(String(req.headers['x-agent-token'] || ''));
  if (req.headers['x-agent-token'] === '') {
    sendJson({ ok: false, error: 'agent token 不能为空' }, 403);
    return;
  }
  if (
    !closedAgentMedia &&
    !biliSharedMemPass &&
    socialV2.paused &&
    req.headers['x-agent-token'] &&
    (url.pathname.startsWith('/api/socialV2/') ||
      url.pathname.startsWith('/api/send/') ||
      url.pathname.startsWith('/api/images/') ||
      url.pathname.startsWith('/api/music/agent/') ||
      url.pathname.startsWith('/api/ncm/agent/'))
  ) {
    sendJson({ ok: false, error: 'AI 已暂停，当前不允许执行 v2 工具' }, 403);
    return;
  }
  if (
    !closedAgentMedia &&
    !biliSharedMemPass &&
    cfg.socialV2?.enabled === false &&
    req.headers['x-agent-token'] &&
    (url.pathname.startsWith('/api/socialV2/') ||
      url.pathname.startsWith('/api/send/') ||
      url.pathname.startsWith('/api/images/') ||
      url.pathname.startsWith('/api/music/agent/') ||
      url.pathname.startsWith('/api/ncm/agent/'))
  ) {
    sendJson({ ok: false, error: '二代模式已关闭，当前不允许执行 v2 工具' }, 403);
    return;
  }
  const authorizeAgentRequest = () => {
    if (req.headers['x-agent-token'] && url.pathname.startsWith('/api/socialV2/') && currentMode !== 'reserved2' && !closedAgentMedia && !biliSharedMemPass) {
      sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
      return;
    }
    if (req.headers['x-agent-token'] && !biliSharedMemPass) {
      const qKey = url.searchParams.has('key') ? String(url.searchParams.get('key') || '').trim() : '';
      const ident = resolveAgentTokenIdentity(String(req.headers['x-agent-token']));
      if (ident?.key) {
        const canonIdent = canonicalV2Key(ident.key) || ident.key;
        const altIdent = canonIdent.startsWith('qq:')
          ? canonIdent.slice(3)
          : /^(?:group|private):/i.test(canonIdent)
            ? `qq:${canonIdent}`
            : '';
        const leaseHitKey = activeTurnReadOnlyLeases?.has?.(canonIdent)
          ? canonIdent
          : ident.key !== canonIdent && activeTurnReadOnlyLeases?.has?.(ident.key)
            ? ident.key
            : altIdent && activeTurnReadOnlyLeases?.has?.(altIdent)
              ? altIdent
              : canonIdent;
        const rawLease = activeTurnReadOnlyLeases?.get?.(leaseHitKey);
        const validLease = rawLease && rawLease.expiresAt > Date.now() ? rawLease : null;
        if (rawLease && !validLease) activeTurnReadOnlyLeases.delete(leaseHitKey);
        const isGroupIdent = /(?:^|:)group:/i.test(canonIdent);
        const groupToolTurnOpen =
          isGroupIdent &&
          cfg.socialV2?.fastPath?.scopedReadOnlyMcp !== true &&
          (cfg.socialV2?.wake?.preSleepWaitEnabled === true || cfg.socialV2?.fastPath?.enabled === false);
        const hasInFlightTurn = Boolean(
          validLease ||
            pendingWakeKeys?.has?.(canonIdent) ||
            pendingWakeKeys?.has?.(ident.key) ||
            (altIdent && pendingWakeKeys?.has?.(altIdent)) ||
            activeWaits?.has?.(canonIdent) ||
            activeWaits?.has?.(ident.key) ||
            (altIdent && activeWaits?.has?.(altIdent)),
        );
        const effectiveLease =
          groupToolTurnOpen && hasInFlightTurn
            ? validLease
              ? { ...validLease, mode: 'open', enforceTextReadOnly: false, enforceActionGate: false }
              : { mode: 'open', enforceTextReadOnly: false, enforceActionGate: false, allowedCategories: [] }
            : validLease;
        const scCheck = evaluateScopedMcpAccess({
          boundKey: ident.key,
          requestedKey: qKey || ident.key,
          toolName: url.pathname,
          scopedReadOnlyMcp: cfg.socialV2?.fastPath?.scopedReadOnlyMcp ?? 'auto',
          denyWritesWithoutLease: cfg.socialV2?.fastPath?.denyWritesWithoutLease !== false,
          turnPolicy: consolePolicy(activeTurnReadOnlyLeases, canonIdent, effectiveLease),
          canonicalizeKey: (k) => canonicalV2Key(k) ?? '',
        });
        if (!scCheck.allowed) {
          sendJson({ ok: false, error: scCheck.reason, code: scCheck.code }, scCheck.status);
          return;
        }
      }
    }
    if (
      req.headers['x-agent-token'] &&
      (adminOnlyV2Paths.includes(url.pathname) ||
        url.pathname.startsWith('/api/memory-v2/') ||
        (url.pathname === '/api/socialV2/feedback' && req.method === 'GET') ||
        (url.pathname === '/api/socialV2/tool-log' && req.method === 'GET'))
    ) {
      sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
      return;
    }
    if (req.headers['x-agent-token'] && (url.pathname === '/api/stickers' || url.pathname.startsWith('/api/stickers/'))) {
      sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
      return;
    }
    return { closedAgentMedia };
  };
  return authorizeAgentRequest();
}
function allowOperations({ req, url, sendJson, getSlangStoreWritable, getStickerStoreWritable }) {
  if (req.headers['x-agent-token']) {
    const agentAllowed =
      url.pathname === '/api/status' ||
      url.pathname.startsWith('/api/socialV2/') ||
      url.pathname.startsWith('/api/send/') ||
      url.pathname.startsWith('/api/images/') ||
      url.pathname.startsWith('/api/bili/agent/') ||
      url.pathname.startsWith('/api/douyin/agent/') ||
      url.pathname.startsWith('/api/qzone/agent/') ||
      url.pathname.startsWith('/api/ncm/agent/') ||
      url.pathname.startsWith('/api/music/agent/') ||
      url.pathname.startsWith('/api/remote-task/agent/') ||
      url.pathname.startsWith('/api/group-admin/agent/') ||
      url.pathname === '/api/authorize/read';
    if (!agentAllowed) {
      sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
      return false;
    }
  }
  if (req.method !== 'GET') {
    const readonlyStore =
      !getSlangStoreWritable() &&
      (url.pathname === '/api/slang' ||
        url.pathname === '/api/slang/clear' ||
        url.pathname === '/api/slang/extract' ||
        url.pathname === '/api/slang/research' ||
        url.pathname === '/api/slang/import' ||
        url.pathname === '/api/slang/lookup-online' ||
        url.pathname.startsWith('/api/slang/batch-') ||
        url.pathname === '/api/socialV2/slang/submit')
        ? '黑话库'
        : !getStickerStoreWritable() &&
            (url.pathname === '/api/stickers/sync' ||
              url.pathname === '/api/stickers/note' ||
              url.pathname === '/api/stickers/remark' ||
              url.pathname === '/api/stickers/batch-import' ||
              url.pathname === '/api/stickers/auto-tag' ||
              url.pathname === '/api/stickers/update' ||
              url.pathname === '/api/stickers/delete' ||
              url.pathname === '/api/socialV2/sticker-note' ||
              url.pathname === '/api/socialV2/sticker-remark' ||
              url.pathname === '/api/socialV2/collect-sticker')
          ? '表情库'
          : '';
    if (readonlyStore) {
      sendJson(
        {
          ok: false,
          error: `${readonlyStore}处于只读降级状态（启动时加载失败，未覆盖原文件），本次修改不会落盘；请修复 state/ 下的对应文件后重启桥接`,
        },
        503,
        { safeError: true },
      );
      return false;
    }
  }
  return true;
}
async function routeConsole(input, consoleAuthenticated) {
  const {
    getCfg,
    getCurrentMode,
    handleConsoleDoctorRoutes,
    req,
    url,
    readBody,
    sendJson,
    ROOT,
    getIsAgyBackend,
    getApi,
    getDshReady,
    isAgyEngineReady,
    onebotHealthSnapshot,
    getSelfUserId,
    resolveSessionRole,
    getSelfDisplayName,
    boundBridgePort,
    getStateWritable,
    sqliteMemory,
    runtimeDb,
    slowWorkerPool,
    elasticRollover,
    extensionManager,
    botPermissions,
    autoHealWatchdog,
    semanticAux,
    drainSlowRuntimeQueue,
    bridgeRouter,
    res,
    isLoopback,
  } = input;
  const cfg = getCfg();
  const currentMode = getCurrentMode();
  try {
    const access = agentAccess(input, cfg, currentMode);
    if (!access || !allowOperations(input)) return;
    const { closedAgentMedia } = access;
    if (serveConsolePage(input)) return;
    if (req.method === 'GET' && url.pathname === '/api/status') {
      await serveStatus(input, cfg, currentMode);
      return;
    }
    if (
      await handleConsoleDoctorRoutes(req, url, {
        readBody,
        sendJson,
        rootDir: ROOT,
        cfg,
        isAgyBackend: getIsAgyBackend(),
        api: getApi(),
        getDshReady,
        isAgyEngineReady,
        onebotHealthSnapshot,
        getSelfUserId,
        resolveSessionRole,
        getSelfDisplayName,
        boundBridgePort,
        getStateWritable,
        sqliteMemory,
        runtimeDb,
        slowWorkerPool,
        elasticRollover,
        extensionManager,
        botPermissions,
        autoHealWatchdog,
        semanticAux,
        drainSlowRuntimeQueue,
      })
    ) {
      return;
    }
    // Credential and external upload settings require proof of a console token.
    if (url.pathname === '/api/reverse-image-search/config' || url.pathname === '/api/novelai/config') {
      if (await bridgeRouter(req, res, url, { readBody, sendJson, closedAgentMedia, isLoopback, consoleAuthenticated })) return;
    } else if (await bridgeRouter(req, res, url, { readBody, sendJson, closedAgentMedia, isLoopback })) {
      return;
    }
    sendJson({ ok: false, error: 'not found' }, 404);
  } catch (error) {
    const status = errorStatus(error);
    sendJson({ ok: false, error: describeError(error) }, status);
  }
}
