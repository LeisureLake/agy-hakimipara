export function renderPanelHtml() {
  return `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="color-scheme" content="dark" />
  <title>Hachioji Vocal Studio · 猫猫歌姬</title>
  <style>
    :root, html[data-theme="dark"] {
      color-scheme: dark;
      --bg-card: rgba(13, 19, 38, 0.34);
      --bg-card-strong: rgba(10, 15, 32, 0.56);
      --bg-input: rgba(7, 11, 24, 0.58);
      --bg-pill: rgba(255, 255, 255, 0.06);
      --border: rgba(255, 255, 255, 0.12);
      --border-strong: rgba(255, 255, 255, 0.22);
      --text: rgba(248, 250, 252, 0.94);
      --text-sub: rgba(203, 213, 225, 0.72);
      --accent: #39C5BB;
      --accent-2: #7C6CF6;
      --ok: #34D399;
      --warn: #FBBF24;
      --danger: #F87171;
      --shadow: 0 10px 30px rgba(0, 0, 0, 0.28);
      --blur: blur(22px) saturate(185%);
    }
    html[data-theme="light"] {
      color-scheme: light;
      --bg-card: rgba(255, 255, 255, 0.72);
      --bg-card-strong: rgba(255, 255, 255, 0.88);
      --bg-input: rgba(255, 255, 255, 0.85);
      --bg-pill: rgba(15, 23, 42, 0.06);
      --border: rgba(15, 23, 42, 0.12);
      --border-strong: rgba(15, 23, 42, 0.24);
      --text: rgba(15, 23, 42, 0.92);
      --text-sub: rgba(71, 85, 105, 0.78);
      --shadow: 0 8px 24px rgba(15, 23, 42, 0.1);
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: transparent !important;
      color: var(--text);
      font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 13px;
      line-height: 1.45;
    }
    .wrap {
      padding: 10px 12px 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
      max-width: 1240px;
      margin: 0 auto;
    }
    .glass {
      background: var(--bg-card);
      backdrop-filter: var(--blur);
      -webkit-backdrop-filter: var(--blur);
      border: 1px solid var(--border);
      border-radius: 14px;
      box-shadow: var(--shadow), inset 0 1px 0 rgba(255, 255, 255, 0.08);
    }
    .topbar {
      padding: 9px 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 700;
      font-size: 14px;
    }
    .logo-dot {
      width: 26px;
      height: 26px;
      border-radius: 8px;
      background: linear-gradient(135deg, var(--accent), var(--accent-2));
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: #fff;
      font-size: 12px;
      font-weight: 800;
      flex-shrink: 0;
    }
    .top-pills { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 10px;
      border-radius: 999px;
      background: var(--bg-pill);
      border: 1px solid var(--border);
      color: var(--text);
      font-size: 12px;
      cursor: pointer;
      white-space: nowrap;
    }
    .pill:hover { border-color: var(--border-strong); }
    .dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; background: var(--warn); }
    .dot.ok { background: var(--ok); box-shadow: 0 0 8px rgba(52, 211, 153, 0.7); }
    .dot.err { background: var(--danger); }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      padding: 6px 12px;
      border-radius: 9px;
      border: 1px solid var(--border);
      background: var(--bg-pill);
      color: var(--text);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: transform 0.1s, border-color 0.15s;
    }
    .btn:hover:not(:disabled) { border-color: var(--border-strong); }
    .btn:active:not(:disabled) { transform: scale(0.98); }
    .btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .btn-sm { padding: 4px 8px; font-size: 11px; border-radius: 7px; }
    .btn-primary {
      background: linear-gradient(135deg, var(--accent), var(--accent-2));
      border-color: transparent;
      color: #fff;
    }
    .btn-accent {
      background: rgba(57, 197, 187, 0.16);
      border-color: rgba(57, 197, 187, 0.45);
      color: var(--accent);
    }
    .btn-danger {
      background: rgba(248, 113, 113, 0.18);
      border-color: rgba(248, 113, 113, 0.45);
      color: #fecaca;
    }
    .drawer { padding: 10px 14px; display: none; flex-direction: column; gap: 8px; }
    .drawer.open { display: flex; }
    .env-grid { display: flex; gap: 6px; flex-wrap: wrap; }
    .env-badge {
      padding: 3px 8px;
      border-radius: 7px;
      font-size: 11px;
      background: var(--bg-card-strong);
      border: 1px solid var(--border);
    }
    .env-badge.ok { border-color: rgba(52, 211, 153, 0.4); color: #a7f3d0; }
    .toast {
      padding: 8px 12px;
      border-radius: 9px;
      font-size: 12px;
      background: rgba(57, 197, 187, 0.14);
      border: 1px solid rgba(57, 197, 187, 0.35);
      display: none;
    }
    .toast.show { display: block; }
    .toast.err { background: rgba(248, 113, 113, 0.16); border-color: rgba(248, 113, 113, 0.45); color: #fecaca; }

    /* 上半部：左 68% 统一可视化多轨舞台 / 右 32% 文件管理 */
    .stage-grid {
      display: grid;
      grid-template-columns: minmax(0, 1.85fr) minmax(275px, 1fr);
      gap: 12px;
      align-items: stretch;
    }
    /* 下半部：左 50% 翻唱 / 右 50% 原创（无 Tab 一屏直达） */
    .bottom-grid {
      display: grid;
      grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
      gap: 12px;
      align-items: stretch;
    }
    @media (max-width: 820px) {
      .stage-grid, .bottom-grid { grid-template-columns: 1fr; }
    }
    .panel-box {
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
    }
    .box-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .box-title { font-weight: 700; font-size: 13.5px; display: flex; align-items: center; gap: 6px; }
    .sub-text { color: var(--text-sub); font-size: 11.5px; }
    .stage-empty {
      padding: 26px 14px;
      text-align: center;
      border: 1px dashed var(--border);
      border-radius: 11px;
      color: var(--text-sub);
      font-size: 12px;
    }
    .track-list {
      display: flex;
      flex-direction: column;
      gap: 7px;
      max-height: 280px;
      overflow-y: auto;
      padding-right: 2px;
    }
    .track-row {
      display: grid;
      grid-template-columns: 114px 58px 82px minmax(0, 1fr) 24px;
      align-items: center;
      gap: 8px;
      padding: 7px 9px;
      border-radius: 10px;
      background: var(--bg-card-strong);
      border: 1px solid var(--border);
    }
    .track-name { font-weight: 600; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ms-wrap { display: flex; gap: 4px; }
    .ms-btn {
      width: 24px;
      height: 22px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--bg-pill);
      color: var(--text-sub);
      font-size: 11px;
      font-weight: 700;
      cursor: pointer;
    }
    .ms-btn.m-on { background: rgba(248, 113, 113, 0.25); border-color: var(--danger); color: #fecaca; }
    .ms-btn.s-on { background: rgba(251, 191, 36, 0.25); border-color: var(--warn); color: #fde68a; }
    .gain-slider { width: 100%; accent-color: var(--accent); cursor: pointer; }
    .wave-bars {
      position: relative;
      height: 26px;
      display: flex;
      align-items: center;
      gap: 2px;
      padding: 0 4px;
      border-radius: 6px;
      background: rgba(255, 255, 255, 0.03);
      overflow: hidden;
      cursor: pointer;
    }
    .wave-bar {
      flex: 1;
      border-radius: 2px;
      background: rgba(124, 108, 246, 0.45);
      min-height: 3px;
      transition: background 0.08s;
    }
    .wave-bar.played {
      background: linear-gradient(180deg, #5eead4, var(--accent));
    }
    .playhead {
      position: absolute;
      top: 0;
      bottom: 0;
      width: 2px;
      left: 0%;
      background: #fff;
      box-shadow: 0 0 8px var(--accent), 0 0 3px #fff;
      pointer-events: none;
      z-index: 2;
    }
    .track-row.muted .wave-bar { opacity: 0.2; }
    .seek-bar-wrap {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 6px 10px;
      border-radius: 10px;
      background: var(--bg-card-strong);
      border: 1px solid var(--border);
    }
    .seek-time {
      font-family: ui-monospace, Consolas, monospace;
      font-size: 11.5px;
      color: var(--text-sub);
      min-width: 38px;
      text-align: center;
    }
    .seek-slider {
      flex: 1;
      accent-color: var(--accent);
      cursor: pointer;
    }
    .stage-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding-top: 6px;
      border-top: 1px solid var(--border);
      margin-top: auto;
    }
    .stage-audio { width: 100%; height: 34px; border-radius: 8px; }
    .filter-row { display: flex; gap: 5px; flex-wrap: wrap; }
    .filter-chip {
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 11px;
      border: 1px solid var(--border);
      background: var(--bg-pill);
      color: var(--text-sub);
      cursor: pointer;
    }
    .filter-chip.active {
      background: rgba(57, 197, 187, 0.2);
      border-color: var(--accent);
      color: var(--accent);
      font-weight: 700;
    }
    .asset-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-height: 300px;
      overflow-y: auto;
      padding-right: 2px;
    }
    .asset-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: nowrap;
      padding: 7px 9px;
      border-radius: 10px;
      background: var(--bg-card-strong);
      border: 1px solid var(--border);
    }
    .asset-main { flex: 1; min-width: 0; }
    .asset-title { font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .asset-meta {
      font-size: 11px;
      color: var(--text-sub);
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 2px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .tag {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 5px;
      font-size: 10px;
      background: rgba(57, 197, 187, 0.14);
      color: var(--accent);
      border: 1px solid rgba(57, 197, 187, 0.3);
      flex-shrink: 0;
    }
    .tag.orig { background: rgba(124, 108, 246, 0.16); color: #c4b5fd; border-color: rgba(124, 108, 246, 0.35); }
    .tag.run { background: rgba(251, 191, 36, 0.16); color: #fde68a; border-color: rgba(251, 191, 36, 0.35); }
    .asset-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; flex-wrap: nowrap; }
    .prog-bar { height: 5px; border-radius: 999px; background: rgba(255,255,255,0.1); overflow: hidden; margin-top: 4px; }
    .prog-fill { height: 100%; background: linear-gradient(90deg, var(--accent), var(--accent-2)); transition: width 0.25s; }
    .row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .form-row { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    @media (max-width: 600px) { .form-row { grid-template-columns: 1fr; } }
    .qq-target-select {
      padding: 4px 8px;
      border-radius: 7px;
      border: 1px solid var(--border);
      background: var(--bg-input);
      color: var(--text);
      font-size: 11.5px;
      outline: none;
      max-width: 195px;
    }
    .qq-target-select option { background: #0f162a; color: #f8fafc; }
    .input, select.input, textarea.input {
      width: 100%;
      padding: 7px 10px;
      border-radius: 9px;
      border: 1px solid var(--border);
      background: var(--bg-input);
      color: var(--text);
      font-size: 12.5px;
      outline: none;
    }
    .input:focus { border-color: var(--accent); }
    select.input option { background: #0f162a; color: #f8fafc; }
    textarea.input { resize: vertical; min-height: 76px; font-family: inherit; }
  </style>
</head>
<body>
  <div class="wrap">
    <!-- ① 极简 1 行顶栏（纯本地 · 唯一猫猫原声） -->
    <div class="glass topbar">
      <div class="brand">
        <span class="logo-dot">H8</span>
        <span>Hachioji Vocal Studio · 猫猫歌姬</span>
      </div>
      <div class="top-pills">
        <button class="pill" id="btnToggleEnv" type="button">
          <span class="dot" id="envDot"></span>
          <span id="envSummary">本地引擎检测中...</span>
        </button>
        <div class="pill" style="cursor:default;">
          <span>🎙️ 猫猫原声:</span>
          <span id="hostVoiceLabel">读取中...</span>
          <button class="btn btn-sm btn-accent" id="btnSyncVoice" type="button" title="从哈基米控制台重新同步猫猫原声">🔄</button>
        </div>
        <button class="btn btn-sm" id="btnTheme" type="button">🌙 液态深</button>
        <button class="btn btn-sm" id="btnRefreshAll" type="button">刷新</button>
      </div>
    </div>

    <div id="globalToast" class="toast"></div>

    <!-- 折叠环境详情 -->
    <div class="glass drawer" id="envDrawer">
      <div class="box-head">
        <span class="box-title">🛠️ 纯本地引擎状态</span>
        <button class="btn btn-sm" id="btnEnvRecheck" type="button">重新自检</button>
      </div>
      <div class="env-grid" id="envBadges"></div>
    </div>

    <!-- ② 上半部：左 68% 统一可视化多轨舞台 / 右 32% 文件管理系统 -->
    <div class="stage-grid">
      <div class="glass panel-box">
        <div class="box-head">
          <div class="box-title">
            <span>🎚️ 统一可视化多轨舞台</span>
            <span class="sub-text" id="stageSongLabel">（点右侧 ▶ 载入翻唱或原创作品）</span>
          </div>
          <div class="row">
            <button class="btn btn-sm btn-primary" id="btnStagePlay" type="button" disabled>▶ 同步播放</button>
            <button class="btn btn-sm" id="btnStageStop" type="button" disabled>⏹ 停止</button>
            <button class="btn btn-sm" id="btnStageClear" type="button">🧹 清空</button>
          </div>
        </div>

        <div id="stageEmpty" class="stage-empty">
          在下方发起翻唱或原创写歌，完成后会自动入库右侧文件管理；点 <b>▶</b> 即可在这里可视化查看并实时开关人声/伴奏/乐器音轨！
        </div>

        <div id="stageSeekWrap" class="seek-bar-wrap" style="display:none;">
          <span class="seek-time" id="stageCurTime">00:00</span>
          <input type="range" id="stageSeek" class="seek-slider" min="0" max="100" step="0.1" value="0" />
          <span class="seek-time" id="stageTotTime">00:00</span>
        </div>

        <div id="stageTracks" class="track-list" style="display:none;"></div>

        <div id="stageSingleAudioWrap" style="display:none;">
          <audio id="stageSingleAudio" class="stage-audio" controls></audio>
        </div>

        <div class="stage-toolbar">
          <div class="row">
            <button class="btn btn-sm btn-accent" id="btnExportMix" type="button" disabled>💿 导出当前混音</button>
            <select id="stageQqTarget" class="qq-target-select" title="选择推送到哪个 QQ（默认主人 QQ）">
              <option value="">加载 QQ 目标中...</option>
            </select>
            <button class="btn btn-sm btn-primary" id="btnSendVoice" type="button" disabled>📤 推送 QQ 语音</button>
            <button class="btn btn-sm" id="btnSendFile" type="button" disabled>📎 推送 MP3</button>
          </div>
          <span class="sub-text" id="stageHint">支持多轨实时 M 静音 / S 独奏 / 推子混音</span>
        </div>
      </div>

      <div class="glass panel-box">
        <div class="box-head">
          <div class="box-title">📁 文件管理系统</div>
          <span class="sub-text" id="assetCount">0 个文件</span>
        </div>
        <div class="filter-row" id="assetFilters">
          <button class="filter-chip active" data-filter="all" type="button">全部</button>
          <button class="filter-chip" data-filter="mix" type="button">成品</button>
          <button class="filter-chip" data-filter="vocal" type="button">清唱</button>
          <button class="filter-chip" data-filter="inst" type="button">伴奏</button>
          <button class="filter-chip" data-filter="stem" type="button">分轨</button>
        </div>
        <div class="asset-list" id="assetList">
          <div class="stage-empty" style="padding:18px;">暂无生成的音频文件</div>
        </div>
      </div>
    </div>

    <!-- ③ 下半部：左 翻唱学歌 / 右 原创写歌（无 Tab，一屏直达） -->
    <div class="bottom-grid">
      <!-- 左侧：翻唱学歌 -->
      <div class="glass panel-box">
        <div class="box-head">
          <span class="box-title">🎤 翻唱学歌</span>
          <span class="sub-text">后台自动分离 · 去混响 · 防破音 · 三轨入库</span>
        </div>
        <input type="text" id="coverQuery" class="input" placeholder="输入歌名、B站/YouTube 链接或本地音频路径（如：千本樱）" />
        <div class="form-row">
          <select id="coverSingMode" class="input" title="演唱模式">
            <option value="with_inst">带伴奏唱</option>
            <option value="acapella">纯清唱</option>
          </select>
          <select id="coverClipMode" class="input" title="时长模式">
            <option value="chorus">唱一段（智能）</option>
            <option value="full">完整全曲</option>
          </select>
          <select id="coverStemMode" class="input" title="分轨拆解模式">
            <option value="2stem">双轨快拆 (人声+伴奏)</option>
            <option value="6stem">6轨全拆 (鼓/贝斯/吉他/钢琴)</option>
          </select>
        </div>
        <div class="row" style="justify-content:flex-end; margin-top:auto;">
          <button class="btn btn-primary" id="btnStartCover" type="button">🎤 开始翻唱</button>
        </div>
      </div>

      <!-- 右侧：原创写歌（极简：一个提示词框 + 一个一键生成按钮） -->
      <div class="glass panel-box">
        <div class="box-head">
          <span class="box-title">🎼 原创写歌</span>
          <span class="sub-text">生成后直接入库上方文件管理与多轨舞台</span>
        </div>
        <textarea id="origPrompt" class="input" placeholder="写一段你想让猫猫创作并演唱的主题、心情或风格提示词（例如：夏夜微风与楼下打盹的小猫，轻快温柔一点）..."></textarea>
        <div class="row" style="justify-content:flex-end; margin-top:auto;">
          <button class="btn btn-primary" id="btnStartOriginal" type="button">🎵 一键生成原创歌曲</button>
        </div>
      </div>
    </div>
  </div>

  <script>
    (() => {
      let reqSeq = 0;
      const pending = new Map();
      window.addEventListener('message', (ev) => {
        const d = ev.data || {};
        if (d.type === 'hakimi-ext-result' && pending.has(d.reqId)) {
          const cb = pending.get(d.reqId);
          pending.delete(d.reqId);
          cb(d);
        }
      });

      function callAction(action, payload = {}) {
        return new Promise((resolve) => {
          const reqId = 'h8_' + (++reqSeq);
          pending.set(reqId, resolve);
          window.parent.postMessage({ type: 'hakimi-ext-action', reqId, action, payload }, '*');
        });
      }

      function notifyHeight() {
        const h = Math.max(540, Math.min(1200, document.body.scrollHeight + 18));
        window.parent.postMessage({ type: 'hakimi-ext-resize', height: h }, '*');
      }

      const $ = (id) => document.getElementById(id);
      const state = {
        jobs: [],
        filter: 'all',
        currentJob: null,
        stageTracks: [],
        audioCtx: null,
        activeSources: [],
        decodedTracks: [],
        isPlaying: false,
        playStartCtxTime: 0,
        playOffsetSec: 0,
        totalDurationSec: 0,
        rafId: 0,
      };

      function fmtTime(sec) {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        const m = Math.floor(s / 60);
        const r = s % 60;
        return String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0');
      }

      function dataUrlToArrayBuffer(dataUrl) {
        const str = String(dataUrl || '');
        const idx = str.indexOf(',');
        const b64 = idx >= 0 ? str.slice(idx + 1) : str;
        const bin = atob(b64);
        const len = bin.length;
        const bytes = new Uint8Array(len);
        for (let i = 0; i < len; i += 1) {
          bytes[i] = bin.charCodeAt(i);
        }
        return bytes.buffer;
      }

      function showToast(msg, isErr = false) {
        const el = $('globalToast');
        el.textContent = msg;
        el.className = 'toast show' + (isErr ? ' err' : '');
        clearTimeout(el._t);
        el._t = setTimeout(() => { el.className = 'toast'; notifyHeight(); }, 4500);
        notifyHeight();
      }

      function esc(s) {
        return String(s || '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
      }

      $('btnTheme').onclick = () => {
        const html = document.documentElement;
        const next = html.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
        html.setAttribute('data-theme', next);
        $('btnTheme').textContent = next === 'dark' ? '🌙 液态深' : '☀️ 浅玻璃';
      };

      $('btnToggleEnv').onclick = () => {
        $('envDrawer').classList.toggle('open');
        notifyHeight();
      };

      document.querySelectorAll('.filter-chip').forEach((chip) => {
        chip.onclick = () => {
          document.querySelectorAll('.filter-chip').forEach((c) => c.classList.remove('active'));
          chip.classList.add('active');
          state.filter = chip.dataset.filter;
          renderAssetList();
        };
      });

      // ---- 本地环境 & 哈基米原声 ----
      async function loadEnv() {
        const res = await callAction('envCheck', {});
        const r = res.result || {};
        const env = r.env || {};
        const ok = Boolean(r.ok && env.ready);
        $('envDot').className = 'dot ' + (ok ? 'ok' : 'err');
        $('envSummary').textContent = ok ? '本地就绪' : '环境待检';
        const hv = r.hostVoiceSync?.hostVoice;
        $('hostVoiceLabel').textContent = hv
          ? (hv.voice + (r.hostVoiceSync?.synced ? ' ✅' : ' (点右侧同步)'))
          : '未检测到';
        const items = [
          ['GPU', env.torch?.gpuName || 'CPU', Boolean(env.torch?.cuda)],
          ['Seed-VC', env.seedVc?.installed ? 'OK' : '缺', Boolean(env.seedVc?.installed)],
          ['去混响/分离', env.audioSeparator?.installed ? 'OK' : '缺', Boolean(env.audioSeparator?.installed)],
          ['Pedalboard', env.pedalboard?.installed ? 'OK' : '缺', Boolean(env.pedalboard?.installed)],
          ['FluidSynth', r.fluidsynth?.ready ? 'OK' : '内置合成', true],
        ];
        $('envBadges').innerHTML = items.map(([k, v, good]) =>
          '<span class="env-badge ' + (good ? 'ok' : '') + '">' + esc(k) + ': ' + esc(v) + '</span>'
        ).join('');

        const targets = Array.isArray(r.qqTargets) ? r.qqTargets : [];
        const sel = $('stageQqTarget');
        const prevVal = sel.value;
        if (targets.length > 0) {
          sel.innerHTML = targets.map((t) =>
            '<option value="' + esc(t.key) + '">' + esc(t.label) + '</option>'
          ).join('');
          if (prevVal && targets.some((t) => t.key === prevVal)) {
            sel.value = prevVal;
          } else {
            sel.value = targets[0].key;
          }
        } else {
          sel.innerHTML = '<option value="">未检测到 QQ 白名单</option>';
        }
      }

      $('btnSyncVoice').onclick = async () => {
        $('btnSyncVoice').disabled = true;
        const res = await callAction('syncHostVoice', {});
        $('btnSyncVoice').disabled = false;
        if (res.ok && res.result?.ok) {
          showToast(res.result.message || '已同步哈基米猫猫原声！');
          await loadEnv();
        } else {
          showToast(res.result?.error || res.error || '同步失败', true);
        }
      };

      // ---- 统一可视化多轨舞台 (Web Audio API + 进度条与游标同步) ----
      function updatePlayheadUI(curSec) {
        const dur = Math.max(0.01, state.totalDurationSec || 0.01);
        const clamped = Math.max(0, Math.min(dur, Number(curSec) || 0));
        const pct = Math.max(0, Math.min(100, (clamped / dur) * 100));
        $('stageCurTime').textContent = fmtTime(clamped);
        $('stageTotTime').textContent = fmtTime(state.totalDurationSec);
        $('stageSeek').max = String(dur.toFixed(2));
        $('stageSeek').value = String(clamped.toFixed(2));

        document.querySelectorAll('#stageTracks .wave-bars').forEach((wb) => {
          const ph = wb.querySelector('.playhead');
          if (ph) ph.style.left = pct.toFixed(2) + '%';
          const bars = wb.querySelectorAll('.wave-bar');
          const cut = Math.floor((pct / 100) * bars.length);
          bars.forEach((b, i) => {
            if (i < cut) b.classList.add('played');
            else b.classList.remove('played');
          });
        });
      }

      function stopRaf() {
        if (state.rafId) {
          cancelAnimationFrame(state.rafId);
          state.rafId = 0;
        }
      }

      function tickPlayhead() {
        if (!state.isPlaying || !state.audioCtx) { stopRaf(); return; }
        const elapsed = state.audioCtx.currentTime - state.playStartCtxTime;
        const cur = state.playOffsetSec + Math.max(0, elapsed);
        if (state.totalDurationSec > 0 && cur >= state.totalDurationSec) {
          stopStagePlayback(true);
          return;
        }
        updatePlayheadUI(cur);
        state.rafId = requestAnimationFrame(tickPlayhead);
      }

      function stopSourcesOnly() {
        stopRaf();
        state.activeSources.forEach((s) => { try { s.stop(); } catch {} });
        state.activeSources = [];
      }

      function stopStagePlayback(resetToZero = true) {
        if (state.isPlaying && state.audioCtx && !resetToZero) {
          state.playOffsetSec = Math.min(
            state.totalDurationSec,
            state.playOffsetSec + Math.max(0, state.audioCtx.currentTime - state.playStartCtxTime),
          );
        }
        stopSourcesOnly();
        state.isPlaying = false;
        if (resetToZero) {
          state.playOffsetSec = 0;
          updatePlayheadUI(0);
        }
        $('btnStagePlay').textContent = '▶ 同步播放';
        $('btnStageStop').disabled = !state.stageTracks.length;
      }

      function applyTrackGains() {
        const anySolo = state.stageTracks.some((t) => t.solo);
        state.stageTracks.forEach((t) => {
          const audible = anySolo ? Boolean(t.solo) : !t.muted;
          if (t._gainNode && state.audioCtx) {
            t._gainNode.gain.setTargetAtTime(audible ? t.gain : 0, state.audioCtx.currentTime, 0.02);
          }
        });
      }

      function startDecodedFrom(offsetSec) {
        if (!state.audioCtx || !state.decodedTracks.length) return;
        stopSourcesOnly();
        const safeOffset = Math.max(0, Math.min(Math.max(0, state.totalDurationSec - 0.05), Number(offsetSec) || 0));
        state.playOffsetSec = safeOffset;
        const startAt = state.audioCtx.currentTime + 0.03;
        state.playStartCtxTime = startAt;
        state.activeSources = [];
        state.decodedTracks.forEach(({ t, buf }) => {
          if (!state.stageTracks.includes(t)) return;
          const src = state.audioCtx.createBufferSource();
          src.buffer = buf;
          const gain = state.audioCtx.createGain();
          t._gainNode = gain;
          src.connect(gain);
          gain.connect(state.audioCtx.destination);
          if (safeOffset < buf.duration) {
            src.start(startAt, safeOffset);
          }
          state.activeSources.push(src);
        });
        applyTrackGains();
        state.isPlaying = true;
        $('btnStagePlay').textContent = '⏸ 暂停';
        $('btnStageStop').disabled = false;
        tickPlayhead();
      }

      function renderStage() {
        const hasTracks = state.stageTracks.length > 0;
        const hasJob = Boolean(state.currentJob);
        $('stageEmpty').style.display = (hasTracks || hasJob) ? 'none' : 'block';
        $('stageSeekWrap').style.display = hasTracks ? 'flex' : 'none';
        $('stageTracks').style.display = hasTracks ? 'flex' : 'none';
        $('btnStagePlay').disabled = !hasTracks;
        $('btnStageStop').disabled = !hasTracks;
        $('btnExportMix').disabled = !(hasTracks && state.currentJob && state.stageTracks.some((t) => t.stemId));
        $('btnSendVoice').disabled = !hasJob;
        $('btnSendFile').disabled = !hasJob;

        if (!hasTracks) {
          $('stageTracks').innerHTML = '';
          return;
        }
        const anySolo = state.stageTracks.some((t) => t.solo);
        $('stageTracks').innerHTML = state.stageTracks.map((t, idx) => {
          const isMuted = anySolo ? !t.solo : t.muted;
          const env = Array.isArray(t.envelope) && t.envelope.length
            ? t.envelope
            : Array.from({ length: 32 }, (_, i) => 0.25 + 0.55 * Math.abs(Math.sin((i + idx) * 0.5)));
          const bars = env.map((v) => '<span class="wave-bar" style="height:' + Math.max(12, Math.round(v * 100)) + '%"></span>').join('');
          return '<div class="track-row ' + (isMuted ? 'muted' : '') + '">'
            + '<div class="track-name" title="' + esc(t.label) + '">' + esc(t.icon || '🎵') + ' ' + esc(t.label) + '</div>'
            + '<div class="ms-wrap">'
            + '<button class="ms-btn ' + (t.muted ? 'm-on' : '') + '" data-act="m" data-idx="' + idx + '" type="button" title="静音">M</button>'
            + '<button class="ms-btn ' + (t.solo ? 's-on' : '') + '" data-act="s" data-idx="' + idx + '" type="button" title="独奏">S</button>'
            + '</div>'
            + '<input class="gain-slider" type="range" min="0" max="1.5" step="0.05" value="' + t.gain + '" data-act="g" data-idx="' + idx + '" title="音量" />'
            + '<div class="wave-bars" data-wave="1"><div class="playhead"></div>' + bars + '</div>'
            + '<button class="btn btn-sm" data-act="rm" data-idx="' + idx + '" type="button" style="padding:2px 5px;">×</button>'
            + '</div>';
        }).join('');

        $('stageTracks').querySelectorAll('[data-act]').forEach((el) => {
          const idx = Number(el.dataset.idx);
          const act = el.dataset.act;
          if (act === 'm') el.onclick = () => { state.stageTracks[idx].muted = !state.stageTracks[idx].muted; applyTrackGains(); renderStage(); };
          else if (act === 's') el.onclick = () => { state.stageTracks[idx].solo = !state.stageTracks[idx].solo; applyTrackGains(); renderStage(); };
          else if (act === 'g') el.oninput = () => { state.stageTracks[idx].gain = Number(el.value); applyTrackGains(); };
          else if (act === 'rm') el.onclick = () => { stopStagePlayback(true); state.stageTracks.splice(idx, 1); state.decodedTracks = []; renderStage(); };
        });
        $('stageTracks').querySelectorAll('[data-wave]').forEach((wb) => {
          wb.onclick = (ev) => {
            if (!state.totalDurationSec) return;
            const rect = wb.getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
            const targetSec = ratio * state.totalDurationSec;
            state.playOffsetSec = targetSec;
            updatePlayheadUI(targetSec);
            if (state.isPlaying) startDecodedFrom(targetSec);
          };
        });
        updatePlayheadUI(state.playOffsetSec);
        notifyHeight();
      }

      $('stageSeek').oninput = () => {
        const targetSec = Number($('stageSeek').value) || 0;
        state.playOffsetSec = targetSec;
        updatePlayheadUI(targetSec);
        if (state.isPlaying) startDecodedFrom(targetSec);
      };

      async function loadJobToStage(job, onlyStemId = '') {
        stopStagePlayback(true);
        state.currentJob = job;
        state.stageTracks = [];
        state.decodedTracks = [];
        state.totalDurationSec = Number(job.durationSec) || 0;
        $('stageSingleAudioWrap').style.display = 'none';
        $('stageSongLabel').textContent = '当前：' + (job.title || job.query || job.id);

        const stems = Array.isArray(job.stems) ? job.stems : [];
        if (stems.length > 0) {
          const picked = onlyStemId ? stems.filter((s) => s.id === onlyStemId) : stems;
          state.stageTracks = picked.map((s) => ({
            id: s.id,
            label: s.label || s.id,
            icon: s.icon || '🎵',
            jobId: job.id,
            stemId: s.id,
            dataUrl: '',
            envelope: s.envelope || [],
            muted: false,
            solo: false,
            gain: 1.0,
          }));
          renderStage();
          $('stageHint').textContent = '已载入 ' + state.stageTracks.length + ' 条音轨，点击「▶ 同步播放」实时混音试听';
        } else {
          renderStage();
          $('stageHint').textContent = '正在加载音频...';
          const res = await callAction('getJobAudio', { jobId: job.id });
          if (res.ok && res.result?.ok && res.result.dataUrl) {
            $('stageSingleAudioWrap').style.display = 'block';
            $('stageSingleAudio').src = res.result.dataUrl;
            $('stageSingleAudio').play().catch(() => {});
            $('stageHint').textContent = '单轨成品已加载，可直接播放或发 QQ';
          } else {
            showToast(res.result?.error || '音频加载失败', true);
          }
        }
        notifyHeight();
      }

      $('btnStagePlay').onclick = async () => {
        if (state.isPlaying) { stopStagePlayback(false); return; }
        if (!state.stageTracks.length) return;
        $('btnStagePlay').disabled = true;
        try {
          if (!state.audioCtx) state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
          if (state.audioCtx.state === 'suspended') await state.audioCtx.resume();
          if (!state.decodedTracks.length) {
            $('btnStagePlay').textContent = '加载音轨...';
            const decoded = [];
            let maxDur = 0;
            for (const t of state.stageTracks) {
              if (!t.dataUrl) {
                const r = await callAction('getJobAudio', { jobId: t.jobId, stemId: t.stemId });
                if (!r.ok || !r.result?.dataUrl) throw new Error('分轨 ' + t.label + ' 加载失败');
                t.dataUrl = r.result.dataUrl;
              }
              const ab = dataUrlToArrayBuffer(t.dataUrl);
              const buf = await state.audioCtx.decodeAudioData(ab);
              if (buf.duration > maxDur) maxDur = buf.duration;
              decoded.push({ t, buf });
            }
            state.decodedTracks = decoded;
            state.totalDurationSec = maxDur || state.totalDurationSec || 1;
          }
          startDecodedFrom(state.playOffsetSec);
        } catch (err) {
          showToast(err.message || '播放失败', true);
          stopStagePlayback(true);
        } finally {
          $('btnStagePlay').disabled = false;
        }
      };

      $('btnStageStop').onclick = () => stopStagePlayback(true);
      $('btnStageClear').onclick = () => {
        stopStagePlayback(true);
        state.currentJob = null;
        state.stageTracks = [];
        state.decodedTracks = [];
        state.totalDurationSec = 0;
        $('stageSingleAudioWrap').style.display = 'none';
        $('stageSongLabel').textContent = '（点右侧 ▶ 载入翻唱或原创作品）';
        renderStage();
      };

      $('btnExportMix').onclick = async () => {
        if (!state.currentJob || !state.stageTracks.length) return;
        const anySolo = state.stageTracks.some((t) => t.solo);
        const trackStates = state.stageTracks.map((t) => ({
          id: t.stemId,
          muted: anySolo ? !t.solo : Boolean(t.muted),
          gain: Number(t.gain) || 1.0,
        }));
        $('btnExportMix').disabled = true;
        const res = await callAction('getJobAudio', { op: 'mixStems', jobId: state.currentJob.id, trackStates });
        $('btnExportMix').disabled = false;
        if (res.ok && res.result?.ok) {
          showToast('已按当前音轨比例导出新成品 MP3！');
          await loadJobs();
        } else {
          showToast(res.result?.error || '导出失败', true);
        }
      };

      async function sendCurrentJob(mode) {
        if (!state.currentJob) return;
        const target = $('stageQqTarget').value || state.currentJob.sessionKey || '';
        const res = await callAction('resendJob', {
          jobId: state.currentJob.id,
          deliveryMode: mode,
          sessionKey: target,
        });
        showToast(res.ok && res.result?.ok ? (res.result.message || '已发送到 QQ！') : (res.result?.error || '发送 QQ 失败'), !(res.ok && res.result?.ok));
      }
      $('btnSendVoice').onclick = () => sendCurrentJob('voice');
      $('btnSendFile').onclick = () => sendCurrentJob('file');

      // ---- 右侧文件管理系统 ----
      function buildAssetEntries() {
        const entries = [];
        for (const j of state.jobs) {
          if (j.status === 'running' || j.status === 'queued') {
            entries.push({ kind: 'running', job: j, title: j.title || j.query || j.id, tag: j.jobType === 'original' ? '原创中' : '学歌中', meta: (j.message || '处理中') + ' ' + (j.progress || 0) + '%' });
            continue;
          }
          if (j.status !== 'completed' && j.status !== 'done') continue;
          const isOrig = j.jobType === 'original';
          const isAcap = j.singMode === 'acapella';
          const dur = j.durationSec ? (j.durationSec + 's') : '';
          entries.push({
            kind: isAcap ? 'vocal' : 'mix',
            job: j,
            stemId: '',
            title: j.title || j.query || j.id,
            tag: isOrig ? '原创成品' : (isAcap ? '纯清唱' : '翻唱成品'),
            tagClass: isOrig ? 'orig' : '',
            meta: [dur, j.stems?.length ? (j.stems.length + ' 轨') : '单轨'].filter(Boolean).join(' · '),
          });
          if (Array.isArray(j.stems)) {
            for (const s of j.stems) {
              const sk = s.id === 'vocals' ? 'vocal' : (s.id === 'instrumental' ? 'inst' : 'stem');
              entries.push({
                kind: sk,
                job: j,
                stemId: s.id,
                title: (j.title || j.query || j.id) + ' · ' + (s.label || s.id),
                tag: sk === 'vocal' ? '清唱轨' : (sk === 'inst' ? '伴奏轨' : '乐器轨'),
                tagClass: sk === 'stem' ? 'orig' : '',
                meta: (s.icon || '🎵') + ' 单轨' + (s.durationSec ? (' · ' + s.durationSec + 's') : ''),
              });
            }
          }
        }
        return entries;
      }

      function renderAssetList() {
        const all = buildAssetEntries();
        const list = all.filter((e) => e.kind === 'running' || state.filter === 'all' || e.kind === state.filter);
        $('assetCount').textContent = all.filter((e) => e.kind !== 'running').length + ' 个文件';
        if (!list.length) {
          $('assetList').innerHTML = '<div class="stage-empty" style="padding:18px;">该分类下暂无音频文件</div>';
          return;
        }
        $('assetList').innerHTML = list.map((e, i) => {
          if (e.kind === 'running') {
            return '<div class="asset-item">'
              + '<div class="asset-main">'
              + '<div class="asset-title">⏳ ' + esc(e.title) + '</div>'
              + '<div class="asset-meta"><span class="tag run">' + esc(e.tag) + '</span><span>' + esc(e.meta) + '</span></div>'
              + '<div class="prog-bar"><div class="prog-fill" style="width:' + (e.job.progress || 8) + '%"></div></div>'
              + '</div>'
              + '<div class="asset-actions"><button class="btn btn-sm btn-danger" data-cancel="' + esc(e.job.id) + '" type="button">×</button></div>'
              + '</div>';
          }
          return '<div class="asset-item">'
            + '<div class="asset-main">'
            + '<div class="asset-title" title="' + esc(e.title) + '">' + esc(e.title) + '</div>'
            + '<div class="asset-meta"><span class="tag ' + (e.tagClass || '') + '">' + esc(e.tag) + '</span><span>' + esc(e.meta) + '</span></div>'
            + '</div>'
            + '<div class="asset-actions">'
            + '<button class="btn btn-sm btn-accent" data-load="' + i + '" type="button" title="载入左侧舞台">▶</button>'
            + (!e.stemId ? '<button class="btn btn-sm" data-qq="' + esc(e.job.id) + '" type="button" title="发到 QQ">📤</button>' : '')
            + (!e.stemId ? '<button class="btn btn-sm btn-danger" data-del="' + esc(e.job.id) + '" type="button" title="删除本地文件">🗑️</button>' : '')
            + '</div>'
            + '</div>';
        }).join('');

        $('assetList').querySelectorAll('[data-load]').forEach((b) => {
          b.onclick = () => { const item = list[Number(b.dataset.load)]; if (item) loadJobToStage(item.job, item.stemId); };
        });
        $('assetList').querySelectorAll('[data-cancel]').forEach((b) => {
          b.onclick = async () => { await callAction('cancelJob', { jobId: b.dataset.cancel }); showToast('已取消任务'); await loadJobs(); };
        });
        $('assetList').querySelectorAll('[data-qq]').forEach((b) => {
          b.onclick = async () => {
            const r = await callAction('resendJob', { jobId: b.dataset.qq, sessionKey: $('stageQqTarget').value || '' });
            showToast(r.ok && r.result?.ok ? (r.result.message || '已发往 QQ') : (r.result?.error || '发送失败'), !(r.ok && r.result?.ok));
          };
        });
        $('assetList').querySelectorAll('[data-del]').forEach((b) => {
          b.onclick = async () => {
            const jid = b.dataset.del;
            const r = await callAction('cancelJob', { op: 'delete', jobId: jid });
            if (r.ok && r.result?.ok) {
              if (state.currentJob?.id === jid) $('btnStageClear').click();
              showToast('已删除任务与本地音频文件');
              await loadJobs();
            } else {
              showToast(r.result?.error || '删除失败', true);
            }
          };
        });
        notifyHeight();
      }

      async function loadJobs() {
        const res = await callAction('listJobs', { limit: 25 });
        if (res.ok && res.result?.ok) {
          state.jobs = Array.isArray(res.result.jobs) ? res.result.jobs : [];
          renderAssetList();
        }
      }

      // ---- 底部左右双卡：翻唱 & 一键原创 ----
      $('btnStartCover').onclick = async () => {
        const query = $('coverQuery').value.trim();
        if (!query) { showToast('请输入歌名或链接', true); return; }
        $('btnStartCover').disabled = true;
        const res = await callAction('startCover', {
          query,
          singMode: $('coverSingMode').value,
          clipMode: $('coverClipMode').value,
          stemMode: $('coverStemMode').value,
        });
        $('btnStartCover').disabled = false;
        if (res.ok && res.result?.ok) {
          showToast(res.result.message || '已开始翻唱，完成后将自动入库上方文件管理！');
          $('coverQuery').value = '';
          await loadJobs();
        } else {
          showToast(res.result?.error || res.error || '提交失败', true);
        }
      };

      $('btnStartOriginal').onclick = async () => {
        const prompt = $('origPrompt').value.trim();
        if (!prompt) { showToast('请先写一句你想创作的歌曲提示词', true); return; }
        $('btnStartOriginal').disabled = true;
        $('btnStartOriginal').textContent = '🎵 创作生成中...';
        const res = await callAction('startOriginalSong', {
          prompt,
        });
        $('btnStartOriginal').disabled = false;
        $('btnStartOriginal').textContent = '🎵 一键生成原创歌曲';
        if (res.ok && res.result?.ok) {
          showToast(res.result.message || '已开始生成原创歌曲，完成后将自动入库上方文件管理！');
          $('origPrompt').value = '';
          await loadJobs();
        } else {
          showToast(res.result?.error || res.error || '原创生成失败', true);
        }
      };

      $('btnEnvRecheck').onclick = () => loadEnv();
      $('btnRefreshAll').onclick = () => { loadEnv(); loadJobs(); };

      loadEnv();
      loadJobs();
      setInterval(() => {
        if (state.jobs.some((j) => j.status === 'running' || j.status === 'queued')) loadJobs();
      }, 3000);
      setTimeout(notifyHeight, 300);
    })();
  </script>
</body>
</html>`;
}
