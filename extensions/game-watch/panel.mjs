export function buildPanelHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  :root {
    color-scheme: light dark;
    --bg: #f6f8fb;
    --card: #ffffff;
    --border: rgba(15, 23, 42, 0.09);
    --text: #0f172a;
    --muted: #64748b;
    --accent: #2563eb;
    --accent-soft: rgba(37, 99, 235, 0.12);
    --ok: #16a34a;
    --ok-soft: rgba(22, 163, 74, 0.12);
    --warn: #d97706;
    --warn-soft: rgba(217, 119, 6, 0.14);
    --chip: #f1f5f9;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0f141c;
      --card: #171e29;
      --border: rgba(255, 255, 255, 0.09);
      --text: #e2e8f0;
      --muted: #94a3b8;
      --accent: #3b82f6;
      --accent-soft: rgba(59, 130, 246, 0.18);
      --ok: #22c55e;
      --ok-soft: rgba(34, 197, 94, 0.16);
      --warn: #f59e0b;
      --warn-soft: rgba(245, 158, 11, 0.18);
      --chip: #222c3c;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 12px;
    font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    background: var(--bg);
    color: var(--text);
  }
  .top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 12px 14px;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 12px;
    margin-bottom: 10px;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 10px;
    border-radius: 999px;
    font-weight: 600;
    font-size: 12px;
  }
  .badge.ok { background: var(--ok-soft); color: var(--ok); }
  .badge.warn { background: var(--warn-soft); color: var(--warn); }
  .sub { color: var(--muted); font-size: 12px; margin-top: 3px; }
  .btns { display: flex; gap: 8px; flex-wrap: wrap; }
  button.btn {
    border: 1px solid var(--border);
    background: var(--chip);
    color: var(--text);
    padding: 6px 11px;
    border-radius: 8px;
    font-size: 12px;
    cursor: pointer;
    font-weight: 500;
  }
  button.btn:hover { border-color: var(--accent); }
  button.btn:disabled { opacity: 0.55; cursor: default; }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(290px, 1fr));
    gap: 10px;
    margin-bottom: 10px;
  }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 12px 14px;
  }
  .card h4 {
    margin: 0 0 8px 0;
    font-size: 13px;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 7px 0;
    border-top: 1px solid var(--border);
  }
  .row:first-of-type { border-top: none; padding-top: 2px; }
  .lbl { font-weight: 500; }
  .hint { color: var(--muted); font-size: 11.5px; margin-top: 1px; }
  .sw {
    position: relative;
    display: inline-block;
    width: 38px;
    height: 22px;
    flex-shrink: 0;
  }
  .sw input { opacity: 0; width: 0; height: 0; }
  .sl {
    position: absolute;
    inset: 0;
    cursor: pointer;
    background: rgba(148, 163, 184, 0.45);
    border-radius: 999px;
    transition: 0.18s;
  }
  .sl:before {
    content: "";
    position: absolute;
    height: 16px;
    width: 16px;
    left: 3px;
    bottom: 3px;
    background: #fff;
    border-radius: 50%;
    transition: 0.18s;
  }
  .sw input:checked + .sl { background: var(--accent); }
  .sw input:checked + .sl:before { transform: translateX(16px); }
  .modes { display: flex; gap: 6px; flex-wrap: wrap; margin: 6px 0 8px; }
  .mode-btn {
    flex: 1;
    min-width: 84px;
    padding: 7px 8px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--chip);
    color: var(--text);
    cursor: pointer;
    text-align: center;
    font-size: 12px;
  }
  .mode-btn.active {
    border-color: var(--accent);
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
  }
  .meter { margin-top: 6px; }
  .meter-head { display: flex; justify-content: space-between; font-size: 12px; color: var(--muted); }
  .bar { height: 6px; background: var(--chip); border-radius: 99px; overflow: hidden; margin-top: 3px; }
  .fill { height: 100%; background: var(--accent); border-radius: 99px; }
  .chips { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 5px; }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    background: var(--chip);
    border: 1px solid var(--border);
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11.5px;
  }
  .chip button {
    border: none;
    background: none;
    color: var(--muted);
    cursor: pointer;
    padding: 0 2px;
    font-size: 13px;
    line-height: 1;
  }
  .chip button:hover { color: #ef4444; }
  .news-item {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 0;
    border-top: 1px solid var(--border);
    font-size: 12px;
  }
  .news-item:first-child { border-top: none; }
  .tag {
    display: inline-block;
    padding: 1px 6px;
    border-radius: 4px;
    font-size: 11px;
    background: var(--accent-soft);
    color: var(--accent);
    margin-right: 5px;
  }
  .toast { font-size: 12px; color: var(--accent); min-height: 18px; }
</style>
</head>
<body>
  <div id="app">正在加载开关控制台…</div>
<script>
  let seq = 0;
  const pending = new Map();
  window.addEventListener('message', (ev) => {
    const d = ev.data || {};
    if (d.type === 'hakimi-ext-result' && pending.has(d.reqId)) {
      pending.get(d.reqId)(d);
      pending.delete(d.reqId);
    }
  });
  function call(action, payload = {}) {
    return new Promise((resolve) => {
      const reqId = 'gw_' + (++seq);
      pending.set(reqId, resolve);
      window.parent.postMessage({ type: 'hakimi-ext-action', reqId, action, payload }, '*');
    });
  }
  function resize() {
    const h = Math.max(360, Math.min(1180, document.body.scrollHeight + 16));
    window.parent.postMessage({ type: 'hakimi-ext-resize', height: h }, '*');
  }
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  let state = null;
  let toastMsg = '';

  async function update(payload, msg = '已更新生效') {
    toastMsg = '正在保存…';
    render();
    const r = await call('panelUpdate', payload);
    if (r && r.ok && r.result) {
      state = r.result;
      toastMsg = r.result.toast || msg;
    } else {
      toastMsg = '操作失败：' + (r?.error || '未知错误');
    }
    render();
  }

  function swHtml(id, checked, disabled = false) {
    return '<label class="sw"><input type="checkbox" data-sw="' + esc(id) + '"' +
      (checked ? ' checked' : '') + (disabled ? ' disabled' : '') + '><span class="sl"></span></label>';
  }

  function render() {
    const root = document.getElementById('app');
    if (!state) {
      root.textContent = '正在读取云端状态…';
      return;
    }
    const c = state.controls;
    const u = state.usage;
    const p = state.preset;
    const statusBadge = !c.enabled
      ? '<span class="badge warn">已暂停全部跟进</span>'
      : (c.tellCat
        ? '<span class="badge ok">云端运行中 · 猫猫顺口提模式</span>'
        : '<span class="badge warn">云端运行中 · 仅后台预览（不往群里提）</span>');

    const coreRows = [
      ['core:enabled', '话题跟进总开关', '关闭后暂停记录、抓取、告诉猫猫和查询工具', c.enabled, false],
      ['core:tellCat', '悄悄告诉猫猫（顺口提）', '开：猫猫发言时用自己的话纯文字顺口提；关：只生成后台预览', c.tellCat, !c.enabled],
      ['core:autoTrack', '自动从群聊记新话题', '开：2 人聊到或喊基米盯即关注；关：锁定现有列表不再新增', c.autoTrack, !c.enabled],
      ['core:wakeHint', '群友追问时提示查进展', '群友问「修了吗 / 有后续吗」时提醒猫猫按需查一次', c.wakeHint, !c.enabled || !c.mcpQuery],
      ['core:mcpQuery', '允许猫猫主动查工具（MCP）', '控制 topic_news 与 game_news 两个查询工具总开关', c.mcpQuery, !c.enabled],
    ].map(([id, title, desc, val, dis]) =>
      '<div class="row"><div><div class="lbl">' + esc(title) + '</div><div class="hint">' + esc(desc) + '</div></div>' + swHtml(id, val, dis) + '</div>'
    ).join('');

    const groupRows = state.groups.map((g) => {
      const chips = g.topics.length
        ? '<div class="chips">' + g.topics.map((t) =>
            '<span class="chip">' + esc(t.label) +
            '<button type="button" title="移除该关注话题" data-rm-hash="' + esc(g.hash) + '" data-rm-word="' + esc(t.word) + '">×</button></span>'
          ).join('') + '</div>'
        : '<div class="hint">暂无关注话题（群友聊起或设必盯词后自动出现）</div>';
      return '<div class="row" style="align-items:flex-start"><div style="flex:1"><div class="lbl">' + esc(g.label) +
        '</div>' + chips + '</div>' + swHtml('grp:' + g.key, g.on, !c.enabled) + '</div>';
    }).join('');

    const srcRows = state.sources.map((s) =>
      '<div class="row"><div><div class="lbl">' + esc(s.label) + ' <span class="hint">(' + esc(s.note) + ')</span></div>' +
      '<div class="hint">' + esc(s.healthText) + '</div></div>' + swHtml('src:' + s.id, s.on, !c.enabled) + '</div>'
    ).join('');

    const modeBtns = state.presets.map((m) =>
      '<button type="button" class="mode-btn' + (c.quotaMode === m.key ? ' active' : '') + '" data-mode="' + esc(m.key) + '">' +
      esc(m.label) + '</button>'
    ).join('');

    const meter = (label, used, max) => {
      const pct = max > 0 ? Math.min(100, Math.round((used / max) * 100)) : 0;
      return '<div class="meter"><div class="meter-head"><span>' + esc(label) + '</span><span>' + used + ' / ' + max + ' 次</span></div>' +
        '<div class="bar"><div class="fill" style="width:' + pct + '%"></div></div></div>';
    };

    const newsHtml = state.recentItems.length
      ? state.recentItems.map((it) =>
          '<div class="news-item"><div style="flex:1"><span class="tag">' + esc(it.groupLabel) + ' · ' + esc(it.topic) + '</span>' +
          '<strong>' + esc(it.title) + '</strong> <span class="hint">(' + esc(it.source) + ' · ' + esc(it.statusText) + ')</span></div>' +
          (it.canSkip ? '<button type="button" class="btn" data-skip-kind="' + esc(it.kind) + '" data-skip-url="' + esc(it.url) + '">跳过不提</button>' : '') +
          '</div>'
        ).join('')
      : '<div class="hint">当前没有待告诉基米的新消息。等关注话题出了新报道或官方补丁公告后会显示在这里。</div>';

    root.innerHTML =
      '<div class="top"><div>' + statusBadge +
      '<div class="sub">' + esc(state.healthLine) + ' · 主人私聊猫猫发 <code>/跟进</code> 也可 0-Token 远程开关</div>' +
      (toastMsg ? '<div class="toast">' + esc(toastMsg) + '</div>' : '') +
      '</div><div class="btns">' +
      '<button type="button" class="btn" id="btnRefresh">立即检查来源</button>' +
      '<button type="button" class="btn" id="btnResetQuota">清零今日计数</button>' +
      '</div></div>' +
      '<div class="grid">' +
        '<div class="card"><h4>核心行为开关</h4>' + coreRows + '</div>' +
        '<div class="card"><h4>分群生效开关与话题管理</h4>' + groupRows + '</div>' +
        '<div class="card"><h4>新闻与游戏公告来源开关</h4>' + srcRows + '</div>' +
        '<div class="card"><h4>额度保护档位（后台识别 0 Token）</h4>' +
          '<div class="modes">' + modeBtns + '</div>' +
          '<div class="hint">' + esc(p.desc) + '</div>' +
          meter('今日悄悄告诉猫猫（顺口提）', u.tell, p.tellPerDay) +
          meter('今日群友追问提示', u.hint, p.hintPerDay) +
          meter('今日 MCP 工具主动查询', u.mcp, p.mcpPerDay) +
        '</div>' +
      '</div>' +
      '<div class="card"><h4>近期匹配动态与待告诉猫猫队列</h4>' + newsHtml + '</div>';

    root.querySelectorAll('[data-sw]').forEach((el) => {
      el.addEventListener('change', () => {
        const [kind, key] = el.dataset.sw.split(':');
        const val = el.checked;
        if (kind === 'core') update({ patch: { [key]: val } });
        else if (kind === 'grp') update({ patch: { groupOn: { [key]: val } } });
        else if (kind === 'src') update({ patch: { sourceOn: { [key]: val } } });
      });
    });
    root.querySelectorAll('[data-mode]').forEach((el) => {
      el.addEventListener('click', () => update({ patch: { quotaMode: el.dataset.mode } }, '已切换额度档位'));
    });
    root.querySelectorAll('[data-rm-word]').forEach((el) => {
      el.addEventListener('click', () => update({ removeTopic: { hash: el.dataset.rmHash, word: el.dataset.rmWord } }, '已移除话题'));
    });
    root.querySelectorAll('[data-skip-url]').forEach((el) => {
      el.addEventListener('click', () => update({ skipItem: { kind: el.dataset.skipKind, url: el.dataset.skipUrl } }, '已设为跳过不提'));
    });
    document.getElementById('btnRefresh')?.addEventListener('click', () => update({ forceRefresh: true }, '已触发来源刷新'));
    document.getElementById('btnResetQuota')?.addEventListener('click', () => update({ resetLimits: true }, '今日限额计数已清零'));
    resize();
  }

  (async () => {
    const r = await call('panelState');
    if (r && r.ok && r.result) state = r.result;
    render();
  })();
<\/script>
</body>
</html>`;
}
