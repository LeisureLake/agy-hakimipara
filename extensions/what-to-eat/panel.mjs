/**
 * 是啊，吃什么 · 控制台交互抽签与菜单管理面板 (panel.mjs)
 */

export function buildEatPanelHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>是啊，吃什么 · 干饭面板</title>
<style>
  :root {
    --bg: #17131d;
    --card: rgba(34, 28, 43, 0.9);
    --border: rgba(251, 191, 36, 0.22);
    --text: #f8fafc;
    --muted: #b8adc9;
    --warm: #fb923c;
    --gold: #fbbf24;
    --rose: #fb7185;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 16px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    background: radial-gradient(circle at top left, rgba(251, 146, 60, 0.14), transparent 45%), var(--bg);
    color: var(--text);
    font-size: 13px;
  }
  .head { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
  .title { font-size: 17px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
  .pill { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: rgba(251, 146, 60, 0.16); color: var(--warm); border: 1px solid rgba(251, 146, 60, 0.35); }
  .hero {
    background: linear-gradient(135deg, rgba(251, 146, 60, 0.18), rgba(244, 114, 182, 0.12));
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 18px;
    text-align: center;
    margin-bottom: 14px;
  }
  .result { font-size: 26px; font-weight: 800; color: var(--gold); min-height: 36px; margin: 8px 0; }
  .sub { font-size: 12px; color: var(--muted); margin-bottom: 12px; }
  button {
    background: rgba(51, 41, 66, 0.9);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 9px;
    padding: 8px 14px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }
  button.spin {
    background: linear-gradient(135deg, #f97316, #ec4899);
    border: none;
    color: #fff;
    font-size: 14px;
    padding: 10px 22px;
  }
  select, input {
    background: rgba(20, 16, 28, 0.9);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 7px 10px;
    font-size: 12px;
  }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  @media (max-width: 640px) { .grid { grid-template-columns: 1fr; } }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 12px; }
  .card h3 { margin: 0 0 8px 0; font-size: 13px; color: var(--warm); }
  .row { display: flex; gap: 6px; margin-bottom: 10px; }
  .row input { flex: 1; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; max-height: 180px; overflow-y: auto; }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 9px;
    border-radius: 999px;
    background: rgba(251, 191, 36, 0.12);
    border: 1px solid rgba(251, 191, 36, 0.25);
    font-size: 12px;
  }
  .chip.dislike { background: rgba(251, 113, 133, 0.14); border-color: rgba(251, 113, 133, 0.35); color: #fecdd3; }
  .chip button { padding: 0 4px; border: none; background: transparent; color: var(--rose); font-size: 12px; }
  .stats { display: flex; justify-content: center; gap: 18px; margin-top: 10px; font-size: 12px; color: var(--muted); }
  .credit { margin-top: 12px; text-align: right; font-size: 11px; color: var(--muted); }
</style>
</head>
<body>
  <div class="head">
    <div class="title">🍜 是啊，吃什么 · 干饭决策面板 <span class="pill">移植自 C₂₂H₂₅NO₆</span></div>
    <select id="groupSel"></select>
  </div>

  <div class="hero">
    <div style="font-size:12px;color:var(--muted);">今日灵魂发问：今天到底吃点啥？</div>
    <div id="pickResult" class="result">点击下方按钮开抽！</div>
    <div id="pickSub" class="sub">当前美食库加载中...</div>
    <button class="spin" id="spinBtn">🎲 帮我决定吃什么</button>
    <div class="stats" id="statsBar"></div>
  </div>

  <div class="grid">
    <div class="card">
      <h3>➕ 群自定义加菜</h3>
      <div class="row">
        <input id="addInput" placeholder="输入想加的菜名（逗号可填多个）" />
        <button id="addBtn">加入</button>
      </div>
      <div id="customChips" class="chips"></div>
    </div>
    <div class="card">
      <h3>🚫 忌口屏蔽名单</h3>
      <div class="row">
        <input id="dislikeInput" placeholder="输入不想被推荐的菜名" />
        <button id="dislikeBtn">屏蔽</button>
      </div>
      <div id="dislikeChips" class="chips"></div>
    </div>
  </div>

  <div class="credit">原项目：Sisyphbaous-DT-Project/astrbot_plugin_what_to_eat (MIT) · AGY哈基米控制台沙箱版</div>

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
    const reqId = 'eat_' + (++seq);
    pending.set(reqId, resolve);
    window.parent.postMessage({ type: 'hakimi-ext-action', reqId, action, payload }, '*');
  });
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function render(data) {
  const sel = document.getElementById('groupSel');
  const groups = data.groups || ['default'];
  sel.innerHTML = groups.map((g) => '<option value="' + esc(g) + '"' + (g === data.selectedGroup ? ' selected' : '') + '>' + esc(g) + '</option>').join('');
  document.getElementById('pickSub').textContent = '生效美食库共 ' + (data.poolCount || 0) + ' 道（内置 50 + 自定义 ' + (data.customFoods?.length || 0) + ' - 忌口 ' + (data.dislikes?.length || 0) + '）';
  document.getElementById('statsBar').textContent = '累计推荐 ' + (data.stats?.recommendCount || 0) + ' 次 · 灵魂复读 ' + (data.stats?.echoCount || 0) + ' 次';

  const customBox = document.getElementById('customChips');
  const custom = data.customFoods || [];
  customBox.innerHTML = custom.length
    ? custom.map((f) => '<span class="chip">' + esc(f) + '<button data-del-custom="' + esc(f) + '">×</button></span>').join('')
    : '<span style="color:var(--muted)">暂无自定义加菜</span>';

  const dislikeBox = document.getElementById('dislikeChips');
  const dislikes = data.dislikes || [];
  dislikeBox.innerHTML = dislikes.length
    ? dislikes.map((f) => '<span class="chip dislike">' + esc(f) + '<button data-del-dislike="' + esc(f) + '">×</button></span>').join('')
    : '<span style="color:var(--muted)">暂无忌口屏蔽</span>';

  customBox.querySelectorAll('button[data-del-custom]').forEach((b) => {
    b.onclick = async () => {
      await callAction('mutateMenu', { groupKey: sel.value, op: 'removeCustom', items: [b.getAttribute('data-del-custom')] });
      await load(sel.value);
    };
  });
  dislikeBox.querySelectorAll('button[data-del-dislike]').forEach((b) => {
    b.onclick = async () => {
      await callAction('mutateMenu', { groupKey: sel.value, op: 'removeDislike', items: [b.getAttribute('data-del-dislike')] });
      await load(sel.value);
    };
  });
}

async function load(groupKey) {
  const res = await callAction('getMenuState', { groupKey: groupKey || '' });
  if (res.ok && res.result) render(res.result);
}

document.getElementById('groupSel').onchange = () => load(document.getElementById('groupSel').value);
document.getElementById('spinBtn').onclick = async () => {
  const g = document.getElementById('groupSel').value;
  const res = await callAction('spinPick', { groupKey: g });
  if (res.ok && res.result) {
    document.getElementById('pickResult').textContent = '🍽️ ' + (res.result.food || '是啊，吃什么');
    document.getElementById('pickSub').textContent = res.result.reply || '';
    await load(g);
  }
};
document.getElementById('addBtn').onclick = async () => {
  const inp = document.getElementById('addInput');
  const items = inp.value.split(/[,，、\\s]+/).map((s) => s.trim()).filter(Boolean);
  if (!items.length) return;
  await callAction('mutateMenu', { groupKey: document.getElementById('groupSel').value, op: 'addCustom', items });
  inp.value = '';
  await load(document.getElementById('groupSel').value);
};
document.getElementById('dislikeBtn').onclick = async () => {
  const inp = document.getElementById('dislikeInput');
  const items = inp.value.split(/[,，、\\s]+/).map((s) => s.trim()).filter(Boolean);
  if (!items.length) return;
  await callAction('mutateMenu', { groupKey: document.getElementById('groupSel').value, op: 'addDislike', items });
  inp.value = '';
  await load(document.getElementById('groupSel').value);
};

load('');
</script>
</body>
</html>`;
}
