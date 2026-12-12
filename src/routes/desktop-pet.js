/**
 * GEMINI 桌宠 HTTP 路由模块 (src/routes/desktop-pet.js)
 *
 * 提供：
 * - GET  /api/pet/status          获取桌宠实时状态、情绪、作息、专注模式与跨端记忆互通状态
 * - POST /api/pet/config          保存桌宠配置（皮肤/帧率/缩放/专注免打扰/语音开关/跨端记忆开关）
 * - POST /api/pet/focus           快捷切换专注免打扰 (focusMode)
 * - POST /api/pet/open            由宿主进程直接拉起独立无边框桌宠应用小窗（完美兼容 MCP App / Sidecar / 浏览器）
 * - POST /api/pet/interact        桌宠戳一戳/摸头/拖拽眩晕等物理交互事件同步
 * - POST /api/pet/chat            与桌宠直接对话（共享角色卡、猫的记忆 SQLite、QQ/微信近期记忆与可选 TTS 播报）
 * - GET  /api/pet/events          SSE 实时状态与气泡流
 * - GET  /api/pet/avatar          读取当前人设/生图工作室主设头像（供 custom-avatar 皮肤使用）
 * - GET  /api/pet/aboutme/:file   代理并本地缓存 hunmer/aboutme-pets 的 pets/gemini 帧动画资源
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DESKTOP_PET_SESSION_KEY, parsePetReplyEmotion } from '../desktop-pet.js';
import { launchSystemBrowserUrl } from '../mcp-console-app.js';

export function findLocalChromiumAppBinary() {
  if (process.platform === 'darwin') {
    const candidates = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ];
    return candidates.find((p) => fs.existsSync(p)) || '';
  }
  if (process.platform === 'win32') {
    const prefixes = [
      process.env.PROGRAMFILES,
      process.env['PROGRAMFILES(X86)'],
      process.env.LOCALAPPDATA,
    ].filter(Boolean);
    for (const pfx of prefixes) {
      const chrome = path.join(pfx, 'Google', 'Chrome', 'Application', 'chrome.exe');
      if (fs.existsSync(chrome)) return chrome;
      const edge = path.join(pfx, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
      if (fs.existsSync(edge)) return edge;
    }
    return '';
  }
  if (process.platform === 'linux') {
    const candidates = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
    return candidates.find((p) => fs.existsSync(p)) || '';
  }
  return '';
}

export function launchDesktopPetPopupWindow(targetUrl) {
  const urlStr = String(targetUrl || '').trim();
  if (!/^https?:\/\/127\.0\.0\.1:\d+\/pet/i.test(urlStr)) return { ok: false, mode: 'invalid_url' };
  const chromium = findLocalChromiumAppBinary();
  if (chromium) {
    try {
      const child = spawn(chromium, [`--app=${urlStr}`, '--window-size=380,520'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.on('error', () => {
        launchSystemBrowserUrl(urlStr);
      });
      child.unref();
      return { ok: true, mode: 'chromium-app' };
    } catch {
      // 回退默认浏览器
    }
  }
  const ok = launchSystemBrowserUrl(urlStr);
  return { ok, mode: 'system-browser' };
}

export function createDesktopPetRoutes(ctx) {
  return async function handleDesktopPetRoutes(req, res, url, helpers) {
    if (!url.pathname.startsWith('/api/pet/')) return false;
    const { sendJson, readBody } = helpers;

    // 桌宠接口属于主人专属控制台面，拒绝外部会话 Agent Token 越权调用
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
      sendJson({ ok: false, error: '桌宠控制接口仅限本地主人控制台与桌宠窗口调用' }, 403);
      return true;
    }

    const petRuntime = ctx.desktopPetRuntime;
    if (!petRuntime) {
      sendJson({ ok: false, error: '桌宠运行时未初始化' }, 503);
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/pet/status') {
      sendJson(petRuntime.getStatus());
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/pet/events') {
      petRuntime.attachSseClient(req, res);
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/pet/open') {
      const port = typeof ctx.getBoundBridgePort === 'function'
        ? Number(ctx.getBoundBridgePort())
        : Number(ctx.boundBridgePort || 3120);
      const liveTok = typeof ctx.getConsoleToken === 'function'
        ? String(ctx.getConsoleToken() || '').trim()
        : String(ctx.consoleToken || '').trim();
      const petUrlObj = new URL(`http://127.0.0.1:${port}/pet`);
      if (liveTok) petUrlObj.searchParams.set('token', liveTok);
      petUrlObj.searchParams.set('mode', 'popup');
      const launchFn = typeof ctx.launchPetWindow === 'function' ? ctx.launchPetWindow : launchDesktopPetPopupWindow;
      const launched = launchFn(petUrlObj.toString());
      ctx.appendActivity?.(`[desktop:pet] 弹出独立桌宠小窗 (${launched?.mode || 'app'})`);
      sendJson({ ok: Boolean(launched?.ok !== false), launchMode: launched?.mode || 'app', port });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/pet/config') {
      const body = await readBody();
      const draft = body && typeof body.config === 'object' && body.config ? body.config : body;
      const updated = petRuntime.updateConfig(draft || {});
      sendJson({ ok: true, config: updated, status: petRuntime.getStatus() });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/pet/focus') {
      const body = await readBody();
      const cur = petRuntime.readConfig();
      const nextFocus = body?.focusMode !== undefined ? Boolean(body.focusMode) : !cur.focusMode;
      const updated = petRuntime.updateConfig({ focusMode: nextFocus });
      ctx.appendActivity?.(`[desktop:pet] ${nextFocus ? '开启' : '关闭'}专注免打扰 (focusMode)`);
      sendJson({ ok: true, focusMode: updated.focusMode, status: petRuntime.getStatus() });
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/pet/interact') {
      const body = await readBody();
      const action = String(body?.action || 'tap').trim();
      if (action === 'dizzy') {
        petRuntime.setWorkStatus('dizzy', { emotion: 'shocked' });
        setTimeout(() => {
          if (petRuntime.getStatus().workStatus === 'dizzy') {
            petRuntime.setWorkStatus('idle', { emotion: 'confident' });
          }
        }, 2200).unref?.();
      } else if (action === 'pet_head') {
        const lines = [
          '喵呜～别揉乱我的呆毛啦！',
          '呼噜呼噜……再摸一下也不是不行～',
          '嘿嘿，主人今天手好暖和呀。',
          '耳朵很敏感的啦！',
        ];
        const pick = lines[Math.floor(Math.random() * lines.length)];
        petRuntime.pushBubble({ sender: 'pet', channel: 'desktop', text: pick, emotion: 'confident' });
      }
      sendJson({ ok: true, status: petRuntime.getStatus() });
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/api/pet/avatar') {
      const avatarPath = typeof ctx.resolveSelfAvatarPath === 'function'
        ? ctx.resolveSelfAvatarPath(DESKTOP_PET_SESSION_KEY)
        : '';
      if (!avatarPath || !fs.existsSync(avatarPath)) {
        sendJson({ ok: false, error: '尚未配置猫猫主设参考图，请先在 AGY 生图工作室上传自设图' }, 404);
        return true;
      }
      try {
        const buf = fs.readFileSync(avatarPath);
        const ext = path.extname(avatarPath).toLowerCase();
        const ct = ext === '.webp'
          ? 'image/webp'
          : (ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : (ext === '.gif' ? 'image/gif' : 'image/png'));
        res.writeHead(200, {
          'content-type': ct,
          'cache-control': 'no-cache',
        });
        res.end(buf);
      } catch (err) {
        sendJson({ ok: false, error: `读取头像失败: ${err?.message ?? err}` }, 500);
      }
      return true;
    }

    if (req.method === 'GET' && url.pathname.startsWith('/api/pet/aboutme/')) {
      const fileName = decodeURIComponent(url.pathname.slice('/api/pet/aboutme/'.length));
      try {
        const asset = await petRuntime.resolveAboutmeGeminiAsset(fileName);
        res.writeHead(200, {
          'content-type': asset.mimeType,
          'cache-control': 'public, max-age=86400',
        });
        res.end(asset.buffer);
      } catch (err) {
        sendJson({ ok: false, error: err?.message ?? String(err) }, 404);
      }
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/pet/chat') {
      const body = await readBody();
      const text = String(body?.text ?? '').trim().slice(0, 800);
      if (!text) {
        sendJson({ ok: false, error: '请输入要对桌宠说的话' }, 400);
        return true;
      }
      if (typeof ctx.chatWithDesktopPet !== 'function') {
        sendJson({ ok: false, error: '桌宠对话引擎尚未就绪' }, 503);
        return true;
      }

      petRuntime.pushBubble({ sender: 'owner', channel: 'desktop', text });
      petRuntime.setWorkStatus('thinking', { emotion: 'curious' });

      try {
        const chatRes = await ctx.chatWithDesktopPet(text, {
          wantVoice: body?.wantVoice !== undefined ? Boolean(body.wantVoice) : undefined,
        });
        const parsed = parsePetReplyEmotion(chatRes?.rawReply ?? chatRes?.reply ?? '', chatRes?.emotion || 'confident');
        const replyText = parsed.text || '喵？（歪头看着你）';
        const emotion = chatRes?.emotion && parsed.explicitTag === false ? chatRes.emotion : parsed.emotion;

        petRuntime.setWorkStatus('speaking', { emotion });
        const bubble = petRuntime.pushBubble({
          sender: 'pet',
          channel: 'desktop',
          text: replyText,
          emotion,
          audioBase64: chatRes?.audioBase64 || '',
          audioMimeType: chatRes?.audioMimeType || '',
        });
        setTimeout(() => {
          if (petRuntime.getStatus().workStatus === 'speaking') {
            petRuntime.setWorkStatus('idle');
          }
        }, Math.min(8000, Math.max(1800, replyText.length * 110))).unref?.();

        sendJson({
          ok: true,
          reply: replyText,
          emotion,
          bubble,
          audioBase64: chatRes?.audioBase64 || '',
          audioMimeType: chatRes?.audioMimeType || '',
          voiceEngine: chatRes?.voiceEngine || '',
          memoryInterop: chatRes?.memoryInterop || null,
          status: petRuntime.getStatus(),
        });
      } catch (err) {
        petRuntime.setWorkStatus('idle', { emotion: 'shocked' });
        sendJson({ ok: false, error: `桌宠回复失败：${err?.message ?? err}` }, 500);
      }
      return true;
    }

    return false;
  };
}
