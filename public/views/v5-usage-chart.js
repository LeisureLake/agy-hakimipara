function formatUsageInterval(s) {
  if (s >= 864e5)
    return `${Math.round(s / 864e5)} 天`;
  if (s >= 36e5)
    return `${Math.round(s / 36e5)} 小时`;
  return `${Math.round(s / 6e4)} 分钟`;
}
function applyUsageScrubState() {
  if (!usageChartRuntime)
    return;
  const { series: s, buckets: T, values: S, sym: m, metric: f, windowTotal: E, avgPerBucket: v, barGroups: y, scrubGroup: o, scrubLine: h, scrubDot: C, W: p, padL: d, step: M, padT: i, plotH: r, scaleMax: k } = usageChartRuntime;
  const u = document.getElementById("usageChartEyebrow");
  const b = document.getElementById("usageChartTotal");
  const a = document.getElementById("usageChartHint");
  const c = document.getElementById("usageScrubReset");
  const g = document.getElementById("usageScrubCallout");
  const $ = usageChartRuntime.svg;
  const B = usageScrubPinnedTs ?? usageScrubHoverTs;
  let l = -1;
  if (B != null) {
    l = T.findIndex((w) => w.t === B);
  }
  if (l < 0 && usageScrubPinnedTs != null) {
    usageScrubPinnedTs = null;
  }
  if (c)
    c.hidden = usageScrubPinnedTs == null;
  if (l < 0) {
    $.classList.remove("is-scrubbing");
    y.forEach((w) => w.classList.remove("is-focus"));
    o.setAttribute("opacity", "0");
    if (g)
      g.hidden = true;
    if (u)
      u.textContent = usageWindowTitle(s.hours || usageChartHours);
    if (b) {
      b.textContent = f === "tokens" ? `${usageNum(E)} Token` : usageMoney(E, m);
    }
    if (a) {
      const w = formatUsageInterval(s.bucketMs);
      const N = s.busiest;
      const D = N && (f === "cost" ? N.cost > 0 : N.tokens > 0) ? ` · 峰值 ${usageBucketClock(N.t, s.bucketMs)}（${f === "tokens" ? usageNum(N.tokens) : usageMoney(N.cost, m)}）` : "";
      const U = E > 0 ? ` · 格均 ${f === "tokens" ? usageNum(v) : usageMoney(v, m)}` : "";
      a.textContent = `每格 ${w}${U}${D}${s.estimated ? " · 含兜底估算模型" : ""}`;
    }
    return;
  }
  const t = T[l];
  const e = S[l];
  $.classList.add("is-scrubbing");
  y.forEach((w, N) => w.classList.toggle("is-focus", N === l));
  const n = d + l * M + M / 2;
  const x = e > 0 ? Math.max(3.5, e / k * r) : 0;
  const A = e > 0 ? i + r - x : i + r - 2;
  h.setAttribute("x1", String(n));
  h.setAttribute("x2", String(n));
  C.setAttribute("cx", String(n));
  C.setAttribute("cy", String(Math.max(i + 3, A)));
  o.setAttribute("opacity", "1");
  const P = usageBucketRangeText(t.t, s.bucketMs);
  const L = t.turns > 0 ? `${usageNum(t.turns)} 轮 (${usageNum(t.steps)} 步)` : "无调用";
  if (u) {
    u.textContent = `${P} · ${L}${usageScrubPinnedTs != null ? " · 已锁定" : ""}`;
  }
  const H = f === "tokens" ? `${usageNum(e)} Token` : usageMoney(e, m);
  if (b)
    b.textContent = H;
  const G = (Number(t.cacheMiss) || 0) + (Number(t.cacheWrite) || 0);
  const F = Number(t.cacheHit) || 0;
  const R = Number(t.output) || 0;
  const I = Array.isArray(t.keys) && t.keys.length ? t.keys.slice(0, 3).map((w) => usageSessionLabel(w)).join("、") + (t.keys.length > 3 ? ` 等${t.keys.length}个` : "") : "";
  if (a) {
    a.textContent = e > 0 ? `输出 ${usageNum(R)} · 新输入 ${usageNum(G)} · 缓存复用 ${usageNum(F)}${I ? " · " + I : ""}` : !usageIsFlatPricing ? `该时段无调用（${t.tier === "peak" ? "高峰时段" : "空闲时段"}）` : "该时段无调用记录";
  }
  if (g) {
    const w = e > 0 ? f === "tokens" ? `折算 ${usageMoney(t.cost, m)} · ${L}` : `共 ${usageNum(t.tokens)} Token · ${L}` : "0 消耗";
    g.innerHTML = `<div class="usc-time">${esc(P)}</div><div class="usc-val">${esc(H)}</div><div class="usc-sub">${esc(w)}</div>`;
    g.hidden = false;
    const N = Math.max(10, Math.min(90, n / p * 100));
    g.style.left = `${N.toFixed(2)}%`;
  }
}
function prepareUsageSummary(s) {
  const T = document.getElementById("usageChart");
  const S = document.getElementById("usageChartEyebrow");
  const m = document.getElementById("usageChartTotal");
  const f = document.getElementById("usageChartHint");
  const E = document.getElementById("usageChartNote");
  const v = document.getElementById("usageChartKpis");
  const y = document.getElementById("usageScrubCallout");
  usageChartData = s;
  syncUsageLegendDom();
  const o = s?.symbol || "¥";
  const h = Array.isArray(s?.buckets) ? s.buckets : [];
  if (!h.length) {
    usageChartRuntime = null;
    T.innerHTML = "";
    T.textContent = "暂无数据";
    if (S)
      S.textContent = usageWindowTitle(usageChartHours);
    m.textContent = "—";
    f.textContent = "还没有用量记录";
    E.textContent = "";
    if (v)
      v.innerHTML = "";
    if (y)
      y.hidden = true;
    return;
  }
  const C = usageChartMetric;
  const p = h.map((u) => usageBucketValue(u, C));
  const d = Math.max(...p, 0);
  const M = d > 0 ? d : 1;
  const i = p.reduce((u, b) => u + b, 0);
  const r = p.filter((u) => u > 0).length;
  const k = h.length > 0 ? i / h.length : 0;
  if (v) {
    let u = 0;
    let b = 0;
    let a = 0;
    for (const l of h) {
      u += (Number(l.output) || 0) + (Number(l.cacheMiss) || 0) + (Number(l.cacheWrite) || 0);
      b += Number(l.cacheHit) || 0;
      a += Number(l.turns) || 0;
    }
    const c = u + b;
    const g = c > 0 ? Math.round(b / c * 100) : 0;
    const $ = c > 0 ? Math.max(0, 100 - g) : 0;
    const B = Number(s?.totals?.turns) || a;
    v.innerHTML = `<div class="ub-kpi-item"><span class="ub-kpi-label">活跃度</span><strong class="ub-kpi-val">${r}<small>/${h.length} 格</small> · ${usageNum(B)} 轮</strong></div><div class="ub-kpi-item ub-kpi-split"><div class="ub-kpi-split-head"><span>生成/新输入 <b>${$}%</b></span><span>缓存复用 <b>${g}%</b></span></div><div class="ub-battery-meter"><i class="ub-meter-gen" style="width:${$}%"></i><i class="ub-meter-cache" style="width:${g}%"></i></div></div>`;
  }
  return {
    box: T,
    noteEl: E,
    sym: o,
    series: s,
    buckets: h,
    values: p,
    windowTotal: i,
    activeBucketCount: r,
    metric: C,
    avgPerBucket: k,
    scaleMax: M,
    max: d
  };
}
function drawUsageAxes(s) {
  const { sym: T, series: S, buckets: m, metric: f, avgPerBucket: E, scaleMax: v, max: y } = s;
  const o = 960;
  const h = 224;
  const C = 6;
  const p = 66;
  const d = 14;
  const M = 30;
  const i = o - C - p;
  const r = h - d - M;
  const k = i / m.length;
  const u = Math.min(20, Math.max(3.5, k * 0.62));
  const b = Math.min(5, Math.max(1.8, u * 0.42));
  const a = svgEl("svg", {
    viewBox: `0 0 ${o} ${h}`,
    role: "img",
    "aria-label": `${usageMetricLabel(f)}随时间的走势图`
  });
  const c = svgEl("defs");
  const g = (t, e, n) => {
    const x = svgEl("linearGradient", { id: t, x1: "0", y1: "0", x2: "0", y2: "1" });
    x.appendChild(svgEl("stop", { offset: "0%", "stop-color": e }));
    x.appendChild(svgEl("stop", { offset: "100%", "stop-color": n }));
    return x;
  };
  c.appendChild(g("ubGradBlue", "#1A8CFF", "#0066EB"));
  c.appendChild(g("ubGradCyan", "#70D7FF", "#38BDF8"));
  c.appendChild(g("ubGradPeak", "#FFAA1D", "#F57C00"));
  c.appendChild(g("ubGradMixed", "#7C7AFF", "#5856D6"));
  a.appendChild(c);
  for (let t = 0; t <= 2; t += 1) {
    const e = d + r - r * t / 2;
    a.appendChild(svgEl("line", {
      class: t === 0 ? "usage-grid is-baseline" : "usage-grid is-subgrid",
      x1: C,
      y1: e,
      x2: o - p,
      y2: e
    }));
    const n = svgEl("text", {
      class: "usage-axis is-y",
      x: o - p + 10,
      y: e + 3.5,
      "text-anchor": "start"
    });
    n.textContent = usageAxisValue(y > 0 ? v * t / 2 : 0, f, T);
    a.appendChild(n);
  }
  const $ = m.length >= 36 ? 6 : Math.min(6, Math.max(3, m.length));
  const B = Math.max(1, Math.round(m.length / $));
  let l = null;
  for (let t = 0; t < m.length; t += B) {
    const e = C + t * k;
    a.appendChild(svgEl("line", {
      class: "usage-vgrid",
      x1: e,
      y1: d,
      x2: e,
      y2: d + r + 14
    }));
    if (o - p - e >= 44) {
      const n = svgEl("text", {
        class: "usage-axis is-x",
        x: e + 5,
        y: d + r + 16,
        "text-anchor": "start"
      });
      n.textContent = usageSlotTickLabel(m[t].t, S.bucketMs, l);
      l = m[t].t;
      a.appendChild(n);
    }
  }
  a.appendChild(svgEl("line", {
    class: "usage-vgrid",
    x1: o - p,
    y1: d,
    x2: o - p,
    y2: d + r + 14
  }));
  if (y > 0 && E > 0) {
    const t = d + r - Math.min(r, E / v * r);
    a.appendChild(svgEl("line", {
      class: "usage-avg-line",
      x1: C,
      y1: t,
      x2: o - p,
      y2: t
    }));
    const e = [0, 0.5, 1].map((n) => Math.abs(t - (d + r - r * n)));
    if (Math.min(...e) >= 13) {
      const n = svgEl("text", {
        class: "usage-axis is-avg-tag",
        x: o - p + 10,
        y: t + 3.5,
        "text-anchor": "start"
      });
      n.textContent = "均值";
      a.appendChild(n);
    }
  }
  return { ...s, defs: c, W: o, H: h, padL: C, padR: p, padB: M, padT: d, plotH: r, plotW: i, step: k, barW: u, barRx: b, svg: a };
}
function drawUsageBars({ buckets: s, values: T, metric: S, scaleMax: m, padL: f, padT: E, plotH: v, step: y, barW: o, barRx: h, svg: C, defs: p }) {
  const d = svgEl("g", { class: "usage-bars-layer" });
  const M = [];
  for (let i = 0; i < s.length; i += 1) {
    const r = s[i];
    const k = T[i];
    const u = f + i * y + (y - o) / 2;
    const b = svgEl("g", { class: "usage-bar-group", "data-idx": i });
    if (k <= 0) {
      b.appendChild(svgEl("rect", {
        x: u,
        y: E + v - 2,
        width: o,
        height: 2,
        rx: 1,
        class: "usage-bar-stub"
      }));
    } else {
      const a = Math.max(3.5, k / m * v);
      const c = E + v - a;
      const g = `ubBarClip_${i}`;
      const $ = svgEl("clipPath", { id: g });
      const B = svgEl("rect", {
        x: u,
        y: c,
        width: o,
        height: a + h,
        rx: h,
        ry: h
      });
      $.appendChild(B);
      p.appendChild($);
      const l = svgEl("g", { "clip-path": `url(#${g})` });
      if (usageIsFlatPricing) {
        const t = usageBucketActiveShare(r, S);
        const e = Math.max(a > 4 ? 2 : a, a * t);
        const n = Math.max(0, a - e);
        if (n > 0.4) {
          l.appendChild(svgEl("rect", {
            x: u,
            y: c,
            width: o,
            height: n + 0.6,
            class: "usage-bar-cache",
            fill: "url(#ubGradCyan)"
          }));
        }
        l.appendChild(svgEl("rect", {
          x: u,
          y: c + n,
          width: o,
          height: e,
          class: "usage-bar-off",
          fill: "url(#ubGradBlue)"
        }));
      } else {
        const t = r.tier === "peak" ? "peak" : r.tier === "mixed" ? "mixed" : "off";
        const e = t === "peak" ? "url(#ubGradPeak)" : t === "mixed" ? "url(#ubGradMixed)" : "url(#ubGradBlue)";
        l.appendChild(svgEl("rect", {
          x: u,
          y: c,
          width: o,
          height: a,
          class: `usage-bar-${t}`,
          fill: e
        }));
      }
      b.appendChild(l);
    }
    M.push(b);
    d.appendChild(b);
  }
  C.appendChild(d);
  return M;
}
function renderUsageChart(s) {
  const T = prepareUsageSummary(s);
  if (!T)
    return;
  const S = drawUsageAxes(T);
  const m = drawUsageBars(S);
  const { box: f, noteEl: E, sym: v, buckets: y, values: o, windowTotal: h, metric: C, avgPerBucket: p, scaleMax: d, W: M, padL: i, padR: r, padT: k, plotH: u, step: b, barW: a, svg: c } = S;
  const g = svgEl("g", { class: "usage-scrubber", opacity: "0", "pointer-events": "none" });
  const $ = svgEl("line", {
    class: "usage-scrub-line",
    x1: i,
    y1: k - 4,
    x2: i,
    y2: k + u
  });
  const B = svgEl("circle", { class: "usage-scrub-dot", cx: i, cy: k + u, r: "3.4" });
  g.append($, B);
  c.appendChild(g);
  const l = (e) => {
    const n = c.getBoundingClientRect();
    if (!n || n.width <= 0)
      return -1;
    const x = (e.clientX - n.left) / n.width * M;
    if (x < i - 6 || x > M - r + 6)
      return -1;
    return Math.max(0, Math.min(y.length - 1, Math.floor((x - i) / b)));
  };
  c.addEventListener("pointermove", (e) => {
    if (usageScrubPinnedTs != null && e.buttons === 0)
      return;
    const n = l(e);
    if (n < 0)
      return;
    const x = y[n].t;
    if (e.buttons === 1 && usageScrubPinnedTs != null) {
      usageScrubPinnedTs = x;
    }
    if (usageScrubHoverTs !== x) {
      usageScrubHoverTs = x;
      applyUsageScrubState();
    }
  });
  c.addEventListener("pointerleave", () => {
    if (usageScrubHoverTs != null) {
      usageScrubHoverTs = null;
      applyUsageScrubState();
    }
  });
  c.addEventListener("click", (e) => {
    const n = l(e);
    if (n < 0)
      return;
    const x = y[n].t;
    usageScrubPinnedTs = usageScrubPinnedTs === x ? null : x;
    usageScrubHoverTs = x;
    applyUsageScrubState();
  });
  f.innerHTML = "";
  f.appendChild(c);
  usageChartRuntime = {
    svg: c,
    series: s,
    buckets: y,
    values: o,
    sym: v,
    metric: C,
    windowTotal: h,
    avgPerBucket: p,
    barGroups: m,
    scrubGroup: g,
    scrubLine: $,
    scrubDot: B,
    W: M,
    padL: i,
    step: b,
    barW: a,
    padT: k,
    plotH: u,
    scaleMax: d
  };
  applyUsageScrubState();
  const t = [];
  if (Number(s.offChartCost) > 1e-4) {
    t.push(`另有 ${usageMoney(s.offChartCost, v)}（约 ${usageNum(s.offChartTokens)} token）属于更早的历史，只有累计值、没有逐时明细，因此不在上图里；所以本图合计会小于「总花费」。`);
  }
  if (s.countedSamples === 0) {
    t.push("所选时间窗内没有采样：要么这段时间真的没调用，要么逐轮明细已被容量上限淘汰（累计总量仍然准确）。");
  }
  E.textContent = t.join(" ");
}
