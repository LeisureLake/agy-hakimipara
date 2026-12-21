/**
 * 小黑盒专用 Chrome/Edge CDP 浏览器写通道 (src/heybox-cdp.js)
 *
 * 零 Playwright/Puppeteer 依赖：纯 Node 22+ 原生 fetch + WebSocket。
 * 与纯 HTTP 读通道组成「混合模式」：
 * - 读操作（信息流/读帖/搜索/游戏库/存表情包）继续走纯 HTTP（零内存、秒回）；
 * - 写操作（发帖含配图上传、发评论）走本机真实 Chrome/Edge CDP，所有新版签名（16:+）与图床上传均由小黑盒官方网页原生完成。
 * - 严格限制仅访问 xiaoheihe.cn 域名；遇未登录或验证码立即中止交还用户，绝不绕过。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const DEFAULT_HEYBOX_CDP_PORT = 9323;
const HEYBOX_HOME_URL = 'https://www.xiaoheihe.cn/app/bbs/home';
const HEYBOX_EDITOR_URL = 'https://www.xiaoheihe.cn/creator/editor/edit/image_text';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isAllowedHeyboxUrl(raw = '') {
  const s = String(raw || '').trim();
  if (!s || s === 'about:blank') return true;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return false;
    return u.hostname === 'xiaoheihe.cn' || u.hostname.endsWith('.xiaoheihe.cn');
  } catch {
    return false;
  }
}

export function detectChromiumExecutable(customPath = '') {
  const candidates = [];
  if (customPath && String(customPath).trim()) candidates.push(String(customPath).trim());
  if (process.platform === 'win32') {
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    );
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge');
  }
  for (const p of candidates) {
    try {
      if (p && fs.existsSync(p)) return p;
    } catch {}
  }
  return '';
}

class SimpleCdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.eventListeners = new Map();
  }

  onceEvent(method, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const list = this.eventListeners.get(method) || [];
        this.eventListeners.set(method, list.filter((x) => x.resolve !== resolve));
        reject(new Error(`等待 CDP 事件超时: ${method}`));
      }, timeoutMs);
      const list = this.eventListeners.get(method) || [];
      list.push({ resolve, reject, timer });
      this.eventListeners.set(method, list);
    });
  }

  async connect(timeoutMs = 8000) {
    if (typeof WebSocket !== 'function') {
      throw new Error('当前 Node.js 版本不支持原生 WebSocket（需 Node 22+）');
    }
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        reject(new Error('连接 Chrome CDP WebSocket 超时'));
      }, timeoutMs);

      ws.addEventListener('open', () => {
        clearTimeout(timer);
        this.ws = ws;
        resolve();
      });
      ws.addEventListener('error', (ev) => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket 连接失败: ${ev?.message || 'error'}`));
      });
      ws.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(String(ev.data || ''));
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve: res, reject: rej, timer: t } = this.pending.get(msg.id);
            clearTimeout(t);
            this.pending.delete(msg.id);
            if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
            else res(msg.result ?? {});
          } else if (msg.method && this.eventListeners.has(msg.method)) {
            const list = this.eventListeners.get(msg.method) || [];
            if (list.length > 0) {
              this.eventListeners.delete(msg.method);
              for (const item of list) {
                clearTimeout(item.timer);
                item.resolve(msg.params ?? {});
              }
            }
          }
        } catch {}
      });
      ws.addEventListener('close', () => {
        for (const { reject: rej, timer: t } of this.pending.values()) {
          clearTimeout(t);
          rej(new Error('CDP 连接已关闭'));
        }
        this.pending.clear();
      });
    });
  }

  send(method, params = {}, timeoutMs = 15000) {
    if (!this.ws || this.ws.readyState !== 1) {
      return Promise.reject(new Error('CDP WebSocket 未连接'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 命令超时: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalJs(expression, { awaitPromise = true, timeoutMs = 15000 } = {}) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise,
    }, timeoutMs);
    if (res?.exceptionDetails) {
      const desc = res.exceptionDetails?.exception?.description || res.exceptionDetails?.text || '页面脚本执行异常';
      throw new Error(desc);
    }
    return res?.result?.value;
  }

  close() {
    try { this.ws?.close(); } catch {}
    this.ws = null;
  }
}

export class HeyboxCdpBridge {
  constructor({ stateDir = '', port = DEFAULT_HEYBOX_CDP_PORT, browserPath = '', fetchImpl = fetch } = {}) {
    this.stateDir = stateDir || path.join(os.homedir(), '.gemini', 'agy-hakimipara', 'state');
    this.port = Number(port) || DEFAULT_HEYBOX_CDP_PORT;
    this.browserPath = browserPath || '';
    this.fetchImpl = fetchImpl;
    this.childProc = null;
    this.busy = false;
  }

  getProfileDir() {
    return path.join(this.stateDir, 'heybox-browser-profile');
  }

  getTempUploadDir() {
    return path.join(this.stateDir, 'heybox-cdp-uploads');
  }

  async probe({ port = this.port } = {}) {
    const p = Number(port) || this.port;
    try {
      const res = await this.fetchImpl(`http://127.0.0.1:${p}/json/version`, { signal: AbortSignal.timeout(1800) });
      if (!res.ok) return { running: false, port: p };
      const ver = await res.json();
      const listRes = await this.fetchImpl(`http://127.0.0.1:${p}/json/list`, { signal: AbortSignal.timeout(1800) });
      const targets = listRes.ok ? await listRes.json() : [];
      const pages = (Array.isArray(targets) ? targets : []).filter((t) => t.type === 'page');
      const heyboxPage = pages.find((t) => isAllowedHeyboxUrl(t.url) && String(t.url || '').includes('xiaoheihe.cn'));
      return {
        running: true,
        port: p,
        browser: ver?.Browser || 'Chromium',
        pageCount: pages.length,
        heyboxOpen: Boolean(heyboxPage),
        currentUrl: heyboxPage?.url || pages[0]?.url || '',
      };
    } catch {
      return { running: false, port: p };
    }
  }

  async launch({ port = this.port, browserPath = this.browserPath } = {}) {
    const p = Number(port) || this.port;
    const status = await this.probe({ port: p });
    if (status.running) {
      return { ok: true, alreadyRunning: true, ...status };
    }
    const exe = detectChromiumExecutable(browserPath);
    if (!exe) {
      throw new Error('未检测到本机 Chrome 或 Edge 浏览器，请在面板填写浏览器可执行文件路径');
    }
    const profileDir = this.getProfileDir();
    fs.mkdirSync(profileDir, { recursive: true });

    const args = [
      `--remote-debugging-port=${p}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      HEYBOX_HOME_URL,
    ];
    const child = spawn(exe, args, { detached: true, stdio: 'ignore' });
    child.unref();
    this.childProc = child;

    for (let i = 0; i < 20; i += 1) {
      await sleep(350);
      const st = await this.probe({ port: p });
      if (st.running) return { ok: true, launched: true, executable: exe, ...st };
    }
    throw new Error(`已拉起浏览器 (${path.basename(exe)})，但等待 CDP 端口 ${p} 就绪超时`);
  }

  async closeBrowser({ port = this.port } = {}) {
    const p = Number(port) || this.port;
    const st = await this.probe({ port: p });
    if (!st.running) return { ok: true, closed: false, message: '专用浏览器未在运行' };
    try {
      const verRes = await this.fetchImpl(`http://127.0.0.1:${p}/json/version`, { signal: AbortSignal.timeout(2000) });
      const ver = await verRes.json();
      if (ver?.webSocketDebuggerUrl) {
        const s = new SimpleCdpSession(ver.webSocketDebuggerUrl);
        await s.connect(3000);
        await s.send('Browser.close', {}, 3000).catch(() => {});
        s.close();
      }
    } catch {}
    try { this.childProc?.kill?.(); } catch {}
    this.childProc = null;
    return { ok: true, closed: true };
  }

  async #openPageSession(port = this.port) {
    const p = Number(port) || this.port;
    const listRes = await this.fetchImpl(`http://127.0.0.1:${p}/json/list`, { signal: AbortSignal.timeout(3000) });
    if (!listRes.ok) throw new Error(`小黑盒专用浏览器未启动（CDP 端口 ${p} 不可达）`);
    const targets = await listRes.json();
    const pages = (Array.isArray(targets) ? targets : []).filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    let target = pages.find((t) => String(t.url || '').includes('xiaoheihe.cn'));
    if (!target) {
      const newRes = await this.fetchImpl(`http://127.0.0.1:${p}/json/new?${encodeURIComponent(HEYBOX_HOME_URL)}`, {
        method: 'PUT',
        signal: AbortSignal.timeout(4000),
      }).catch(() => null);
      if (newRes?.ok) target = await newRes.json();
    }
    if (!target) target = pages[0];
    if (!target?.webSocketDebuggerUrl) throw new Error('未找到可用的浏览器标签页');
    const cdp = new SimpleCdpSession(target.webSocketDebuggerUrl);
    await cdp.connect(6000);
    await cdp.send('Page.enable');
    await cdp.send('DOM.enable');
    await cdp.send('Runtime.enable');
    return cdp;
  }

  async #downloadImageToTemp(urlStr) {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    if (!/^https?:$/i.test(u.protocol) || host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.startsWith('10.') || host.startsWith('192.168.')) {
      throw new Error('不允许使用非公网图片地址');
    }
    const res = await this.fetchImpl(urlStr, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`下载配图失败: HTTP ${res.status}`);
    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    const ext = ct.includes('png') ? '.png' : (ct.includes('webp') ? '.webp' : (ct.includes('gif') ? '.gif' : '.jpg'));
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 12 * 1024 * 1024) throw new Error('配图体积超过 12MB 限制');
    const dir = this.getTempUploadDir();
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, `upload-${Date.now()}-${crypto.randomBytes(3).toString('hex')}${ext}`);
    fs.writeFileSync(filePath, buf);
    return filePath;
  }

  async #checkLoginAndCaptcha(cdp) {
    const check = await cdp.evalJs(`(() => {
      const text = (document.body?.innerText || '').slice(0, 2000);
      const hasCaptcha = /安全验证|滑块验证|请完成验证|行为验证/.test(text)
        || Boolean(document.querySelector('[class*="captcha"], [id*="captcha"], iframe[src*="captcha"]'));
      const needLogin = /登录\\/注册|请先登录|扫码登录/.test(text) && !document.querySelector('img[src*="avatar"], [class*="avatar"]');
      return { url: location.href, hasCaptcha, needLogin };
    })()`);
    if (check?.hasCaptcha) {
      throw new Error('小黑盒网页触发了验证码，请在专用浏览器窗口手动完成验证后再试（绝不自动绕过）');
    }
    if (check?.needLogin) {
      throw new Error('小黑盒专用浏览器尚未登录，请在专用浏览器窗口中扫码登录一次后再试');
    }
    return check;
  }

  /** 通过真实 Chrome 创作中心发布图文帖或存草稿 */
  async publishPost({ title = '', text = '', images = [], draft = false, port = this.port } = {}) {
    if (this.busy) throw new Error('小黑盒专用浏览器正在执行另一个任务，请稍候再试');
    this.busy = true;
    const tempFiles = [];
    let cdp = null;
    try {
      cdp = await this.#openPageSession(port);
      await cdp.send('Page.navigate', { url: HEYBOX_EDITOR_URL });
      // 等待编辑器渲染就绪（最多 10 秒）
      let editorReady = false;
      for (let i = 0; i < 20; i++) {
        editorReady = await cdp.evalJs(`Boolean(document.querySelector('.ProseMirror.hb-editor, .editor-title__container [contenteditable="true"], input[placeholder*="标题"], textarea'))`);
        if (editorReady) break;
        await sleep(500);
      }
      await this.#checkLoginAndCaptcha(cdp);

      // 1. 如有配图，先下载公网图到临时文件并通过原生 file input 或拦截 fileChooser 上传至小黑盒官方图床
      const localImgFiles = [];
      const imgList = Array.isArray(images) ? images.slice(0, 9) : [];
      for (const rawImg of imgList) {
        const s = String(rawImg || '').trim();
        if (!s) continue;
        if (/^https?:\/\//i.test(s)) {
          const fp = await this.#downloadImageToTemp(s);
          tempFiles.push(fp);
          localImgFiles.push(fp);
        } else if (fs.existsSync(s) && /\.(png|jpe?g|webp|gif)$/i.test(s)) {
          localImgFiles.push(path.resolve(s));
        }
      }

      if (localImgFiles.length > 0) {
        const doc = await cdp.send('DOM.getDocument', { depth: -1 });
        const q = await cdp.send('DOM.querySelector', {
          nodeId: doc.root.nodeId,
          selector: 'input[type="file"][accept*="image"], input[type="file"]',
        }).catch(() => null);
        if (q?.nodeId) {
          await cdp.send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: localImgFiles });
        } else {
          // 小黑盒图文页的上传加号会动态拉起系统文件选择框，通过 CDP 拦截 fileChooser 注入本地文件
          await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true });
          const chooserPromise = cdp.onceEvent('Page.fileChooserOpened', 8000);
          const clickedUpload = await cdp.evalJs(`(() => {
            const box = document.querySelector('.editor-image-wrapper__box.upload, [class*="editor-image"] [class*="upload"]');
            if (!box) return false;
            box.click();
            return true;
          })()`);
          if (!clickedUpload) {
            await cdp.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
            throw new Error('未在创作中心页面找到图片上传入口，请确认页面已进入「发布图文」');
          }
          const ev = await chooserPromise;
          if (!ev?.backendNodeId) {
            await cdp.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
            throw new Error('已点击上传入口但未能接管文件选择框');
          }
          await cdp.send('DOM.setFileInputFiles', { backendNodeId: ev.backendNodeId, files: localImgFiles });
          await cdp.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
        }
        await sleep(2500 + localImgFiles.length * 1000);
      }

      // 2. 填入标题与正文（适配小黑盒 ProseMirror 富文本编辑器：通过真实点击聚焦 + CDP Input.insertText 写入）
      const clickAndType = async (selectorExpr, value) => {
        const info = await cdp.evalJs(`(() => {
          const el = (${selectorExpr});
          if (!el) return { found: false };
          el.scrollIntoView({ block: 'center', behavior: 'instant' });
          const r = el.getBoundingClientRect();
          const isNativeInput = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
          el.focus();
          return {
            found: true,
            isNativeInput,
            x: Math.round(r.left + Math.min(Math.max(r.width / 2, 10), 80)),
            y: Math.round(r.top + Math.min(Math.max(r.height / 2, 8), 24)),
          };
        })()`);
        if (!info?.found) return false;

        // 真实鼠标点击聚焦，确保 ProseMirror 获得 Selection
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: info.x, y: info.y, button: 'left', clickCount: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: info.x, y: info.y, button: 'left', clickCount: 1 });
        await sleep(150);

        // 全选清空旧内容（防止残留上次草稿文字）
        const selectAllMod = process.platform === 'darwin' ? 4 : 2; // 4=Meta, 2=Ctrl
        await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers: selectAllMod, windowsVirtualKeyCode: 65, key: 'a', code: 'KeyA' });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: selectAllMod, windowsVirtualKeyCode: 65, key: 'a', code: 'KeyA' });
        await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 8, key: 'Backspace', code: 'Backspace' });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 8, key: 'Backspace', code: 'Backspace' });
        await sleep(100);

        const str = String(value || '');
        if (str) {
          const lines = str.split('\n');
          for (let i = 0; i < lines.length; i++) {
            if (lines[i]) {
              await cdp.send('Input.insertText', { text: lines[i] });
            }
            if (i < lines.length - 1) {
              await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 13, key: 'Enter', code: 'Enter' });
              await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 13, key: 'Enter', code: 'Enter' });
            }
          }
        }
        await sleep(250);
        return true;
      };

      const titleOk = await clickAndType(
        `document.querySelector('.editor-title__container .ProseMirror, .hb-cpt__editor-title .ProseMirror')
          || Array.from(document.querySelectorAll('.ProseMirror.hb-editor, [contenteditable="true"]')).filter(e => e.getBoundingClientRect().height > 0)[0]
          || Array.from(document.querySelectorAll('input[type="text"], input:not([type]), textarea')).find(e => e.offsetParent !== null && !e.disabled)`,
        title,
      );
      if (!titleOk) {
        throw new Error('未找到小黑盒标题输入框');
      }

      if (String(text || '').trim()) {
        await clickAndType(
          `document.querySelector('.image-text__edit-content .ProseMirror, .image-text__edit-content--inner .ProseMirror')
            || Array.from(document.querySelectorAll('.ProseMirror.hb-editor, [contenteditable="true"]')).filter(e => e.getBoundingClientRect().height > 0)[1]
            || Array.from(document.querySelectorAll('textarea')).find(e => e.offsetParent !== null && !e.disabled)`,
          text,
        );
      }
      await sleep(900);

      // 3. 点击「保存草稿」或「发布」
      const targetBtnText = draft ? '保存草稿' : '发布';
      const clickRes = await cdp.evalJs(`((wantDraft) => {
        const publishBar = document.querySelector('.cpt-editor__publish');
        if (wantDraft) {
          const scope = publishBar || document;
          const draftBtns = Array.from(scope.querySelectorAll('button, [role="button"], div, span'))
            .filter(el => el.offsetParent !== null && el.childElementCount <= 2);
          const btn = draftBtns.find(el => /^(保存草稿|存草稿)$/.test((el.textContent || '').trim()));
          if (!btn) return { ok: false, error: '未找到「保存草稿」按钮（当前可能处于空草稿状态或按钮未显示）' };
          btn.click();
          return { ok: true, clicked: (btn.textContent || '').trim() };
        }
        const mainBtn = document.querySelector('.cpt-editor__publish button.editor-publish__btn.main-btn, button.editor-publish__btn.main-btn');
        if (mainBtn && mainBtn.offsetParent !== null) {
          mainBtn.click();
          return { ok: true, clicked: (mainBtn.textContent || '').trim() };
        }
        const btns = Array.from(document.querySelectorAll('button, [role="button"], .btn'))
          .filter(el => el.offsetParent !== null);
        const btn = btns.find(el => /^(发布|修改)$/.test((el.textContent || '').trim()));
        if (!btn) return { ok: false, error: '未找到「发布」按钮' };
        btn.click();
        return { ok: true, clicked: (btn.textContent || '').trim() };
      })(${JSON.stringify(Boolean(draft))})`);

      if (!clickRes?.ok) {
        throw new Error(clickRes?.error || `未找到${targetBtnText}按钮`);
      }

      await sleep(2600);
      const after = await this.#checkLoginAndCaptcha(cdp);
      const toastText = await cdp.evalJs(`(() => {
        const els = Array.from(document.querySelectorAll('[class*="toast"], [class*="message"], [class*="notice"], [role="alert"]'))
          .filter(el => el.offsetParent !== null)
          .map(el => (el.textContent || '').trim())
          .filter(Boolean);
        return els.slice(0, 3).join(' | ');
      })()`);

      return {
        ok: true,
        via: 'chrome-cdp',
        draft: Boolean(draft),
        imageCount: localImgFiles.length,
        pageUrl: after?.url || HEYBOX_EDITOR_URL,
        notice: toastText || (draft ? '已通过专用浏览器点击保存草稿' : '已通过专用浏览器点击发布'),
      };
    } finally {
      cdp?.close();
      for (const f of tempFiles) {
        try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch {}
      }
      this.busy = false;
    }
  }

  /** 通过真实 Chrome 帖子详情页发表评论 */
  async commentOnPost({ linkId = '', text = '', port = this.port } = {}) {
    if (this.busy) throw new Error('小黑盒专用浏览器正在执行另一个任务，请稍候再试');
    if (!/^\d{4,20}$/.test(String(linkId || ''))) throw new Error('无效的帖子 linkId');
    this.busy = true;
    let cdp = null;
    try {
      cdp = await this.#openPageSession(port);
      const postUrl = `https://www.xiaoheihe.cn/app/bbs/link/${linkId}`;
      await cdp.send('Page.navigate', { url: postUrl });
      await sleep(3000);
      await this.#checkLoginAndCaptcha(cdp);

      const res = await cdp.evalJs(`((cmtText) => {
        const setNativeValue = (el, val) => {
          const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(el, val);
          else el.value = val;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        const boxes = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], input[placeholder*="评论"], input[placeholder*="说点什么"]'))
          .filter(el => el.offsetParent !== null && !el.disabled);
        const box = boxes.find(el => /评论|说点什么|回复|友善/i.test(el.placeholder || el.getAttribute('aria-label') || '')) || boxes[0];
        if (!box) return { ok: false, error: '未在帖子页面找到评论输入框' };
        box.scrollIntoView({ behavior: 'instant', block: 'center' });
        box.focus();
        if (box.isContentEditable) {
          box.textContent = cmtText;
          box.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
          setNativeValue(box, cmtText);
        }
        return { ok: true };
      })(${JSON.stringify(String(text || ''))})`);

      if (!res?.ok) throw new Error(res?.error || '填写评论框失败');
      await sleep(600);

      const clickRes = await cdp.evalJs(`(() => {
        const btns = Array.from(document.querySelectorAll('button, [role="button"], .btn'))
          .filter(el => el.offsetParent !== null && !el.disabled);
        const btn = btns.find(el => /^(发布|发送|评论|发表评论|回复)$/.test((el.textContent || '').trim()));
        if (!btn) return { ok: false, error: '未找到评论发送按钮' };
        btn.click();
        return { ok: true };
      })()`);

      if (!clickRes?.ok) throw new Error(clickRes?.error || '未找到评论发送按钮');
      await sleep(1800);
      await this.#checkLoginAndCaptcha(cdp);
      return {
        ok: true,
        via: 'chrome-cdp',
        linkId: String(linkId),
        url: postUrl,
      };
    } finally {
      cdp?.close();
      this.busy = false;
    }
  }
}
