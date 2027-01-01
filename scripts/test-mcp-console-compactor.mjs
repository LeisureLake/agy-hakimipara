import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { inflateRawSync } from 'node:zlib';
import { buildMcpConsoleHtml, getExtAppsInlineIife } from '../src/mcp-console-app.js';
import { REQUIRED_DEP_FILES } from '../src/install-manifest.js';
import {
  compactCssPreservingStrings as css,
  compactHtmlPreservingBlocks as html,
  compactJsPreservingTemplates as js,
} from '../src/mcp-console-compactor.js';

test('comments, ASI, regular expressions, division and adjacent operators', () => {
  const src = String.raw`
    const url = "https://example.org/a/*literal*/"; // gone <!-- -->
    const path = /foo\/bar/g; /* gone */ const n = 12 / 3 / 2;
    const/**/x = n + +n - -n;
    function stop() { return /* gone
      */ x }
    let i = 0;
    i // gone
    ++i;
    if (x) /[/'"{}]/.test(url);
    const ok = path.test( "foo/bar" ) && /a  ,  b/.test("a  ,  b");
    return [url, x, i, stop(), ok, n / /foo/.test(url + 'foo')];
  `;
  const result = js(src);
  assert.doesNotMatch(result, /gone/);
  assert.ok(result.includes('path.test("foo/bar")&&/a  ,  b/'));
  assert.ok(result.includes('return\nx'));
  assert.deepEqual(new Function(result)(), new Function(src)());
  assert.equal(js('const x = { a: [1, 2] };'), 'const x = {a: [1,2]};');
});

test('slash context after control headers, contextual keywords and calls', async () => {
  const src = String.raw`
    const hits = [];
    for (const re of [/a  ,  b/]) if (true) /a  ,  b/.test("a  ,  b") && hits.push(re.source);
    let i = 0;
    while (i++ < 1) /[\/]/.test("/") && hits.push(Math.abs(-8) / 4);
    function* patterns() { yield /x  ;  y/; }
    async function check() { return await /z  &&  z/.test("z  &&  z"); }
    return [hits, patterns().next().value.source, check()];
  `;
  assert.deepEqual(await Promise.all(new Function(js(src))()), await Promise.all(new Function(src)()));
});

test('nested templates, tagged strings, comments and regexes in interpolations', () => {
  const src = [
    'const raw = String.raw`<div>\n    <div>  </div></div>`;',
    'const msg = `first\n  // literal\n  /* also literal */`;',
    'const card = `<div>\n    <section>left  right ${',
    '  /[}]/.test("}") ? `<b>${({ k: "}" /* gone */ }).k}</b>` : ""',
    '}</section> <i>inline</i></div>`;',
    'return [raw, msg, card];',
  ].join('\n');
  const result = js(src);
  assert.doesNotMatch(result, /gone/);
  const expected = new Function(src)();
  expected[2] = expected[2].replace('\n    ', ' ');
  assert.deepEqual(new Function(result)(), expected);
  for (const tag of ['pre', 'textarea', 'script', 'style']) {
    const raw = '<div><' + tag + '>\n    <b>  x  </b>\n</' + tag + '></div>';
    assert.equal(new Function(js('return `' + raw + '`'))(), raw);
  }
  const splitAttr = 'const x = "1"; return `<div data-code="<b>\n    </b>${x}"></div>`;';
  assert.equal(new Function(js(splitAttr))(), new Function(splitAttr)());
  const deps = REQUIRED_DEP_FILES.map(segs => segs.join('/'));
  assert.ok(deps.includes('node_modules/acorn/package.json'));
  assert.ok(deps.includes('node_modules/tiny-inflate/package.json'));
});

test('CSS retains arithmetic, media queries, escapes, units and descendant selectors', () => {
  const result = css(String.raw`/* remove */ @media screen and (min-width: 1px) {
    .a\:b   :hover, .x\+ > .y {
      width: calc(100% - 12px); height: min(5px, 1em + 2px);
      --offset: 0px; flex: 0 0 0px; content: "a   /* text */ ;}";
    }
  }`);
  assert.equal(result, String.raw`@media screen and (min-width:1px){.a\:b :hover,.x\+>.y{width:calc(100% - 12px);height:min(5px,1em + 2px);--offset:0px;flex:0 0 0px;content:"a   /* text */ ;}"}}`);
  assert.equal(css('.a/**/.b { color: red; }'), '.a/**/.b{color:red}');
});

test('HTML protects raw blocks, attributes, inline separators and marker-like text', () => {
  const blocks = ['pre', 'textarea', 'script', 'style'].map(tag =>
    '<' + tag + ' title=">">\r\n   <!-- keep --> x  y\n</' + tag + '>').join('');
  const markup = '<span title="a  b">a</span> <span>b</span>__HAKIMI_HTML_BLK_0__';
  assert.equal(html('<!-- remove -->' + blocks + markup), blocks + markup);
});

test('the single file stays below 3500 KB and synchronously restores all packed styles in order', () => {
  const bundle = buildMcpConsoleHtml();
  const bytes = Buffer.byteLength(bundle);
  assert.ok(bytes < 3500 * 1024, bytes + ' bytes');
  const scripts = [...bundle.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 4);
  assert.equal(bundle.match(/<script\b/gi).length, 4);
  assert.doesNotMatch(bundle, /(?:href="\/styles\/|src="\/views\/)/);
  const compiled = scripts.map(([, body]) => new vm.Script(body));
  assert.ok(scripts[0][1].includes(getExtAppsInlineIife()));
  assert.ok(bundle.includes("type === 'fast_reply'"));
  assert.ok(bundle.includes('window.__CAT_MCP_APP__ = true'));
  assert.ok(bundle.includes('clientHandlesOpen: false'));

  const sheets = [...bundle.slice(0, scripts[2].index).matchAll(/<style data-mcp-css="([^"]+)" data-size="(\d+)"><\/style>/g)]
    .map(([, mcpCss, size]) => ({ dataset: { mcpCss, size } }));
  const restored = [];
  const document = {
    head: { appendChild(sheet) { restored.push(sheet.textContent); } },
    documentElement: { dataset: {}, style: {} },
    querySelectorAll(selector) {
      assert.equal(selector, 'style[data-mcp-css]');
      return sheets;
    },
  };
  compiled[2].runInNewContext({ document, window: {}, atob, TextDecoder });
  const source = name => fs.readFileSync(new URL('../public/styles/' + name, import.meta.url), 'utf8');
  assert.deepEqual(restored, ['base.css', 'components.css', 'components-market-and-views.css', 'components-sections.css', 'liquid-glass.css', 'liquid-glass-dark.css', 'qzone-browse-history.css'].map(name => css(source(name))));
  assert.ok(sheets.every(sheet => !sheet.dataset.mcpCss));
  const override = '<style>' + css(source('google-dark.css')) + '</style>';
  assert.ok(bundle.indexOf(override) > scripts[2].index);
  assert.ok(bundle.indexOf(override) < bundle.indexOf('</head>'));

  // 这些面板的控件须在视图脚本绑定事件前完整还原。
  const controlIds = body => [...body.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
  for (const [id, file] of [
    ['section-v2-qzone', '07-social-engine'],
    ['v2ImageSearchOptions', '07-social-engine'],
    ['section-engine', '08-access-ops-market'],
  ]) {
    const partial = fs.readFileSync(new URL(`../public/partials/${file}.html`, import.meta.url), 'utf8');
    const sourceSection = partial.split(`id="${id}"`)[1].split('</section>')[0];
    const tag = bundle.split(`id="${id}"`)[1].split('>')[0];
    const bytes = inflateRawSync(Buffer.from(tag.match(/data-mcp-html="([^"]+)"/)[1], 'base64'));
    assert.equal(bytes.length, Number(tag.match(/data-mcp-size="(\d+)"/)[1]));
    assert.deepEqual(controlIds(bytes.toString('utf8')), controlIds(sourceSection), id);
  }
});
