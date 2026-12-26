export function renderLauncherPanelHtml() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>全家桶伴随自启面板</title>
<style>
  :root {
    --bg: #0f141d;
    --card: #161d2b;
    --card-2: #1c2536;
    --border: rgba(148, 163, 184, 0.16);
    --text: #e6edf7;
    --muted: #8b9bb4;
    --accent: #38bdf8;
    --accent-2: #10b981;
    --warn: #f59e0b;
    --err: #ef4444;
    --radius: 12px;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
    background: var(--bg);
    color: var(--text);
    padding: 14px;
    font-size: 13px;
    line-height: 1.5;
  }
  .topbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    background: linear-gradient(135deg, rgba(56, 189, 248, 0.12), rgba(16, 185, 129, 0.08));
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 12px 14px;
    margin-bottom: 12px;
  }
  .brand h2 { font-size: 15px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
  .brand p { font-size: 12px; color: var(--muted); margin-top: 2px; }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .btn {
    border: 1px solid var(--border);
    background: var(--card-2);
    color: var(--text);
    padding: 6px 12px;
    border-radius: 8px;
    cursor: pointer;
    font-size: 12px;
    font-weight: 600;
    transition: all 0.15s ease;
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .btn:hover:not(:disabled) { border-color: var(--accent); background: #233047; }
  .btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn-primary {
    background: linear-gradient(135deg, #0ea5e9, #10b981);
    border-color: transparent;
    color: #06131c;
  }
  .btn-primary:hover:not(:disabled) { filter: brightness(1.08); background: linear-gradient(135deg, #0ea5e9, #10b981); }
  .btn-danger:hover:not(:disabled) { border-color: var(--err); color: #fca5a5; }
  .btn-sm { padding: 4px 8px; font-size: 11px; border-radius: 6px; }
  .kpi-row {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
    margin-bottom: 12px;
  }
  .kpi {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 10px 12px;
  }
  .kpi-label { font-size: 11px; color: var(--muted); }
  .kpi-val { font-size: 16px; font-weight: 700; margin-top: 2px; display: flex; align-items: center; justify-content: space-between; }
  .kpi-sub { font-size: 11px; color: var(--muted); margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .section {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 12px;
    margin-bottom: 12px;
  }
  .section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 10px;
  }
  .section-title { font-size: 13px; font-weight: 700; display: flex; align-items: center; gap: 6px; }
  .item-list { display: flex; flex-direction: column; gap: 8px; }
  .item-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    background: var(--card-2);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 10px 12px;
  }
  .item-card.is-disabled { opacity: 0.58; }
  .item-left { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1; }
  .item-icon {
    width: 34px;
    height: 34px;
    border-radius: 9px;
    background: rgba(56, 189, 248, 0.12);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 17px;
    flex-shrink: 0;
  }
  .item-info { min-width: 0; flex: 1; }
  .item-title {
    font-weight: 600;
    font-size: 13px;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
  }
  .item-path {
    font-size: 11px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    margin-top: 2px;
    font-family: Consolas, monospace;
  }
  .item-ops { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
  .pill {
    display: inline-flex;
    align-items: center;
    padding: 1px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    background: rgba(148, 163, 184, 0.15);
    color: var(--muted);
  }
  .pill.ok { background: rgba(16, 185, 129, 0.18); color: #34d399; }
  .pill.warn { background: rgba(245, 158, 11, 0.18); color: #fbbf24; }
  .pill.err { background: rgba(239, 68, 68, 0.18); color: #f87171; }
  .pill.info { background: rgba(56, 189, 248, 0.16); color: #7dd3fc; }
  .switch {
    position: relative;
    display: inline-block;
    width: 34px;
    height: 19px;
    flex-shrink: 0;
  }
  .switch input { opacity: 0; width: 0; height: 0; }
  .slider {
    position: absolute;
    cursor: pointer;
    inset: 0;
    background: #334155;
    border-radius: 20px;
    transition: 0.2s;
  }
  .slider:before {
    position: absolute;
    content: "";
    height: 13px;
    width: 13px;
    left: 3px;
    bottom: 3px;
    background: #fff;
    border-radius: 50%;
    transition: 0.2s;
  }
  input:checked + .slider { background: #10b981; }
  input:checked + .slider:before { transform: translateX(15px); }
  .boot-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
    font-size: 12px;
    color: var(--muted);
  }
  .boot-bar label { display: inline-flex; align-items: center; gap: 6px; color: var(--text); cursor: pointer; }
  .mini-input {
    width: 72px;
    background: var(--bg);
    border: 1px solid var(--border);
    color: var(--text);
    border-radius: 6px;
    padding: 3px 6px;
    font-size: 12px;
  }
  .empty-box {
    text-align: center;
    padding: 18px 12px;
    color: var(--muted);
    border: 1px dashed var(--border);
    border-radius: 10px;
  }
  .quick-tpls { display: flex; justify-content: center; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
  .log-box {
    background: #090d14;
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 8px 10px;
    max-height: 165px;
    overflow-y: auto;
    font-family: Consolas, monospace;
    font-size: 11px;
  }
  .log-line { margin-bottom: 3px; word-break: break-all; }
  .log-ok { color: #34d399; }
  .log-warn { color: #fbbf24; }
  .log-error { color: #f87171; }
  .log-info { color: #94a3b8; }
  .modal-bg {
    position: fixed;
    inset: 0;
    background: rgba(5, 8, 14, 0.75);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 14px;
    z-index: 99;
  }
  .modal-bg.hidden { display: none; }
  .modal {
    width: 100%;
    max-width: 500px;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 14px;
    max-height: 90vh;
    overflow-y: auto;
  }
  .modal h3 { font-size: 14px; margin-bottom: 10px; }
  .form-grid { display: flex; flex-direction: column; gap: 8px; }
  .form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .field label { display: block; font-size: 11px; color: var(--muted); margin-bottom: 3px; }
  .field input, .field select {
    width: 100%;
    background: var(--bg);
    border: 1px solid var(--border);
    color: var(--text);
    border-radius: 7px;
    padding: 6px 8px;
    font-size: 12px;
  }
  .check-line { display: flex; align-items: center; gap: 6px; font-size: 12px; margin-top: 2px; cursor: pointer; }
  .modal-foot { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
  .toast {
    position: fixed;
    right: 14px;
    bottom: 14px;
    background: #1e293b;
    border: 1px solid var(--accent);
    color: var(--text);
    padding: 8px 12px;
    border-radius: 8px;
    font-size: 12px;
    z-index: 120;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
  }
  .toast.err { border-color: var(--err); color: #fecaca; }
  @media (max-width: 680px) {
    .kpi-row { grid-template-columns: 1fr; }
    .item-card { flex-direction: column; align-items: stretch; }
    .item-ops { justify-content: flex-end; }
  }
</style>
</head>
<body>
  <div class="topbar">
    <div class="brand">
      <h2>🚀 伴随自启 · 全家桶极速启动器</h2>
      <p>控制台启动时自动并行拉起 SnowLuma、QQ、新版微信及自定义项</p>
    </div>
    <div class="actions">
      <button id="btnProbe" class="btn" type="button">↻ 实时巡检</button>
      <button id="btnAddCustom" class="btn" type="button">＋ 新增自定义项</button>
      <button id="btnRunAll" class="btn btn-primary" type="button">⚡ 一键并行启动</button>
    </div>
  </div>

  <div class="kpi-row">
    <div class="kpi">
      <div class="kpi-label">当前在线状态</div>
      <div class="kpi-val"><span id="kpiOnline">- / -</span><span id="kpiOnlineTag" class="pill">检测中</span></div>
      <div id="kpiOnlineSub" class="kpi-sub">等待实时探针返回...</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">伴随控制台自动启动</div>
      <div class="kpi-val">
        <span id="kpiBootText">已开启</span>
        <label class="switch" title="开启后一运行 AGY 哈基米控制台就自动并行启动已启用项">
          <input id="chkAutoStart" type="checkbox" checked />
          <span class="slider"></span>
        </label>
      </div>
      <div class="boot-bar" style="margin-top:4px">
        <span>延迟</span>
        <input id="inpBootDelay" class="mini-input" type="number" min="0" max="15000" step="100" value="1200" />
        <span>ms</span>
        <button id="btnSaveBoot" class="btn btn-sm" type="button">保存</button>
      </div>
    </div>
    <div class="kpi">
      <div class="kpi-label">最近一次编排</div>
      <div class="kpi-val"><span id="kpiLastStatus">尚未执行</span><span id="kpiLastDur" class="pill">--</span></div>
      <div id="kpiLastMsg" class="kpi-sub">点击「一键并行启动」或随控制台自动触发</div>
    </div>
  </div>

  <div class="section">
    <div class="section-head">
      <div class="section-title">
        <span>🛡️ 掉线自愈看门狗</span>
        <span id="wdStatusPill" class="pill info">初始化</span>
      </div>
      <div class="actions">
        <button id="btnWdCheck" class="btn btn-sm" type="button">立即检查/自愈</button>
        <button id="btnWdReset" class="btn btn-sm" type="button">重置熔断</button>
        <label class="switch" title="开启后定期轻探 SnowLuma 与 QQ，掉线自动重启（带冷却与熔断保护）">
          <input id="chkWdEnabled" type="checkbox" checked />
          <span class="slider"></span>
        </label>
      </div>
    </div>
    <div class="boot-bar" style="margin-bottom:6px">
      <label><input id="chkWdSnowluma" type="checkbox" checked /> 守护 SnowLuma</label>
      <label><input id="chkWdQQ" type="checkbox" checked /> 守护 QQ</label>
      <label><input id="chkWdWechat" type="checkbox" checked /> 守护微信/Whale</label>
      <label><input id="chkWdCrossNotify" type="checkbox" checked /> QQ↔微信互通知</label>
      <label><input id="chkWdNotify" type="checkbox" checked /> 桌面通知</label>
    </div>
    <div class="boot-bar" style="margin-bottom:6px">
      <span>间隔</span>
      <input id="inpWdInterval" class="mini-input" type="number" min="15" max="600" value="45" />
      <span>s</span>
      <span>失败阈值</span>
      <input id="inpWdThreshold" class="mini-input" type="number" min="1" max="10" value="2" style="width:52px" />
      <span>次</span>
      <span>冷却</span>
      <input id="inpWdCooldown" class="mini-input" type="number" min="30" max="1800" value="90" style="width:62px" />
      <span>s</span>
      <span>QQ通知</span>
      <input id="inpWdNotifyQQ" class="mini-input" type="text" style="width:155px" placeholder="qq:private:你的QQ号" />
      <span>微信通知</span>
      <input id="inpWdNotifyWechat" class="mini-input" type="text" style="width:165px" placeholder="wechat:private:微信映射ID" />
      <button id="btnSaveWd" class="btn btn-sm" type="button">保存</button>
    </div>
    <div id="wdSummary" class="kpi-sub">等待看门狗状态...</div>
  </div>

  <div class="section">
    <div class="section-head">
      <div class="section-title">
        <span>🌐 梯子（代理）断连监控</span>
        <span id="pmStatusPill" class="pill info">初始化</span>
      </div>
      <div class="actions">
        <button id="btnPmCheck" class="btn btn-sm" type="button">立即检测</button>
        <button id="btnPmTest" class="btn btn-sm" type="button">测试报警</button>
        <button id="btnPmReset" class="btn btn-sm" type="button">重置状态</button>
        <label class="switch" title="开启后定期检测 Google，断网时绕过系统代理直连本地 OneBot 用小号通知大号（断开 Google 仍可独立运行）">
          <input id="chkPmEnabled" type="checkbox" />
          <span class="slider"></span>
        </label>
      </div>
    </div>
    <div class="boot-bar" style="margin-bottom:6px">
      <span>间隔</span>
      <input id="inpPmInterval" class="mini-input" type="number" min="15" max="600" value="60" style="width:58px" />
      <span>s</span>
      <span>失败阈值</span>
      <input id="inpPmThreshold" class="mini-input" type="number" min="1" max="10" value="3" style="width:52px" />
      <span>次</span>
      <span>超时</span>
      <input id="inpPmTimeout" class="mini-input" type="number" min="2" max="30" value="5" style="width:52px" />
      <span>s</span>
      <span>目标QQ</span>
      <input id="inpPmTargetQQ" class="mini-input" type="text" style="width:130px" placeholder="留空默认 ownerQQ" />
      <label><input id="chkPmDesktop" type="checkbox" checked /> 桌面通知</label>
      <button id="btnSavePm" class="btn btn-sm" type="button">保存</button>
    </div>
    <div id="pmSummary" class="kpi-sub">等待梯子监控状态...</div>
  </div>

  <div class="section">
    <div class="section-head">
      <div class="section-title">📦 内置全家桶（并行加速）</div>
      <span class="pill info">SnowLuma · QQ · 新版微信</span>
    </div>
    <div id="builtinList" class="item-list"></div>
  </div>

  <div class="section">
    <div class="section-head">
      <div class="section-title">🧩 自定义启动项</div>
      <button id="btnAddCustom2" class="btn btn-sm" type="button">＋ 添加项目</button>
    </div>
    <div id="customList" class="item-list"></div>
  </div>

  <div class="section">
    <div class="section-head">
      <div class="section-title">📜 运行日志</div>
      <button id="btnClearLogs" class="btn btn-sm" type="button">清空日志</button>
    </div>
    <div id="logBox" class="log-box"><div class="log-info">正在连接插件后端...</div></div>
  </div>

  <div id="modalBg" class="modal-bg hidden">
    <div class="modal">
      <h3 id="modalTitle">编辑配置</h3>
      <form id="modalForm" class="form-grid"></form>
      <div class="modal-foot">
        <button id="btnModalCancel" class="btn" type="button">取消</button>
        <button id="btnModalSave" class="btn btn-primary" type="button">保存配置</button>
      </div>
    </div>
  </div>

  <div id="toast" class="toast" style="display:none"></div>

<script>
  const pending = new Map();
  let reqSeq = 0;
  let state = { store: null, probe: null, watchdog: null, proxyMonitor: null };
  let modalMode = null;

  function callAction(action, payload) {
    return new Promise((resolve, reject) => {
      const reqId = 'r' + (++reqSeq);
      const timer = setTimeout(() => {
        pending.delete(reqId);
        reject(new Error('请求超时: ' + action));
      }, 65000);
      pending.set(reqId, { resolve, reject, timer });
      window.parent.postMessage({ type: 'hakimi-ext-action', reqId, action, payload }, '*');
    });
  }

  function openLoopbackUrl(url) {
    const reqId = 'u' + (++reqSeq);
    window.parent.postMessage({ type: 'hakimi-ext-open-url', reqId, url }, '*');
  }

  function reportHeight() {
    const h = Math.max(540, Math.min(1180, document.body.scrollHeight + 24));
    window.parent.postMessage({ type: 'hakimi-ext-resize', height: h }, '*');
  }

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || d.type !== 'hakimi-ext-result') return;
    const item = pending.get(d.reqId);
    if (!item) return;
    clearTimeout(item.timer);
    pending.delete(d.reqId);
    if (d.ok) item.resolve(d.result);
    else item.reject(new Error(d.error || '动作执行失败'));
  });

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  let toastTimer = null;
  function toast(msg, isErr) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.className = 'toast' + (isErr ? ' err' : '');
    el.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.style.display = 'none'; }, 3200);
  }

  function hydrateBootForm(st) {
    if (!st) return;
    document.getElementById('chkAutoStart').checked = Boolean(st.autoStartOnBoot);
    document.getElementById('inpBootDelay').value = Number(st.bootDelayMs || 0);
  }

  function hydrateWatchdogForm(st) {
    if (!st) return;
    const wdCfg = st.watchdog || {};
    document.getElementById('chkWdEnabled').checked = wdCfg.enabled !== false;
    document.getElementById('chkWdSnowluma').checked = wdCfg.monitorSnowluma !== false;
    document.getElementById('chkWdQQ').checked = wdCfg.monitorQQ !== false;
    document.getElementById('chkWdWechat').checked = wdCfg.monitorWechat !== false;
    document.getElementById('chkWdCrossNotify').checked = wdCfg.crossNotifyEnabled !== false;
    document.getElementById('chkWdNotify').checked = wdCfg.notifyOnAction !== false;
    document.getElementById('inpWdInterval').value = Number(wdCfg.intervalSec || 45);
    document.getElementById('inpWdThreshold').value = Number(wdCfg.failThreshold || 2);
    document.getElementById('inpWdCooldown').value = Number(wdCfg.cooldownSec || 90);
    document.getElementById('inpWdNotifyQQ').value = wdCfg.notifyQQTarget || '';
    document.getElementById('inpWdNotifyWechat').value = wdCfg.notifyWechatTarget || '';
  }

  function hydrateProxyMonitorForm(st) {
    if (!st) return;
    const pmCfg = st.proxyMonitor || {};
    document.getElementById('chkPmEnabled').checked = Boolean(pmCfg.enabled);
    document.getElementById('inpPmInterval').value = Number(pmCfg.intervalSec || 60);
    document.getElementById('inpPmThreshold').value = Number(pmCfg.failThreshold || 3);
    document.getElementById('inpPmTimeout').value = Number(pmCfg.timeoutSec || 5);
    document.getElementById('inpPmTargetQQ').value = pmCfg.targetQQ || '';
    document.getElementById('chkPmDesktop').checked = pmCfg.notifyDesktop !== false;
  }

  function hydrateAllForms(st) {
    hydrateBootForm(st);
    hydrateWatchdogForm(st);
    hydrateProxyMonitorForm(st);
  }

  function renderAll() {
    const st = state.store;
    const pr = state.probe;
    if (!st) return;

    document.getElementById('kpiBootText').textContent = st.autoStartOnBoot ? '已开启' : '已关闭';

    // KPI counts
    const enabledBuiltins = ['snowluma', 'qq', 'wechat'].filter((k) => st.builtins[k]?.enabled);
    const enabledCustom = (st.customItems || []).filter((it) => it.enabled);
    const totalEnabled = enabledBuiltins.length + enabledCustom.length;
    let onlineCount = 0;
    if (pr) {
      if (st.builtins.snowluma.enabled && pr.builtins?.snowluma?.running) onlineCount++;
      if (st.builtins.qq.enabled && pr.builtins?.qq?.running) onlineCount++;
      if (st.builtins.wechat.enabled && pr.builtins?.wechat?.running) onlineCount++;
      for (const it of enabledCustom) {
        if (pr.custom?.[it.id]?.running) onlineCount++;
      }
    }
    document.getElementById('kpiOnline').textContent = onlineCount + ' / ' + totalEnabled;
    const tag = document.getElementById('kpiOnlineTag');
    tag.textContent = totalEnabled === 0 ? '无启用项' : (onlineCount === totalEnabled ? '全部在线' : '部分在线');
    tag.className = 'pill ' + (onlineCount === totalEnabled && totalEnabled > 0 ? 'ok' : 'warn');
    document.getElementById('kpiOnlineSub').textContent = pr
      ? ('最近巡检 ' + new Date(pr.timestamp).toTimeString().slice(0, 8))
      : '等待巡检';

    const lr = st.lastRun;
    if (lr) {
      const map = { success: '全部就绪', warning: '有提醒', failed: '部分失败' };
      document.getElementById('kpiLastStatus').textContent = map[lr.status] || lr.status;
      const dur = document.getElementById('kpiLastDur');
      dur.textContent = ((lr.durationMs || 0) / 1000).toFixed(1) + 's';
      dur.className = 'pill ' + (lr.status === 'success' ? 'ok' : (lr.status === 'warning' ? 'warn' : 'err'));
      document.getElementById('kpiLastMsg').textContent = (lr.trigger === 'boot' ? '[随控制台自启] ' : (lr.trigger === 'watchdog' ? '[掉线自愈] ' : '[手动] ')) + (lr.message || '');
    }

    // Watchdog section
    const wdCfg = st.watchdog || {};
    const wd = state.watchdog || {};
    const wdPill = document.getElementById('wdStatusPill');
    if (wdCfg.enabled === false) {
      wdPill.textContent = '已关闭';
      wdPill.className = 'pill warn';
    } else if (wd.circuitOpen) {
      wdPill.textContent = '已熔断';
      wdPill.className = 'pill err';
    } else if (wd.targets?.qq?.waitingManual || wd.targets?.wechat?.waitingManual) {
      wdPill.textContent = '待人工登录';
      wdPill.className = 'pill warn';
    } else {
      wdPill.textContent = wd.running ? '守护中' : '就绪';
      wdPill.className = 'pill ok';
    }
    const slR = wd.targets?.snowluma?.restartsInWindow ?? 0;
    const qqR = wd.targets?.qq?.restartsInWindow ?? 0;
    const wcR = wd.targets?.wechat?.restartsInWindow ?? 0;
    const lastCk = wd.lastCheckAt ? new Date(wd.lastCheckAt).toTimeString().slice(0, 8) : '尚未巡检';
    document.getElementById('wdSummary').textContent =
      '最近巡检: ' + lastCk +
      ' ｜ 窗口内重启 SnowLuma:' + slR + ' QQ:' + qqR + ' 微信:' + wcR +
      ' ｜ 上限:' + (wdCfg.maxRestartsPerWindow || 3) + '次/' + (wdCfg.windowMinutes || 10) + '分' +
      ' ｜ ' + (wd.lastSummary || '正常运行中');

    // Proxy monitor section
    const pmCfg = st.proxyMonitor || {};
    const pm = state.proxyMonitor || {};
    const pmPill = document.getElementById('pmStatusPill');
    if (!pmCfg.enabled) {
      pmPill.textContent = '已关闭';
      pmPill.className = 'pill warn';
    } else if (pm.isDown) {
      pmPill.textContent = '已断开';
      pmPill.className = 'pill err';
    } else if ((pm.consecutiveFailures || 0) > 0) {
      pmPill.textContent = '波动 ' + pm.consecutiveFailures + '/' + (pmCfg.failThreshold || 3);
      pmPill.className = 'pill warn';
    } else {
      pmPill.textContent = pm.running ? '监控中' : '就绪';
      pmPill.className = 'pill ok';
    }
    const pmLastCk = pm.lastCheckAt ? new Date(pm.lastCheckAt).toTimeString().slice(0, 8) : '尚未检测';
    const pmTargetShow = pm.targetQQResolved || pmCfg.targetQQ || '未配置';
    document.getElementById('pmSummary').textContent =
      '最近检测: ' + pmLastCk +
      ' ｜ 连续失败:' + (pm.consecutiveFailures || 0) + '/' + (pmCfg.failThreshold || 3) +
      ' ｜ 直连报警: ' + (pm.onebotHttpUrl || 'http://127.0.0.1:3000') + ' → QQ ' + pmTargetShow +
      ' ｜ ' + (pm.lastSummary || '尚未检测');

    // Built-in cards
    const bList = document.getElementById('builtinList');
    const sl = st.builtins.snowluma;
    const qq = st.builtins.qq;
    const wc = st.builtins.wechat;
    const slP = pr?.builtins?.snowluma || {};
    const qqP = pr?.builtins?.qq || {};
    const wcP = pr?.builtins?.wechat || {};

    const qqStateMap = {
      logged_in_or_main: ['已登录主界面', 'ok'],
      login_or_compact: ['登录窗待确认', 'warn'],
      background_or_tray: ['后台托盘', 'info'],
      stopped: ['未启动', 'warn'],
    };
    const wcStateMap = {
      logged_in: ['已登录', 'ok'],
      login_window: ['待扫码登录', 'warn'],
      running: ['运行中', 'ok'],
      stopped: ['未启动', 'warn'],
    };
    const [qqLabel, qqCls] = qqStateMap[qqP.state] || ['未启动', 'warn'];
    const [wcLabel, wcCls] = wcStateMap[wcP.state] || ['未启动', 'warn'];

    bList.innerHTML = [
      {
        id: 'snowluma',
        icon: '🤖',
        name: 'SnowLuma 机器人核心',
        enabled: sl.enabled,
        pathText: sl.dirPath || '未配置目录',
        pills: [
          slP.webuiListening ? ['WebUI:' + (sl.webuiPort || 5099) + ' 在线', 'ok'] : ['WebUI 离线', 'warn'],
          ...(slP.onebotHttpListening ? [['HTTP:' + (sl.onebotHttpPort || 3000), 'ok']] : []),
          ...(slP.onebotWsListening ? [['WS:' + (sl.onebotWsPort || 3001), 'ok']] : []),
          ...(!slP.exists ? [['目录不存在', 'err']] : []),
        ],
        extraBtn: '<button class="btn btn-sm" data-open-url="' + esc(sl.webuiUrl || 'http://127.0.0.1:5099/') + '">打开WebUI</button>',
      },
      {
        id: 'qq',
        icon: '🐧',
        name: 'QQ 客户端 (QQNT)' + (qq.targetNickname ? ' · ' + qq.targetNickname : ''),
        enabled: qq.enabled,
        pathText: (qq.exePath || '未配置') + (qq.targetUin ? '  [目标账号: ' + qq.targetUin + ']' : ''),
        pills: [
          [qqLabel, qqCls],
          [qq.autoClickLogin ? '自动点登录' : '仅启动', 'info'],
          ...(!qqP.exists ? [['路径不存在', 'err']] : []),
        ],
        extraBtn: '',
      },
      {
        id: 'wechat',
        icon: '💬',
        name: '新版微信 (Weixin 4.x)',
        enabled: wc.enabled,
        pathText: wc.exePath || '未配置',
        pills: [
          [wcLabel, wcCls],
          ...(!wcP.exists ? [['路径不存在', 'err']] : []),
        ],
        extraBtn: '',
      },
    ].map((row) => {
      const pillsHtml = row.pills.map(([t, c]) => '<span class="pill ' + c + '">' + esc(t) + '</span>').join('');
      return '<div class="item-card ' + (row.enabled ? '' : 'is-disabled') + '">' +
        '<div class="item-left">' +
          '<div class="item-icon">' + row.icon + '</div>' +
          '<div class="item-info">' +
            '<div class="item-title">' + esc(row.name) + pillsHtml + '</div>' +
            '<div class="item-path" title="' + esc(row.pathText) + '">' + esc(row.pathText) + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="item-ops">' +
          row.extraBtn +
          '<button class="btn btn-sm" data-edit-builtin="' + row.id + '">配置</button>' +
          '<button class="btn btn-sm" data-run-id="' + row.id + '">启动</button>' +
          '<label class="switch"><input type="checkbox" data-toggle-builtin="' + row.id + '" ' + (row.enabled ? 'checked' : '') + ' /><span class="slider"></span></label>' +
        '</div>' +
      '</div>';
    }).join('');

    // Custom items
    const cList = document.getElementById('customList');
    const items = st.customItems || [];
    if (items.length === 0) {
      cList.innerHTML =
        '<div class="empty-box">' +
          '<div>还没有自定义启动项，可自由添加任意程序、脚本或网页随控制台自动拉起</div>' +
          '<div class="quick-tpls">' +
            '<button class="btn btn-sm" data-tpl="exe">＋ 添加本地程序 (.exe)</button>' +
            '<button class="btn btn-sm" data-tpl="script">＋ 添加脚本 (.bat/.ps1/.mjs)</button>' +
            '<button class="btn btn-sm" data-tpl="url">＋ 添加常用网页 (URL)</button>' +
          '</div>' +
        '</div>';
    } else {
      const kindMap = { exe: '程序', script: '脚本', url: '网页' };
      cList.innerHTML = items.map((it, idx) => {
        const cs = pr?.custom?.[it.id] || {};
        const statusPill = it.kind === 'url'
          ? '<span class="pill info">网页直达</span>'
          : (cs.running
            ? '<span class="pill ok">' + (cs.portUp ? '端口在线' : '运行中') + '</span>'
            : (cs.targetExists === false ? '<span class="pill err">路径不存在</span>' : '<span class="pill warn">未启动</span>'));
        const extraMeta = [
          it.healthPort ? '端口:' + it.healthPort : '',
          it.delayMs ? '延迟:' + it.delayMs + 'ms' : '',
          it.hidden ? '静默' : '',
        ].filter(Boolean).map((m) => '<span class="pill">' + esc(m) + '</span>').join('');
        return '<div class="item-card ' + (it.enabled ? '' : 'is-disabled') + '">' +
          '<div class="item-left">' +
            '<div class="item-icon">' + esc(it.icon || '🚀') + '</div>' +
            '<div class="item-info">' +
              '<div class="item-title">' + esc(it.name) +
                '<span class="pill info">' + esc(kindMap[it.kind] || it.kind) + '</span>' +
                statusPill + extraMeta +
              '</div>' +
              '<div class="item-path" title="' + esc(it.target) + '">' + esc(it.target + (it.args ? ' ' + it.args : '')) + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="item-ops">' +
            '<button class="btn btn-sm" data-move="' + it.id + '" data-dir="-1" ' + (idx === 0 ? 'disabled' : '') + ' title="上移">↑</button>' +
            '<button class="btn btn-sm" data-move="' + it.id + '" data-dir="1" ' + (idx === items.length - 1 ? 'disabled' : '') + ' title="下移">↓</button>' +
            '<button class="btn btn-sm" data-edit-custom="' + esc(it.id) + '">编辑</button>' +
            '<button class="btn btn-sm" data-run-id="' + esc(it.id) + '">启动</button>' +
            '<button class="btn btn-sm btn-danger" data-del-custom="' + esc(it.id) + '">删</button>' +
            '<label class="switch"><input type="checkbox" data-toggle-custom="' + esc(it.id) + '" ' + (it.enabled ? 'checked' : '') + ' /><span class="slider"></span></label>' +
          '</div>' +
        '</div>';
      }).join('');
    }

    // Logs
    const logBox = document.getElementById('logBox');
    const logs = st.logs || [];
    if (logs.length === 0) {
      logBox.innerHTML = '<div class="log-info">暂无运行日志</div>';
    } else {
      logBox.innerHTML = logs.slice(-50).map((l) => {
        const t = l.ts ? new Date(l.ts).toTimeString().slice(0, 8) : '--:--:--';
        return '<div class="log-line log-' + esc(l.level || 'info') + '">[' + esc(t) + '] [' + esc(l.stepId) + '] ' + esc(l.message) + '</div>';
      }).join('');
      logBox.scrollTop = logBox.scrollHeight;
    }

    setTimeout(reportHeight, 40);
  }

  async function refreshState({ hydrateForms = false } = {}) {
    try {
      const res = await callAction('getState');
      state.store = res.store;
      state.probe = res.probe;
      state.watchdog = res.watchdog || null;
      state.proxyMonitor = res.proxyMonitor || null;
      if (hydrateForms) hydrateAllForms(state.store);
      renderAll();
    } catch (err) {
      toast('读取状态失败: ' + err.message, true);
    }
  }

  function openModal(title, html, mode) {
    modalMode = mode;
    document.getElementById('modalTitle').textContent = title;
    document.getElementById('modalForm').innerHTML = html;
    document.getElementById('modalBg').classList.remove('hidden');
  }

  function closeModal() {
    document.getElementById('modalBg').classList.add('hidden');
    modalMode = null;
  }

  function openBuiltinModal(id) {
    const b = state.store.builtins[id];
    if (id === 'snowluma') {
      openModal('配置 SnowLuma 机器人核心',
        '<div class="field"><label>SnowLuma 目录路径</label><input name="dirPath" value="' + esc(b.dirPath) + '" /></div>' +
        '<div class="form-row">' +
          '<div class="field"><label>WebUI 地址</label><input name="webuiUrl" value="' + esc(b.webuiUrl) + '" /></div>' +
          '<div class="field"><label>WebUI 端口</label><input type="number" name="webuiPort" value="' + esc(b.webuiPort) + '" /></div>' +
        '</div>' +
        '<div class="form-row">' +
          '<div class="field"><label>OneBot HTTP 端口</label><input type="number" name="onebotHttpPort" value="' + esc(b.onebotHttpPort) + '" /></div>' +
          '<div class="field"><label>OneBot WS 端口</label><input type="number" name="onebotWsPort" value="' + esc(b.onebotWsPort) + '" /></div>' +
        '</div>',
        { type: 'builtin', id }
      );
    } else if (id === 'qq') {
      openModal('配置 QQ 客户端 (QQNT)',
        '<div class="field"><label>QQ.exe 路径</label><input name="exePath" value="' + esc(b.exePath) + '" /></div>' +
        '<div class="form-row">' +
          '<div class="field"><label>目标 QQ 号（可选）</label><input name="targetUin" value="' + esc(b.targetUin) + '" placeholder="例如 123456789" /></div>' +
          '<div class="field"><label>目标昵称（可选）</label><input name="targetNickname" value="' + esc(b.targetNickname) + '" placeholder="例如 你的机器人昵称" /></div>' +
        '</div>' +
        '<label class="check-line"><input type="checkbox" name="autoClickLogin" ' + (b.autoClickLogin ? 'checked' : '') + ' /> 停留在登录页时自动点击「登录」</label>' +
        '<div style="font-size:11px;color:var(--muted);margin:6px 0 0;line-height:1.5;">需填写有效目标 QQ 号，仅在单可见窗口且精确匹配当前选中账号时触发（昵称不作为授权依据）。新版 QQNT 默认未暴露无障碍控件树，若无法识别将安全跳过，建议使用 QQ 自带自动登录或手动点击。</div>',
        { type: 'builtin', id }
      );
    } else if (id === 'wechat') {
      openModal('配置新版微信 (Weixin 4.x)',
        '<div class="field"><label>微信可执行文件路径 (Weixin.exe / WeChat.exe)</label><input name="exePath" value="' + esc(b.exePath) + '" /></div>',
        { type: 'builtin', id }
      );
    }
  }

  function openCustomModal(item, defaultKind) {
    const isEdit = Boolean(item);
    const it = item || {
      id: '',
      name: '',
      icon: defaultKind === 'url' ? '🌐' : (defaultKind === 'script' ? '⚡' : '🚀'),
      kind: defaultKind || 'exe',
      target: '',
      args: '',
      cwd: '',
      processName: '',
      healthPort: 0,
      delayMs: 0,
      hidden: false,
      enabled: true,
    };
    openModal(isEdit ? '编辑自定义启动项' : '新增自定义启动项',
      '<div class="form-row">' +
        '<div class="field"><label>显示名称 *</label><input name="name" value="' + esc(it.name) + '" placeholder="例如 网易云音乐 / 本地服务" required /></div>' +
        '<div class="field"><label>类型</label><select name="kind">' +
          '<option value="exe" ' + (it.kind === 'exe' ? 'selected' : '') + '>本地程序 (.exe / .lnk)</option>' +
          '<option value="script" ' + (it.kind === 'script' ? 'selected' : '') + '>脚本命令 (.bat / .ps1 / .mjs)</option>' +
          '<option value="url" ' + (it.kind === 'url' ? 'selected' : '') + '>网页地址 (http/https)</option>' +
        '</select></div>' +
      '</div>' +
      '<div class="field"><label>目标路径或网址 *</label><input name="target" value="' + esc(it.target) + '" placeholder="D:\\\\Apps\\\\Demo.exe 或 https://example.com" required /></div>' +
      '<div class="form-row">' +
        '<div class="field"><label>启动参数（可选）</label><input name="args" value="' + esc(it.args) + '" placeholder="如 --minimized" /></div>' +
        '<div class="field"><label>图标 Emoji</label><input name="icon" value="' + esc(it.icon) + '" maxlength="4" /></div>' +
      '</div>' +
      '<div class="form-row">' +
        '<div class="field"><label>防重复进程名（可选）</label><input name="processName" value="' + esc(it.processName) + '" placeholder="留空自动按文件名判断" /></div>' +
        '<div class="field"><label>健康检测端口（可选）</label><input type="number" name="healthPort" value="' + esc(it.healthPort || '') + '" placeholder="0 表示不检测" /></div>' +
      '</div>' +
      '<div class="form-row">' +
        '<div class="field"><label>工作目录（可选）</label><input name="cwd" value="' + esc(it.cwd) + '" placeholder="留空默认文件所在目录" /></div>' +
        '<div class="field"><label>延迟启动 (ms)</label><input type="number" name="delayMs" value="' + esc(it.delayMs || 0) + '" min="0" max="30000" /></div>' +
      '</div>' +
      '<label class="check-line"><input type="checkbox" name="hidden" ' + (it.hidden ? 'checked' : '') + ' /> 静默无窗口运行（适合后台脚本）</label>',
      { type: 'custom', id: it.id || '' }
    );
  }

  document.getElementById('btnProbe').addEventListener('click', async () => {
    await refreshState();
    toast('实时巡检完成');
  });

  document.getElementById('btnRunAll').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '⏳ 并行启动中...';
    try {
      const res = await callAction('runAll');
      toast(res.message || '启动完成', !res.ok);
      await refreshState();
    } catch (err) {
      toast('启动失败: ' + err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '⚡ 一键并行启动';
    }
  });

  document.getElementById('btnAddCustom').addEventListener('click', () => openCustomModal(null, 'exe'));
  document.getElementById('btnAddCustom2').addEventListener('click', () => openCustomModal(null, 'exe'));

  document.getElementById('chkAutoStart').addEventListener('change', async (e) => {
    const chk = e.currentTarget;
    try {
      const res = await callAction('updateBootConfig', {
        autoStartOnBoot: chk.checked,
        bootDelayMs: Number(document.getElementById('inpBootDelay').value || 1200),
      });
      state.store = res.store;
      hydrateBootForm(state.store);
      renderAll();
      toast(chk.checked ? '已开启随控制台自动启动' : '已关闭随控制台自动启动');
    } catch (err) {
      await refreshState({ hydrateForms: false });
      chk.checked = Boolean(state.store?.autoStartOnBoot);
      renderAll();
      toast(err.message, true);
    }
  });

  document.getElementById('btnSaveBoot').addEventListener('click', async () => {
    try {
      const res = await callAction('updateBootConfig', {
        autoStartOnBoot: document.getElementById('chkAutoStart').checked,
        bootDelayMs: Number(document.getElementById('inpBootDelay').value || 1200),
      });
      state.store = res.store;
      hydrateBootForm(state.store);
      renderAll();
      toast('自启配置已保存');
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById('btnClearLogs').addEventListener('click', async () => {
    const res = await callAction('clearLogs');
    state.store = res.store;
    renderAll();
  });

  function collectWatchdogForm() {
    return {
      enabled: document.getElementById('chkWdEnabled').checked,
      monitorSnowluma: document.getElementById('chkWdSnowluma').checked,
      monitorQQ: document.getElementById('chkWdQQ').checked,
      monitorWechat: document.getElementById('chkWdWechat').checked,
      crossNotifyEnabled: document.getElementById('chkWdCrossNotify').checked,
      notifyOnAction: document.getElementById('chkWdNotify').checked,
      intervalSec: Number(document.getElementById('inpWdInterval').value || 45),
      failThreshold: Number(document.getElementById('inpWdThreshold').value || 2),
      cooldownSec: Number(document.getElementById('inpWdCooldown').value || 90),
      notifyQQTarget: document.getElementById('inpWdNotifyQQ').value.trim(),
      notifyWechatTarget: document.getElementById('inpWdNotifyWechat').value.trim(),
    };
  }

  document.getElementById('chkWdEnabled').addEventListener('change', async (e) => {
    const chk = e.currentTarget;
    try {
      const res = await callAction('updateWatchdogConfig', collectWatchdogForm());
      state.store = res.store;
      state.watchdog = res.watchdog;
      hydrateWatchdogForm(state.store);
      renderAll();
      toast(chk.checked ? '已开启掉线自愈看门狗' : '已关闭掉线自愈看门狗');
    } catch (err) {
      await refreshState({ hydrateForms: false });
      chk.checked = state.watchdog?.enabled !== undefined
        ? Boolean(state.watchdog.enabled)
        : (state.store?.watchdog?.enabled !== false);
      renderAll();
      toast(err.message, true);
    }
  });

  document.getElementById('btnSaveWd').addEventListener('click', async () => {
    try {
      const res = await callAction('updateWatchdogConfig', collectWatchdogForm());
      state.store = res.store;
      state.watchdog = res.watchdog;
      hydrateWatchdogForm(state.store);
      renderAll();
      toast('看门狗配置已保存');
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById('btnWdCheck').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '检查中...';
    try {
      const res = await callAction('runWatchdogNow', { immediate: true });
      state.store = res.store;
      state.probe = res.probe;
      state.watchdog = res.watchdog;
      renderAll();
      toast(res.watchdog?.lastSummary || '巡检完成', !res.ok);
    } catch (err) {
      toast('巡检失败: ' + err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '立即检查/自愈';
    }
  });

  document.getElementById('btnWdReset').addEventListener('click', async () => {
    try {
      const res = await callAction('resetWatchdogCircuit');
      state.store = res.store;
      state.watchdog = res.watchdog;
      renderAll();
      toast('已重置熔断与失败计数');
    } catch (err) {
      toast(err.message, true);
    }
  });

  function collectProxyMonitorForm() {
    return {
      enabled: document.getElementById('chkPmEnabled').checked,
      intervalSec: Number(document.getElementById('inpPmInterval').value || 60),
      failThreshold: Number(document.getElementById('inpPmThreshold').value || 3),
      timeoutSec: Number(document.getElementById('inpPmTimeout').value || 5),
      targetQQ: document.getElementById('inpPmTargetQQ').value.trim(),
      notifyDesktop: document.getElementById('chkPmDesktop').checked,
    };
  }

  document.getElementById('chkPmEnabled').addEventListener('change', async (e) => {
    const chk = e.currentTarget;
    try {
      const res = await callAction('updateProxyMonitorConfig', collectProxyMonitorForm());
      state.store = res.store;
      state.proxyMonitor = res.proxyMonitor;
      hydrateProxyMonitorForm(state.store);
      renderAll();
      toast(chk.checked ? '已开启梯子断连监控' : '已关闭梯子断连监控');
    } catch (err) {
      await refreshState({ hydrateForms: false });
      chk.checked = Boolean(state.proxyMonitor?.enabled ?? state.store?.proxyMonitor?.enabled);
      renderAll();
      toast(err.message, true);
    }
  });

  document.getElementById('btnSavePm').addEventListener('click', async () => {
    try {
      const res = await callAction('updateProxyMonitorConfig', collectProxyMonitorForm());
      state.store = res.store;
      state.proxyMonitor = res.proxyMonitor;
      hydrateProxyMonitorForm(state.store);
      renderAll();
      toast('梯子监控配置已保存');
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById('btnPmCheck').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '检测中...';
    try {
      const res = await callAction('checkProxyNow');
      state.store = res.store;
      state.proxyMonitor = res.proxyMonitor;
      renderAll();
      toast(res.proxyMonitor?.lastSummary || '检测完成', !res.reachable);
    } catch (err) {
      toast('检测失败: ' + err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '立即检测';
    }
  });

  document.getElementById('btnPmTest').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '发送中...';
    try {
      const res = await callAction('testProxyAlert');
      state.store = res.store;
      state.proxyMonitor = res.proxyMonitor;
      renderAll();
      toast(res.ok ? (res.message || '测试报警已发送') : ('发送失败: ' + (res.error || '未知错误')), !res.ok);
    } catch (err) {
      toast('测试发送失败: ' + err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '测试报警';
    }
  });

  document.getElementById('btnPmReset').addEventListener('click', async () => {
    try {
      const res = await callAction('resetProxyState');
      state.store = res.store;
      state.proxyMonitor = res.proxyMonitor;
      renderAll();
      toast('已重置梯子监控状态');
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.body.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.openUrl) {
      openLoopbackUrl(t.dataset.openUrl);
    } else if (t.dataset.editBuiltin) {
      openBuiltinModal(t.dataset.editBuiltin);
    } else if (t.dataset.editCustom) {
      const it = (state.store.customItems || []).find((x) => x.id === t.dataset.editCustom);
      if (it) openCustomModal(it);
    } else if (t.dataset.tpl) {
      openCustomModal(null, t.dataset.tpl);
    } else if (t.dataset.runId) {
      t.disabled = true;
      try {
        const res = await callAction('runOne', { id: t.dataset.runId });
        toast(res.message || '执行完成', !res.ok);
        await refreshState();
      } catch (err) {
        toast(err.message, true);
      } finally {
        t.disabled = false;
      }
    } else if (t.dataset.delCustom) {
      const res = await callAction('deleteCustomItem', { id: t.dataset.delCustom });
      state.store = res.store;
      renderAll();
      toast('已删除自定义项');
    } else if (t.dataset.move) {
      const res = await callAction('moveCustomItem', { id: t.dataset.move, dir: Number(t.dataset.dir) });
      state.store = res.store;
      renderAll();
    }
  });

  document.body.addEventListener('change', async (e) => {
    const inp = e.target;
    if (inp.dataset.toggleBuiltin) {
      const res = await callAction('updateBuiltin', {
        id: inp.dataset.toggleBuiltin,
        patch: { enabled: inp.checked },
      });
      state.store = res.store;
      renderAll();
    } else if (inp.dataset.toggleCustom) {
      const res = await callAction('saveCustomItem', {
        id: inp.dataset.toggleCustom,
        patch: { enabled: inp.checked },
      });
      state.store = res.store;
      renderAll();
    }
  });

  document.getElementById('btnModalCancel').addEventListener('click', closeModal);
  document.getElementById('modalBg').addEventListener('click', (e) => {
    if (e.target.id === 'modalBg') closeModal();
  });

  document.getElementById('btnModalSave').addEventListener('click', async () => {
    if (!modalMode) return;
    const form = document.getElementById('modalForm');
    const data = {};
    for (const el of form.querySelectorAll('input, select')) {
      if (el.type === 'checkbox') data[el.name] = el.checked;
      else if (el.type === 'number') data[el.name] = el.value === '' ? 0 : Number(el.value);
      else data[el.name] = el.value.trim();
    }
    try {
      if (modalMode.type === 'builtin') {
        const res = await callAction('updateBuiltin', { id: modalMode.id, patch: data });
        state.store = res.store;
      } else {
        if (!data.name || !data.target) {
          toast('请填写名称与目标路径/网址', true);
          return;
        }
        const res = await callAction('saveCustomItem', { id: modalMode.id, item: data });
        state.store = res.store;
      }
      closeModal();
      await refreshState();
      toast('配置已保存');
    } catch (err) {
      toast('保存失败: ' + err.message, true);
    }
  });

  refreshState({ hydrateForms: true });
</script>
</body>
</html>`;
}
