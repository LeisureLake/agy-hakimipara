/**
 * 高颜值群聊战绩长图 HTML/CSS + SVG 海报生成器
 * 支持三套视觉主题：
 * - editorial（复古报刊风，默认）
 * - cyber（深色赛博霓虹）
 * - magazine（极简现代杂志）
 */

const THEMES = {
  editorial: {
    label: '报刊典藏版',
    bg: '#f5f0e6',
    paper: '#fcf9f2',
    ink: '#1f1a17',
    muted: '#6d6259',
    line: '#d9ccb8',
    accent: '#b83b2a',
    accentSoft: '#f6dfd9',
    accent2: '#2d5a7b',
    barBg: '#ebe2d3',
    barGrad: 'linear-gradient(90deg, #b83b2a, #d97736)',
    bar2Grad: 'linear-gradient(90deg, #2d5a7b, #4c89a8)',
    chipBg: '#efe6d8',
    chipInk: '#3d2e24',
    quoteBg: '#f6efe3',
    fontHead: '"Songti SC", "STSong", "SimSun", Georgia, serif',
    fontBody: '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif',
  },
  cyber: {
    label: '赛博夜航版',
    bg: '#0b1020',
    paper: '#121933',
    ink: '#ecf3ff',
    muted: '#8ea2c8',
    line: '#27345e',
    accent: '#38bdf8',
    accentSoft: 'rgba(56,189,248,0.16)',
    accent2: '#a855f7',
    barBg: '#1c264a',
    barGrad: 'linear-gradient(90deg, #38bdf8, #818cf8)',
    bar2Grad: 'linear-gradient(90deg, #c084fc, #f472b6)',
    chipBg: '#1b274d',
    chipInk: '#bae6fd',
    quoteBg: '#172040',
    fontHead: '"Microsoft YaHei", "PingFang SC", sans-serif',
    fontBody: '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif',
  },
  magazine: {
    label: '极简画报版',
    bg: '#eef2f6',
    paper: '#ffffff',
    ink: '#18181b',
    muted: '#64748b',
    line: '#e2e8f0',
    accent: '#2563eb',
    accentSoft: '#dbeafe',
    accent2: '#0f766e',
    barBg: '#f1f5f9',
    barGrad: 'linear-gradient(90deg, #2563eb, #60a5fa)',
    bar2Grad: 'linear-gradient(90deg, #0d9488, #2dd4bf)',
    chipBg: '#f1f5f9',
    chipInk: '#334155',
    quoteBg: '#f8fafc',
    fontHead: '"Microsoft YaHei", "PingFang SC", sans-serif',
    fontBody: '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif',
  },
};

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtNum(n) {
  const v = Number(n) || 0;
  if (v >= 10000) return `${(v / 10000).toFixed(1)}w`;
  return v.toLocaleString('en-US');
}

function renderHourlySvg(hourlyDist, peakHour, t) {
  const arr = Array.isArray(hourlyDist) && hourlyDist.length === 24 ? hourlyDist : new Array(24).fill(0);
  const maxVal = Math.max(1, ...arr);
  const W = 676;
  const H = 132;
  const padB = 24;
  const chartH = H - padB - 14;
  const barW = 20;
  const gap = 8;
  const bars = arr.map((cnt, h) => {
    const bh = Math.max(3, Math.round((cnt / maxVal) * chartH));
    const x = 6 + h * (barW + gap);
    const y = 14 + (chartH - bh);
    const isPeak = peakHour === h && cnt > 0;
    const isNight = h >= 0 && h <= 4;
    const fill = isPeak ? t.accent : isNight ? t.accent2 : t.muted;
    const opacity = isPeak ? '1' : cnt > 0 ? '0.68' : '0.18';
    const label = h % 3 === 0 ? `<text x="${x + barW / 2}" y="${H - 6}" text-anchor="middle" font-size="10" fill="${t.muted}">${String(h).padStart(2, '0')}</text>` : '';
    const peakTag = isPeak ? `<text x="${x + barW / 2}" y="${Math.max(11, y - 4)}" text-anchor="middle" font-size="10" font-weight="700" fill="${t.accent}">${cnt}</text>` : '';
    return `<rect x="${x}" y="${y}" width="${barW}" height="${bh}" rx="4" fill="${fill}" opacity="${opacity}" />${peakTag}${label}`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" xmlns="http://www.w3.org/2000/svg">${bars}</svg>`;
}

function renderMonthlySvg(monthlyDist, t) {
  if (!Array.isArray(monthlyDist) || monthlyDist.length < 2) return '';
  const W = 676;
  const H = 128;
  const padL = 22;
  const padR = 22;
  const padT = 22;
  const padB = 26;
  const maxVal = Math.max(1, ...monthlyDist.map((m) => m.count));
  const stepX = (W - padL - padR) / Math.max(1, monthlyDist.length - 1);
  const pts = monthlyDist.map((m, i) => {
    const x = padL + i * stepX;
    const y = padT + (H - padT - padB) * (1 - m.count / maxVal);
    return { x, y, label: m.label.slice(5), count: m.count };
  });
  const poly = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const area = `${pts[0].x.toFixed(1)},${H - padB} ${poly} ${pts[pts.length - 1].x.toFixed(1)},${H - padB}`;
  const dots = pts.map((p) =>
    `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" fill="${t.paper}" stroke="${t.accent}" stroke-width="2.5" />` +
    `<text x="${p.x.toFixed(1)}" y="${Math.max(13, p.y - 9).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="600" fill="${t.ink}">${fmtNum(p.count)}</text>` +
    `<text x="${p.x.toFixed(1)}" y="${H - 7}" text-anchor="middle" font-size="10" fill="${t.muted}">${esc(p.label)}月</text>`
  ).join('');
  return `
  <div class="card">
    <div class="sec-head"><span>月度活跃轨迹</span><small>MONTHLY PULSE</small></div>
    <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" xmlns="http://www.w3.org/2000/svg">
      <polygon points="${area}" fill="${t.accent}" opacity="0.13" />
      <polyline points="${poly}" fill="none" stroke="${t.accent}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />
      ${dots}
    </svg>
  </div>`;
}

function renderHotTopics(hotTopics, t) {
  if (!Array.isArray(hotTopics) || !hotTopics.length) return '';
  return `
  <div class="card">
    <div class="sec-head"><span>🔥 热门话题聚焦</span><small>HOT DISCUSSIONS</small></div>
    <div class="topic-list">
      ${hotTopics.slice(0, 5).map((tp, i) => `
        <div class="topic-item">
          <div class="topic-top">
            <div class="topic-title-wrap">
              <span class="topic-idx">#${i + 1}</span>
              <span class="topic-title">${esc(tp.title)}</span>
            </div>
            <span class="topic-meta">${esc(tp.timeTag || '')} · ${tp.participants}人参与 · ${tp.msgCount}条</span>
          </div>
          ${tp.sample ? `<div class="topic-sample">“${esc(tp.sample)}”</div>` : ''}
        </div>
      `).join('')}
    </div>
  </div>`;
}

function renderGoldenQuotes(goldenQuotes, t) {
  if (!Array.isArray(goldenQuotes) || !goldenQuotes.length) return '';
  return `
  <div class="card">
    <div class="sec-head"><span>📜 群聊圣经 · 名场面</span><small>MEMORABLE QUOTES</small></div>
    <div class="quotes">
      ${goldenQuotes.slice(0, 4).map((q) => `
        <div class="quote-card">
          <div class="quote-body">“${esc(q.quote)}”</div>
          <div class="quote-foot">
            <span>—— ${esc(q.speaker)}</span>
            <span class="quote-react">🔥 引发 ${q.reactions} 位群友爆笑/共鸣</span>
          </div>
        </div>
      `).join('')}
    </div>
  </div>`;
}

function renderTopPairs(topPairs) {
  if (!Array.isArray(topPairs) || !topPairs.length) return '';
  return `
  <div class="card">
    <div class="sec-head"><span>🤝 最佳捧哏搭档</span><small>DYNAMIC DUOS</small></div>
    <div class="pair-grid">
      ${topPairs.slice(0, 3).map((p, i) => `
        <div class="pair-item">
          <div class="pair-rank">CP #${i + 1}</div>
          <div class="pair-names">${esc(p.a)} <span class="pair-amp">×</span> ${esc(p.b)}</div>
          <div class="pair-cnt">高频接话 ${p.count} 回合</div>
        </div>
      `).join('')}
    </div>
  </div>`;
}

function renderAwards(awards, t) {
  const cards = [];
  if (awards?.nightOwl) {
    cards.push({ icon: '🦉', title: '午夜电台', name: awards.nightOwl.name, desc: `00–05 点发言 ${awards.nightOwl.count} 条` });
  }
  if (awards?.earlyBird) {
    cards.push({ icon: '🌅', title: '早八战神', name: awards.earlyBird.name, desc: `05–09 点发言 ${awards.earlyBird.count} 条` });
  }
  if (awards?.questioner) {
    cards.push({ icon: '❓', title: '十万个为什么', name: awards.questioner.name, desc: `累计提问 ${awards.questioner.count} 次` });
  }
  if (awards?.longWriter) {
    cards.push({ icon: '📝', title: '论文大师', name: awards.longWriter.name, desc: `均字数 ${awards.longWriter.avgChars} 字 (${awards.longWriter.count}条)` });
  }
  if (awards?.repeater) {
    cards.push({ icon: '🔁', title: '年度复读圣经', name: `「${awards.repeater.phrase}」`, desc: `全群复读 ${awards.repeater.count} 次` });
  }
  if (!cards.length) return '';
  return `
  <div class="card">
    <div class="sec-head"><span>群聊趣味奖项</span><small>SPECIAL AWARDS</small></div>
    <div class="award-grid">
      ${cards.map((c) => `
        <div class="award-item">
          <div class="award-top"><span class="award-ico">${c.icon}</span><span class="award-tag">${esc(c.title)}</span></div>
          <div class="award-name">${esc(c.name)}</div>
          <div class="award-desc">${esc(c.desc)}</div>
        </div>
      `).join('')}
    </div>
  </div>`;
}

export function buildRecapPosterHtml({ stats, win, themeName = 'editorial', generatedAt = '' }) {
  const t = THEMES[themeName] || THEMES.editorial;
  const topMembers = Array.isArray(stats.topMembers) ? stats.topMembers : [];
  const maxMemberCnt = Math.max(1, ...topMembers.map((m) => m.count || 0));
  const topChars = Array.isArray(stats.topCharMembers) ? stats.topCharMembers.slice(0, 5) : [];
  const maxCharCnt = Math.max(1, ...topChars.map((m) => m.chars || 0));
  const totalMsgs = Math.max(1, Number(stats.totalMessages) || 1);
  const peakText = stats.peakHour !== null && stats.peakHour !== undefined
    ? `${String(stats.peakHour).padStart(2, '0')}:00 黄金档`
    : '全天均衡';

  const wordChips = [
    ...(stats.slangs || []).map((w) => ({ word: w, kind: 'slang' })),
    ...(stats.topWords || []).map((w) => ({ word: `${w.word} ×${w.count}`, kind: 'hot' })),
  ].slice(0, 18);

  const stamp = generatedAt || new Date().toLocaleDateString('zh-CN');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 760px;
    background: ${t.bg};
    color: ${t.ink};
    font-family: ${t.fontBody};
    padding: 24px;
    -webkit-font-smoothing: antialiased;
  }
  .sheet {
    background: ${t.paper};
    border: 1.5px solid ${t.line};
    border-radius: 20px;
    padding: 28px;
    box-shadow: 0 18px 40px rgba(0,0,0,0.08);
  }
  .masthead {
    border-bottom: 2px solid ${t.ink};
    padding-bottom: 16px;
    margin-bottom: 18px;
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 12px;
  }
  .eyebrow {
    font-size: 11px;
    letter-spacing: 2.2px;
    color: ${t.accent};
    font-weight: 700;
    margin-bottom: 6px;
  }
  h1 {
    font-family: ${t.fontHead};
    font-size: 30px;
    line-height: 1.18;
    font-weight: 800;
  }
  .meta-right {
    text-align: right;
    font-size: 12px;
    color: ${t.muted};
    line-height: 1.6;
  }
  .theme-pill {
    display: inline-block;
    padding: 2px 9px;
    border-radius: 999px;
    background: ${t.accentSoft};
    color: ${t.accent};
    font-weight: 700;
    font-size: 11px;
    margin-bottom: 4px;
  }
  .kpi-row {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 12px;
    margin-bottom: 18px;
  }
  .kpi {
    border: 1px solid ${t.line};
    border-radius: 14px;
    padding: 12px 14px;
    background: ${t.quoteBg};
  }
  .kpi-label { font-size: 11px; color: ${t.muted}; margin-bottom: 4px; }
  .kpi-val { font-size: 22px; font-weight: 800; color: ${t.ink}; letter-spacing: -0.5px; }
  .kpi-sub { font-size: 11px; color: ${t.accent}; margin-top: 2px; font-weight: 600; }
  .card {
    border: 1px solid ${t.line};
    border-radius: 16px;
    padding: 16px 18px;
    margin-bottom: 16px;
  }
  .sec-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    margin-bottom: 12px;
    padding-bottom: 8px;
    border-bottom: 1px dashed ${t.line};
  }
  .sec-head span { font-size: 16px; font-weight: 800; }
  .sec-head small { font-size: 11px; letter-spacing: 1.4px; color: ${t.muted}; font-weight: 600; }
  .rank-list { display: flex; flex-direction: column; gap: 10px; }
  .rank-row { display: grid; grid-template-columns: 32px 1fr auto; align-items: center; gap: 10px; }
  .rank-num {
    width: 28px; height: 28px; border-radius: 9px;
    display: flex; align-items: center; justify-content: center;
    font-weight: 800; font-size: 13px;
    background: ${t.barBg}; color: ${t.muted};
  }
  .rank-num.top1 { background: #f59e0b; color: #fff; }
  .rank-num.top2 { background: #94a3b8; color: #fff; }
  .rank-num.top3 { background: #c2783c; color: #fff; }
  .rank-main { min-width: 0; }
  .rank-name-line { display: flex; align-items: center; gap: 8px; margin-bottom: 5px; }
  .rank-name { font-size: 14px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 260px; }
  .badge {
    font-size: 10px; font-weight: 700; padding: 2px 7px; border-radius: 999px;
    background: ${t.accentSoft}; color: ${t.accent}; white-space: nowrap;
  }
  .bar-track { height: 8px; background: ${t.barBg}; border-radius: 999px; overflow: hidden; }
  .bar-fill { height: 100%; border-radius: 999px; background: ${t.barGrad}; }
  .bar-fill.alt { background: ${t.bar2Grad}; }
  .rank-stat { text-align: right; font-size: 12px; color: ${t.muted}; white-space: nowrap; }
  .rank-stat b { color: ${t.ink}; font-size: 14px; }
  .award-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; }
  .award-item:last-child:nth-child(odd) { grid-column: 1 / -1; }
  .award-item {
    border: 1px solid ${t.line}; border-radius: 12px; padding: 11px 13px;
    background: ${t.quoteBg};
  }
  .award-top { display: flex; align-items: center; gap: 6px; margin-bottom: 5px; }
  .award-ico { font-size: 16px; }
  .award-tag { font-size: 11px; font-weight: 700; color: ${t.accent}; letter-spacing: 0.5px; }
  .award-name { font-size: 15px; font-weight: 800; color: ${t.ink}; margin-bottom: 3px; word-break: break-all; }
  .award-desc { font-size: 11.5px; color: ${t.muted}; }
  .chips { display: flex; flex-wrap: wrap; gap: 8px; }
  .chip {
    padding: 5px 11px; border-radius: 999px; font-size: 12.5px; font-weight: 600;
    background: ${t.chipBg}; color: ${t.chipInk}; border: 1px solid ${t.line};
  }
  .chip.slang { background: ${t.accentSoft}; color: ${t.accent}; border-color: transparent; }
  .quotes { display: flex; flex-direction: column; gap: 8px; }
  .quote {
    padding: 10px 13px; border-left: 3.5px solid ${t.accent};
    background: ${t.quoteBg}; border-radius: 0 10px 10px 0;
    font-size: 13px; line-height: 1.55; color: ${t.ink};
  }
  .topic-list { display: flex; flex-direction: column; gap: 10px; }
  .topic-item {
    border: 1px solid ${t.line}; border-radius: 12px; padding: 12px 14px;
    background: ${t.quoteBg};
  }
  .topic-top { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 6px; }
  .topic-title-wrap { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .topic-idx {
    font-size: 11px; font-weight: 800; padding: 2px 7px; border-radius: 6px;
    background: ${t.accent}; color: #fff; flex-shrink: 0;
  }
  .topic-title { font-size: 14.5px; font-weight: 800; color: ${t.ink}; }
  .topic-meta { font-size: 11px; color: ${t.muted}; white-space: nowrap; }
  .topic-sample {
    font-size: 12.5px; color: ${t.muted}; line-height: 1.5;
    padding-left: 10px; border-left: 2.5px solid ${t.line};
  }
  .quote-card {
    padding: 12px 14px; border-left: 4px solid ${t.accent};
    background: ${t.quoteBg}; border-radius: 0 12px 12px 0;
  }
  .quote-body { font-size: 14px; font-weight: 700; line-height: 1.55; color: ${t.ink}; margin-bottom: 6px; }
  .quote-foot { display: flex; justify-content: space-between; align-items: center; font-size: 11.5px; color: ${t.muted}; }
  .quote-react { color: ${t.accent}; font-weight: 700; }
  .pair-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
  .pair-item {
    border: 1px solid ${t.line}; border-radius: 12px; padding: 11px 12px;
    background: ${t.quoteBg}; text-align: center;
  }
  .pair-rank { font-size: 10px; font-weight: 800; color: ${t.accent}; letter-spacing: 1px; margin-bottom: 4px; }
  .pair-names { font-size: 13px; font-weight: 800; color: ${t.ink}; margin-bottom: 4px; word-break: break-all; }
  .pair-amp { color: ${t.accent}; font-weight: 900; }
  .pair-cnt { font-size: 11px; color: ${t.muted}; }
  .footer {
    margin-top: 8px; padding-top: 12px; border-top: 1px solid ${t.line};
    display: flex; justify-content: space-between; font-size: 11px; color: ${t.muted};
  }
</style>
</head>
<body>
  <div class="sheet">
    <div class="masthead">
      <div>
        <div class="eyebrow">GROUP RECAP CHRONICLE · V2.0</div>
        <h1>本群「${esc(win.label)}」战绩志</h1>
      </div>
      <div class="meta-right">
        <div class="theme-pill">${esc(t.label)}</div>
        <div>生成日期：${esc(stamp)}</div>
        <div>最活跃时段：${esc(peakText)}</div>
      </div>
    </div>

    <div class="kpi-row">
      <div class="kpi">
        <div class="kpi-label">群友总发言</div>
        <div class="kpi-val">${fmtNum(stats.totalMessages)}</div>
        <div class="kpi-sub">${stats.fallbackProfileMode ? '累计档案模式' : `日均 ${Math.round(stats.totalMessages / Math.max(1, stats.activeDays || 1))} 条`}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">累计输出字数</div>
        <div class="kpi-val">${fmtNum(stats.totalChars || 0)}</div>
        <div class="kpi-sub">均 ${stats.totalMessages > 0 ? Math.round((stats.totalChars || 0) / stats.totalMessages) : 0} 字/条</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">活跃群友</div>
        <div class="kpi-val">${stats.activeMembers || 0}</div>
        <div class="kpi-sub">活跃 ${stats.activeDays || 0} 天</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">猫猫陪聊回复</div>
        <div class="kpi-val">${fmtNum(stats.botReplies || 0)}</div>
        <div class="kpi-sub">本群专属记录</div>
      </div>
    </div>

    ${!stats.fallbackProfileMode ? `
    <div class="card">
      <div class="sec-head"><span>24 小时活跃频谱</span><small>BEIJING TIME · PEAK ${esc(peakText)}</small></div>
      ${renderHourlySvg(stats.hourlyDist, stats.peakHour, t)}
    </div>` : ''}

    ${renderMonthlySvg(stats.monthlyDist, t)}

    ${renderHotTopics(stats.hotTopics, t)}

    ${topMembers.length ? `
    <div class="card">
      <div class="sec-head"><span>水群龙王榜</span><small>TOP SPEAKERS</small></div>
      <div class="rank-list">
        ${topMembers.map((m, i) => {
          const pct = Math.max(6, Math.round((m.count / maxMemberCnt) * 100));
          const share = ((m.count / totalMsgs) * 100).toFixed(1);
          const topCls = i === 0 ? 'top1' : i === 1 ? 'top2' : i === 2 ? 'top3' : '';
          return `
          <div class="rank-row">
            <div class="rank-num ${topCls}">${i + 1}</div>
            <div class="rank-main">
              <div class="rank-name-line">
                <span class="rank-name">${esc(m.name)}</span>
                ${m.badge ? `<span class="badge">${esc(m.badge)}</span>` : ''}
              </div>
              <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
            </div>
            <div class="rank-stat"><b>${m.count}</b> 条 · ${share}%${m.avgChars ? `<br/>均${m.avgChars}字` : ''}</div>
          </div>`;
        }).join('')}
      </div>
    </div>` : ''}

    ${topChars.length ? `
    <div class="card">
      <div class="sec-head"><span>字数话痨榜</span><small>TOP WORD COUNT</small></div>
      <div class="rank-list">
        ${topChars.map((m, i) => {
          const pct = Math.max(8, Math.round((m.chars / maxCharCnt) * 100));
          return `
          <div class="rank-row">
            <div class="rank-num">${i + 1}</div>
            <div class="rank-main">
              <div class="rank-name-line"><span class="rank-name">${esc(m.name)}</span></div>
              <div class="bar-track"><div class="bar-fill alt" style="width:${pct}%"></div></div>
            </div>
            <div class="rank-stat"><b>${fmtNum(m.chars)}</b> 字 · 均${m.avgChars}字</div>
          </div>`;
        }).join('')}
      </div>
    </div>` : ''}

    ${renderAwards(stats.awards, t)}

    ${renderTopPairs(stats.topPairs)}

    ${renderGoldenQuotes(stats.goldenQuotes, t)}

    ${wordChips.length ? `
    <div class="card">
      <div class="sec-head"><span>群聊热词与黑话云</span><small>HOT KEYWORDS & SLANG</small></div>
      <div class="chips">
        ${wordChips.map((c) => `<span class="chip ${c.kind === 'slang' ? 'slang' : ''}">${c.kind === 'slang' ? '#' : ''}${esc(c.word)}</span>`).join('')}
      </div>
    </div>` : ''}

    ${stats.highlights && stats.highlights.length ? `
    <div class="card">
      <div class="sec-head"><span>高光记忆摘录</span><small>GROUP HIGHLIGHTS</small></div>
      <div class="quotes">
        ${stats.highlights.map((h) => `<div class="quote">“${esc(h)}”</div>`).join('')}
      </div>
    </div>` : ''}

    <div class="footer">
      <span>AGY HAKIMI☆PARA 5.0 · 仅聚合本群公开记录</span>
      <span>严守单群隔离 · 零私聊泄露</span>
    </div>
  </div>
</body>
</html>`;
}
