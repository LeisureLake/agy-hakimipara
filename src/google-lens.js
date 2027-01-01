// Lens is a web UI. Use an isolated, sandboxed browser for each query, never a
// user's profile, saved Google login or other Antigravity credentials.
import { detectSystemBrowserBinary } from './douyin/cdp-helpers-and-capture.js';
import { detectSystemProxy, shouldBypassProxy } from './system-proxy.js';
import { formatDetection, GoogleWebDetectionError, validateSearchImage } from './google-web-detection.js';

const HOME = 'https://www.google.com/?hl=en';
const SEARCH = 'www.google.com';
const LENS = 'lens.google.com';
const STATIC = new Set([
  'www.gstatic.com', 'ssl.gstatic.com', 'fonts.gstatic.com', 'fonts.googleapis.com',
  'encrypted-tbn0.gstatic.com', 'encrypted-tbn1.gstatic.com', 'encrypted-tbn2.gstatic.com', 'encrypted-tbn3.gstatic.com',
]);
const challenge = () => Object.assign(
  new GoogleWebDetectionError('Google Lens 需要人工验证或登录，已停止本次网页搜索。'),
  { code: 'LENS_VERIFICATION' },
);
// Playwright's errors may contain request URLs, machine paths and page text.
const safeError = err => err instanceof GoogleWebDetectionError ? err
  : new GoogleWebDetectionError('Google Lens 网页暂时不可用，请检查浏览器和网络或稍后重试。');

async function launchBrowser(options) {
  if (!options.executablePath) {
    throw new GoogleWebDetectionError('未找到本机 Chrome、Edge 或 Chromium，请安装浏览器或改用 Cloud Vision。');
  }
  const { chromium } = await import('playwright-core');
  return chromium.launch(options);
}

function launchOptions(timeout) {
  const { proxyUrl, noProxy } = detectSystemProxy();
  const proxy = proxyUrl && !shouldBypassProxy(HOME, noProxy) ? { server: proxyUrl } : undefined;
  const env = {};
  for (const name of ['PATH', 'HOME', 'USER', 'LANG', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'WINDIR',
    'LOCALAPPDATA', 'APPDATA', 'USERPROFILE', 'ProgramFiles', 'ProgramFiles(x86)', 'XDG_RUNTIME_DIR']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return {
    executablePath: detectSystemBrowserBinary(), headless: true, chromiumSandbox: true,
    env, proxy, timeout, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
  };
}

// CDP pauses redirects too. Never follow a match or replay the upload to a
// different endpoint. No automated consent, login or verification clicks.
export function lensRequestPolicy({ url, method }, type) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return 'block';
  if (type === 'Document' && (['consent.google.com', 'accounts.google.com'].includes(u.hostname)
      || (u.hostname === SEARCH && u.pathname.startsWith('/sorry')))) return 'verify';
  if (u.hostname !== SEARCH && u.hostname !== LENS) {
    return type !== 'Document' && method === 'GET' && STATIC.has(u.hostname) ? 'allow' : 'block';
  }
  if (method === 'POST' && u.hostname === LENS && /^\/(?:v\d+\/)?upload\/?$/.test(u.pathname)) return 'upload';
  return method === 'GET' || method === 'OPTIONS' ? 'allow' : 'block';
}

// Runs in the result document. Prefer visible image cards to text links.
// Return only bounded link metadata, never the page, session URL or thumbnails.
function readLensPage() {
  if (document.querySelector('form#captcha-form, #recaptcha, iframe[src*="/recaptcha/"]')
      || /unusual traffic|not a robot|异常流量|人机验证/i.test(document.body?.innerText.slice(0, 800))) {
    return { verification: true };
  }
  if (location.hostname !== 'lens.google.com' && (location.hostname !== 'www.google.com'
      || location.pathname !== '/search')) return false;
  const root = document.querySelector('#search, #rso, main, [role=main]') || document.body;
  if (!root) return false;
  const cards = [], links = [];
  for (const a of [...root.querySelectorAll('a[href]')].slice(0, 250)) {
    if (a.closest('nav, header, footer, [role=navigation], [aria-hidden=true]') || !a.getClientRects().length) continue;
    let u;
    try {
      u = new URL(a.href);
      if (u.hostname === 'www.google.com' && u.pathname === '/url') {
        u = new URL(u.searchParams.get('q') || u.searchParams.get('url'));
      } else if (u.hostname === 'www.google.com' && u.pathname === '/imgres') {
        u = new URL(u.searchParams.get('imgrefurl'));
      }
    } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || u.href.length > 400 ||
        /(^|\.)(google\.[a-z.]+|gstatic\.com|googleusercontent\.com|googleadservices\.com|doubleclick\.net)$/i.test(u.hostname)) continue;
    const img = a.querySelector('img');
    const pageTitle = (a.getAttribute('aria-label')?.trim() || a.querySelector('h3')?.innerText ||
      a.innerText?.trim() || img?.alt || a.title || '').slice(0, 256);
    if (!img && !pageTitle) continue;
    (img ? cards : links).push({ url: u.href, pageTitle });
    if (cards.length >= 20) break;
  }
  if (cards.length || links.length) return { matches: [...cards, ...links].slice(0, 20) };
  return /no (?:visual )?matches|no results|did not match|未找到|没有找到/i.test(root.innerText)
    ? { matches: [] } : false;
}

// No picture, filename or permission callback is attached until a search
// exclusively claims the prepared picker.
async function openPicker(slot, launch, timeout) {
  // Let the caller start downloading the QQ image before probing local binaries.
  await Promise.resolve();
  if (slot.closing) return null;
  const browser = await launch(launchOptions(timeout));
  if (slot.closing) return browser.close();
  slot.browser = browser;
  browser.once('disconnected', () => slot.stop(safeError()));
  const page = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block', acceptDownloads: false });
  page.once('crash', () => slot.stop(safeError()));
  page.once('close', () => slot.stop(safeError()));
  const session = await page.context().newCDPSession(page);
  session.on('Fetch.requestPaused', async ({ request, requestId, resourceType }) => {
    try {
      const action = lensRequestPolicy(request, resourceType);
      if (action === 'verify') return void slot.stop(challenge());
      const upload = action === 'upload' && !slot.uploaded && !slot.closing && slot.current != null;
      if (upload && !slot.current()) return void slot.stop();
      if (upload) slot.uploaded = true;
      if (upload || action === 'allow') await session.send('Fetch.continueRequest', { requestId });
      else await session.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    } catch { void slot.stop(new GoogleWebDetectionError('Google Lens 网页请求失败。')); }
  });
  await session.send('Fetch.enable');
  await page.goto(HOME, { waitUntil: 'load' });
  if ((await page.evaluate(readLensPage))?.verification) throw challenge();
  const button = page.locator('[aria-label="Search by image"], [aria-label="按图搜索"]').first();
  await button.click({ timeout: 5000 });
  const file = page.locator('input[type=file][name=encoded_image]').first();
  await file.waitFor({ state: 'attached', timeout: 8000 });
  return { page, file };
}

async function submit(slot, buffer, maxResults, current) {
  const picker = await slot.ready;
  if (!picker || slot.closing || !current()) return null;
  const { page, file } = picker;
  if ((await page.evaluate(readLensPage))?.verification) throw challenge();
  if (slot.closing || !current() || new URL(page.url()).origin !== new URL(HOME).origin) return null;
  const ext = { 137: 'png', 255: 'jpeg', 71: 'gif', 82: 'webp' }[buffer[0]];
  slot.current = current;
  await file.setInputFiles({ name: 'image.' + ext, mimeType: 'image/' + ext, buffer });
  const handle = await page.waitForFunction(readLensPage, undefined, { polling: 250 });
  const data = await handle.jsonValue();
  if (data.verification) throw challenge();
  if (!slot.uploaded || !current()) return null;
  return formatDetection({ pagesWithMatchingImages: data.matches }, '', Math.min(5, Math.max(1, maxResults)), 'Google Lens');
}

// At most one unused browser, including a launch in progress. A claimed
// browser is always closed, never returned to the pool with a result or cookies.
export function createLensPool({ launch = launchBrowser, idleMs = 90_000, timeoutMs = 25_000 } = {}) {
  const timeout = Math.min(30_000, Math.max(1, Number(timeoutMs) || 25_000));
  const active = new Set();
  let idle, failure;

  function prepare() {
    const interrupted = Promise.withResolvers();
    const slot = { stop, interrupted: interrupted.promise };
    active.add(slot);
    const expire = () => stop(new GoogleWebDetectionError('Google Lens 搜索超时，请稍后再试。'));
    let timer = setTimeout(expire, timeout);
    function stop(error) {
      if (slot.closing) return slot.closing;
      clearTimeout(timer);
      if (idle === slot) {
        idle = null;
        // Preserve a warm-up failure for the pending query without relaunching.
        if (error) failure = { error: safeError(error), expires: Date.now() + idleMs };
      }
      if (error) interrupted.reject(safeError(error));
      else interrupted.resolve(null);
      slot.closing = Promise.resolve().then(() => slot.browser?.close()).catch(() => {})
        .finally(() => active.delete(slot));
      return slot.closing;
    }
    slot.ready = Promise.race([openPicker(slot, launch, timeout), slot.interrupted]);
    slot.warmed = slot.ready.then(() => {
      if (slot.closing) return false;
      if (idle === slot) {
        clearTimeout(timer);
        timer = setTimeout(stop, idleMs);
        timer.unref?.();
      }
      return true;
    }, async err => { await stop(err); return false; });
    slot.claim = () => {
      clearTimeout(timer);
      timer = setTimeout(expire, timeout);
    };
    return slot;
  }

  function prewarm() {
    failure = null;
    idle ??= prepare();
    return idle.warmed;
  }
  async function search({ buffer, maxResults = 3, current = () => true } = {}) {
    validateSearchImage(buffer);
    if (!current()) { await idle?.stop(); return null; }
    const previous = failure;
    failure = null;
    if (previous?.expires > Date.now()) throw previous.error;
    const slot = idle ?? prepare();
    idle = null;
    slot.claim();
    try {
      return await Promise.race([submit(slot, buffer, maxResults, current), slot.interrupted]);
    } catch (err) {
      throw safeError(err);
    } finally {
      await slot.stop();
    }
  }
  async function close() {
    failure = null;
    await Promise.all(Array.from(active, slot => slot.stop()));
  }
  return { prewarm, search, close };
}

export function searchGoogleLens({ launch, timeoutMs, ...query } = {}) {
  return createLensPool({ launch, timeoutMs }).search(query);
}
