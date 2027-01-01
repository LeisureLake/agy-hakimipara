// Used by the opt-in Chromium cases in test-upstream-proposal-20.mjs.
// No live network. Only a 1×1 test PNG is selected, and every request is intercepted.
import assert from 'node:assert/strict';
import { detectSystemBrowserBinary } from '../../src/douyin/cdp-helpers-and-capture.js';
import { chromium } from 'playwright-core';
import { searchGoogleLens } from '../../src/google-lens.js';

const executablePath = detectSystemBrowserBinary(process.env.HAKIMI_TEST_BROWSER);
assert.ok(executablePath, 'This optional offline test requires a local Chrome, Edge or Chromium browser.');
const buffer = Buffer.from([
  'iVBORw0KGgoAAAANSUhEUgAA',
  'AAEAAAABCAQAAAC1HAwCAAAA',
  'C0lEQVR42mNk+A8AAQUBAScY',
  '42YAAAAASUVORK5CYII=',
].join(''), 'base64');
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

export function lensBrowserFixture(t, kind) {
  let allowed = true;
  const seen = [];
  const uploads = [];
  const unexpected = [];
  let browser;
  const launch = async options => {
    browser = await chromium.launch({
      ...options, executablePath,
      proxy: {server: 'http://127.0.0.1:1'},
      args: [...(options.args || []), '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    });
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
          return html(home());
        }
        if (target === upload && method === 'POST') {
          const data = request.postDataBuffer() || Buffer.alloc(0);
          uploads.push({ image: data.includes(buffer), field: data.includes('name="encoded_image"') });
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
    const active = browser?.isConnected();
    if (active) await browser.close();
    assert.equal(active, false, 'the plugin closes its own isolated browser');
    assert.deepEqual(unexpected, [], 'no external result requests');
    assert.deepEqual(uploads, kind === 'cancel' ? [] : [{image:true, field:true}], 'one multipart upload contains only the selected fixture');
  });
  return searchGoogleLens({ buffer, maxResults: 2, timeoutMs: 8500, current: () => allowed, launch });
}
