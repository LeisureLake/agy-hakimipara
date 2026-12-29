// 多游戏角色练度与战绩一图流 HTML 模板（原神 / 崩铁 / 绝区零 / 崩坏3）

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function str(v) {
  return v === undefined || v === null ? '' : String(v).trim();
}

function num(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(String(v).replace(/[%+,]/g, '').trim());
  return Number.isFinite(n) ? n : null;
}

function pick(obj, ...keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  return undefined;
}

function imgOf(imgMap, url) {
  const s = str(url);
  if (!s) return '';
  if (s.startsWith('data:image/')) return s;
  return imgMap?.get(s) || '';
}

function nowStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// 常见中文角色外号 → 官方名映射（便于 /原神 雷神、/绝区零 雅、/崩坏3 爱莉 等自然简称）
const CHARACTER_ALIASES = {
  // 原神
  雷神: '雷电将军', 影: '雷电将军', 水神: '芙宁娜', 芙芙: '芙宁娜', 草神: '纳西妲', 纳西达: '纳西妲',
  风神: '温迪', 岩神: '钟离', 帝君: '钟离', 火神: '玛薇卡', 仆人: '阿蕾奇诺', 龙王: '那维莱特',
  水龙: '那维莱特', 万叶: '枫原万叶', 凌华: '神里绫华', 绫华: '神里绫华', 绫人: '神里绫人',
  神子: '八重神子', 宵宫: '宵宫', 甘雨: '甘雨', 散兵: '流浪者', 心海: '珊瑚宫心海',
  // 崩铁
  饮月: '丹恒·饮月', 饮月君: '丹恒·饮月', 托帕: '托帕&账账', 飞霄: '飞霄', 大黑塔: '大黑塔',
  // 绝区零
  雅: '星见雅', 鲨鱼妹: '艾莲', 鲨鱼: '艾莲', 狼哥: '冯·莱卡恩', 莱卡恩: '冯·莱卡恩',
  猫又: '猫宫又奈', '11号': '11号', 简: '简·杜', 凯撒: '凯撒·金', 柏妮思: '柏妮思·怀特',
  // 崩坏3
  爱莉: '真我·人之律者', 爱莉希雅: '真我·人之律者', 终焉: '终焉之律者', 始源: '始源之律者',
  真理: '真理之律者', 死律: '死生之律者', 月下: '月下誓约·予爱以心', 识律: '识之律者',
  雷律: '雷之律者', 薪炎: '薪炎之律者', 希儿: '死生之律者', 薇塔: '孑遗千星',
};

export function matchCharacterInList(list, query) {
  const arr = Array.isArray(list) ? list : [];
  const raw = str(query);
  if (!raw || !arr.length) return null;
  const alias = CHARACTER_ALIASES[raw] || CHARACTER_ALIASES[raw.toLowerCase()] || '';
  const needles = [raw, alias].filter(Boolean).map((s) => s.toLowerCase());
  const nameOf = (item) => str(pick(item, 'name', 'full_name_mi18n', 'name_mi18n', 'role_name', 'avatar_name')).toLowerCase();

  for (const n of needles) {
    const exact = arr.find((c) => nameOf(c) === n);
    if (exact) return exact;
  }
  for (const n of needles) {
    const starts = arr.find((c) => nameOf(c).startsWith(n));
    if (starts) return starts;
  }
  for (const n of needles) {
    const inc = arr.find((c) => nameOf(c).includes(n) || n.includes(nameOf(c)));
    if (inc) return inc;
  }
  return null;
}

const ELEMENT_THEMES = {
  pyro: { label: '火', color: '#ff6b57', bg: 'rgba(255,107,87,.16)' },
  fire: { label: '火', color: '#ff6b57', bg: 'rgba(255,107,87,.16)' },
  hydro: { label: '水', color: '#4db8ff', bg: 'rgba(77,184,255,.16)' },
  electro: { label: '雷', color: '#c084fc', bg: 'rgba(192,132,252,.16)' },
  lightning: { label: '雷', color: '#c084fc', bg: 'rgba(192,132,252,.16)' },
  electric: { label: '电', color: '#60a5fa', bg: 'rgba(96,165,250,.16)' },
  cryo: { label: '冰', color: '#67e8f9', bg: 'rgba(103,232,249,.16)' },
  ice: { label: '冰', color: '#67e8f9', bg: 'rgba(103,232,249,.16)' },
  anemo: { label: '风', color: '#34d399', bg: 'rgba(52,211,153,.16)' },
  wind: { label: '风', color: '#34d399', bg: 'rgba(52,211,153,.16)' },
  geo: { label: '岩', color: '#fbbf24', bg: 'rgba(251,191,36,.16)' },
  dendro: { label: '草', color: '#84cc16', bg: 'rgba(132,204,22,.16)' },
  physical: { label: '物理', color: '#cbd5e1', bg: 'rgba(203,213,225,.16)' },
  quantum: { label: '量子', color: '#818cf8', bg: 'rgba(129,140,248,.16)' },
  imaginary: { label: '虚数', color: '#fde047', bg: 'rgba(253,224,71,.16)' },
  ether: { label: '以太', color: '#e879f9', bg: 'rgba(232,121,249,.16)' },
  frost: { label: '烈霜', color: '#38bdf8', bg: 'rgba(56,189,248,.16)' },
};

function elementTheme(raw, fallback = '#a78bfa') {
  const s = str(raw).toLowerCase();
  if (ELEMENT_THEMES[s]) return ELEMENT_THEMES[s];
  for (const [, v] of Object.entries(ELEMENT_THEMES)) {
    if (s && (s === v.label || s.includes(v.label))) return v;
  }
  return { label: str(raw) || '', color: fallback, bg: 'rgba(167,139,250,.16)' };
}

function statDisplayName(prop) {
  if (!prop || typeof prop !== 'object') return '';
  return str(
    pick(prop, 'name', 'property_name', 'label')
    || pick(prop.info, 'name', 'label')
    || (prop.property_type != null ? `属性#${prop.property_type}` : '')
  );
}

function statDisplayValue(prop) {
  if (!prop || typeof prop !== 'object') return '';
  return str(pick(prop, 'final', 'value', 'val', 'base'));
}

function isCritRateName(name) {
  return /暴击率|crit\s*rate/i.test(name);
}
function isCritDmgName(name) {
  return /暴击伤害|暴伤|crit\s*dmg/i.test(name);
}
function isHighlightSubstat(name) {
  return /暴击|暴伤|速度|充能|精通|攻击力%|百分比攻击|生命值%|异常精通|异常掌控|穿透/i.test(name);
}

function calcPieceCritValue(subs = []) {
  let cv = 0;
  for (const sub of subs) {
    const n = statDisplayName(sub);
    const v = num(statDisplayValue(sub));
    if (v === null) continue;
    if (isCritRateName(n)) cv += v * 2;
    else if (isCritDmgName(n)) cv += v;
  }
  return Math.round(cv * 10) / 10;
}

function cvGrade(totalCv) {
  if (totalCv >= 230) return { tag: 'ACE', color: '#f43f5e', desc: '绝世毕业' };
  if (totalCv >= 200) return { tag: 'SSS', color: '#fb7185', desc: '大毕业+' };
  if (totalCv >= 175) return { tag: 'SS', color: '#fbbf24', desc: '大毕业' };
  if (totalCv >= 150) return { tag: 'S', color: '#facc15', desc: '小毕业' };
  if (totalCv >= 120) return { tag: 'A', color: '#38bdf8', desc: '成型可用' };
  if (totalCv >= 85) return { tag: 'B', color: '#34d399', desc: '过渡练度' };
  return { tag: 'C', color: '#94a3b8', desc: '待提升' };
}

function basePage(title, accent, contentHtml, footerNote = '') {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 100%;
    min-height: 100%;
    background: radial-gradient(circle at 18% 0%, ${accent}26 0%, transparent 48%),
                radial-gradient(circle at 88% 10%, #6366f124 0%, transparent 45%),
                linear-gradient(180deg, #111322 0%, #0b0d17 100%);
    color: #eef1fa;
    font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", system-ui, sans-serif;
    padding: 22px;
    -webkit-font-smoothing: antialiased;
  }
  .card {
    background: rgba(24, 27, 44, 0.88);
    border: 1px solid rgba(255, 255, 255, 0.09);
    border-radius: 20px;
    padding: 20px;
    box-shadow: 0 18px 40px rgba(0, 0, 0, 0.42);
  }
  .hero {
    display: flex;
    gap: 18px;
    align-items: center;
    padding-bottom: 16px;
    border-bottom: 1px solid rgba(255,255,255,0.08);
  }
  .portrait {
    width: 112px;
    height: 112px;
    border-radius: 18px;
    object-fit: cover;
    background: linear-gradient(135deg, ${accent}38, rgba(255,255,255,0.06));
    border: 2px solid ${accent}88;
    flex-shrink: 0;
  }
  .portrait.ph {
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 36px;
    font-weight: 700;
    color: ${accent};
  }
  .hero-main { flex: 1; min-width: 0; }
  .name-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .char-name { font-size: 28px; font-weight: 800; letter-spacing: 0.4px; }
  .pill {
    display: inline-flex; align-items: center; gap: 4px;
    padding: 3px 10px; border-radius: 999px;
    font-size: 12.5px; font-weight: 700;
    background: rgba(255,255,255,0.09); color: #e2e8f0;
  }
  .pill.accent { background: ${accent}2a; color: ${accent}; border: 1px solid ${accent}55; }
  .pill.gold { background: rgba(251,191,36,.18); color: #fcd34d; border: 1px solid rgba(251,191,36,.35); }
  .meta-line { margin-top: 7px; font-size: 13px; color: #9aa5c4; display: flex; gap: 12px; flex-wrap: wrap; }
  .dots { display: inline-flex; gap: 5px; margin-top: 9px; align-items: center; }
  .dot {
    width: 11px; height: 11px; border-radius: 50%;
    background: rgba(255,255,255,0.12); border: 1px solid rgba(255,255,255,0.22);
  }
  .dot.on { background: ${accent}; border-color: #fff; box-shadow: 0 0 8px ${accent}; }
  .grade-box {
    text-align: center;
    padding: 10px 16px;
    border-radius: 16px;
    background: rgba(255,255,255,0.04);
    border: 1px solid rgba(255,255,255,0.1);
    min-width: 112px;
  }
  .grade-tag { font-size: 28px; font-weight: 900; line-height: 1.05; }
  .grade-sub { font-size: 12px; color: #9aa5c4; margin-top: 3px; }
  .grade-cv { font-size: 13px; font-weight: 700; color: #e2e8f0; margin-top: 4px; }

  .sec-title {
    margin: 16px 0 10px;
    font-size: 14px;
    font-weight: 700;
    color: #b7c2e2;
    letter-spacing: 1px;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .sec-title::before {
    content: "";
    display: inline-block;
    width: 4px; height: 14px;
    border-radius: 4px;
    background: ${accent};
    margin-right: 8px;
    vertical-align: -2px;
  }
  .sec-title-left { display: inline-flex; align-items: center; }

  .two-col { display: grid; grid-template-columns: 1.15fr 1fr; gap: 14px; margin-top: 14px; }
  .box {
    background: rgba(15, 18, 31, 0.72);
    border: 1px solid rgba(255,255,255,0.07);
    border-radius: 14px;
    padding: 12px 14px;
  }
  .stats-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 7px 14px; }
  .stat-row {
    display: flex; justify-content: space-between; align-items: center;
    font-size: 13px; padding: 3px 0;
    border-bottom: 1px dashed rgba(255,255,255,0.05);
  }
  .stat-k { color: #9aa5c4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 120px; }
  .stat-v { font-weight: 700; color: #f8fafc; }

  .weapon-wrap { display: flex; gap: 12px; align-items: center; }
  .w-icon {
    width: 64px; height: 64px; border-radius: 12px; object-fit: contain;
    background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12);
    flex-shrink: 0;
  }
  .w-icon.ph { display:flex; align-items:center; justify-content:center; font-size:20px; color:#cbd5e1; }
  .w-name { font-size: 16px; font-weight: 700; color: #f8fafc; }
  .w-meta { font-size: 12.5px; color: #cbd5e1; margin-top: 4px; display: flex; gap: 8px; flex-wrap: wrap; }
  .skills-row { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
  .skill-chip {
    background: rgba(255,255,255,0.06);
    border: 1px solid rgba(255,255,255,0.08);
    border-radius: 10px;
    padding: 5px 9px;
    font-size: 12px;
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .skill-chip b { color: ${accent}; font-size: 13px; }

  .sets-bar { display: flex; gap: 8px; flex-wrap: wrap; }
  .set-chip {
    font-size: 12px; font-weight: 700;
    padding: 3px 9px; border-radius: 999px;
    background: rgba(52,211,153,.14); color: #6ee7b7; border: 1px solid rgba(52,211,153,.28);
  }

  .equip-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
  .equip-grid.two { grid-template-columns: repeat(2, 1fr); }
  .eq-card {
    background: rgba(15, 18, 31, 0.78);
    border: 1px solid rgba(255,255,255,0.08);
    border-radius: 13px;
    padding: 10px 11px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .eq-card.r5 { border-color: rgba(251,191,36,0.32); }
  .eq-head { display: flex; gap: 8px; align-items: center; }
  .eq-icon {
    width: 40px; height: 40px; border-radius: 9px; object-fit: contain;
    background: rgba(255,255,255,0.06); flex-shrink: 0;
  }
  .eq-icon.ph { display:flex; align-items:center; justify-content:center; font-size:13px; color:#94a3b8; }
  .eq-title { font-size: 13px; font-weight: 700; color: #f1f5f9; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .eq-sub { font-size: 11.5px; color: #94a3b8; display: flex; justify-content: space-between; gap: 6px; }
  .eq-main {
    background: ${accent}1f;
    border-radius: 8px;
    padding: 4px 8px;
    display: flex;
    justify-content: space-between;
    font-size: 12.5px;
    font-weight: 700;
    color: #f8fafc;
  }
  .eq-main span:first-child { color: #cbd5e1; font-weight: 600; }
  .sub-list { display: flex; flex-direction: column; gap: 3px; }
  .sub-row {
    display: flex; justify-content: space-between; align-items: center;
    font-size: 12px; color: #9aa5c4;
  }
  .sub-row.hi { color: #fde68a; font-weight: 700; }
  .sub-row.crit { color: #fb7185; font-weight: 700; }
  .roll { font-size: 10.5px; opacity: 0.85; margin-left: 3px; color: #93c5fd; }

  .roster-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
  .r-tile {
    background: rgba(15, 18, 31, 0.78);
    border: 1px solid rgba(255,255,255,0.08);
    border-radius: 12px;
    padding: 9px;
    display: flex;
    gap: 9px;
    align-items: center;
  }
  .r-tile.r5 { border-color: rgba(251,191,36,0.28); }
  .r-ava { width: 46px; height: 46px; border-radius: 10px; object-fit: cover; background: rgba(255,255,255,0.07); flex-shrink:0; }
  .r-ava.ph { display:flex; align-items:center; justify-content:center; font-size:15px; color:#cbd5e1; font-weight:700; }
  .r-nm { font-size: 13.5px; font-weight: 700; color: #f8fafc; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .r-info { font-size: 11.5px; color: #9aa5c4; margin-top: 2px; }

  .tiles4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-top: 12px; }
  .tile {
    background: rgba(15, 18, 31, 0.76);
    border: 1px solid rgba(255,255,255,0.07);
    border-radius: 12px;
    padding: 12px 10px;
    text-align: center;
  }
  .tile b { display: block; font-size: 20px; font-weight: 800; color: #f8fafc; }
  .tile span { display: block; font-size: 12px; color: #9aa5c4; margin-top: 3px; }

  .note-row {
    display: flex; justify-content: space-between; align-items: center;
    padding: 9px 12px;
    background: rgba(15, 18, 31, 0.72);
    border: 1px solid rgba(255,255,255,0.07);
    border-radius: 11px;
    margin-bottom: 8px;
    font-size: 13.5px;
  }
  .note-row b { color: ${accent}; font-size: 15px; }
  .note-sub { font-size: 12px; color: #9aa5c4; margin-left: 8px; }

  .suit-row {
    display: flex; align-items: center; gap: 12px;
    padding: 9px 12px;
    background: rgba(15, 18, 31, 0.74);
    border: 1px solid rgba(255,255,255,0.07);
    border-radius: 12px;
    margin-bottom: 8px;
  }
  .suit-gear { flex: 1; font-size: 12px; color: #cbd5e1; line-height: 1.5; }
  .suit-gear b { color: #f8fafc; }

  .foot {
    margin-top: 16px;
    padding-top: 10px;
    border-top: 1px solid rgba(255,255,255,0.07);
    display: flex;
    justify-content: space-between;
    font-size: 11.5px;
    color: #7c87a6;
  }
</style>
</head>
<body>
  <div class="card">
    ${contentHtml}
    <div class="foot">
      <span>${esc(footerNote || '哈基米·米游社助手 · 0 Token 一图流')}</span>
      <span>${esc(nowStamp())}</span>
    </div>
  </div>
</body>
</html>`;
}

function renderDots(unlocked, total = 6) {
  const u = Math.max(0, Math.min(total, Number(unlocked) || 0));
  return `<div class="dots">${Array.from({ length: total }, (_, i) => `<span class="dot${i < u ? ' on' : ''}"></span>`).join('')}</div>`;
}

function renderEquipPiece(piece, imgMap, slotFallback = '') {
  const name = str(pick(piece, 'name')) || slotFallback || '装备';
  const slot = str(pick(piece, 'pos_name', 'slot')) || slotFallback;
  const setName = str(pick(piece.set, 'name') || pick(piece, 'set_name'));
  const level = pick(piece, 'level');
  const rarity = num(pick(piece, 'rarity')) ?? 5;
  const icon = imgOf(imgMap, pick(piece, 'icon', 'icon_url'));
  const mainProp = pick(piece, 'main_property', 'main_prop') || (Array.isArray(piece.main_properties) ? piece.main_properties[0] : null);
  const subs = Array.isArray(piece.sub_properties)
    ? piece.sub_properties
    : (Array.isArray(piece.properties) ? piece.properties : []);
  const cv = calcPieceCritValue(subs);

  const subHtml = subs.slice(0, 4).map((s) => {
    const k = statDisplayName(s);
    const v = statDisplayValue(s);
    const times = num(pick(s, 'times', 'add_times', 'level'));
    const cls = (isCritRateName(k) || isCritDmgName(k)) ? 'crit' : (isHighlightSubstat(k) ? 'hi' : '');
    return `<div class="sub-row ${cls}"><span>${esc(k)}${times && times > 0 ? `<em class="roll">+${times}</em>` : ''}</span><span>${esc(v)}</span></div>`;
  }).join('');

  return `<div class="eq-card${rarity >= 5 ? ' r5' : ''}">
    <div class="eq-head">
      ${icon ? `<img class="eq-icon" src="${icon}" alt="">` : `<div class="eq-icon ph">${esc((slot || name).slice(0, 1))}</div>`}
      <div style="min-width:0;flex:1">
        <div class="eq-title">${esc(name)}</div>
        <div class="eq-sub"><span>${esc(setName || slot)}</span><span>${level !== undefined ? `+${level}` : ''}${cv > 0 ? ` · ${cv.toFixed(1)}分` : ''}</span></div>
      </div>
    </div>
    ${mainProp ? `<div class="eq-main"><span>${esc(statDisplayName(mainProp))}</span><span>${esc(statDisplayValue(mainProp))}</span></div>` : ''}
    <div class="sub-list">${subHtml || '<div class="sub-row"><span>无副词条数据</span><span>-</span></div>'}</div>
  </div>`;
}

function summarizeSetCounts(pieces) {
  const counts = new Map();
  for (const p of pieces) {
    const s = str(pick(p?.set, 'name') || pick(p, 'set_name') || pick(p?.equip_suit, 'name'));
    if (s) counts.set(s, (counts.get(s) || 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1])
    .map(([name, n]) => `${name} ×${n}`);
}

export function collectCardImageUrls(kind, payload) {
  const urls = [];
  const push = (u) => { const s = str(u); if (s && /^https:\/\//i.test(s)) urls.push(s); };
  if (!payload) return urls;
  if (kind === 'genshin_char') {
    const c = payload.character || {};
    push(pick(c, 'image', 'icon'));
    push(pick(c.weapon, 'icon'));
    for (const a of (c.artifacts || [])) push(a?.icon);
  } else if (kind === 'hsr_char') {
    const c = payload.character || {};
    push(pick(c, 'image', 'icon'));
    push(pick(c.equip, 'icon'));
    for (const r of [...(c.relics || []), ...(c.ornaments || [])]) push(r?.icon);
  } else if (kind === 'zzz_agent') {
    const c = payload.agent || {};
    push(pick(c, 'role_vertical_painting_url', 'icon', 'role_square_url'));
    push(pick(c.weapon, 'icon'));
    for (const d of (c.equip || [])) push(d?.icon);
  } else if (kind === 'bh3_suit') {
    const c = payload.battlesuit || {};
    push(pick(c, 'icon', 'image', 'avatar'));
    push(pick(c.weapon, 'icon'));
    for (const s of (c.stigmata || c.stigmatas || [])) push(s?.icon);
  } else if (kind === 'roster') {
    for (const c of (payload.characters || []).slice(0, 24)) push(pick(c, 'icon', 'role_square_url', 'image'));
  } else if (kind === 'bh3_suits') {
    for (const c of (payload.battlesuits || []).slice(0, 20)) push(pick(c, 'icon', 'image'));
  }
  return urls;
}

// ───────────────────────── 原神单角色一图流 ─────────────────────────
export function genshinCharacterCard({ role = {}, character = {}, imgMap = new Map() } = {}) {
  const theme = elementTheme(character.element, '#a78bfa');
  const portrait = imgOf(imgMap, pick(character, 'image', 'icon'));
  const rarity = num(character.rarity) ?? 5;
  const level = pick(character, 'level') ?? '?';
  const friendship = pick(character, 'friendship');
  const cons = num(character.constellation) ?? 0;

  const artifacts = Array.isArray(character.artifacts) ? character.artifacts : [];
  const totalCv = Math.round(artifacts.reduce((acc, a) => acc + calcPieceCritValue(a?.sub_properties || []), 0) * 10) / 10;
  const grade = cvGrade(totalCv);

  const props = [
    ...(Array.isArray(character.selected_properties) ? character.selected_properties : []),
    ...(Array.isArray(character.base_properties) ? character.base_properties : []),
    ...(Array.isArray(character.extra_properties) ? character.extra_properties : []),
  ];
  const dedupProps = [];
  const seenProp = new Set();
  for (const p of props) {
    const k = statDisplayName(p);
    const v = statDisplayValue(p);
    if (!k || !v || v === '0' || v === '0.0%' || seenProp.has(k)) continue;
    seenProp.add(k);
    dedupProps.push([k, v]);
    if (dedupProps.length >= 10) break;
  }

  const w = character.weapon || {};
  const wIcon = imgOf(imgMap, w.icon);
  const skills = Array.isArray(character.skills) ? character.skills : [];
  const activeSkills = skills.filter((s) => num(s?.level) !== null && num(s?.level) > 0).slice(0, 6);
  const sets = summarizeSetCounts(artifacts);

  const html = `
    <div class="hero">
      ${portrait ? `<img class="portrait" src="${portrait}" alt="">` : `<div class="portrait ph">${esc(str(character.name).slice(0, 1) || '原')}</div>`}
      <div class="hero-main">
        <div class="name-row">
          <span class="char-name">${esc(character.name || '未知角色')}</span>
          ${theme.label ? `<span class="pill accent">${esc(theme.label)}</span>` : ''}
          <span class="pill gold">${'★'.repeat(Math.min(5, Math.max(1, rarity)))}</span>
          <span class="pill">Lv.${esc(level)}</span>
          <span class="pill">命座 ${cons}</span>
          ${friendship !== undefined ? `<span class="pill">好感 ${esc(friendship)}</span>` : ''}
        </div>
        <div class="meta-line">
          <span>原神 · ${esc(role.nickname || '旅行者')}</span>
          ${role.uid ? `<span>UID ${esc(role.uid)}</span>` : ''}
          ${role.region_name ? `<span>${esc(role.region_name)}</span>` : ''}
        </div>
        ${renderDots(cons, 6)}
      </div>
      <div class="grade-box">
        <div class="grade-tag" style="color:${grade.color}">${grade.tag}</div>
        <div class="grade-sub">${grade.desc}</div>
        <div class="grade-cv">双暴 ${totalCv.toFixed(1)}</div>
      </div>
    </div>

    <div class="two-col">
      <div class="box">
        <div class="sec-title" style="margin-top:0"><span class="sec-title-left">属性面板</span></div>
        <div class="stats-grid">
          ${dedupProps.length
            ? dedupProps.map(([k, v]) => `<div class="stat-row"><span class="stat-k">${esc(k)}</span><span class="stat-v">${esc(v)}</span></div>`).join('')
            : '<div class="stat-row"><span class="stat-k">接口未返回总面板</span><span class="stat-v">见下方圣遗物</span></div>'}
        </div>
      </div>
      <div class="box">
        <div class="sec-title" style="margin-top:0"><span class="sec-title-left">武器与天赋</span></div>
        <div class="weapon-wrap">
          ${wIcon ? `<img class="w-icon" src="${wIcon}" alt="">` : '<div class="w-icon ph">武</div>'}
          <div>
            <div class="w-name">${esc(w.name || '未装备武器')}</div>
            <div class="w-meta">
              ${w.level !== undefined ? `<span>Lv.${esc(w.level)}</span>` : ''}
              ${w.refinement !== undefined ? `<span>精炼 ${esc(w.refinement)}</span>` : ''}
              ${w.rarity ? `<span>${w.rarity}★</span>` : ''}
            </div>
            <div class="w-meta">
              ${w.main_property ? `<span>${esc(statDisplayName(w.main_property))} ${esc(statDisplayValue(w.main_property))}</span>` : ''}
              ${w.sub_property ? `<span>${esc(statDisplayName(w.sub_property))} ${esc(statDisplayValue(w.sub_property))}</span>` : ''}
            </div>
          </div>
        </div>
        ${activeSkills.length ? `<div class="skills-row">${activeSkills.map((s) => `<span class="skill-chip">${esc(str(s.name).slice(0, 6))} <b>Lv.${esc(s.level)}</b></span>`).join('')}</div>` : ''}
      </div>
    </div>

    <div class="sec-title">
      <span class="sec-title-left">圣遗物（${artifacts.length} 件）</span>
      <div class="sets-bar">${sets.map((s) => `<span class="set-chip">${esc(s)}</span>`).join('')}</div>
    </div>
    <div class="equip-grid">
      ${artifacts.length
        ? artifacts.map((a, idx) => renderEquipPiece(a, imgMap, ['生之花', '死之羽', '时之沙', '空之杯', '理之冠'][idx] || `位置${idx + 1}`)).join('')
        : '<div class="box">暂未装备圣遗物</div>'}
    </div>
  `;
  return basePage(`原神 · ${character.name}`, theme.color, html, '原神角色练度一图流 · 双暴分 = 圣遗物副词条 暴击率×2 + 暴击伤害');
}

// ───────────────────────── 星铁单角色一图流 ─────────────────────────
export function starrailCharacterCard({ role = {}, character = {}, imgMap = new Map() } = {}) {
  const theme = elementTheme(character.element, '#60a5fa');
  const portrait = imgOf(imgMap, pick(character, 'image', 'icon'));
  const rarity = num(character.rarity) ?? 5;
  const level = pick(character, 'level') ?? '?';
  const rank = num(character.rank) ?? 0;

  const relics = Array.isArray(character.relics) ? character.relics : [];
  const ornaments = Array.isArray(character.ornaments) ? character.ornaments : [];
  const allRelics = [...relics, ...ornaments];
  const totalCv = Math.round(allRelics.reduce((acc, r) => acc + calcPieceCritValue(r?.properties || []), 0) * 10) / 10;
  const grade = cvGrade(totalCv);

  const props = Array.isArray(character.properties) ? character.properties : [];
  const statPairs = props
    .map((p) => [statDisplayName(p), statDisplayValue(p)])
    .filter(([k, v]) => k && v && v !== '0' && v !== '0.0%')
    .slice(0, 10);

  const lc = character.equip || {};
  const lcIcon = imgOf(imgMap, lc.icon);
  const skills = (Array.isArray(character.skills) ? character.skills : []).filter((s) => num(s?.level) > 0).slice(0, 6);
  const sets = summarizeSetCounts(allRelics);

  const html = `
    <div class="hero">
      ${portrait ? `<img class="portrait" src="${portrait}" alt="">` : `<div class="portrait ph">${esc(str(character.name).slice(0, 1) || '星')}</div>`}
      <div class="hero-main">
        <div class="name-row">
          <span class="char-name">${esc(character.name || '未知角色')}</span>
          ${theme.label ? `<span class="pill accent">${esc(theme.label)}</span>` : ''}
          <span class="pill gold">${'★'.repeat(Math.min(5, Math.max(1, rarity)))}</span>
          <span class="pill">Lv.${esc(level)}</span>
          <span class="pill">星魂 ${rank}</span>
        </div>
        <div class="meta-line">
          <span>崩坏：星穹铁道 · ${esc(role.nickname || '开拓者')}</span>
          ${role.uid ? `<span>UID ${esc(role.uid)}</span>` : ''}
        </div>
        ${renderDots(rank, 6)}
      </div>
      <div class="grade-box">
        <div class="grade-tag" style="color:${grade.color}">${grade.tag}</div>
        <div class="grade-sub">${grade.desc}</div>
        <div class="grade-cv">双暴 ${totalCv.toFixed(1)}</div>
      </div>
    </div>

    <div class="two-col">
      <div class="box">
        <div class="sec-title" style="margin-top:0"><span class="sec-title-left">属性面板</span></div>
        <div class="stats-grid">
          ${statPairs.length
            ? statPairs.map(([k, v]) => `<div class="stat-row"><span class="stat-k">${esc(k)}</span><span class="stat-v">${esc(v)}</span></div>`).join('')
            : '<div class="stat-row"><span class="stat-k">接口未返回面板</span><span class="stat-v">见下方遗器</span></div>'}
        </div>
      </div>
      <div class="box">
        <div class="sec-title" style="margin-top:0"><span class="sec-title-left">光锥与行迹</span></div>
        <div class="weapon-wrap">
          ${lcIcon ? `<img class="w-icon" src="${lcIcon}" alt="">` : '<div class="w-icon ph">锥</div>'}
          <div>
            <div class="w-name">${esc(lc.name || '未装备光锥')}</div>
            <div class="w-meta">
              ${lc.level !== undefined ? `<span>Lv.${esc(lc.level)}</span>` : ''}
              ${lc.rank !== undefined ? `<span>叠影 ${esc(lc.rank)}</span>` : ''}
              ${lc.rarity ? `<span>${lc.rarity}★</span>` : ''}
            </div>
          </div>
        </div>
        ${skills.length ? `<div class="skills-row">${skills.map((s) => `<span class="skill-chip">${esc(str(s.name || s.remake).slice(0, 6))} <b>Lv.${esc(s.level)}</b></span>`).join('')}</div>` : ''}
      </div>
    </div>

    <div class="sec-title">
      <span class="sec-title-left">遗器与位面饰品（${allRelics.length} 件）</span>
      <div class="sets-bar">${sets.map((s) => `<span class="set-chip">${esc(s)}</span>`).join('')}</div>
    </div>
    <div class="equip-grid">
      ${allRelics.length
        ? allRelics.map((r, idx) => renderEquipPiece(r, imgMap, ['头部', '手部', '躯干', '脚部', '位面球', '连结绳'][idx] || `部位${idx + 1}`)).join('')
        : '<div class="box">暂未装备遗器</div>'}
    </div>
  `;
  return basePage(`星铁 · ${character.name}`, theme.color, html, '崩坏：星穹铁道角色练度一图流 · 双暴分 = 遗器副词条 暴击率×2 + 暴击伤害');
}

// ───────────────────────── 绝区零单代理人一图流 ─────────────────────────
export function zzzAgentCard({ role = {}, agent = {}, imgMap = new Map() } = {}) {
  const name = str(pick(agent, 'full_name_mi18n', 'name_mi18n', 'name')) || '未知代理人';
  const theme = elementTheme(pick(agent, 'element_name', 'element'), '#e879f9');
  const portrait = imgOf(imgMap, pick(agent, 'role_vertical_painting_url', 'icon', 'role_square_url'));
  const level = pick(agent, 'level') ?? '?';
  const rank = num(agent.rank) ?? 0;
  const rarity = str(agent.rarity || 'S');

  const discs = Array.isArray(agent.equip) ? agent.equip : [];
  const totalCv = Math.round(discs.reduce((acc, d) => acc + calcPieceCritValue(d?.properties || []), 0) * 10) / 10;
  const grade = cvGrade(totalCv);

  const props = Array.isArray(agent.properties) ? agent.properties : [];
  const statPairs = props
    .map((p) => [statDisplayName(p), statDisplayValue(p)])
    .filter(([k, v]) => k && v && v !== '0' && v !== '0.0%')
    .slice(0, 10);

  const w = agent.weapon || {};
  const wIcon = imgOf(imgMap, w.icon);
  const skills = (Array.isArray(agent.skills) ? agent.skills : []).slice(0, 6);
  const sets = summarizeSetCounts(discs);

  const html = `
    <div class="hero">
      ${portrait ? `<img class="portrait" src="${portrait}" alt="">` : `<div class="portrait ph">${esc(name.slice(0, 1))}</div>`}
      <div class="hero-main">
        <div class="name-row">
          <span class="char-name">${esc(name)}</span>
          ${theme.label ? `<span class="pill accent">${esc(theme.label)}</span>` : ''}
          <span class="pill gold">${esc(rarity)} 级</span>
          <span class="pill">Lv.${esc(level)}</span>
          <span class="pill">影画 ${rank}</span>
        </div>
        <div class="meta-line">
          <span>绝区零 · ${esc(role.nickname || '绳匠')}</span>
          ${role.uid ? `<span>UID ${esc(role.uid)}</span>` : ''}
        </div>
        ${renderDots(rank, 6)}
      </div>
      <div class="grade-box">
        <div class="grade-tag" style="color:${grade.color}">${grade.tag}</div>
        <div class="grade-sub">${grade.desc}</div>
        <div class="grade-cv">双暴 ${totalCv.toFixed(1)}</div>
      </div>
    </div>

    <div class="two-col">
      <div class="box">
        <div class="sec-title" style="margin-top:0"><span class="sec-title-left">战斗面板</span></div>
        <div class="stats-grid">
          ${statPairs.length
            ? statPairs.map(([k, v]) => `<div class="stat-row"><span class="stat-k">${esc(k)}</span><span class="stat-v">${esc(v)}</span></div>`).join('')
            : '<div class="stat-row"><span class="stat-k">接口未返回面板</span><span class="stat-v">见下方驱动盘</span></div>'}
        </div>
      </div>
      <div class="box">
        <div class="sec-title" style="margin-top:0"><span class="sec-title-left">音擎与技能</span></div>
        <div class="weapon-wrap">
          ${wIcon ? `<img class="w-icon" src="${wIcon}" alt="">` : '<div class="w-icon ph">擎</div>'}
          <div>
            <div class="w-name">${esc(w.name || '未装备音擎')}</div>
            <div class="w-meta">
              ${w.level !== undefined ? `<span>Lv.${esc(w.level)}</span>` : ''}
              ${w.star !== undefined ? `<span>精炼 ${esc(w.star)}</span>` : ''}
              ${w.rarity ? `<span>${esc(w.rarity)}</span>` : ''}
            </div>
          </div>
        </div>
        ${skills.length ? `<div class="skills-row">${skills.map((s) => `<span class="skill-chip">${esc(str(s.name || s.type).slice(0, 6))} <b>Lv.${esc(s.level)}</b></span>`).join('')}</div>` : ''}
      </div>
    </div>

    <div class="sec-title">
      <span class="sec-title-left">驱动盘（${discs.length} 件）</span>
      <div class="sets-bar">${sets.map((s) => `<span class="set-chip">${esc(s)}</span>`).join('')}</div>
    </div>
    <div class="equip-grid">
      ${discs.length
        ? discs.map((d, idx) => renderEquipPiece(d, imgMap, `${idx + 1}号位`)).join('')
        : '<div class="box">暂未装备驱动盘</div>'}
    </div>
  `;
  return basePage(`绝区零 · ${name}`, theme.color, html, '绝区零代理人练度一图流 · 双暴分 = 驱动盘副词条 暴击率×2 + 暴击伤害');
}

// ───────────────────────── 全角色列表卡片 ─────────────────────────
export function rosterOverviewCard({ gameTitle = '角色总览', accent = '#a78bfa', role = {}, characters = [], cmdHint = '', imgMap = new Map() } = {}) {
  const sorted = [...(characters || [])].sort((a, b) => (num(b.level) ?? 0) - (num(a.level) ?? 0) || (num(b.rarity) ?? 0) - (num(a.rarity) ?? 0));
  const shown = sorted.slice(0, 24);
  const tiles = shown.map((c) => {
    const nm = str(pick(c, 'name', 'name_mi18n', 'full_name_mi18n')) || '未知';
    const ava = imgOf(imgMap, pick(c, 'icon', 'role_square_url', 'image'));
    const lv = pick(c, 'level') ?? '?';
    const cNum = pick(c, 'constellation', 'rank');
    const r5 = (num(c.rarity) ?? 0) >= 5 || str(c.rarity) === 'S';
    return `<div class="r-tile${r5 ? ' r5' : ''}">
      ${ava ? `<img class="r-ava" src="${ava}" alt="">` : `<div class="r-ava ph">${esc(nm.slice(0, 1))}</div>`}
      <div style="min-width:0;flex:1">
        <div class="r-nm">${esc(nm)}</div>
        <div class="r-info">Lv.${esc(lv)}${cNum !== undefined ? ` · ${esc(cNum)}命/魂` : ''}</div>
      </div>
    </div>`;
  }).join('');

  const html = `
    <div class="hero" style="padding-bottom:12px">
      <div class="hero-main">
        <div class="name-row">
          <span class="char-name">${esc(gameTitle)} · 角色列表</span>
          <span class="pill accent">共 ${sorted.length} 名</span>
        </div>
        <div class="meta-line">
          <span>${esc(role.nickname || '')}</span>
          ${role.uid ? `<span>UID ${esc(role.uid)}</span>` : ''}
          ${cmdHint ? `<span>${esc(cmdHint)}</span>` : ''}
        </div>
      </div>
    </div>
    <div class="sec-title"><span class="sec-title-left">展示前 ${shown.length} 名（按等级排序）</span></div>
    <div class="roster-grid">${tiles || '<div class="box">暂无角色数据</div>'}</div>
  `;
  return basePage(`${gameTitle} · 角色列表`, accent, html, cmdHint || '发送游戏指令 + 角色名可查看单角色装备与词条一图流');
}

// ───────────────────────── 崩坏3 · 战绩总览 + 实时便笺 ─────────────────────────
export function bh3OverviewCard({ role = {}, user = {}, notes = null, abyss = null } = {}) {
  const stats = user?.stats || user || {};
  const info = user?.info || role || {};
  const nick = str(pick(info, 'nickname', 'name')) || str(role.nickname) || '舰长';
  const lv = pick(info, 'level') ?? role.level ?? '?';

  const tileData = [
    [pick(stats, 'active_days', 'active_day_number'), '累计登舰'],
    [pick(stats, 'battlesuits', 'armor_number'), '女武神装甲'],
    [pick(stats, 'sss_battlesuits', 'sss_armor_number'), 'SSS 装甲'],
    [pick(stats, 'weapons', 'weapon_number'), '收藏武器'],
    [pick(stats, 'stigmata', 'stigmata_number'), '收藏圣痕'],
    [pick(stats, 'outfits', 'suit_number'), '服装收藏'],
    [pick(stats, 'elysian_realm', 'god_war_max_challenge_score'), '往世乐土'],
    [pick(stats, 'memorial_arena_rank_percent', 'battle_field_ranking_percentage'), '记忆战场%'],
  ].filter(([v]) => v !== undefined && v !== null && v !== '');

  const noteRows = [];
  if (notes && typeof notes === 'object') {
    if (notes.current_stamina !== undefined) {
      noteRows.push(['体力', `${notes.current_stamina} / ${notes.max_stamina ?? '-'}`]);
    }
    if (notes.current_train_score !== undefined) {
      noteRows.push(['每日历练值', `${notes.current_train_score} / ${notes.max_train_score ?? '-'}`]);
    }
    if (notes.ultra_endless?.challenge_score !== undefined) {
      noteRows.push(['超弦空间积分', String(notes.ultra_endless.challenge_score)]);
    }
    if (notes.battle_field?.cur_reward !== undefined) {
      noteRows.push(['记忆战场奖励', `${notes.battle_field.cur_reward} / ${notes.battle_field.max_reward ?? '-'}`]);
    }
    if (notes.god_war?.cur_reward !== undefined) {
      noteRows.push(['往世乐土进度', `${notes.god_war.cur_reward} / ${notes.god_war.max_reward ?? '-'}`]);
    }
  }
  const latestAbyss = Array.isArray(abyss?.reports) ? abyss.reports[0] : (Array.isArray(abyss) ? abyss[0] : null);
  if (latestAbyss?.score !== undefined) {
    noteRows.push(['最近超弦空间', `积分 ${latestAbyss.score}${latestAbyss.rank ? ` · 排名 ${latestAbyss.rank}` : ''}`]);
  }

  const html = `
    <div class="hero" style="padding-bottom:14px">
      <div class="portrait ph">舰</div>
      <div class="hero-main">
        <div class="name-row">
          <span class="char-name">${esc(nick)}</span>
          <span class="pill accent">崩坏3</span>
          <span class="pill">Lv.${esc(lv)}</span>
        </div>
        <div class="meta-line">
          ${role.region_name ? `<span>${esc(role.region_name)}</span>` : ''}
          ${role.uid ? `<span>UID ${esc(role.uid)}</span>` : ''}
          <span>发 /崩坏3 女武神名 查单装甲 · /崩坏3 战场 · /崩坏3 深渊</span>
        </div>
      </div>
    </div>
    <div class="tiles4">
      ${tileData.map(([v, k]) => `<div class="tile"><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join('')}
    </div>
    ${noteRows.length ? `
      <div class="sec-title"><span class="sec-title-left">实时便笺与近期战绩</span></div>
      ${noteRows.map(([k, v]) => `<div class="note-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}
    ` : ''}
  `;
  return basePage(`崩坏3 · ${nick}`, '#38bdf8', html, '崩坏3 战绩总览 · 参考 mystool 版式');
}

// ───────────────────────── 崩坏3 · 单女武神详情卡 ─────────────────────────
export function bh3BattlesuitCard({ role = {}, battlesuit = {}, imgMap = new Map() } = {}) {
  const name = str(battlesuit.name) || '未知女武神';
  const portrait = imgOf(imgMap, pick(battlesuit, 'icon', 'image'));
  const lv = pick(battlesuit, 'level') ?? '?';
  const rank = str(pick(battlesuit, 'rank', 'star', 'rarity')) || '';
  const w = battlesuit.weapon || {};
  const wIcon = imgOf(imgMap, w.icon);
  const stigs = Array.isArray(battlesuit.stigmata)
    ? battlesuit.stigmata
    : (Array.isArray(battlesuit.stigmatas) ? battlesuit.stigmatas : []);

  const html = `
    <div class="hero">
      ${portrait ? `<img class="portrait" src="${portrait}" alt="">` : `<div class="portrait ph">${esc(name.slice(0, 1))}</div>`}
      <div class="hero-main">
        <div class="name-row">
          <span class="char-name">${esc(name)}</span>
          <span class="pill accent">崩坏3</span>
          ${rank ? `<span class="pill gold">${esc(rank)}</span>` : ''}
          <span class="pill">Lv.${esc(lv)}</span>
        </div>
        <div class="meta-line">
          <span>舰长：${esc(role.nickname || '')}</span>
          ${role.uid ? `<span>UID ${esc(role.uid)}</span>` : ''}
        </div>
      </div>
    </div>

    <div class="sec-title"><span class="sec-title-left">装备武器</span></div>
    <div class="box">
      <div class="weapon-wrap">
        ${wIcon ? `<img class="w-icon" src="${wIcon}" alt="">` : '<div class="w-icon ph">武</div>'}
        <div>
          <div class="w-name">${esc(w.name || '未装备武器')}</div>
          <div class="w-meta">
            ${w.level !== undefined ? `<span>Lv.${esc(w.level)}</span>` : ''}
            ${w.rarity ? `<span>${w.rarity}★</span>` : ''}
            ${w.max_rarity ? `<span>上限 ${w.max_rarity}★</span>` : ''}
          </div>
        </div>
      </div>
    </div>

    <div class="sec-title"><span class="sec-title-left">圣痕三件套（${stigs.length} / 3）</span></div>
    <div class="equip-grid">
      ${stigs.length
        ? stigs.slice(0, 3).map((s, i) => {
            const sIcon = imgOf(imgMap, s.icon);
            const pos = ['上位 (T)', '中位 (M)', '下位 (B)'][i] || `圣痕${i + 1}`;
            return `<div class="eq-card r5">
              <div class="eq-head">
                ${sIcon ? `<img class="eq-icon" src="${sIcon}" alt="">` : `<div class="eq-icon ph">${esc(pos.slice(0, 1))}</div>`}
                <div style="min-width:0;flex:1">
                  <div class="eq-title">${esc(s.name || '未装备')}</div>
                  <div class="eq-sub"><span>${pos}</span><span>${s.level !== undefined ? `Lv.${esc(s.level)}` : ''}${s.rarity ? ` · ${s.rarity}★` : ''}</span></div>
                </div>
              </div>
            </div>`;
          }).join('')
        : '<div class="box">未装备圣痕</div>'}
    </div>
  `;
  return basePage(`崩坏3 · ${name}`, '#38bdf8', html, '崩坏3 女武神装备详情 · 参考 mystool 版式');
}

// ───────────────────────── 崩坏3 · 女武神列表卡 ─────────────────────────
export function bh3BattlesuitsListCard({ role = {}, battlesuits = [], imgMap = new Map() } = {}) {
  const list = [...(battlesuits || [])].sort((a, b) => (num(b.level) ?? 0) - (num(a.level) ?? 0)).slice(0, 20);
  const rows = list.map((s) => {
    const ava = imgOf(imgMap, pick(s, 'icon', 'image'));
    const wName = str(s.weapon?.name) || '无武器';
    const stigs = (Array.isArray(s.stigmata) ? s.stigmata : (Array.isArray(s.stigmatas) ? s.stigmatas : []))
      .map((x) => str(x?.name)).filter(Boolean);
    return `<div class="suit-row">
      ${ava ? `<img class="r-ava" src="${ava}" alt="">` : `<div class="r-ava ph">${esc(str(s.name).slice(0, 1) || '武')}</div>`}
      <div style="width:190px;flex-shrink:0">
        <div class="r-nm">${esc(s.name || '未知装甲')}</div>
        <div class="r-info">Lv.${esc(s.level ?? '?')}${s.rank ? ` · ${esc(s.rank)}` : ''}</div>
      </div>
      <div class="suit-gear">
        <div>武器：<b>${esc(wName)}</b></div>
        <div>圣痕：<b>${esc(stigs.join(' / ') || '未装备')}</b></div>
      </div>
    </div>`;
  }).join('');

  const html = `
    <div class="hero" style="padding-bottom:12px">
      <div class="hero-main">
        <div class="name-row">
          <span class="char-name">崩坏3 · 女武神装备一览</span>
          <span class="pill accent">共 ${(battlesuits || []).length} 套</span>
        </div>
        <div class="meta-line">
          <span>舰长：${esc(role.nickname || '')}</span>
          <span>发 /崩坏3 女武神名 查看单装甲大卡</span>
        </div>
      </div>
    </div>
    <div class="sec-title"><span class="sec-title-left">展示前 ${list.length} 套</span></div>
    ${rows || '<div class="box">暂无女武神数据</div>'}
  `;
  return basePage('崩坏3 · 女武神', '#38bdf8', html, '崩坏3 女武神列表 · 参考 mystool 版式');
}

// ───────────────────────── 崩坏3 · 记忆战场 & 超弦空间 ─────────────────────────
export function bh3ReportCard({ kind = '记忆战场', role = {}, reports = [] } = {}) {
  const list = (Array.isArray(reports) ? reports : []).slice(0, 5);
  const rows = list.map((r, idx) => {
    const score = pick(r, 'score');
    const rank = pick(r, 'rank', 'ranking_percentage');
    const bosses = Array.isArray(r.battles)
      ? r.battles.map((b) => `${str(b?.boss?.name || 'BOSS')} (${b?.score ?? '-'})`).join(' · ')
      : (r.boss?.name ? `${str(r.boss.name)}` : '');
    const lineup = Array.isArray(r.lineup) ? r.lineup.map((x) => str(x?.name)).filter(Boolean).join(' / ') : '';
    return `<div class="note-row" style="flex-direction:column;align-items:stretch;gap:4px">
      <div style="display:flex;justify-content:space-between">
        <span>第 ${idx + 1} 期${r.tier ? ` · ${esc(r.tier)}` : ''}${r.cup_number ? ` · ${esc(r.cup_number)}杯` : ''}</span>
        <b>积分 ${esc(score ?? '-')}${rank !== undefined ? ` / 排名 ${esc(rank)}` : ''}</b>
      </div>
      ${bosses ? `<div class="note-sub" style="margin-left:0">BOSS：${esc(bosses)}</div>` : ''}
      ${lineup ? `<div class="note-sub" style="margin-left:0">阵容：${esc(lineup)}</div>` : ''}
    </div>`;
  }).join('');

  const html = `
    <div class="hero" style="padding-bottom:12px">
      <div class="hero-main">
        <div class="name-row">
          <span class="char-name">崩坏3 · ${esc(kind)}</span>
          <span class="pill accent">最近 ${list.length} 期</span>
        </div>
        <div class="meta-line">
          <span>舰长：${esc(role.nickname || '')}</span>
          ${role.uid ? `<span>UID ${esc(role.uid)}</span>` : ''}
        </div>
      </div>
    </div>
    <div class="sec-title"><span class="sec-title-left">战报记录</span></div>
    ${rows || `<div class="box">暂无${esc(kind)}战报记录</div>`}
  `;
  return basePage(`崩坏3 · ${kind}`, '#38bdf8', html, `崩坏3 ${kind}战报 · 参考 mystool 版式`);
}
