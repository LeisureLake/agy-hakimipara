/**
 * 小黑盒社区 · 全量版（混合 MCP、逛贴与记忆联动） (index.mjs)
 *
 * 兼容 AGY 哈基米控制台 v4.1.6+ 热插拔扩展规范：
 * - 零第三方 npm 依赖，内置独立 MCP 服务 (mcp/mcp-server.mjs)
 * - HTTP 轻量读帖（兼容纯数字与手机分享十六进制 link_id）+ 专用 Chrome CDP 混合发帖/传图/评论
 * - 控制台内嵌沙箱面板 (setupGuide.panelAction) + 0-Token 斜杠命令 + 严格 isOwner 鉴权
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HeyboxService,
  extractHeyboxLinkId,
  normalizeHeyboxConfig,
} from './heybox-core.mjs';
import { HeyboxCdpBridge, detectChromiumExecutable } from './heybox-cdp.mjs';

const EXTENSION_META = {
  id: 'heybox-community',
  name: '小黑盒社区 · 混合 MCP、逛贴与记忆联动',
  version: '2.0.0',
  description:
    '自包含小黑盒（Heybox）全量版社区扩展：内置零依赖独立 MCP 服务（10 个工具）、HTTP 轻量读帖/搜帖/查游戏库（兼容手机分享十六进制 link_id 与正文/热评图片提取）、专用 Chrome CDP 混合发帖/传图/评论、控制台内嵌沙箱扫码面板、0-Token 逛贴记忆沉淀与严格主人鉴权。',
  module: 'channels',
  capsuleId: 'heybox-community',
  capsuleLabel: '小黑盒社区',
  tags: ['小黑盒', 'Heybox', '游戏社区', '记忆联动', '游戏库', 'MCP'],
  author: '1145-abc',
  license: 'MIT',
  api: 1,
  capabilities: ['network', 'filesystem', 'process', 'external-mcp'],
};

const servicePool = new Map(); // stateDir -> HeyboxService
const publicQueryCooldown = new Map(); // sessionKey -> lastTs
let activeQrSession = null;

function resolveExtensionRoot(extensionDir = '') {
  if (extensionDir && fs.existsSync(extensionDir)) {
    return path.resolve(extensionDir);
  }
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(moduleDir.replace(/[\\/]\.hakimi-cache[\\/][^\\/]+$/, ''));
}

function resolvePersistentStateDir(extensionDir = '') {
  const extRoot = resolveExtensionRoot(extensionDir);
  let geminiDir = path.join(os.homedir(), '.gemini');
  const parentDir = path.dirname(extRoot);
  if (path.basename(parentDir).toLowerCase() === 'extensions') {
    const candidateHakimiDir = path.dirname(parentDir);
    const candidateGemini = path.dirname(candidateHakimiDir);
    if (path.basename(candidateGemini).toLowerCase() === '.gemini') {
      geminiDir = candidateGemini;
    }
  }
  const stateDir = path.join(geminiDir, 'heybox-community', 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  const legacyInterDir = path.join(geminiDir, 'heybox-interactive', 'state');
  try {
    if (fs.existsSync(legacyInterDir)) {
      for (const fname of ['heybox-credentials.json', 'heybox-state.json']) {
        const src = path.join(legacyInterDir, fname);
        const dst = path.join(stateDir, fname);
        if (fs.existsSync(src) && !fs.existsSync(dst)) {
          fs.copyFileSync(src, dst);
          try { fs.chmodSync(dst, 0o600); } catch {}
        }
      }
    }
  } catch {}
  return { extRoot, stateDir };
}

function getHeyboxService(stateDir) {
  let svc = servicePool.get(stateDir);
  if (!svc) {
    svc = new HeyboxService({ stateDir });
    servicePool.set(stateDir, svc);
  }
  return svc;
}

function mapSettingsToHeyboxConfig(raw = {}) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const base = normalizeHeyboxConfig({
    enabled: s.enabled !== false,
    ownerHeyboxId: s.ownerHeyboxId || '',
    ownerName: s.ownerName || '主人',
    allowHeyboxIds: s.allowHeyboxIds || '',
    allowSendDm: s.allowSendDm === true,
    allowLike: s.allowLike === true,
    allowComment: s.allowComment === true,
    allowPost: s.allowPost === true,
    allowPostImages: s.allowPostImages === true,
    allowShare: s.allowShare !== false,
    syncToSharedMemory: s.syncToSharedMemory !== false,
    dailyLikeLimit: s.dailyLikeLimit ?? 15,
    dailyCommentLimit: s.dailyCommentLimit ?? 5,
    dailyPostLimit: s.dailyPostLimit ?? 2,
    dailyTaskFocusKeywords: s.focusKeywords || '',
    dailyTaskBlockKeywords: s.blockKeywords ?? '引战, 节奏, 广告, 标题党',
    dailyTaskReadCount: s.roamReadCount ?? 3,
    dailyTaskAutoLikeCount: s.roamAutoLikeCount ?? 0,
    cdpPort: s.cdpPort ?? 9323,
    cdpBrowserPath: s.cdpBrowserPath || '',
  });
  return {
    ...base,
    allowGroupMemberSharedLogin: s.allowGroupMemberSharedLogin === true,
  };
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function syncMcpConfigFile(stateDir, cfg) {
  const safeCfg = { ...cfg };
  atomicWriteJson(path.join(stateDir, 'mcp-config.json'), safeCfg);
}

function buildMcpSnippet(extRoot, stateDir) {
  const serverPath = path.join(extRoot, 'mcp', 'mcp-server.mjs');
  return {
    mcpServers: {
      'heybox-community': {
        command: 'node',
        args: [serverPath],
        env: {
          HEYBOX_STATE_DIR: stateDir,
        },
      },
    },
  };
}

function escapeHtml(str = '') {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function createRuntime(extensionDir = '', config = {}) {
  const { extRoot, stateDir } = resolvePersistentStateDir(extensionDir);
  const cfg = mapSettingsToHeyboxConfig(config);
  syncMcpConfigFile(stateDir, cfg);
  const heybox = getHeyboxService(stateDir);
  const cdp = new HeyboxCdpBridge({ stateDir, port: cfg.cdpPort, browserPath: cfg.cdpBrowserPath });
  const rawManual = String(config?.manualCookie || config?.heyboxCookie || '').trim();
  if (rawManual && /(?:pkey|user_pkey)=/i.test(rawManual)) {
    try {
      const cur = heybox.loadCredentialRecord();
      if (cur.source !== 'qr-login') {
        heybox.saveCookies(rawManual, { source: 'manual-cookie' });
      }
    } catch {}
  }
  return { extRoot, stateDir, cfg, heybox, cdp };
}

function renderSandboxedPanelHtml({ status, cdpStatus, cfg, mcpSnippet, qrDataUrl, qrTip }) {
  const loggedIn = Boolean(status?.loggedIn);
  const accountLabel = loggedIn
    ? `${status.account?.username || '小黑盒用户'} (ID: ${status.account?.heyboxId || '未知'})`
    : '尚未登录小黑盒账号';
  const cdpRunning = Boolean(cdpStatus?.running);
  const snippetJson = JSON.stringify(mcpSnippet, null, 2);

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
  :root { color-scheme: dark light; }
  body {
    margin: 0; padding: 14px; font-family: system-ui, -apple-system, sans-serif;
    background: #14171f; color: #e8ecf5; font-size: 13px; line-height: 1.5;
  }
  .card {
    background: #1c212d; border: 1px solid #2b3244; border-radius: 10px;
    padding: 12px 14px; margin-bottom: 12px;
  }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .pill {
    display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px;
    background: #2b3244; color: #b9c3da;
  }
  .pill.ok { background: #173c2a; color: #6ee7b7; }
  .muted { color: #9aa5be; font-size: 12px; margin-top: 4px; }
  pre {
    background: #0f1218; border: 1px solid #2b3244; border-radius: 8px;
    padding: 10px; overflow: auto; font-size: 12px; color: #d6e1ff; margin: 8px 0 0;
  }
  button {
    background: #3b82f6; color: #fff; border: 0; border-radius: 6px;
    padding: 6px 12px; cursor: pointer; font-size: 12px;
  }
  .qr-box {
    display: flex; align-items: center; gap: 14px; margin-top: 10px;
    background: #ffffff; color: #111827; padding: 10px; border-radius: 8px;
  }
  .qr-box img { width: 148px; height: 148px; image-rendering: pixelated; }
</style>
</head>
<body>
  <div class="card">
    <div class="row">
      <strong>小黑盒账号状态：${escapeHtml(accountLabel)}</strong>
      <span class="pill ${loggedIn ? 'ok' : ''}">${loggedIn ? '已连接' : '未登录'}</span>
    </div>
    <div class="muted">
      今日配额：点赞 ${status?.quota?.likesUsed ?? 0}/${cfg.dailyLikeLimit} ·
      评论 ${status?.quota?.commentsUsed ?? 0}/${cfg.dailyCommentLimit} ·
      发帖 ${status?.quota?.postsUsed ?? 0}/${cfg.dailyPostLimit}
    </div>
    ${qrDataUrl ? `
    <div class="qr-box">
      <img src="${escapeHtml(qrDataUrl)}" alt="小黑盒扫码二维码">
      <div>
        <strong>请用手机「小黑盒 App」右上角扫一扫</strong>
        <div style="font-size:12px;margin-top:4px;color:#374151">${escapeHtml(qrTip || '手机点击确认登录后，点击下方「② 确认扫码完成登录」按钮即可。')}</div>
      </div>
    </div>` : ''}
  </div>

  <div class="card">
    <div class="row">
      <strong>专用 Chrome CDP 浏览器（发帖 / 传图 / 评论通道）</strong>
      <span class="pill ${cdpRunning ? 'ok' : ''}">${cdpRunning ? `在线 :${cdpStatus.port}` : '未启动'}</span>
    </div>
    <div class="muted">
      ${cdpRunning
        ? `浏览器已就绪 (${escapeHtml(cdpStatus.browser || 'Chromium')})，发帖与评论将通过官方网页原生执行。`
        : '刷首页/读帖/搜帖/查游戏库走纯 HTTP；如需发帖（含配图）或评论，请点击下方快捷动作「启动专用浏览器」并登录一次。'}
    </div>
  </div>

  <div class="card">
    <div class="row">
      <strong>内置独立 MCP 配置片段（mcp_config.json）</strong>
      <button type="button" id="copyBtn">复制 JSON</button>
    </div>
    <div class="muted">将该片段合并到 Antigravity 的 mcp_config.json 后刷新 MCP，即可直接调用 10 个 heybox_* 工具。</div>
    <pre id="snippet">${escapeHtml(snippetJson)}</pre>
  </div>

  <script>
    document.getElementById('copyBtn')?.addEventListener('click', async () => {
      const txt = document.getElementById('snippet')?.textContent || '';
      try {
        await navigator.clipboard.writeText(txt);
        document.getElementById('copyBtn').textContent = '已复制 ✓';
      } catch {
        document.getElementById('copyBtn').textContent = '请手动全选复制';
      }
    });
  </script>
</body>
</html>`;
}

const HEYBOX_TOPIC_RE = /小黑盒|黑盒|heybox|xiaoheihe|steam|史低|逛贴|热帖|喜加一/i;

export default {
  ...EXTENSION_META,

  settings: [
    { key: 'enabled', label: '启用小黑盒全量互动总开关', type: 'boolean', default: true },
    { key: 'ownerHeyboxId', label: '主人小黑盒 ID', type: 'string', default: '', description: '用于识别主人帖子/评论及站内私信目标' },
    { key: 'ownerName', label: '对主人的称呼', type: 'string', default: '主人' },
    { key: 'allowHeyboxIds', label: '额外白名单小黑盒 ID（逗号分隔）', type: 'string', default: '' },
    { key: 'manualCookie', label: '可选：手动浏览器 Cookie（脱敏密文存储）', type: 'password', secret: true, default: '' },
    { key: 'allowGroupMemberSharedLogin', label: '允许群友公共查询复用当前登录态（默认关闭走匿名）', type: 'boolean', default: false },
    { key: 'allowLike', label: '允许点赞帖子（默认关闭）', type: 'boolean', default: false },
    { key: 'dailyLikeLimit', label: '每日点赞上限（0=禁止）', type: 'number', min: 0, max: 50, default: 15 },
    { key: 'allowComment', label: '允许发表公开评论（默认关闭）', type: 'boolean', default: false },
    { key: 'dailyCommentLimit', label: '每日评论上限（0=禁止）', type: 'number', min: 0, max: 20, default: 5 },
    { key: 'allowPost', label: '允许发表帖子 / 存草稿（默认关闭）', type: 'boolean', default: false },
    { key: 'allowPostImages', label: '发帖允许附带配图（最多 9 张）', type: 'boolean', default: false },
    { key: 'dailyPostLimit', label: '每日发帖上限（0=禁止）', type: 'number', min: 0, max: 10, default: 2 },
    { key: 'allowSendDm', label: '允许站内私信给主人/白名单（默认关闭）', type: 'boolean', default: false },
    { key: 'syncToSharedMemory', label: '自动沉淀逛贴记忆（按需召回，闲聊 0 Token）', type: 'boolean', default: true },
    { key: 'focusKeywords', label: '内容喜好关键词（逗号分隔）', type: 'string', default: 'Steam史低, 独立游戏' },
    { key: 'blockKeywords', label: '内容屏蔽黑名单（逗号分隔）', type: 'string', default: '引战, 节奏, 广告, 标题党' },
    { key: 'cdpPort', label: '专用浏览器 CDP 端口（默认 9323）', type: 'number', min: 1024, max: 65535, default: 9323 },
    { key: 'cdpBrowserPath', label: '可选：自定义 Chrome/Edge 路径', type: 'string', default: '' },
  ],

  setupGuide({ config, extensionDir }) {
    const { extRoot, stateDir, cfg, heybox } = createRuntime(extensionDir, config);
    const mcpReady = fs.existsSync(path.join(extRoot, 'mcp', 'mcp-server.mjs'));
    const chromePath = detectChromiumExecutable(cfg.cdpBrowserPath);
    const loggedIn = heybox.hasLogin();
    const qrActive = Boolean(activeQrSession && Date.now() < activeQrSession.expireAt);

    return {
      title: `小黑盒社区 · 全量版混合 MCP 与安全边界接入引导 (v${EXTENSION_META.version})`,
      summary:
        '读帖/搜帖/查游戏库走轻量 HTTP（兼容手机分享十六进制 link_id），发帖与评论优先走独立 Chrome CDP 浏览器，并内置 10 个零依赖 MCP 工具。',
      notice:
        '安全与隐私说明：所有写操作开关默认关闭且支持 0=禁止硬配额；/heybox 写命令与个人游戏库强制校验 isOwner；群友公共读命令默认走匿名查询并带 8 秒防刷冷却；遇到登录弹窗或人机验证立即中止交还用户。',
      panelAction: 'renderPanel',
      panelTitle: '小黑盒社区全量版 · 状态、扫码与 MCP 面板',
      panelHeight: 540,
      checks: [
        {
          id: 'heybox-login',
          label: '小黑盒账号登录态（免抓包扫码）',
          status: loggedIn ? 'ok' : (qrActive ? 'warn' : 'info'),
          detail: loggedIn
            ? `已连接（ID：${heybox.heyboxId() || '已就绪'}）`
            : (qrActive ? '二维码已生成，请在上方可视化面板扫码后点确认' : '未登录（点击右侧生成二维码扫码登录，或仅使用公开匿名读帖）'),
          actionId: loggedIn ? 'verifyLogin' : 'startQrLogin',
          actionLabel: loggedIn ? '校验登录态' : '① 生成扫码二维码',
        },
        {
          id: 'bundled-mcp',
          label: '内置 MCP 服务 (mcp/mcp-server.mjs)',
          status: mcpReady ? 'ok' : 'missing',
          detail: mcpReady ? '已就绪（10 个 heybox_* 工具，零第三方依赖）' : '缺少 mcp/mcp-server.mjs',
          actionId: 'generateMcpSnippet',
          actionLabel: '生成 MCP 配置',
        },
        {
          id: 'chrome-cdp',
          label: '本机 Chrome / Edge（用于 CDP 混合发帖/评论）',
          status: chromePath ? 'ok' : 'info',
          detail: chromePath ? `已检测到可用浏览器 (端口 ${cfg.cdpPort})` : '未检测到 Chrome/Edge（仍可使用纯 HTTP 读帖/搜帖/查游戏/点赞）',
          actionId: chromePath ? 'launchCdp' : '',
          actionLabel: chromePath ? '启动专用浏览器' : '',
        },
      ],
      steps: [
        {
          title: '第 1 步：扫码登录小黑盒（免抓包）',
          detail: '点击右侧生成扫码二维码，随后在上方内嵌面板用手机小黑盒 App 扫一扫确认。',
          actionId: 'startQrLogin',
          actionLabel: '① 生成扫码二维码',
        },
        {
          title: '第 2 步：确认写入持久登录态',
          detail: '手机点击确认登录后，点击右侧按钮保存登录态（独立数据目录持久化，插件升级不丢失）。',
          actionId: 'confirmQrLogin',
          actionLabel: '② 确认扫码完成登录',
        },
        {
          title: '第 3 步：按喜好逛贴或接入 MCP / CDP（可选）',
          detail: '可点击右侧立即按内容喜好逛一次小黑盒；如需发帖/传图/评论可启动专用浏览器，或复制面板中的 mcp_config.json 片段。',
          actionId: 'roamByPrefs',
          actionLabel: '按内容喜好逛一次',
        },
      ],
    };
  },

  hooks: {
    async onBeforeWake({ isOwnerSession, recentUserText, config, extensionDir }) {
      if (!isOwnerSession) return {};
      const text = String(recentUserText || '').trim();
      if (!text || !HEYBOX_TOPIC_RE.test(text)) return {};
      const { cfg, heybox } = createRuntime(extensionDir, config);
      if (!cfg.enabled || !cfg.syncToSharedMemory) return {};
      const snap = heybox.getQuotaSnapshot(cfg);
      const latest = Array.isArray(snap?.history) ? snap.history[0] : null;
      if (!latest || !Array.isArray(latest.titles) || !latest.titles.length) return {};
      const titles = latest.titles.slice(0, 3).map((t) => `《${String(t).slice(0, 28)}》`).join('、');
      return {
        extraPrompt: `【小黑盒近期逛贴记忆（${latest.date || snap.date}）】最近刷到过的社区热帖：${titles}（可按话题自然聊起，勿机械背诵）。`,
      };
    },
  },

  commands: {
    '/heybox': async ({ args, config, extensionDir, isOwner, sessionKey }) => {
      const reply = (text) => ({ handled: true, reply: String(text || '') });
      try {
        const { cfg, heybox, cdp } = createRuntime(extensionDir, config);
        if (!cfg.enabled) return reply('小黑盒全量互动总开关已关闭。');
        const tokens = String(args || '').trim().split(/\s+/).filter(Boolean);
        const sub = (tokens[0] || 'help').toLowerCase();
        const rest = tokens.slice(1).join(' ').trim();

        if (sub === 'help') {
          const baseHelp = [
            '小黑盒全量版指令（0-Token）：',
            '/heybox feed — 查看首页热帖',
            '/heybox read <link_id或链接>（或 /heybox post <链接>）— 解析帖子正文、热评与配图数',
            '/heybox search <关键词> — 搜索小黑盒帖子',
            '/heybox game <游戏名> — 搜索游戏评分',
          ];
          if (isOwner === true) {
            baseHelp.push(
              '/heybox game — 查看个人游戏库（仅主人）',
              '/heybox memory — 查看近期逛贴记忆与今日配额（仅主人）',
              '/heybox status — 查看登录与专用浏览器状态（仅主人）',
              '/heybox like <link_id> — 点赞帖子（仅主人）',
              '/heybox comment <link_id> <内容> — 发评论（仅主人）',
              '/heybox newpost <标题> | <正文> — 发帖（仅主人）',
            );
          }
          return reply(baseHelp.join('\n'));
        }

        const isPublicRead = sub === 'feed' || sub === 'read' || sub === 'post' || sub === 'search' || (sub === 'game' && Boolean(rest));
        if (isPublicRead && isOwner !== true) {
          const sk = String(sessionKey || 'public');
          const lastAt = Number(publicQueryCooldown.get(sk) || 0);
          const now = Date.now();
          if (now - lastAt < 8000) {
            return reply('小黑盒公共查询冷却中（8 秒），请稍后再试。');
          }
          publicQueryCooldown.set(sk, now);
        }
        const pubCookiesOverride = (isOwner === true || cfg.allowGroupMemberSharedLogin) ? null : {};

        if (sub === 'feed') {
          const res = await heybox.getFeed({ limit: 6, cookiesOverride: pubCookiesOverride });
          const list = res.items || res.posts || [];
          const lines = list.map((p, i) => `${i + 1}. [${p.linkId}] ${p.title} (👍${p.likes} 💬${p.comments})`);
          return reply(lines.length ? `小黑盒首页：\n${lines.join('\n')}` : '暂未获取到首页帖子。');
        }

        if (sub === 'read' || sub === 'post') {
          if (!rest) return reply('用法：/heybox read <link_id 或小黑盒帖子/分享链接>');
          const post = await heybox.getPostDetail(rest, {
            includeComments: true,
            maxComments: 5,
            cfg: isOwner === true ? cfg : null,
            cookiesOverride: pubCookiesOverride,
          });
          const cmtLines = (post.comments || []).slice(0, 3).map((c) => `- ${c.author}: ${c.text}`);
          return reply([
            `《${post.title}》 by ${post.author} (${post.linkId})`,
            post.text ? post.text.slice(0, 360) : '(纯图/无正文)',
            `图片数：${post.images?.length || 0} · 赞 ${post.likes} · 评 ${post.commentCount}`,
            cmtLines.length ? `热评：\n${cmtLines.join('\n')}` : '',
            post.url,
          ].filter(Boolean).join('\n'));
        }

        if (sub === 'search') {
          if (!rest) return reply('用法：/heybox search <关键词>');
          const res = await heybox.searchPosts(rest, { limit: 6, cookiesOverride: pubCookiesOverride });
          const list = res.items || res.posts || [];
          const lines = list.map((p, i) => `${i + 1}. [${p.linkId}] ${p.title} (👍${p.likes})`);
          return reply(lines.length ? `搜索「${rest}」结果：\n${lines.join('\n')}` : `未搜到与「${rest}」相关的帖子。`);
        }

        if (sub === 'game') {
          if (rest) {
            const res = await heybox.getGames({ query: rest, limit: 6, cookiesOverride: pubCookiesOverride });
            const lines = (res.games || []).map((g, i) => `${i + 1}. ${g.name} (评分 ${g.score ?? '-'})`);
            return reply(lines.length ? `游戏搜索「${rest}」：\n${lines.join('\n')}` : '未找到相关游戏。');
          }
          if (isOwner !== true) return reply('安全拦截：查看个人游戏库仅限主人执行。');
          const res = await heybox.getMyGames({ limit: 10 });
          const lines = (res.games || []).map((g, i) => `${i + 1}. ${g.name}${g.score ? ` (评分 ${g.score})` : ''}`);
          return reply(lines.length ? `我的小黑盒游戏库（前 10）：\n${lines.join('\n')}` : '未获取到个人游戏库（请确认已登录）。');
        }

        if (isOwner !== true) {
          return reply('安全拦截：该小黑盒指令涉及账号状态、记忆或写入操作，仅限主人执行。');
        }

        if (sub === 'memory') {
          const snap = heybox.getQuotaSnapshot(cfg);
          const hist = Array.isArray(snap.history) ? snap.history : [];
          if (!hist.length) {
            return reply(`🧠 小黑盒近期逛贴记忆为空（今日配额：赞 ${snap.likesUsed}/${cfg.dailyLikeLimit} · 评 ${snap.commentsUsed}/${cfg.dailyCommentLimit} · 帖 ${snap.postsUsed}/${cfg.dailyPostLimit}）`);
          }
          const lines = hist.slice(0, 6).map((h, i) => `${i + 1}. [${h.date}] 精读 ${h.readCount} 篇 / 点赞 ${h.likedCount} 篇：${(h.titles || []).slice(0, 3).join('、')}`);
          return reply(`🧠 小黑盒近期记忆（0-Token 本地沉淀）：\n${lines.join('\n')}`);
        }

        if (sub === 'status') {
          const st = await heybox.getStatus({ verifyOnline: false, cfg });
          const cdpSt = await cdp.probe({ port: cfg.cdpPort });
          return reply([
            `登录状态：${st.loggedIn ? `已连接 (${st.account?.username || st.account?.heyboxId}) [${st.source}]` : '未登录'}`,
            `专用浏览器 CDP：${cdpSt.running ? `在线 :${cdpSt.port}` : '未启动'}`,
            `今日配额：赞 ${st.quota?.likesUsed ?? 0}/${cfg.dailyLikeLimit} · 评 ${st.quota?.commentsUsed ?? 0}/${cfg.dailyCommentLimit} · 帖 ${st.quota?.postsUsed ?? 0}/${cfg.dailyPostLimit}`,
          ].join('\n'));
        }

        if (sub === 'like') {
          if (!rest) return reply('用法：/heybox like <link_id或链接>');
          const r = await heybox.likePost(rest, { cfg });
          return reply(`✓ 已点赞帖子 ${r.linkId}`);
        }

        if (sub === 'comment') {
          if (!cfg.allowComment) return reply('未开启「允许发表公开评论」开关。');
          const sp = rest.indexOf(' ');
          if (sp < 0) return reply('用法：/heybox comment <link_id或链接> <评论内容>');
          const target = rest.slice(0, sp).trim();
          const text = rest.slice(sp + 1).trim();
          const linkId = extractHeyboxLinkId(target);
          if (!linkId || !text) return reply('请提供有效的帖子链接与评论内容。');
          const cdpSt = await cdp.probe({ port: cfg.cdpPort });
          if (cdpSt.running) {
            await heybox.reserveExternalQuota('comments', cfg.dailyCommentLimit, '评论');
            try {
              await cdp.commentOnPost({ linkId, text, port: cfg.cdpPort });
              return reply(`✓ 已通过专用浏览器在帖子 ${linkId} 发表评论`);
            } catch (err) {
              await heybox.rollbackExternalQuota('comments');
              throw err;
            }
          }
          await heybox.commentPost(linkId, { text, cfg });
          return reply(`✓ 已在帖子 ${linkId} 发表评论`);
        }

        if (sub === 'newpost') {
          if (!cfg.allowPost) return reply('未开启「允许发表帖子」开关。');
          const [title, ...bodyParts] = rest.split('|');
          const cleanTitle = String(title || '').trim();
          const cleanText = bodyParts.join('|').trim();
          if (!cleanTitle) return reply('用法：/heybox newpost <标题> | <正文>');
          const cdpSt = await cdp.probe({ port: cfg.cdpPort });
          if (cdpSt.running) {
            await heybox.reserveExternalQuota('posts', cfg.dailyPostLimit, '发帖');
            try {
              await cdp.publishPost({ title: cleanTitle, text: cleanText, draft: false, port: cfg.cdpPort });
              return reply(`✓ 已通过专用浏览器发布帖子《${cleanTitle}》`);
            } catch (err) {
              await heybox.rollbackExternalQuota('posts');
              throw err;
            }
          }
          return reply('纯 HTTP 发帖已被官方新版签名拦截，请先在插件控制台点击「启动专用浏览器」并登录一次。');
        }

        return reply('未知子命令，请发送 /heybox help 查看用法。');
      } catch (err) {
        return reply(`小黑盒操作失败：${err?.message ?? err}`);
      }
    },
  },

  actions: {
    renderPanel: {
      label: '刷新小黑盒可视化面板',
      timeoutMs: 12000,
      async run({ config, extensionDir }) {
        const { extRoot, stateDir, cfg, heybox, cdp } = createRuntime(extensionDir, config);
        const status = await heybox.getStatus({ verifyOnline: false, cfg });
        const cdpStatus = await cdp.probe({ port: cfg.cdpPort });
        const mcpSnippet = buildMcpSnippet(extRoot, stateDir);
        const qrDataUrl = activeQrSession && Date.now() < activeQrSession.expireAt ? activeQrSession.qrDataUrl : '';
        return {
          html: renderSandboxedPanelHtml({
            status,
            cdpStatus,
            cfg,
            mcpSnippet,
            qrDataUrl,
            qrTip: '手机扫码确认后，点击下方「② 确认扫码完成登录」按钮保存登录态。',
          }),
        };
      },
    },

    startQrLogin: {
      label: '① 生成扫码二维码',
      timeoutMs: 15000,
      async run({ config, extensionDir }) {
        const { heybox } = createRuntime(extensionDir, config);
        const qr = await heybox.qrStart();
        activeQrSession = {
          id: qr.id,
          token: qr.token,
          qrDataUrl: qr.qrDataUrl,
          expireAt: Date.now() + (qr.expire || 120) * 1000,
        };
        return {
          ok: true,
          message: '二维码已生成（有效期 120 秒），请点击「刷新小黑盒可视化面板」用手机小黑盒 App 扫码，确认后再点击「② 确认扫码完成登录」。',
        };
      },
    },

    confirmQrLogin: {
      label: '② 确认扫码完成登录',
      timeoutMs: 15000,
      async run({ config, extensionDir }) {
        if (!activeQrSession?.id && !activeQrSession?.token) {
          return { ok: false, message: '尚未生成二维码，请先点击「① 生成扫码二维码」。' };
        }
        const { heybox } = createRuntime(extensionDir, config);
        const res = await heybox.qrPoll(activeQrSession.id || activeQrSession.token);
        if (res.status === 'success') {
          activeQrSession = null;
          return {
            ok: true,
            account: res.account,
            message: `✓ 登录成功：${res.account?.username || res.account?.heyboxId}`,
          };
        }
        return {
          ok: false,
          state: res.state,
          message: res.state === 'ready' ? '已扫码，请在手机上点击确认后再试一次。' : `当前扫码状态：${res.state || '等待扫码'}`,
        };
      },
    },

    verifyLogin: {
      label: '在线校验小黑盒登录态',
      timeoutMs: 15000,
      async run({ config, extensionDir }) {
        const { cfg, heybox } = createRuntime(extensionDir, config);
        const st = await heybox.getStatus({ verifyOnline: true, cfg });
        return { ok: st.loggedIn, account: st.account, source: st.source, error: st.error || '' };
      },
    },

    logout: {
      label: '退出小黑盒登录态',
      timeoutMs: 10000,
      async run({ config, extensionDir }) {
        activeQrSession = null;
        const { heybox } = createRuntime(extensionDir, config);
        const r = heybox.clearCookies();
        const manualStillSet = Boolean(String(config?.manualCookie || '').trim());
        return {
          ...r,
          message: r.ok
            ? (manualStillSet
              ? '已清除本地登录凭据文件；注意下方设置项「手动浏览器 Cookie」仍有内容，如需彻底退出请一并清空该密码框并保存。'
              : '✓ 已退出并清除小黑盒本地登录凭据。')
            : `清理部分凭据失败：${(r.errors || []).join('; ')}`,
        };
      },
    },

    launchCdp: {
      label: '启动小黑盒专用浏览器（CDP 混合发帖）',
      timeoutMs: 20000,
      async run({ config, extensionDir }) {
        const { cfg, cdp } = createRuntime(extensionDir, config);
        return await cdp.launch({ port: cfg.cdpPort, browserPath: cfg.cdpBrowserPath });
      },
    },

    closeCdp: {
      label: '关闭小黑盒专用浏览器',
      timeoutMs: 10000,
      async run({ config, extensionDir }) {
        const { cfg, cdp } = createRuntime(extensionDir, config);
        return await cdp.closeBrowser({ port: cfg.cdpPort });
      },
    },

    roamByPrefs: {
      label: '按内容喜好逛一次小黑盒',
      timeoutMs: 25000,
      async run({ config, extensionDir }) {
        const { cfg, heybox } = createRuntime(extensionDir, config);
        const res = await heybox.runDailyAnalysisTask(cfg);
        return {
          ok: true,
          readCount: res.readCount,
          likedCount: res.likedCount,
          report: res.report,
        };
      },
    },

    generateMcpSnippet: {
      label: '生成 MCP 配置片段 (mcp_config.json)',
      timeoutMs: 8000,
      async run({ config, extensionDir }) {
        const { extRoot, stateDir } = createRuntime(extensionDir, config);
        return buildMcpSnippet(extRoot, stateDir);
      },
    },
  },
};
