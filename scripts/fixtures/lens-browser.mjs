// Used by the opt-in Chromium cases in test-upstream-proposal-20.mjs.
// No live network. Only 1×1 test images are selected, and every request is intercepted.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { detectSystemBrowserBinary } from '../../src/douyin/cdp-helpers-and-capture.js';
import { chromium } from 'playwright-core';
import { createLensPool, searchGoogleLens } from '../../src/google-lens.js';

const executablePath = detectSystemBrowserBinary(process.env.HAKIMI_TEST_BROWSER);
assert.ok(executablePath, 'This optional offline test requires a local Chrome, Edge or Chromium browser.');
const buffer = Buffer.from([
  'iVBORw0KGgoAAAANSUhEUgAA',
  'AAEAAAABCAQAAAC1HAwCAAAA',
  'C0lEQVR42mNk+A8AAQUBAScY',
  '42YAAAAASUVORK5CYII=',
].join(''), 'base64');
const other = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
const google = 'https://www.google.com';
const upload = 'https://lens.google.com/v3/upload';
const image = '<img src="data:image/png;base64,' + buffer.toString('base64') + '" width="90" height="60">';
const hit = (href, text) => '<div><a href="' + href + '">' + image + '<span>' + text + '</span></a></div>';
const spam = [
  hit('javascript:void(0)', 'bad-protocol'),
  hit('http://127.0.0.1:9800/secret', 'bad-internal'),
  hit('https://bad@example.net/secret', 'bad-userinfo'),
  hit('https://www.google.com/search?q=secret', 'bad-google'),
  hit('https://accounts.google.com/', 'bad-login'),
].join('');
const matches = spam + [
  hit('https://example.org/abc', 'Japan'),
  hit('https://example.org/abc#other', 'Japan again'),
  hit('/imgres?imgrefurl=https%3A%2F%2Fexample.org%2Fflag', 'Flag of Japan'),
  hit('https://example.org/extra', 'Beyond limit'),
].join('');

function home() {
  return `<button type="button" aria-label="Search by image" onclick="openLens(this)">Lens</button>
    <template><form action="${upload}" method="post" enctype="multipart/form-data">
      <input style="display:none" type="file" name="encoded_image" accept="image/*" onchange="this.form.submit()">
    </form></template>
    <script>
      function openLens(button) {
        document.body.append(document.querySelector('template').content.cloneNode(true));
        button.remove();
      }
    </script>`;
}

function offlineFixture(t, kind) {
  let allowed = true;
  const seen = [];
  const uploads = [];
  const unexpected = [];
  const browsers = [];
  const launch = async options => {
    const browser = await chromium.launch({
      ...options, executablePath,
      proxy: {server: 'http://127.0.0.1:1'},
      args: [...(options.args || []), '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    });
    const index = browsers.push(browser) - 1;
    const newPage = browser.newPage.bind(browser);
    browser.newPage = async (...args) => {
      const page = await newPage(...args);
      await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const target = url.origin + url.pathname;
        const method = request.method();
        seen.push(method + ' ' + target);
        const html = body => route.fulfill({
          status: 200, contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><html><head><title>Google Lens</title></head><body>' + body + '</body></html>',
        });
        if (target === google + '/' && method === 'GET') {
          if (kind === 'cancel') allowed = false;
          if (kind === 'blocked') return html('<form id="captcha-form">Verify</form>');
          return html(home());
        }
        if (target === upload && method === 'POST') {
          const data = request.postDataBuffer() || Buffer.alloc(0);
          uploads.push({ index, png: data.includes(buffer), gif: data.includes(other), field: data.includes('name="encoded_image"') });
          // A native redirect can bypass Playwright's page.route for subsequent hops.
          // Navigate by script so every request stays inside this offline fixture.
          const dest = kind === 'captcha' ? '/sorry/index?continue=secret' : '/search?vsrid=secret&udm=26';
          return html('<script>location.replace(' + JSON.stringify(google + dest) + ')</script>');
        }
        if (target === google + '/sorry/index' && method === 'GET') {
          return html('<form id="captcha-form">Our systems have detected unusual traffic from your computer network. <div class="g-recaptcha"></div></form>');
        }
        if (target === google + '/search' && method === 'GET') {
          const content = kind === 'empty' ? '<div>No results found</div>' + spam : matches;
          return html('<h1>Visual matches</h1><div id="search">' + content + '</div>');
        }
        if (url.pathname !== '/favicon.ico') unexpected.push(target);
        return route.abort();
      });
      return page;
    };
    return browser;
  };
  t.after(async () => {
    t.diagnostic(seen.join(' → '));
    const active = browsers.filter(b => b.isConnected());
    await Promise.all(active.map(b => b.close()));
    assert.equal(active.length, 0, 'the plugin closes its own isolated browsers');
    assert.deepEqual(unexpected, [], 'no external result requests');
  });
  return { launch, browsers, uploads, current: () => allowed };
}

const png = index => ({ index, png: true, gif: false, field: true });
export function lensBrowserFixture(t, kind) {
  const { launch, uploads, current } = offlineFixture(t, kind);
  t.after(() => assert.deepEqual(uploads, kind === 'cancel' ? [] : [png(0)], 'one multipart upload of the selected fixture'));
  return searchGoogleLens({ buffer, maxResults: 2, timeoutMs: 8500, current, launch });
}

export async function lensWarmupFixture(t) {
  const { launch, browsers, uploads } = offlineFixture(t, 'matches');
  const pool = createLensPool({ launch, timeoutMs: 8500 });
  const start = performance.now();
  const cold = await pool.search({ buffer });
  const first = performance.now();
  const warming = pool.prewarm();
  assert.equal(pool.prewarm(), warming, 'concurrent warm-ups share one launch');
  assert.equal(await warming, true);
  const ready = performance.now();
  assert.equal(browsers.length, 2);
  const page = browsers[1].contexts()[0].pages()[0];
  assert.equal(await page.locator('input[name=encoded_image]').count(), 1);
  assert.deepEqual(uploads, [png(0)], 'no upload while waiting for a query');
  const submit = performance.now();
  assert.equal(await pool.search({ buffer }), cold);
  t.diagnostic('Offline Chromium (ms) cold ' + Math.round(first - start)
    + ', prepare ' + Math.round(ready - first) + ', warm search ' + Math.round(performance.now() - submit));
  assert.equal(browsers.length, 2, 'uses the ready picker');
  assert.equal(browsers[1].isConnected(), false);

  assert.equal(await pool.prewarm(), true);
  await Promise.all([pool.search({ buffer: other }), pool.search({ buffer })]);
  assert.deepEqual(uploads.sort((a, b) => a.index - b.index), [
    png(0), png(1), { index: 2, png: false, gif: true, field: true }, png(3),
  ], 'overlapping queries cannot share their uploads');
  assert.equal(await pool.prewarm(), true);
  await pool.close();
  assert.equal(browsers.at(-1).isConnected(), false);
  assert.equal(await pool.prewarm(), true, 'explicit warm-up after close');
  assert.equal(await pool.search({ buffer, current: () => false }), null);
  assert.equal(browsers.at(-1).isConnected(), false);
  const expiring = createLensPool({ launch, idleMs: 100 });
  await expiring.prewarm();
  await once(browsers.at(-1), 'disconnected', { signal: AbortSignal.timeout(5000) });
  assert.equal(uploads.length, 4, 'close, cancellation and expiry send no data');

  const blocked = offlineFixture(t, 'blocked');
  const denied = createLensPool({ launch: blocked.launch });
  assert.equal(await denied.prewarm(), false);
  await assert.rejects(denied.search({ buffer }), { code: 'LENS_VERIFICATION' });
  assert.deepEqual([blocked.browsers.length, blocked.uploads.length], [1, 0], 'no retry on verification');

  const late = Promise.withResolvers();
  let closed = false;
  const pending = createLensPool({ launch: () => late.promise });
  const started = pending.prewarm();
  await Promise.resolve();
  await pending.close();
  assert.equal(await started, false);
  late.resolve({ close() { closed = true; } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, true, 'discard a launch that outlived close');
}
