import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installSplitSourceTestShim } from './helpers/split-source-test-shim.mjs';
installSplitSourceTestShim(path.resolve(import.meta.dirname, '..'));
import test from 'node:test';
import { Updater } from '../sidecars/pet/lib/updater.mjs';

const ROOT = process.cwd();

test('Fix 1 & 2: 模型卡片采用容器自适应最小宽度防截断，省电/磨砂字体栈与思考强度对齐液态模式', () => {
  const lgCss = fs.readFileSync(path.join(ROOT, 'public', 'styles', 'liquid-glass.css'), 'utf8');
  const gdCss = fs.readFileSync(path.join(ROOT, 'public', 'styles', 'google-dark.css'), 'utf8');
  const modelsJs = fs.readFileSync(path.join(ROOT, 'public', 'views', 'models.js'), 'utf8');

  assert.match(lgCss, /\.ms-vendor-group-grid\s*\{\s*display:\s*grid;\s*grid-template-columns:\s*repeat\(var\(--ms-grid-cols,\s*6\),\s*minmax\(0,\s*1fr\)\)/);
  assert.match(lgCss, /#section-engine\s+\.ms-config-grid\s*\{\s*display:\s*grid;\s*grid-template-columns:\s*1fr;/);
  assert.match(modelsJs, /grpWrap\.style\.gridColumn\s*=\s*'1 \/ -1'/);
  assert.match(modelsJs, /btn\.title\s*=\s*fam\.desc\s*\?/);
  assert.match(modelsJs, /mDesc\.textContent\s*=\s*fam\.familyType/);

  assert.match(
    gdCss,
    /html\[data-theme\]\[data-theme-variant\^="google-"\]\s+body\s*\{[\s\S]{0,220}font-family:\s*-apple-system,\s*BlinkMacSystemFont,\s*"SF Pro Text"[\s\S]{0,120}letter-spacing:\s*-0\.01em;/,
  );
  assert.equal(gdCss.includes('"Google Sans"'), false, 'google-dark.css 不应再混用偏宽字体栈导致截断差异');
  assert.equal(
    gdCss.includes('#section-engine button.ms-effort-pill {\n    padding: 6px 5px;'),
    false,
    '不应覆写单行紧凑思考强度按钮内边距',
  );
});

test('Fix 3: 桌宠上游更新器支持 raw -> jsDelivr -> GitHub API Blob 多源自动回退与网络错误精准归类', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-pet-updater-fallback-'));
  try {
    fs.mkdirSync(path.join(tmpRoot, 'sidecars', 'pet'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'sidecars', 'pet', 'main.mjs'), '// stub\n', 'utf8');

    const calls = [];
    const blobSha = 'a'.repeat(40);
    const mockFetch = async (url) => {
      calls.push(url);
      if (url.includes('raw.githubusercontent.com')) {
        const err = new TypeError('fetch failed');
        err.cause = { code: 'ECONNRESET' };
        throw err;
      }
      if (url.includes('cdn.jsdelivr.net') && url.endsWith('fileA.mjs')) {
        return { ok: true, status: 200, text: async () => 'export const fromCdn = 1;' };
      }
      if (url.includes('cdn.jsdelivr.net') && url.endsWith('fileB.mjs')) {
        throw new Error('network');
      }
      if (url.includes(`/git/blobs/${blobSha}`)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            encoding: 'base64',
            content: Buffer.from('export const fromApiBlob = 2;', 'utf8').toString('base64'),
          }),
        };
      }
      return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
    };

    const u = new Updater({ root: tmpRoot, fetchFn: mockFetch, log: () => {} });
    const contentA = await u.fetchUpstreamFile('v0.2.6', { path: 'sidecars/pet/fileA.mjs', sha: '' });
    assert.equal(contentA, 'export const fromCdn = 1;');
    assert.ok(calls.some((c) => c.includes('raw.githubusercontent.com')));
    assert.ok(calls.some((c) => c.includes('cdn.jsdelivr.net')));

    const contentB = await u.fetchUpstreamFile('v0.2.6', { path: 'sidecars/pet/fileB.mjs', sha: blobSha });
    assert.equal(contentB, 'export const fromApiBlob = 2;');
    assert.ok(calls.some((c) => c.includes(`/git/blobs/${blobSha}`)));

    const failLogs = [];
    const uFail = new Updater({
      root: tmpRoot,
      log: (m) => failLogs.push(m),
      fetchFn: async (url) => {
        if (url.includes('/releases/latest')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ tag_name: 'v0.2.6', html_url: 'https://github.com/KCFindstr/hagemi-pet-agy/releases/tag/v0.2.6' }),
          };
        }
        if (url.includes('/commits/')) {
          return { ok: true, status: 200, json: async () => ({ sha: blobSha }) };
        }
        if (url.includes('/git/trees/')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ tree: [{ type: 'blob', path: 'sidecars/pet/lib/balance.mjs', sha: '' }] }),
          };
        }
        const err = new TypeError('fetch failed');
        err.cause = { code: 'ETIMEDOUT' };
        throw err;
      },
    });
    const res = await uFail.install();
    assert.equal(res.phase, 'error');
    assert.equal(res.reason, 'network', 'fetch failed / ETIMEDOUT 必须归类为 network 而非误报 install_failed');
    assert.ok(failLogs.some((l) => l.includes('ETIMEDOUT')), '失败日志应保留 error.cause 根因代码');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('Fix 4 & 5: 重型模态反双层玻璃退避（外观浮层实时预览不泛白退化）+ 切页零二次闪屏', () => {
  const lgCss = fs.readFileSync(path.join(ROOT, 'public', 'styles', 'liquid-glass.css'), 'utf8');
  const routerJs = fs.readFileSync(path.join(ROOT, 'public', 'views', 'navigation-motion.js'), 'utf8');
  const enhJs = fs.readFileSync(path.join(ROOT, 'public', 'views', 'liquid-glass-enhancers.js'), 'utf8');
  const obJs = fs.readFileSync(path.join(ROOT, 'public', 'views', 'onboarding.js'), 'utf8');

  assert.match(lgCss, /:has\(\.modal-overlay\.open,\s*\.cat-modal-backdrop:not\(\[hidden\]\),\s*\.wp-modal-backdrop:not\(\[hidden\]\)\)[\s\S]{0,260}backdrop-filter:\s*none\s*!important/);
  assert.doesNotMatch(lgCss, /:has\(#bgSettingsPopover:not\(\[hidden\]\)/, '打开右上角外观浮层时不得关闭下方液态玻璃或强行覆盖为不透明白底');
  assert.equal(
    lgCss.includes('section.card.is-stagger-pop .is-stagger-pop'),
    false,
    '子级入场选择器不得依赖父级 .is-stagger-pop',
  );
  assert.match(lgCss, /html:not\(\.spring-reduced-motion\)\s+section\.card\s+\.is-stagger-pop\s*\{\s*animation:\s*cardInnerStaggerPop/);
  assert.match(routerJs, /const onAnimEnd = \(ev\) => \{\s*if \(ev && ev\.target !== el\) return;/);
  assert.match(routerJs, /const onDoneAnimEnd = \(ev\) => \{\s*if \(ev && ev\.target !== el\) return;/);
  assert.match(enhJs, /!c\.classList\.contains\("is-stagger-pop"\)/);
  assert.match(obJs, /const hadObPresets = Boolean\(document\.querySelector\('#obPresetGrid \.ob-preset-card'\)\);/);
});

test('Issue #289: winter asset cache is verified by Git blob hash; old or corrupt stamps permit same-version repair', async () => {
  const { createHash } = await import('node:crypto');
  const { computePetCodeFingerprint } = await import('../sidecars/pet/lib/updater.mjs');
  const { hagemiPaths } = await import('../sidecars/pet/lib/paths.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-pet-verified-'));
  const old = process.env.QQ_CAT_DATA_DIR;
  process.env.QQ_CAT_DATA_DIR = root;
  try {
    const dataDir = path.join(root, 'data');
    const codeDir = path.join(root, 'sidecars', 'pet');
    fs.mkdirSync(codeDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(codeDir, 'main.mjs'), '// stub');
    const bytes = Buffer.from([82, 73, 70, 70, 14, 0, 0, 0, 87, 69, 66, 80, 86, 80, 56, 76, 6, 0, 0, 0, 47, 0, 0, 0, 0, 0]);
    bytes.writeUInt32LE(bytes.length - 8, 4);
    const sha = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    const assetPath = 'winter/idle.webp';
    const dest = path.join(hagemiPaths().artInstallDir, ...assetPath.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, 'broken previous cache');
    const tree = [{ path: 'sidecars/pet/art/' + assetPath, type: 'blob', sha }];
    const updater = new Updater({ root, dataDir });
    updater.latestRelease = async () => ({ version: '0.2.10', tagName: 'v0.2.10' });
    updater.fetchUpstreamBinary = async () => Buffer.from('download also broken');
    assert.equal((await updater.syncUpstreamOutfitWebps('v0.2.10', tree)).failed, 1);
    updater.fetchUpstreamBinary = async () => bytes;
    const good = await updater.syncUpstreamOutfitWebps('v0.2.10', tree);
    assert.equal(good.failed, 0);
    assert.deepEqual(fs.readFileSync(dest), bytes);
    const stamp = { version: '0.2.10', codeFingerprint: computePetCodeFingerprint(root) };
    const stampFile = path.join(dataDir, 'upstream-baseline.json');
    fs.writeFileSync(stampFile, JSON.stringify(stamp));
    assert.equal((await updater.checkNow()).phase, 'available', 'legacy asset-unverified stamp must permit repair');
    fs.writeFileSync(stampFile, JSON.stringify({ ...stamp, outfitAssets: good.assets }));
    assert.equal((await updater.checkNow()).phase, 'current');
    fs.writeFileSync(dest, Buffer.alloc(bytes.length));
    assert.equal((await updater.checkNow()).phase, 'available', 'corrupt cache must permit repair');
    updater.json = async () => ({ truncated: true, tree });
    const result = await updater.installNow();
    assert.equal(result.phase, 'error', 'truncated upstream tree cannot be installed');
    assert.equal(JSON.parse(fs.readFileSync(stampFile, 'utf8')).version, '0.2.10');
  } finally {
    if (old === undefined) delete process.env.QQ_CAT_DATA_DIR; else process.env.QQ_CAT_DATA_DIR = old;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
