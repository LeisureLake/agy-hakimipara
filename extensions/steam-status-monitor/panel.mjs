/**
 * Steam 状态监控控制台雷达面板 HTML 生成器 (panel.mjs)
 */

export function buildSteamPanelHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Steam 开黑雷达面板</title>
<style>
  :root {
    --bg: #101826;
    --card: rgba(23, 33, 49, 0.92);
    --border: rgba(102, 192, 244, 0.2);
    --text: #e2e8f0;
    --muted: #8fa3b8;
    --steam: #66c0f4;
    --ingame: #90ba3c;
    --online: #57cbde;
    --offline: #64748b;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 16px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    background: linear-gradient(160deg, #1b2838 0%, #0e141f 100%);
    color: var(--text);
    font-size: 13px;
  }
  .header {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    margin-bottom: 14px;
  }
  .title { font-size: 17px; font-weight: 700; color: #f8fafc; display: flex; align-items: center; gap: 8px; }
  .pill {
    font-size: 11px;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(102, 192, 244, 0.16);
    color: var(--steam);
    border: 1px solid rgba(102, 192, 244, 0.35);
  }
  .bar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 14px;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 10px;
  }
  input, select, button {
    background: rgba(15, 23, 42, 0.9);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 7px 10px;
    font-size: 12px;
  }
  input { flex: 1; min-width: 140px; }
  button { cursor: pointer; font-weight: 600; }
  button.primary { background: linear-gradient(135deg, #2a475e, #66c0f4); color: #0b131e; border: none; }
  button.danger { color: #fca5a5; border-color: rgba(248, 113, 113, 0.35); padding: 4px 8px; font-size: 11px; }
  .msg { font-size: 12px; color: var(--steam); margin-bottom: 10px; min-height: 16px; }
  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
    gap: 10px;
    margin-bottom: 14px;
  }
  .pcard {
    background: var(--card);
    border: 1px solid var(--border);
    border-left: 4px solid var(--offline);
    border-radius: 10px;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .pcard.ingame { border-left-color: var(--ingame); background: rgba(27, 45, 32, 0.65); }
  .pcard.online { border-left-color: var(--online); }
  .phead { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
  .pname { font-weight: 700; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pstate { font-size: 12px; }
  .pstate.ingame { color: #b7e45f; font-weight: 600; }
  .pstate.online { color: var(--online); }
  .pstate.offline { color: var(--muted); }
  .pmeta { font-size: 11px; color: var(--muted); }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  @media (max-width: 660px) { .grid2 { grid-template-columns: 1fr; } }
  .box {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 12px;
  }
  .box h3 { margin: 0 0 8px 0; font-size: 13px; color: var(--steam); }
  .ev { padding: 6px 0; border-bottom: 1px solid rgba(148, 163, 184, 0.12); font-size: 12px; }
  .ev:last-child { border-bottom: none; }
  .ev-time { color: var(--muted); font-size: 11px; margin-right: 6px; }
  .empty { color: var(--muted); text-align: center; padding: 14px 0; }
  .credit { margin-top: 10px; text-align: right; font-size: 11px; color: var(--muted); }
</style>
</head>
<body>
  <div class="header">
    <div class="title">🎮 Steam 开黑雷达 <span class="pill">移植自 Maoer233</span></div>
    <div style="display:flex;gap:8px;align-items:center;">
      <select id="groupSel"></select>
      <button class="primary" id="refreshBtn">🔄 立即刷新状态</button>
    </div>
  </div>

  <div class="bar">
    <input id="steamInput" placeholder="输入 SteamID64 / 好友码 / 主页链接 / 自定义ID" />
    <input id="aliasInput" placeholder="备注昵称（可选）" style="max-width:150px;" />
    <button class="primary" id="addBtn">➕ 添加监控</button>
  </div>
  <div id="statusMsg" class="msg"></div>

  <div id="playerGrid" class="cards"></div>

  <div class="grid2">
    <div class="box">
      <h3>🏆 近 7 日游玩时长排行（04:00 日界线）</h3>
      <div id="rankBox"></div>
    </div>
    <div class="box">
      <h3>📡 状态变更事件时间线</h3>
      <div id="eventBox"></div>
    </div>
  </div>

  <div class="credit">原项目：Maoer233/astrbot_plugin_steam_status_monitor (MIT) · AGY哈基米控制台沙箱版</div>

<script>
let seq = 0;
const pending = new Map();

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
    const reqId = 'stm_' + (++seq);
    pending.set(reqId, resolve);
    window.parent.postMessage({ type: 'hakimi-ext-action', reqId, action, payload }, '*');
  });
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function setMsg(txt) {
  document.getElementById('statusMsg').textContent = txt || '';
}

function render(data) {
  const sel = document.getElementById('groupSel');
  const groups = data.groups || ['default'];
  sel.innerHTML = groups.map((g) => '<option value="' + esc(g) + '"' + (g === data.selectedGroup ? ' selected' : '') + '>' + esc(g) + '</option>').join('');

  const grid = document.getElementById('playerGrid');
  const players = data.players || [];
  if (!players.length) {
    grid.innerHTML = '<div class="empty" style="grid-column:1/-1">当前分组还没有绑定 Steam 玩家，在上方输入 SteamID64 或好友码即可添加~</div>';
  } else {
    grid.innerHTML = players.map((p) => {
      const cls = p.inGame ? 'ingame' : (p.online ? 'online' : 'offline');
      return '<div class="pcard ' + cls + '">'
        + '<div class="phead"><div class="pname" title="' + esc(p.displayName) + '">' + esc(p.displayName) + '</div>'
        + '<button class="danger" data-del="' + esc(p.steamId64) + '">移除</button></div>'
        + '<div class="pstate ' + cls + '">' + esc(p.stateEmoji + ' ' + p.stateLabel) + '</div>'
        + '<div class="pmeta">ID: ' + esc(p.steamId64) + (p.sessionHint ? ' · ' + esc(p.sessionHint) : '') + '</div>'
        + '</div>';
    }).join('');
    grid.querySelectorAll('button[data-del]').forEach((btn) => {
      btn.onclick = async () => {
        const sid = btn.getAttribute('data-del');
        setMsg('正在移除 ' + sid + ' ...');
        const res = await callAction('removePlayer', { groupKey: sel.value, target: sid });
        setMsg(res.ok ? (res.result?.message || '已移除') : ('移除失败：' + res.error));
        await load(sel.value, false);
      };
    });
  }

  const rankBox = document.getElementById('rankBox');
  const ranks = data.ranking || [];
  rankBox.innerHTML = ranks.length
    ? ranks.map((r, i) => '<div class="ev"><b>' + (i + 1) + '. ' + esc(r.name) + '</b> — ' + esc(r.durationLabel) + ' <span class="ev-time">(' + r.sessions + ' 局)</span></div>').join('')
    : '<div class="empty">暂无游玩时长记录，玩家开始并结束游戏后自动计入</div>';

  const evBox = document.getElementById('eventBox');
  const events = data.events || [];
  evBox.innerHTML = events.length
    ? events.map((e) => '<div class="ev"><span class="ev-time">' + esc(e.timeLabel) + '</span>' + esc(e.text) + '</div>').join('')
    : '<div class="empty">暂无状态变更事件</div>';
}

async function load(groupKey, forceRefresh) {
  setMsg(forceRefresh ? '正在向 Steam 拉取最新状态...' : '加载中...');
  const res = await callAction('getRadarState', { groupKey: groupKey || '', refresh: Boolean(forceRefresh) });
  if (res.ok && res.result) {
    render(res.result);
    setMsg(res.result.notice || '状态已同步');
  } else {
    setMsg('加载失败：' + (res.error || '未知错误'));
  }
}

document.getElementById('refreshBtn').onclick = () => load(document.getElementById('groupSel').value, true);
document.getElementById('groupSel').onchange = () => load(document.getElementById('groupSel').value, false);
document.getElementById('addBtn').onclick = async () => {
  const inp = document.getElementById('steamInput').value.trim();
  const alias = document.getElementById('aliasInput').value.trim();
  if (!inp) { setMsg('请先输入 SteamID64、好友码或主页链接'); return; }
  setMsg('正在解析并绑定 Steam 账号...');
  const res = await callAction('addPlayer', { groupKey: document.getElementById('groupSel').value, input: inp, alias });
  if (res.ok && res.result?.ok) {
    document.getElementById('steamInput').value = '';
    document.getElementById('aliasInput').value = '';
    setMsg(res.result.message || '绑定成功');
    await load(document.getElementById('groupSel').value, false);
  } else {
    setMsg('绑定失败：' + (res.result?.error || res.error || '未知错误'));
  }
};

load('', false);
</script>
</body>
</html>`;
}
