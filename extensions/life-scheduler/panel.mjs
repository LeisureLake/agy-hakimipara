/**
 * 拟人化生活日程 · 控制台可视化日程与衣柜面板 (panel.mjs)
 */

export function buildLifePanelHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>拟人化生活日程与衣柜</title>
<style>
  :root {
    --bg: #14121f;
    --card: rgba(30, 27, 46, 0.9);
    --border: rgba(196, 181, 253, 0.22);
    --text: #f1f5f9;
    --muted: #a5a3c4;
    --accent: #c084fc;
    --pink: #f472b6;
    --teal: #5eead4;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 16px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    background: radial-gradient(circle at top right, rgba(192, 132, 252, 0.14), transparent 46%), var(--bg);
    color: var(--text);
    font-size: 13px;
  }
  .head { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
  .title { font-size: 17px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
  .pill { font-size: 11px; padding: 2px 9px; border-radius: 999px; background: rgba(192, 132, 252, 0.16); color: var(--accent); border: 1px solid rgba(192, 132, 252, 0.35); }
  .grid { display: grid; grid-template-columns: 1.2fr 1fr; gap: 12px; }
  @media (max-width: 700px) { .grid { grid-template-columns: 1fr; } }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 14px; margin-bottom: 12px; }
  .card h3 { margin: 0 0 10px 0; font-size: 13px; color: var(--accent); display: flex; justify-content: space-between; align-items: center; }
  .meta-tags { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
  .mtag { padding: 3px 9px; border-radius: 999px; font-size: 11px; background: rgba(244, 114, 182, 0.15); border: 1px solid rgba(244, 114, 182, 0.3); color: #fbcfe8; }
  .mtag.teal { background: rgba(94, 234, 212, 0.14); border-color: rgba(94, 234, 212, 0.3); color: var(--teal); }
  .outfit-box {
    background: rgba(15, 13, 26, 0.72);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 10px;
    margin-bottom: 12px;
    line-height: 1.6;
  }
  .timeline { display: flex; flex-direction: column; gap: 7px; }
  .step {
    display: flex;
    gap: 10px;
    padding: 8px 10px;
    border-radius: 9px;
    background: rgba(15, 13, 26, 0.55);
    border: 1px solid transparent;
  }
  .step.active {
    border-color: rgba(94, 234, 212, 0.5);
    background: rgba(94, 234, 212, 0.1);
  }
  .stime { font-weight: 700; color: var(--teal); min-width: 46px; }
  .form-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
  input, select, textarea, button {
    background: rgba(17, 15, 29, 0.9);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 7px 10px;
    font-size: 12px;
  }
  input { flex: 1; min-width: 120px; }
  button { cursor: pointer; font-weight: 600; }
  button.primary { background: linear-gradient(135deg, #a855f7, #ec4899); border: none; color: #fff; }
  button.sm { padding: 4px 8px; font-size: 11px; }
  .wardrobe-item {
    background: rgba(15, 13, 26, 0.68);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 9px 10px;
    margin-bottom: 8px;
  }
  .w-head { display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 4px; }
  .w-num { font-weight: 700; color: var(--pink); }
  .w-desc { font-size: 12px; color: #cbd5e1; line-height: 1.5; }
  .msg { font-size: 12px; color: var(--teal); min-height: 16px; margin-bottom: 8px; }
  .credit { margin-top: 8px; text-align: right; font-size: 11px; color: var(--muted); }
</style>
</head>
<body>
  <div class="head">
    <div class="title">🗓️ 拟人化生活日程 & 衣柜 <span class="pill">移植自 muyouzhi6</span></div>
    <button class="primary" id="refreshBtn">🔄 刷新状态</button>
  </div>
  <div id="msg" class="msg"></div>

  <div class="grid">
    <div>
      <div class="card">
        <h3>✨ 今日日程与状态 <span id="dateLabel" style="font-size:11px;color:var(--muted)"></span></h3>
        <div id="metaTags" class="meta-tags"></div>
        <div id="outfitBox" class="outfit-box"></div>
        <div id="timeline" class="timeline"></div>
        <div class="form-row">
          <select id="outfitSel"></select>
          <input id="reqInput" placeholder="补充要求（如：下午去喝草莓奶盖）" />
          <button class="primary" id="regenBtn">🎲 重写今日日程</button>
        </div>
      </div>
    </div>

    <div>
      <div class="card">
        <h3>👗 固定编号衣柜</h3>
        <div class="form-row" style="margin-top:0;margin-bottom:10px;">
          <input id="wStyle" placeholder="风格名（如：奶油甜妹风）" style="max-width:130px;" />
          <input id="wDesc" placeholder="服装、鞋袜、发型与配饰描述" />
          <button class="primary" id="addOutfitBtn">➕ 放进衣柜</button>
        </div>
        <div id="wardrobeList" style="max-height:380px;overflow-y:auto;"></div>
      </div>
    </div>
  </div>

  <div class="credit">原项目：muyouzhi6/astrbot_plugin_life_scheduler (MIT) · AGY哈基米控制台沙箱版</div>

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
    const reqId = 'life_' + (++seq);
    pending.set(reqId, resolve);
    window.parent.postMessage({ type: 'hakimi-ext-action', reqId, action, payload }, '*');
  });
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function setMsg(t) { document.getElementById('msg').textContent = t || ''; }

function render(data) {
  const cur = data.today || {};
  document.getElementById('dateLabel').textContent = (cur.date || '') + ' ' + (cur.weekday || '') + ' · ' + (cur.holiday || '');
  document.getElementById('metaTags').innerHTML = [
    '<span class="mtag">主题：' + esc(cur.dailyTheme || '') + '</span>',
    '<span class="mtag">色彩：' + esc(cur.moodColor || '') + '</span>',
    '<span class="mtag">类型：' + esc(cur.scheduleType || '') + '</span>',
    '<span class="mtag teal">当前：' + esc(data.currentActivity || '自由活动中') + '</span>',
  ].join('');
  document.getElementById('outfitBox').innerHTML = '<b>👗 今日穿搭（穿搭' + esc(cur.outfitNum || 1) + '）：</b>' + esc(cur.outfit || '');

  const tl = document.getElementById('timeline');
  const acts = data.activities || [];
  tl.innerHTML = acts.map((a) => '<div class="step' + (a.isCurrent ? ' active' : '') + '"><div class="stime">' + esc(a.timeLabel) + '</div><div>' + esc(a.text) + '</div></div>').join('');

  const wardrobe = data.wardrobe || [];
  document.getElementById('outfitSel').innerHTML = '<option value="">随机穿搭</option>'
    + wardrobe.map((w) => '<option value="' + w.num + '">穿搭' + w.num + ' · ' + esc(w.style || '自定义') + '</option>').join('');

  const wBox = document.getElementById('wardrobeList');
  wBox.innerHTML = wardrobe.map((w) => '<div class="wardrobe-item">'
    + '<div class="w-head"><span class="w-num">穿搭' + w.num + ' · ' + esc(w.style || '自定义') + '</span>'
    + '<div style="display:flex;gap:5px;">'
    + '<button class="sm" data-wear="' + w.num + '">今日穿这套</button>'
    + '<button class="sm" data-del="' + w.num + '" style="color:#fda4af;">删除</button>'
    + '</div></div>'
    + '<div class="w-desc">' + esc(w.description) + '</div></div>').join('');

  wBox.querySelectorAll('button[data-wear]').forEach((b) => {
    b.onclick = async () => {
      const num = Number(b.getAttribute('data-wear'));
      await callAction('regenerateToday', { outfitNum: num, requirement: '' });
      setMsg('已切换为穿搭' + num + ' 并重写今日日程');
      await load();
    };
  });
  wBox.querySelectorAll('button[data-del]').forEach((b) => {
    b.onclick = async () => {
      const num = Number(b.getAttribute('data-del'));
      const res = await callAction('deleteOutfit', { num });
      setMsg(res.result?.message || '已处理');
      await load();
    };
  });
}

async function load() {
  const res = await callAction('getState', {});
  if (res.ok && res.result) render(res.result);
  else setMsg('加载失败：' + (res.error || '未知错误'));
}

document.getElementById('refreshBtn').onclick = load;
document.getElementById('regenBtn').onclick = async () => {
  const numVal = document.getElementById('outfitSel').value;
  const req = document.getElementById('reqInput').value.trim();
  const res = await callAction('regenerateToday', { outfitNum: numVal ? Number(numVal) : null, requirement: req });
  if (res.ok) {
    document.getElementById('reqInput').value = '';
    setMsg('✨ 已重新生成今日穿搭与日程！');
    await load();
  }
};
document.getElementById('addOutfitBtn').onclick = async () => {
  const style = document.getElementById('wStyle').value.trim();
  const desc = document.getElementById('wDesc').value.trim();
  if (!desc) { setMsg('请填写穿搭描述'); return; }
  const res = await callAction('addOutfit', { style, description: desc });
  if (res.ok && res.result?.ok) {
    document.getElementById('wStyle').value = '';
    document.getElementById('wDesc').value = '';
    setMsg(res.result.message);
    await load();
  }
};

load();
</script>
</body>
</html>`;
}
