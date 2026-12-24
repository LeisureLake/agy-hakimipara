/**
 * 群聊日常分析控制台交互看板 HTML 生成器 (panel.mjs)
 * 沙箱 iframe 安全渲染，通过 postMessage 调用扩展动作，零外部依赖。
 */

export function buildDashboardHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>群聊日常分析看板</title>
<style>
  :root {
    --bg: #0f1320;
    --card: rgba(25, 31, 48, 0.88);
    --border: rgba(148, 163, 184, 0.18);
    --text: #e2e8f0;
    --muted: #94a3b8;
    --accent: #38bdf8;
    --accent2: #a78bfa;
    --gold: #fbbf24;
    --ok: #34d399;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 16px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    background: radial-gradient(circle at top right, rgba(56, 189, 248, 0.12), transparent 45%), var(--bg);
    color: var(--text);
    font-size: 13px;
  }
  .top {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 14px;
  }
  .title { font-size: 17px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
  .badge {
    font-size: 11px;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(56, 189, 248, 0.15);
    color: var(--accent);
    border: 1px solid rgba(56, 189, 248, 0.3);
  }
  .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  select, button {
    background: rgba(30, 41, 59, 0.9);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 6px 10px;
    font-size: 12px;
    cursor: pointer;
  }
  button.primary {
    background: linear-gradient(135deg, #0ea5e9, #6366f1);
    border: none;
    color: #fff;
    font-weight: 600;
  }
  button:hover { opacity: 0.92; }
  .kpis {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
    margin-bottom: 14px;
  }
  @media (max-width: 640px) { .kpis { grid-template-columns: repeat(2, 1fr); } }
  .kpi {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 12px;
  }
  .kpi-label { color: var(--muted); font-size: 11px; margin-bottom: 4px; }
  .kpi-val { font-size: 20px; font-weight: 700; color: #f8fafc; }
  .kpi-sub { font-size: 11px; color: var(--accent); margin-top: 2px; }
  .grid {
    display: grid;
    grid-template-columns: 1.2fr 1fr;
    gap: 12px;
    margin-bottom: 12px;
  }
  @media (max-width: 720px) { .grid { grid-template-columns: 1fr; } }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 14px;
  }
  .card h3 {
    margin: 0 0 10px 0;
    font-size: 13px;
    color: #cbd5e1;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
  }
  .rank { width: 22px; text-align: center; font-weight: 700; color: var(--gold); }
  .uname { width: 110px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar-wrap { flex: 1; height: 8px; background: rgba(148, 163, 184, 0.14); border-radius: 99px; overflow: hidden; }
  .bar-fill { height: 100%; background: linear-gradient(90deg, var(--accent), var(--accent2)); border-radius: 99px; }
  .metric { font-size: 11px; color: var(--muted); min-width: 72px; text-align: right; }
  .titles { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .title-pill {
    background: rgba(15, 23, 42, 0.7);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 8px 10px;
  }
  .title-head { font-weight: 600; color: var(--gold); font-size: 12px; }
  .title-user { margin-top: 2px; color: #f1f5f9; }
  .title-sub { font-size: 11px; color: var(--muted); }
  .tags { display: flex; flex-wrap: wrap; gap: 6px; }
  .tag {
    padding: 4px 10px;
    border-radius: 999px;
    background: rgba(167, 139, 250, 0.16);
    border: 1px solid rgba(167, 139, 250, 0.3);
    color: #ddd6fe;
    font-size: 12px;
  }
  .preview {
    width: 100%;
    min-height: 120px;
    background: rgba(15, 23, 42, 0.85);
    color: #cbd5e1;
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 10px;
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 12px;
    white-space: pre-wrap;
    margin: 0;
  }
  .empty { color: var(--muted); padding: 18px 0; text-align: center; }
  .credit { margin-top: 10px; text-align: right; font-size: 11px; color: var(--muted); }
</style>
</head>
<body>
  <div class="top">
    <div class="title">📊 群聊日常分析看板 <span class="badge">移植自 SXP-Simon</span></div>
    <div class="controls">
      <select id="groupSel"></select>
      <select id="dateSel"></select>
      <button class="primary" id="refreshBtn">🔄 刷新</button>
      <button id="copyBtn">📋 复制文本日报</button>
    </div>
  </div>

  <div class="kpis">
    <div class="kpi"><div class="kpi-label">当日发言总量</div><div class="kpi-val" id="kMsg">0</div><div class="kpi-sub" id="kAvg">均长 0 字</div></div>
    <div class="kpi"><div class="kpi-label">活跃参与人数</div><div class="kpi-val" id="kUsers">0</div><div class="kpi-sub">独立发言成员</div></div>
    <div class="kpi"><div class="kpi-label">累计输出字数</div><div class="kpi-val" id="kChars">0</div><div class="kpi-sub" id="kEmoji">表情 0 次</div></div>
    <div class="kpi"><div class="kpi-label">最活跃时段</div><div class="kpi-val" id="kPeak">--</div><div class="kpi-sub" id="kPeakCnt">0 条消息</div></div>
  </div>

  <div class="card" style="margin-bottom:12px;">
    <h3>📈 24 小时群聊活跃曲线 <span style="font-size:11px;color:var(--muted)" id="chartMeta">00:00 - 23:59</span></h3>
    <div id="chartBox"></div>
  </div>

  <div class="grid">
    <div class="card">
      <h3>🏆 活跃水王排行榜</h3>
      <div id="rankBox"></div>
    </div>
    <div class="card">
      <h3>🎖️ 今日趣味称号</h3>
      <div id="titleBox" class="titles"></div>
    </div>
  </div>

  <div class="grid">
    <div class="card">
      <h3>🏷️ 今日高频热词</h3>
      <div id="wordBox" class="tags"></div>
    </div>
    <div class="card">
      <h3>📄 文本日报预览</h3>
      <pre id="reportPreview" class="preview">加载中...</pre>
    </div>
  </div>

  <div class="credit">原项目：SXP-Simon/astrbot_plugin_qq_group_daily_analysis (MIT) · AGY哈基米控制台沙箱版</div>

<script>
let seq = 0;
const pending = new Map();
let lastReportText = '';

window.addEventListener('message', (ev) => {
  const d = ev.data || {};
  if (d.type === 'hakimi-ext-result' && pending.has(d.reqId)) {
    const fn = pending.get(d.reqId);
    pending.delete(d.reqId);
    fn(d);
  }
});

function callAction(action, payload = {}) {
  return new Promise((resolve) => {
    const reqId = 'gda_' + (++seq);
    pending.set(reqId, resolve);
    window.parent.postMessage({ type: 'hakimi-ext-action', reqId, action, payload }, '*');
  });
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderSvgChart(hours) {
  const maxV = Math.max(1, ...hours);
  const w = 680;
  const h = 135;
  const barW = 20;
  const gap = 8;
  let bars = '';
  for (let i = 0; i < 24; i += 1) {
    const val = hours[i] || 0;
    const bh = Math.max(val > 0 ? 4 : 2, Math.round((val / maxV) * 92));
    const x = 10 + i * (barW + gap);
    const y = 108 - bh;
    const isPeak = val === maxV && val > 0;
    const fill = isPeak ? '#fbbf24' : '#38bdf8';
    bars += '<rect x="' + x + '" y="' + y + '" width="' + barW + '" height="' + bh + '" rx="4" fill="' + fill + '" opacity="' + (val ? '0.92' : '0.2') + '">'
      + '<title>' + String(i).padStart(2, '0') + ':00 — ' + val + ' 条</title></rect>';
    if (i % 3 === 0) {
      bars += '<text x="' + (x + 10) + '" y="126" text-anchor="middle" fill="#94a3b8" font-size="10">' + String(i).padStart(2, '0') + 'h</text>';
    }
  }
  return '<svg viewBox="0 0 ' + w + ' ' + h + '" width="100%" height="135">' + bars + '</svg>';
}

function renderDashboard(data) {
  const gSel = document.getElementById('groupSel');
  const dSel = document.getElementById('dateSel');
  const groups = data.groups || [];
  const dates = data.dates || [];

  gSel.innerHTML = groups.length
    ? groups.map((g) => '<option value="' + esc(g.key) + '"' + (g.key === data.selectedGroup ? ' selected' : '') + '>' + esc(g.label) + '</option>').join('')
    : '<option value="">暂无已记录群聊</option>';

  dSel.innerHTML = dates.length
    ? dates.map((d) => '<option value="' + esc(d) + '"' + (d === data.selectedDate ? ' selected' : '') + '>' + esc(d) + '</option>').join('')
    : '<option value="">今日</option>';

  const a = data.analytics || {};
  document.getElementById('kMsg').textContent = a.totalMessages || 0;
  document.getElementById('kAvg').textContent = '均长 ' + (a.avgCharsPerMsg || 0) + ' 字/条';
  document.getElementById('kUsers').textContent = a.participantCount || 0;
  document.getElementById('kChars').textContent = a.totalChars || 0;
  document.getElementById('kEmoji').textContent = '表情/颜文字 ' + (a.emojiTotal || 0) + ' 次';
  document.getElementById('kPeak').textContent = a.peakPeriod || '--';
  document.getElementById('kPeakCnt').textContent = (a.peakCount || 0) + ' 条消息';

  document.getElementById('chartBox').innerHTML = renderSvgChart(a.hours || new Array(24).fill(0));

  const rankBox = document.getElementById('rankBox');
  const topUsers = a.topUsers || [];
  if (!topUsers.length) {
    rankBox.innerHTML = '<div class="empty">今日暂无群聊发言记录</div>';
  } else {
    const maxMsg = Math.max(1, topUsers[0].msgCount);
    rankBox.innerHTML = topUsers.slice(0, 8).map((u, idx) => {
      const w = Math.max(6, Math.round((u.msgCount / maxMsg) * 100));
      return '<div class="row">'
        + '<div class="rank">' + (idx + 1) + '</div>'
        + '<div class="uname" title="' + esc(u.name) + '">' + esc(u.name) + '</div>'
        + '<div class="bar-wrap"><div class="bar-fill" style="width:' + w + '%"></div></div>'
        + '<div class="metric">' + u.msgCount + '条 · ' + u.charCount + '字</div>'
        + '</div>';
    }).join('');
  }

  const titleBox = document.getElementById('titleBox');
  const titles = a.titles || [];
  titleBox.innerHTML = titles.length
    ? titles.map((t) => '<div class="title-pill"><div class="title-head">' + esc(t.badge + ' ' + t.title) + '</div><div class="title-user">' + esc(t.name) + '</div><div class="title-sub">' + esc(t.metric) + '</div></div>').join('')
    : '<div class="empty" style="grid-column:1/-1">发言样本积累中...</div>';

  const wordBox = document.getElementById('wordBox');
  const words = a.hotWords || [];
  wordBox.innerHTML = words.length
    ? words.map((w) => '<span class="tag">#' + esc(w.word) + ' <b>' + w.count + '</b></span>').join('')
    : '<div class="empty">暂无热词</div>';

  lastReportText = data.reportText || '';
  document.getElementById('reportPreview').textContent = lastReportText || '暂无日报内容';
}

async function loadState(groupKey, dateStr) {
  const res = await callAction('getDashboardData', { groupKey: groupKey || '', date: dateStr || '' });
  if (res.ok && res.result) {
    renderDashboard(res.result);
  } else {
    document.getElementById('reportPreview').textContent = '加载失败：' + (res.error || '未知错误');
  }
}

document.getElementById('refreshBtn').onclick = () => {
  loadState(document.getElementById('groupSel').value, document.getElementById('dateSel').value);
};
document.getElementById('groupSel').onchange = () => {
  loadState(document.getElementById('groupSel').value, '');
};
document.getElementById('dateSel').onchange = () => {
  loadState(document.getElementById('groupSel').value, document.getElementById('dateSel').value);
};
document.getElementById('copyBtn').onclick = async () => {
  if (!lastReportText) return;
  try {
    await navigator.clipboard.writeText(lastReportText);
    document.getElementById('copyBtn').textContent = '✅ 已复制';
    setTimeout(() => { document.getElementById('copyBtn').textContent = '📋 复制文本日报'; }, 1500);
  } catch {
    document.getElementById('copyBtn').textContent = '请手动全选下方复制';
  }
};

loadState('', '');
</script>
</body>
</html>`;
}
