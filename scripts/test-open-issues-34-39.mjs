import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { buildPrivateCrossGroupMemory } from '../src/bm25-search.js';
import { createWakePromptAndScheduler } from '../src/bridge/wake-prompt-and-scheduler.js';
import { buildMcpConsoleHtml } from '../src/mcp-console-app.js';
import {
  buildOwnerAlarmPrompt,
  buildOwnerProactivePrompt,
  buildOwnerProactiveToolGuide,
  DEFAULT_OWNER_PROACTIVE_SCHEDULE,
  normalizeOwnerEventAlarm,
  normalizeOwnerProactiveSchedule,
  normalizeOwnerProactiveState,
  resolveOwnerProactiveSlot,
} from '../src/owner-proactive.js';
import { createOwnerProactiveScheduler } from '../src/bridge/owner-proactive-scheduler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function checkBalancedCssBraces(cssText, label) {
  const stripped = cssText
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '');
  let depth = 0;
  for (const ch of stripped) {
    if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
    assert.ok(depth >= 0, `${label} 出现多余右花括号`);
  }
  assert.equal(depth, 0, `${label} 花括号未配平 (depth=${depth})`);
}

test('Issue #39: 长期记忆列表 .mem-member-item 显式禁止 Flex 压缩 (flex: 0 0 auto / flex-shrink: 0) 且全套样式表花括号配平', () => {
  const liquidCss = fs.readFileSync(path.join(REPO_ROOT, 'public/styles/liquid-glass.css'), 'utf8');
  const googleCss = fs.readFileSync(path.join(REPO_ROOT, 'public/styles/google-dark.css'), 'utf8');
  const baseCss = fs.readFileSync(path.join(REPO_ROOT, 'public/styles/base.css'), 'utf8');
  const compCss = fs.readFileSync(path.join(REPO_ROOT, 'public/styles/components.css'), 'utf8');

  assert.match(
    liquidCss,
    /\.mem-member-item\s*\{[^}]*flex:\s*0\s+0\s+auto;[^}]*flex-shrink:\s*0;[^}]*overflow:\s*hidden;/,
    'liquid-glass.css 的 .mem-member-item 必须声明 flex: 0 0 auto 与 flex-shrink: 0 防止多成员列表压扁重叠',
  );
  assert.match(
    googleCss,
    /button\.mem-member-item[\s\S]*?\{[^}]*flex-shrink:\s*0;[^}]*border-radius:\s*14px;[^}]*overflow:\s*hidden;/,
    'google-dark.css 的 .mem-member-item 必须同步声明 flex-shrink: 0',
  );

  checkBalancedCssBraces(baseCss, 'base.css');
  checkBalancedCssBraces(compCss, 'components.css');
  checkBalancedCssBraces(liquidCss, 'liquid-glass.css');
  checkBalancedCssBraces(googleCss, 'google-dark.css');
});

test('Issue #35: buildPrivateCrossGroupMemory 为跨群消息发言人附带 QQ 号与 [主人]/[当前私聊对象] 身份标识，改群名片不丢身份', () => {
  const nowMs = Date.now();
  const groupEntries = [
    {
      key: 'qq:group:66001',
      state: {
        lastIncomingAt: nowMs - 30_000,
        activeTopics: [{ text: '周末吃火锅', lastMentionAt: nowMs - 30_000 }],
        recentMessages: [
          {
            seq: 1,
            isSelf: false,
            userId: '10001',
            isOwner: true,
            sender: '今天改名叫神秘薯条',
            plain: '今晚我想点牛油锅底',
            time: nowMs - 40_000,
          },
          {
            seq: 2,
            isSelf: false,
            userId: '20002',
            isOwner: false,
            sender: '换了新马甲的阿杰',
            plain: '我也去，顺便带两瓶冰可乐',
            time: nowMs - 30_000,
          },
          {
            seq: 3,
            isSelf: true,
            sender: '哈基米',
            plain: '给猫猫留一份虾滑喵！',
            time: nowMs - 20_000,
          },
        ],
      },
    },
  ];

  // 1) 主人私聊视角：主人改群名片后仍明确带 (10001)[主人/当前私聊对象]，群友带 (20002)
  const ownerCross = buildPrivateCrossGroupMemory({
    privateKey: 'qq:private:10001',
    isOwner: true,
    ownerQQ: '10001',
    groupEntries,
    contextQuery: '火锅',
    nowMs,
  });
  assert.ok(ownerCross.includes('今天改名叫神秘薯条(10001)[主人/当前私聊对象]：今晚我想点牛油锅底'));
  assert.ok(ownerCross.includes('换了新马甲的阿杰(20002)：我也去，顺便带两瓶冰可乐'));
  assert.ok(ownerCross.includes('你(群里)：给猫猫留一份虾滑喵！'));

  // 2) 普通好友私聊视角：好友本人改名片仍标 (20002)[当前私聊对象]，上下文里相邻的主人消息标 (10001)[主人]
  const friendCross = buildPrivateCrossGroupMemory({
    privateKey: 'qq:private:20002',
    isOwner: false,
    ownerQQ: '10001',
    groupEntries,
    contextQuery: '可乐',
    nowMs,
  });
  assert.ok(friendCross.includes('换了新马甲的阿杰(20002)[当前私聊对象]：我也去，顺便带两瓶冰可乐'));
});

test('Issue #36: 主人私聊主动搭话 (proactiveCheck) 与闹钟 (ownerEventAlarm / ownerMorningAlarm) 在自动换新后首轮与续聊轮均明确携带目标会话 key', () => {
  const ownerKey = 'qq:private:123456789';
  const stMap = new Map();
  const ownerSt = {
    agentToken: 'agtok_owner_demo_36',
    unread: [],
    recentMessages: [
      { seq: 1, sender: '主人', userId: '123456789', text: '我先去忙一下', plain: '我先去忙一下', isSelf: false, time: Date.now() - 3600_000 },
    ],
    lastIncomingAt: Date.now() - 3600_000,
    lastAiReplyAt: Date.now() - 3500_000,
    wakeConfig: { batchWindowMs: 2800, directBatchWindowMs: 500 },
    ownerProactive: normalizeOwnerProactiveState({
      pendingAlarmId: 'alm_1',
      eventAlarms: [{ id: 'alm_1', kind: 'event', tier: 'mid', title: '下午三点开组会', status: 'active', nagCount: 1 }],
    }),
  };
  stMap.set(ownerKey, ownerSt);

  let cliBound = false;
  const cfg = {
    ownerQQ: '123456789',
    socialV2: {
      enabled: true,
      fastPath: { enabled: true, fastReplyTag: true, promptDiet: true },
      tools: { sendMessage: true, markRead: true },
      context: { privateReadGroupMemory: false },
      memoryV2: { enabled: false },
      ownerProactive: DEFAULT_OWNER_PROACTIVE_SCHEDULE,
    },
  };

  const scheduler = createWakePromptAndScheduler({
    TURN_BUSY_LEASE_MS: 60_000,
    MAX_SEEN_MESSAGE_IDS: 500,
    cfg,
    socialV2: { paused: false, busy: new Set(), states: stMap, conversations: stMap },
    sqliteMemory: null,
    runtimeDb: null,
    sharedMemory: { buildPromptInjection: () => '' },
    refImageStore: {
      getStudioConfig: () => ({ provider: 'agy-native' }),
      matchByText: () => [],
    },
    companionState: { buildPromptLine: () => '' },
    agyDailySchedule: {
      buildPromptInjection: () => '',
      getActiveStudioLinkText: () => '',
    },
    groupStyleManager: { buildPromptInjection: () => '' },
    ncmTogether: null,
    semanticAux: null,
    extensionManager: null,
    ownerProactiveScheduler: { getOwnerProactiveSchedule: () => DEFAULT_OWNER_PROACTIVE_SCHEDULE },
    seenMessageIds: new Set(),
    selfRefShownSessions: new Set(),
    activeTurnReadOnlyLeases: new Map(),
    hostLookupUsedKeys: new Set(),
    pendingFactCheckByKey: new Map(),
    pendingNcmEventByKey: new Map(),
    pendingWakeKeys: new Set(),
    wakeConfigUpdatedKeys: new Set(),
    markReadCalledKeys: new Set(),
    wakeConfigMissCount: new Map(),
    messageMediaStore: new Map(),
    promptQueues: new Map(),
    v2TurnStartAt: new Map(),
    collectors: new Map(),
    turnLeaseNoted: new Set(),
    getState: () => ({ sessions: { [ownerKey]: 'sid-owner-1' } }),
    getCurrentMode: () => 'reserved2',
    getSelfUserId: () => '888888',
    getStickerEntries: () => [],
    canonicalV2Key: (k) => k,
    allowed: () => true,
    isOwnerQqSessionKey: (k) => k === ownerKey,
    getSocialV2State: (k) => stMap.get(k),
    saveSocialV2State: () => {},
    rememberSeenForwardIds: () => [],
    onOwnerPrivateIncomingV2: () => {},
    appendSocialV2PokeImpl: () => {},
    isGroupMutedNow: () => false,
    hasAtAllWithoutExplicitSelf: () => false,
    resolveSessionWakeOverrideV2: () => null,
    getSelfNickCandidates: () => ['哈基米'],
    isDirectedAtAi: () => true,
    confirmedSlangListV2: () => [],
    isCliProcessIdentityBound: () => cliBound,
    resolveSessionRole: () => '猫娘哈基米',
    roleForWake: (_k, opts) => ({ full: Boolean(opts?.forceFull), text: '你是猫娘哈基米' }),
    selfIdentityTextV2: () => '【你的身份】猫娘哈基米\n\n',
    extractContextQueryV2: () => '',
    formatMemoryV2: () => '',
    resolveSessionPromptHintsV2: () => ({}),
    formatParticipationV2: () => '',
    getVisibleStickerEntries: () => [],
    v2ToolEnabled: () => true,
    replyTimingV2: () => ({ remainingQuietMs: 0, text: '' }),
    formatInitialPromptV2: () => '',
    buildTimeSenseLine: () => '',
    ensureOwnerProactiveState: (s) => s.ownerProactive,
    wakeReasonSeq: () => 0,
    findV2MessageBySeq: () => null,
    rollbackFactCheckAutoCooldown: () => {},
    clearPendingFactCheckCooldown: () => {},
    isSessionAllowedInCurrentMode: () => true,
    armPendingWakeLease: () => {},
    disarmPendingWakeLease: () => {},
    clearAllPendingWakeLeases: () => {},
    deliverPrompt: () => {},
    ensureWakeableV2: async () => true,
    scheduleOwnerProactiveV2: () => {},
    clearOwnerAlarmTimers: () => {},
    log: () => {},
  });

  // 模拟空闲超时自动换新后（rotationInfo.rotated = true）依次触发三种主人定时唤醒
  for (const reason of ['proactiveCheck', 'ownerEventAlarm', 'ownerMorningAlarm']) {
    const promptFresh = scheduler.buildWakePromptV2(ownerKey, reason, {
      rotationInfo: { rotated: true, rotationCount: 2, reason: 'idle_timeout' },
    });
    assert.ok(promptFresh.includes(`【目标会话】${ownerKey}`), `${reason} 换新首轮必须注入【目标会话】${ownerKey}`);
    assert.ok(promptFresh.includes(`目标会话 key：${ownerKey}`), `${reason} 指令块必须显式包含目标会话 key`);
    assert.ok(promptFresh.includes(`key="${ownerKey}"`), `${reason} 工具调用参数示例必须包含 key="${ownerKey}"`);

    // 开启 promptDiet 的同会话续聊轮同样不能丢失 key
    const promptDietTurn = scheduler.buildWakePromptV2(ownerKey, reason, {
      usePromptDiet: true,
    });
    assert.ok(promptDietTurn.includes(`【目标会话】${ownerKey}`), `${reason} 在 promptDiet 续聊轮同样必须保留【目标会话】${ownerKey}`);
  }

  // CLI 环境变量身份绑定模式下同样必须携带 key
  cliBound = true;
  const cliProactivePrompt = scheduler.buildWakePromptV2(ownerKey, 'proactiveCheck', {
    rotationInfo: { rotated: true, rotationCount: 3 },
  });
  assert.ok(cliProactivePrompt.includes(`【目标会话】${ownerKey}`));
  assert.equal(typeof buildOwnerProactivePrompt, 'function');
  assert.equal(typeof buildOwnerAlarmPrompt, 'function');
  assert.equal(typeof buildOwnerProactiveToolGuide, 'function');
  assert.equal(typeof resolveOwnerProactiveSlot, 'function');
  assert.equal(typeof normalizeOwnerEventAlarm, 'function');
});

test('Issue #37 & PR #38: liquid-glass.js 限制 1.0x DPR 与 42ms(24FPS)、窗口失焦/12s 闲置/自定义背景/content-visibility/减动画时冻结 WebGL 循环且失焦划过鼠标不误唤醒', () => {
  const lgCode = fs.readFileSync(path.join(REPO_ROOT, 'public/views/liquid-glass.js'), 'utf8');
  const baseCss = fs.readFileSync(path.join(REPO_ROOT, 'public/styles/base.css'), 'utf8');
  const compCss = fs.readFileSync(path.join(REPO_ROOT, 'public/styles/components.css'), 'utf8');
  const lgCss = fs.readFileSync(path.join(REPO_ROOT, 'public/styles/liquid-glass.css'), 'utf8');

  assert.match(lgCss, /#lgWebglCanvas\s*\{[^}]*content-visibility:\s*auto;[^}]*contain-intrinsic-size:\s*100vw\s+100vh;/);
  assert.match(lgCss, /html\.lg-webgl-on\s+\.bg-decor\s*\{\s*display:\s*none;/);
  assert.match(compCss, /html\.cat-window-idle\s+\.bg-decor::before[\s\S]*?animation-play-state:\s*paused/);
  assert.match(baseCss, /html\.cat-window-idle\s+\.update-pill-btn\.has-update\s*\{\s*animation-play-state:\s*paused/);

  let nowMs = 1000;
  let rafSeq = 0;
  const rafCallbacks = new Map();
  let timerSeq = 0;
  const timers = new Map();
  const winListeners = new Map();
  const docListeners = new Map();
  const canvasListeners = new Map();
  const observers = [];
  let drawArraysCalls = 0;
  let focused = true;
  let mqlReduced = false;
  let mqlChangeCb = null;

  const classSet = new Set();
  const docEl = {
    dataset: { theme: 'dark' },
    style: { setProperty() {}, removeProperty() {} },
    classList: {
      add(c) { classSet.add(c); },
      remove(c) { classSet.delete(c); },
      toggle(c, force) {
        const on = force === undefined ? !classSet.has(c) : Boolean(force);
        if (on) classSet.add(c); else classSet.delete(c);
        return on;
      },
      contains(c) { return classSet.has(c); },
    },
  };

  const mockGl = {
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    COMPILE_STATUS: 3,
    LINK_STATUS: 4,
    ARRAY_BUFFER: 5,
    STATIC_DRAW: 6,
    TEXTURE_2D: 7,
    RGBA: 8,
    UNSIGNED_BYTE: 9,
    TEXTURE_MIN_FILTER: 10,
    TEXTURE_MAG_FILTER: 11,
    LINEAR: 12,
    TEXTURE_WRAP_S: 13,
    TEXTURE_WRAP_T: 14,
    CLAMP_TO_EDGE: 15,
    FRAMEBUFFER: 16,
    COLOR_ATTACHMENT0: 17,
    FLOAT: 18,
    BLEND: 19,
    TRIANGLES: 20,
    SRC_ALPHA: 21,
    ONE_MINUS_SRC_ALPHA: 22,
    TEXTURE0: 23,
    createShader: () => ({}),
    shaderSource() {},
    compileShader() {},
    getShaderParameter: () => true,
    deleteShader() {},
    createProgram: () => ({}),
    attachShader() {},
    bindAttribLocation() {},
    linkProgram() {},
    getProgramParameter: () => true,
    createBuffer: () => ({}),
    bindBuffer() {},
    bufferData() {},
    createTexture: () => ({}),
    bindTexture() {},
    texImage2D() {},
    texParameteri() {},
    createFramebuffer: () => ({}),
    bindFramebuffer() {},
    framebufferTexture2D() {},
    getUniformLocation: () => ({}),
    enableVertexAttribArray() {},
    vertexAttribPointer() {},
    disable() {},
    enable() {},
    blendFunc() {},
    useProgram() {},
    uniform1f() {},
    uniform2f() {},
    uniform1i() {},
    activeTexture() {},
    viewport() {},
    drawArrays() { drawArraysCalls += 1; },
  };

  const webglCanvas = {
    width: 0,
    height: 0,
    getContext: (kind) => (kind === 'webgl' || kind === 'experimental-webgl' ? mockGl : null),
    addEventListener(type, fn) {
      if (!canvasListeners.has(type)) canvasListeners.set(type, []);
      canvasListeners.get(type).push(fn);
    },
  };

  const fake2dCanvas = () => ({
    width: 0,
    height: 0,
    getContext: () => ({
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData() {},
    }),
    toDataURL: () => 'data:image/png;base64,AA==',
  });

  function FakeMutationObserver(cb) {
    this.cb = cb;
    this.observe = (target, opts) => {
      observers.push({ cb, target, opts });
    };
  }
  function notifyAttrMutation() {
    for (const obs of observers) {
      if (obs.target === docEl && obs.opts && obs.opts.attributes) {
        obs.cb([]);
      }
    }
  }
  function stepRaf(deltaMs) {
    nowMs += deltaMs;
    const entries = [...rafCallbacks.entries()];
    rafCallbacks.clear();
    for (const [, fn] of entries) fn(nowMs);
  }
  function fireWin(type, extra = {}) {
    for (const fn of (winListeners.get(type) || [])) fn({ type, ...extra });
  }
  function fireTimersAtOrBefore(advanceMs) {
    nowMs += advanceMs;
    for (const [id, t] of [...timers.entries()]) {
      if (t.due <= nowMs) {
        timers.delete(id);
        t.fn();
      }
    }
  }

  function FakeElement() {}
  function FakeSelect() {}

  const sandbox = {
    window: null,
    document: {
      hidden: false,
      documentElement: docEl,
      hasFocus: () => focused,
      getElementById: (id) => (id === 'lgWebglCanvas' ? webglCanvas : null),
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => (tag === 'canvas' ? fake2dCanvas() : { style: {}, classList: { add() {}, remove() {} }, appendChild() {} }),
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
      },
    },
    Element: FakeElement,
    HTMLSelectElement: FakeSelect,
    MutationObserver: FakeMutationObserver,
    CSS: { supports: () => false },
    localStorage: { getItem: () => null, setItem() {} },
    performance: { now: () => nowMs },
    requestAnimationFrame(fn) {
      const id = ++rafSeq;
      rafCallbacks.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) {
      rafCallbacks.delete(id);
    },
    setTimeout(fn, ms) {
      const id = ++timerSeq;
      timers.set(id, { due: nowMs + (Number(ms) || 0), fn });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };
  sandbox.window = {
    ...sandbox,
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 2.0,
    getComputedStyle: () => ({ position: 'static' }),
    matchMedia: () => ({
      get matches() { return mqlReduced; },
      addEventListener(_t, cb) { mqlChangeCb = cb; },
    }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener() {},
  };

  vm.runInNewContext(lgCode, sandbox, { filename: 'liquid-glass.js' });

  // 1) DPR 上限严格限制为 1.0（devicePixelRatio=2.0 时画布仍为 1440x900），且 42ms 限帧生效
  assert.equal(webglCanvas.width, 1440);
  assert.equal(webglCanvas.height, 900);
  assert.equal(rafCallbacks.size, 1);

  const drawsBefore = drawArraysCalls;
  stepRaf(50); // 首帧必画 (2 次 drawArrays)
  assert.ok(drawArraysCalls > drawsBefore);
  const drawsAfterFirst = drawArraysCalls;
  stepRaf(16); // 距上一帧仅 16ms < 42ms -> 跳过重绘
  assert.equal(drawArraysCalls, drawsAfterFirst, '42ms 限帧窗口内不得重绘 WebGL');
  stepRaf(30); // 累计 46ms >= 42ms -> 正常绘制下一帧
  assert.ok(drawArraysCalls > drawsAfterFirst);

  // 2) 窗口失焦 (blur) -> 立即取消 rAF 且标记 cat-window-idle；失焦窗口上划过鼠标/滚轮绝不误唤醒
  focused = false;
  fireWin('blur');
  assert.equal(rafCallbacks.size, 0, '窗口失焦必须立即取消 WebGL rAF');
  assert.equal(classSet.has('cat-window-idle'), true);

  fireWin('pointermove', { clientX: 200, clientY: 200 });
  fireWin('wheel');
  assert.equal(rafCallbacks.size, 0, '失焦窗口上划过 pointermove 或 wheel 不得误唤醒 WebGL');

  // 3) 窗口重新聚焦 -> 恢复渲染；连续 12 秒无操作自动进入空闲冻结，按键交互立即唤醒
  focused = true;
  fireWin('focus');
  assert.equal(rafCallbacks.size, 1);
  assert.equal(classSet.has('cat-window-idle'), false);

  fireTimersAtOrBefore(12_100);
  assert.equal(rafCallbacks.size, 0, '闲置满 12 秒必须自动冻结 WebGL rAF');
  assert.equal(classSet.has('cat-window-idle'), true);

  fireWin('keydown');
  assert.equal(rafCallbacks.size, 1, '聚焦状态下用户按键应恢复 WebGL 动画');
  assert.equal(classSet.has('cat-window-idle'), false);

  // 4) 开启自定义背景 (data-has-custom-bg="1") 与 content-visibility 跳过渲染均立即停帧
  docEl.dataset.hasCustomBg = '1';
  notifyAttrMutation();
  assert.equal(rafCallbacks.size, 0, '启用自定义背景时必须暂停 WebGL 渲染');

  delete docEl.dataset.hasCustomBg;
  notifyAttrMutation();
  assert.equal(rafCallbacks.size, 1);

  for (const fn of (canvasListeners.get('contentvisibilityautostatechange') || [])) fn({ skipped: true });
  assert.equal(rafCallbacks.size, 0, 'content-visibility 跳过渲染时必须暂停 WebGL');
  for (const fn of (canvasListeners.get('contentvisibilityautostatechange') || [])) fn({ skipped: false });
  assert.equal(rafCallbacks.size, 1);

  // 5) prefers-reduced-motion: reduce -> 取消循环 rAF 仅保留单帧静态画面
  mqlReduced = true;
  mqlChangeCb?.({ matches: true });
  assert.equal(rafCallbacks.size, 0, 'prefers-reduced-motion: reduce 必须停止持续 rAF 循环');
});

test('PR #34: 自定义背景改用 <img id="customBgImg"> 直出绕过 Chromium 2MB CSS 变量上限，兼容扩展名识别、存储兜底与 MCP 单文件打包', () => {
  const html = fs.readFileSync(path.join(REPO_ROOT, 'public/console.html'), 'utf8');
  const baseCss = fs.readFileSync(path.join(REPO_ROOT, 'public/styles/base.css'), 'utf8');
  const biliJs = fs.readFileSync(path.join(REPO_ROOT, 'public/views/bilibili.js'), 'utf8');

  assert.match(html, /<div id="customBgLayer"[^>]*><img id="customBgImg" class="custom-bg-img"/);
  assert.match(html, /root\.dataset\.customBgFit\s*=\s*bp\.fit/);
  assert.match(baseCss, /html\[data-has-custom-bg="1"\]\s+body\s*\{\s*background:\s*transparent\s*!important;/);
  assert.match(baseCss, /\.custom-bg-img\s*\{[\s\S]*?object-fit:\s*var\(--custom-bg-fit,\s*cover\);/);
  assert.equal(
    biliJs.includes("setProperty('--custom-bg-image'"),
    false,
    'bilibili.js 严禁再将图片 Base64 写入 --custom-bg-image CSS 变量（防止触发 2MB 上限空白）',
  );
  assert.match(biliJs, /function ensureBgLayerImg\(\)/);
  assert.match(biliJs, /function inferImageMimeFromFile\(file\)/);
  assert.match(biliJs, /SAFE_LOCALSTORAGE_BG_MAX_CHARS\s*=\s*2400000/);
  assert.match(biliJs, /tx\.onabort\s*=/);
  assert.match(biliJs, /URL\.createObjectURL/);

  // 验证 MCP App 单文件 HTML 打包仍然完整包含 #customBgImg 且无损坏
  const bundledMcpHtml = buildMcpConsoleHtml();
  assert.ok(bundledMcpHtml.includes('id="customBgImg"'), 'MCP 单文件 HTML 必须保留 #customBgImg');
  assert.ok(bundledMcpHtml.includes('function ensureBgLayerImg()'));
});

test('主动私聊管理员降频与防刚聊完即触发：三档默认拉长、存量旧出厂配置自动平滑升级、用户自定义保留、聊天后自动顺延计时器', () => {
  // 1. 新默认间隔显著降频且深夜时段为 low
  assert.equal(DEFAULT_OWNER_PROACTIVE_SCHEDULE.cooldownMs, 45 * 60 * 1000);
  assert.equal(DEFAULT_OWNER_PROACTIVE_SCHEDULE.tiers.high.minMs, 75 * 60 * 1000);
  assert.equal(DEFAULT_OWNER_PROACTIVE_SCHEDULE.tiers.high.maxMs, 120 * 60 * 1000);
  assert.equal(DEFAULT_OWNER_PROACTIVE_SCHEDULE.tiers.mid.minMs, 120 * 60 * 1000);
  assert.equal(DEFAULT_OWNER_PROACTIVE_SCHEDULE.tiers.mid.maxMs, 180 * 60 * 1000);
  assert.equal(DEFAULT_OWNER_PROACTIVE_SCHEDULE.tiers.low.minMs, 180 * 60 * 1000);
  assert.equal(DEFAULT_OWNER_PROACTIVE_SCHEDULE.tiers.low.maxMs, 300 * 60 * 1000);
  assert.equal(DEFAULT_OWNER_PROACTIVE_SCHEDULE.slots[0].tier, 'low');

  // 2. 存量 config.json 中未改动过的旧版出厂配置（5m 冷却 + 20~35m 高档）自动平滑升级为新温和默认值
  const legacySaved = normalizeOwnerProactiveSchedule({
    cooldownMs: 5 * 60 * 1000,
    daytimeUnlockHours: 3,
    daytimeUnlockTier: 'mid',
    tiers: {
      high: { label: '高档', minMs: 20 * 60 * 1000, maxMs: 35 * 60 * 1000 },
      mid: { label: '中档', minMs: 35 * 60 * 1000, maxMs: 60 * 60 * 1000 },
      low: { label: '低档', minMs: 60 * 60 * 1000, maxMs: 90 * 60 * 1000 },
      sleep: { label: '休眠', minMs: 0, maxMs: 0 },
    },
    slots: [
      { startHour: 0, endHour: 4, tier: 'mid', name: '深夜时段' },
      { startHour: 4, endHour: 8, tier: 'sleep', name: '清晨时段' },
      { startHour: 8, endHour: 12, tier: 'low', name: '上午时段' },
      { startHour: 12, endHour: 16, tier: 'mid', name: '午后时段' },
      { startHour: 16, endHour: 20, tier: 'mid', name: '傍晚时段' },
      { startHour: 20, endHour: 24, tier: 'high', name: '晚间时段' },
    ],
  });
  assert.equal(legacySaved.cooldownMs, 45 * 60 * 1000);
  assert.equal(legacySaved.tiers.high.minMs, 75 * 60 * 1000);
  assert.equal(legacySaved.slots[0].tier, 'low');

  // 用户手动改过的配置（如高档改成了 40~60m）绝不强行覆盖
  const userCustomized = normalizeOwnerProactiveSchedule({
    cooldownMs: 15 * 60 * 1000,
    tiers: {
      high: { label: '高档', minMs: 40 * 60 * 1000, maxMs: 60 * 60 * 1000 },
      mid: { label: '中档', minMs: 35 * 60 * 1000, maxMs: 60 * 60 * 1000 },
      low: { label: '低档', minMs: 60 * 60 * 1000, maxMs: 90 * 60 * 1000 },
    },
  });
  assert.equal(userCustomized.cooldownMs, 15 * 60 * 1000);
  assert.equal(userCustomized.tiers.high.minMs, 40 * 60 * 1000);

  // 3. 每次正常聊天互动后，若已有运行中的主动定时器，必须顺延重置到完整档位间隔之后（杜绝旧定时器在刚聊完几分钟后立即到点）
  const ownerKey = 'qq:private:99887766';
  const st = { unread: [], recentMessages: [], ownerProactive: normalizeOwnerProactiveState() };
  const convs = new Map([[ownerKey, st]]);
  const allNonSleepSched = normalizeOwnerProactiveSchedule({
    slots: DEFAULT_OWNER_PROACTIVE_SCHEDULE.slots.map((s) => ({ ...s, tier: 'high' })),
  });
  const schedEngine = createOwnerProactiveScheduler({
    rootDir: REPO_ROOT,
    cfg: {
      ownerQQ: '99887766',
      socialV2: { enabled: true, proactive: { ownerPrivateEnabled: true, ownerSchedule: allNonSleepSched } },
    },
    socialV2: { paused: false, conversations: convs },
    convKey: (_c, k, id) => `qq:${k}:${id}`,
    boundedTimerDelay: (v) => v,
    readConfigObject: () => ({}),
    atomicWriteJson: () => {},
    getCurrentMode: () => 'reserved2',
    getDshReady: () => true,
    isOnebotOnline: () => true,
    isOwnerQqSessionKey: (k) => k === ownerKey,
    proactiveTargetEnabled: () => true,
    getSocialV2State: () => st,
    saveSocialV2State: () => {},
    ensureWakeableV2: () => {},
    isConversationBusyV2: () => false,
    sendWakePromptV2: async () => {},
  });
  try {
    schedEngine.scheduleOwnerProactiveV2(ownerKey, { reschedule: true });
    // 模拟旧定时器只剩 2 分钟就要到点，此时主人发来新消息聊天
    st.ownerProactive.proactiveNextAt = Date.now() + 2 * 60 * 1000;
    schedEngine.onOwnerPrivateIncomingV2(ownerKey, st, '刚忙完回来聊两句');
    const pushedAheadMs = st.ownerProactive.proactiveNextAt - Date.now();
    assert.ok(pushedAheadMs >= 74 * 60 * 1000, `聊天后下次主动唤醒必须顺延至完整高档间隔(>=75m)，实际=${Math.round(pushedAheadMs / 60000)}m`);
  } finally {
    if (st.proactiveTimer) clearTimeout(st.proactiveTimer);
  }
});
