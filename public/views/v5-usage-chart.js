function applyUsageScrubState() {
    if (!usageChartRuntime)
        return;
    const { series, buckets, values, sym, metric, windowTotal, avgPerBucket, barGroups, scrubGroup, scrubLine, scrubDot, W, padL, step, padT, plotH, scaleMax, } = usageChartRuntime;
    const eyebrowEl = document.getElementById('usageChartEyebrow');
    const totalEl = document.getElementById('usageChartTotal');
    const hintEl = document.getElementById('usageChartHint');
    const resetBtn = document.getElementById('usageScrubReset');
    const calloutEl = document.getElementById('usageScrubCallout');
    const svg = usageChartRuntime.svg;
    const targetTs = usageScrubPinnedTs != null ? usageScrubPinnedTs : usageScrubHoverTs;
    let activeIdx = -1;
    if (targetTs != null) {
        activeIdx = buckets.findIndex((b) => b.t === targetTs);
    }
    if (activeIdx < 0 && usageScrubPinnedTs != null) {
        usageScrubPinnedTs = null;
    }
    if (resetBtn)
        resetBtn.hidden = usageScrubPinnedTs == null;
    if (activeIdx < 0) {
        svg.classList.remove('is-scrubbing');
        barGroups.forEach((g) => g.classList.remove('is-focus'));
        scrubGroup.setAttribute('opacity', '0');
        if (calloutEl)
            calloutEl.hidden = true;
        if (eyebrowEl)
            eyebrowEl.textContent = usageWindowTitle(series.hours || usageChartHours);
        if (totalEl) {
            totalEl.textContent =
                metric === 'tokens' ? `${usageNum(windowTotal)} Token` : usageMoney(windowTotal, sym);
        }
        if (hintEl) {
            const bucketLabel = series.bucketMs >= 3600000
                ? series.bucketMs >= 86400000
                    ? `${Math.round(series.bucketMs / 86400000)} 天`
                    : `${Math.round(series.bucketMs / 3600000)} 小时`
                : `${Math.round(series.bucketMs / 60000)} 分钟`;
            const busiest = series.busiest;
            const peakPart = busiest && (metric === 'cost' ? busiest.cost > 0 : busiest.tokens > 0)
                ? ` · 峰值 ${usageBucketClock(busiest.t, series.bucketMs)}（${metric === 'tokens' ? usageNum(busiest.tokens) : usageMoney(busiest.cost, sym)}）`
                : '';
            const avgPart = windowTotal > 0
                ? ` · 格均 ${metric === 'tokens' ? usageNum(avgPerBucket) : usageMoney(avgPerBucket, sym)}`
                : '';
            hintEl.textContent = `每格 ${bucketLabel}${avgPart}${peakPart}${series.estimated ? ' · 含兜底估算模型' : ''}`;
        }
        return;
    }
    const b = buckets[activeIdx];
    const v = values[activeIdx];
    svg.classList.add('is-scrubbing');
    barGroups.forEach((g, idx) => g.classList.toggle('is-focus', idx === activeIdx));
    const cx = padL + activeIdx * step + step / 2;
    const h = v > 0 ? Math.max(3.5, (v / scaleMax) * plotH) : 0;
    const topY = v > 0 ? padT + plotH - h : padT + plotH - 2;
    scrubLine.setAttribute('x1', String(cx));
    scrubLine.setAttribute('x2', String(cx));
    scrubDot.setAttribute('cx', String(cx));
    scrubDot.setAttribute('cy', String(Math.max(padT + 3, topY)));
    scrubGroup.setAttribute('opacity', '1');
    const rangeStr = usageBucketRangeText(b.t, series.bucketMs);
    const turnsStr = b.turns > 0 ? `${usageNum(b.turns)} 轮 (${usageNum(b.steps)} 步)` : '无调用';
    if (eyebrowEl) {
        eyebrowEl.textContent = `${rangeStr} · ${turnsStr}${usageScrubPinnedTs != null ? ' · 已锁定' : ''}`;
    }
    if (totalEl) {
        totalEl.textContent = metric === 'tokens' ? `${usageNum(v)} Token` : usageMoney(v, sym);
    }
    const newIn = (Number(b.cacheMiss) || 0) + (Number(b.cacheWrite) || 0);
    const hitIn = Number(b.cacheHit) || 0;
    const outTok = Number(b.output) || 0;
    const sessionNames = Array.isArray(b.keys) && b.keys.length
        ? b.keys
            .slice(0, 3)
            .map((k) => usageSessionLabel(k))
            .join('、') + (b.keys.length > 3 ? ` 等${b.keys.length}个` : '')
        : '';
    if (hintEl) {
        hintEl.textContent =
            v > 0
                ? `输出 ${usageNum(outTok)} · 新输入 ${usageNum(newIn)} · 缓存复用 ${usageNum(hitIn)}${sessionNames ? ' · ' + sessionNames : ''}`
                : !usageIsFlatPricing
                    ? `该时段无调用（${b.tier === 'peak' ? '高峰时段' : '空闲时段'}）`
                    : '该时段无调用记录';
    }
    if (calloutEl) {
        const valStr = metric === 'tokens' ? `${usageNum(v)} Token` : usageMoney(v, sym);
        const subStr = v > 0
            ? metric === 'tokens'
                ? `折算 ${usageMoney(b.cost, sym)} · ${turnsStr}`
                : `共 ${usageNum(b.tokens)} Token · ${turnsStr}`
            : '0 消耗';
        calloutEl.innerHTML = `<div class="usc-time">${esc(rangeStr)}</div><div class="usc-val">${esc(valStr)}</div><div class="usc-sub">${esc(subStr)}</div>`;
        calloutEl.hidden = false;
        const pctX = Math.max(10, Math.min(90, (cx / W) * 100));
        calloutEl.style.left = `${pctX.toFixed(2)}%`;
    }
}
function prepareUsageSummary(series) {
    const box = document.getElementById('usageChart');
    const eyebrowEl = document.getElementById('usageChartEyebrow');
    const totalEl = document.getElementById('usageChartTotal');
    const hintEl = document.getElementById('usageChartHint');
    const noteEl = document.getElementById('usageChartNote');
    const kpisEl = document.getElementById('usageChartKpis');
    const calloutEl = document.getElementById('usageScrubCallout');
    usageChartData = series;
    syncUsageLegendDom();
    const sym = series?.symbol || '¥';
    const buckets = Array.isArray(series?.buckets) ? series.buckets : [];
    if (!buckets.length) {
        usageChartRuntime = null;
        box.innerHTML = '';
        box.textContent = '暂无数据';
        if (eyebrowEl)
            eyebrowEl.textContent = usageWindowTitle(usageChartHours);
        totalEl.textContent = '—';
        hintEl.textContent = '还没有用量记录';
        noteEl.textContent = '';
        if (kpisEl)
            kpisEl.innerHTML = '';
        if (calloutEl)
            calloutEl.hidden = true;
        return;
    }
    const metric = usageChartMetric;
    const values = buckets.map((b) => usageBucketValue(b, metric));
    const max = Math.max(...values, 0);
    const scaleMax = max > 0 ? max : 1;
    const windowTotal = values.reduce((sum, v) => sum + v, 0);
    const activeBucketCount = values.filter((v) => v > 0).length;
    const avgPerBucket = buckets.length > 0 ? windowTotal / buckets.length : 0;
    // 右侧电池健康式双色构成条（主动输出+新输入 vs 缓存复用）
    if (kpisEl) {
        let sumOutMiss = 0;
        let sumCacheHit = 0;
        let sumTurns = 0;
        for (const b of buckets) {
            sumOutMiss += (Number(b.output) || 0) + (Number(b.cacheMiss) || 0) + (Number(b.cacheWrite) || 0);
            sumCacheHit += Number(b.cacheHit) || 0;
            sumTurns += Number(b.turns) || 0;
        }
        const sumAllTok = sumOutMiss + sumCacheHit;
        const cacheSharePct = sumAllTok > 0 ? Math.round((sumCacheHit / sumAllTok) * 100) : 0;
        const genSharePct = sumAllTok > 0 ? Math.max(0, 100 - cacheSharePct) : 0;
        const dispTurns = Number(series?.totals?.turns) || sumTurns;
        kpisEl.innerHTML =
            `<div class="ub-kpi-item">` +
                `<span class="ub-kpi-label">活跃度</span>` +
                `<strong class="ub-kpi-val">${activeBucketCount}<small>/${buckets.length} 格</small> · ${usageNum(dispTurns)} 轮</strong>` +
                `</div>` +
                `<div class="ub-kpi-item ub-kpi-split">` +
                `<div class="ub-kpi-split-head"><span>生成/新输入 <b>${genSharePct}%</b></span><span>缓存复用 <b>${cacheSharePct}%</b></span></div>` +
                `<div class="ub-battery-meter"><i class="ub-meter-gen" style="width:${genSharePct}%"></i><i class="ub-meter-cache" style="width:${cacheSharePct}%"></i></div>` +
                `</div>`;
    }
    return {
        box,
        noteEl,
        sym,
        series,
        buckets,
        values,
        windowTotal,
        activeBucketCount,
        metric,
        avgPerBucket,
        scaleMax,
        max,
    };
}
function drawUsageAxes(summary) {
    const { sym, series, buckets, metric, avgPerBucket, scaleMax, max } = summary; // Apple Battery 坐标系：左侧与上方大数字严格左对齐，右侧放置纵轴刻度
    const W = 960;
    const H = 224;
    const padL = 6;
    const padR = 66;
    const padT = 14;
    const padB = 30;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const step = plotW / buckets.length;
    const barW = Math.min(20, Math.max(3.5, step * 0.62));
    const barRx = Math.min(5, Math.max(1.8, barW * 0.42));
    const svg = svgEl('svg', {
        viewBox: `0 0 ${W} ${H}`,
        role: 'img',
        'aria-label': `${usageMetricLabel(metric)}随时间的走势图`,
    });
    const defs = svgEl('defs');
    const makeGrad = (id, topColor, botColor) => {
        const g = svgEl('linearGradient', { id, x1: '0', y1: '0', x2: '0', y2: '1' });
        g.appendChild(svgEl('stop', { offset: '0%', 'stop-color': topColor }));
        g.appendChild(svgEl('stop', { offset: '100%', 'stop-color': botColor }));
        return g;
    };
    defs.appendChild(makeGrad('ubGradBlue', '#1A8CFF', '#0066EB'));
    defs.appendChild(makeGrad('ubGradCyan', '#70D7FF', '#38BDF8'));
    defs.appendChild(makeGrad('ubGradPeak', '#FFAA1D', '#F57C00'));
    defs.appendChild(makeGrad('ubGradMixed', '#7C7AFF', '#5856D6'));
    svg.appendChild(defs);
    // 1) 水平参考线 + 右侧纵轴刻度（0 / 50% / 100%）
    for (let i = 0; i <= 2; i += 1) {
        const y = padT + plotH - (plotH * i) / 2;
        svg.appendChild(svgEl('line', {
            class: i === 0 ? 'usage-grid is-baseline' : 'usage-grid is-subgrid',
            x1: padL,
            y1: y,
            x2: W - padR,
            y2: y,
        }));
        const label = svgEl('text', {
            class: 'usage-axis is-y',
            x: W - padR + 10,
            y: y + 3.5,
            'text-anchor': 'start',
        });
        label.textContent = usageAxisValue(max > 0 ? (scaleMax * i) / 2 : 0, metric, sym);
        svg.appendChild(label);
    }
    // 2) Apple 垂直时段区间分割虚线 + 左对齐区间时刻标签
    const targetSlots = buckets.length >= 36 ? 6 : Math.min(6, Math.max(3, buckets.length));
    const tickEvery = Math.max(1, Math.round(buckets.length / targetSlots));
    let prevTickTs = null;
    for (let i = 0; i < buckets.length; i += tickEvery) {
        const vx = padL + i * step;
        svg.appendChild(svgEl('line', {
            class: 'usage-vgrid',
            x1: vx,
            y1: padT,
            x2: vx,
            y2: padT + plotH + 14,
        }));
        if (W - padR - vx >= 44) {
            const label = svgEl('text', {
                class: 'usage-axis is-x',
                x: vx + 5,
                y: padT + plotH + 16,
                'text-anchor': 'start',
            });
            label.textContent = usageSlotTickLabel(buckets[i].t, series.bucketMs, prevTickTs);
            prevTickTs = buckets[i].t;
            svg.appendChild(label);
        }
    }
    // 右端闭合时段边界细线
    svg.appendChild(svgEl('line', {
        class: 'usage-vgrid',
        x1: W - padR,
        y1: padT,
        x2: W - padR,
        y2: padT + plotH + 14,
    }));
    // 3) 窗口均值水平虚线（Apple Screen Time / Battery Average Line）
    if (max > 0 && avgPerBucket > 0) {
        const yAvg = padT + plotH - Math.min(plotH, (avgPerBucket / scaleMax) * plotH);
        svg.appendChild(svgEl('line', {
            class: 'usage-avg-line',
            x1: padL,
            y1: yAvg,
            x2: W - padR,
            y2: yAvg,
        }));
        // 若与 0 / 50% / 100% 三条刻度距离 ≥ 13px，则在右侧标出「均」字微签
        const distToTicks = [0, 0.5, 1].map((r) => Math.abs(yAvg - (padT + plotH - plotH * r)));
        if (Math.min(...distToTicks) >= 13) {
            const avgTag = svgEl('text', {
                class: 'usage-axis is-avg-tag',
                x: W - padR + 10,
                y: yAvg + 3.5,
                'text-anchor': 'start',
            });
            avgTag.textContent = '均值';
            svg.appendChild(avgTag);
        }
    }
    return { ...summary, defs, W, H, padL, padR, padB, padT, plotH, plotW, step, barW, barRx, svg };
}
function drawUsageBars({ buckets, values, metric, scaleMax, padL, padT, plotH, step, barW, barRx, svg, defs, }) {
    // 4) 双层堆叠圆顶胶囊柱 + 空桶微底座
    const barsLayer = svgEl('g', { class: 'usage-bars-layer' });
    const barGroups = [];
    for (let i = 0; i < buckets.length; i += 1) {
        const b = buckets[i];
        const v = values[i];
        const x = padL + i * step + (step - barW) / 2;
        const g = svgEl('g', { class: 'usage-bar-group', 'data-idx': i });
        if (v <= 0) {
            g.appendChild(svgEl('rect', {
                x,
                y: padT + plotH - 2,
                width: barW,
                height: 2,
                rx: 1,
                class: 'usage-bar-stub',
            }));
        }
        else {
            const h = Math.max(3.5, (v / scaleMax) * plotH);
            const yTop = padT + plotH - h;
            const clipId = `ubBarClip_${i}`;
            const cp = svgEl('clipPath', { id: clipId });
            // 上端完整胶囊圆角、下端平齐贴合 0 基线（通过高度多延 3px 再被基线截齐实现上圆下平）
            const clipRect = svgEl('rect', {
                x,
                y: yTop,
                width: barW,
                height: h + barRx,
                rx: barRx,
                ry: barRx,
            });
            cp.appendChild(clipRect);
            defs.appendChild(cp);
            const inner = svgEl('g', { 'clip-path': `url(#${clipId})` });
            if (usageIsFlatPricing) {
                const activeRatio = usageBucketActiveShare(b, metric);
                const activeH = Math.max(h > 4 ? 2 : h, h * activeRatio);
                const cacheH = Math.max(0, h - activeH);
                if (cacheH > 0.4) {
                    inner.appendChild(svgEl('rect', {
                        x,
                        y: yTop,
                        width: barW,
                        height: cacheH + 0.6,
                        class: 'usage-bar-cache',
                        fill: 'url(#ubGradCyan)',
                    }));
                }
                inner.appendChild(svgEl('rect', {
                    x,
                    y: yTop + cacheH,
                    width: barW,
                    height: activeH,
                    class: 'usage-bar-off',
                    fill: 'url(#ubGradBlue)',
                }));
            }
            else {
                const tierKey = b.tier === 'peak' ? 'peak' : b.tier === 'mixed' ? 'mixed' : 'off';
                const fillUrl = tierKey === 'peak'
                    ? 'url(#ubGradPeak)'
                    : tierKey === 'mixed'
                        ? 'url(#ubGradMixed)'
                        : 'url(#ubGradBlue)';
                inner.appendChild(svgEl('rect', {
                    x,
                    y: yTop,
                    width: barW,
                    height: h,
                    class: `usage-bar-${tierKey}`,
                    fill: fillUrl,
                }));
            }
            g.appendChild(inner);
        }
        barGroups.push(g);
        barsLayer.appendChild(g);
    }
    svg.appendChild(barsLayer);
    return barGroups;
}
function renderUsageChart(series) {
    const summary = prepareUsageSummary(series);
    if (!summary)
        return;
    const axes = drawUsageAxes(summary);
    const barGroups = drawUsageBars(axes);
    const { box, noteEl, sym, buckets, values, windowTotal, metric, avgPerBucket, scaleMax, W, padL, padR, padT, plotH, step, barW, svg, } = axes; // 5) Apple Scrubber 垂直细指示针 + 柱顶圆点
    const scrubGroup = svgEl('g', { class: 'usage-scrubber', opacity: '0', 'pointer-events': 'none' });
    const scrubLine = svgEl('line', {
        class: 'usage-scrub-line',
        x1: padL,
        y1: padT - 4,
        x2: padL,
        y2: padT + plotH,
    });
    const scrubDot = svgEl('circle', { class: 'usage-scrub-dot', cx: padL, cy: padT + plotH, r: '3.4' });
    scrubGroup.append(scrubLine, scrubDot);
    svg.appendChild(scrubGroup);
    // 6) 1:1 Pointer 滑动检视与点击锁定
    const resolveBucketIdxFromEvent = (ev) => {
        const rect = svg.getBoundingClientRect();
        if (!rect || rect.width <= 0)
            return -1;
        const svgX = ((ev.clientX - rect.left) / rect.width) * W;
        if (svgX < padL - 6 || svgX > W - padR + 6)
            return -1;
        return Math.max(0, Math.min(buckets.length - 1, Math.floor((svgX - padL) / step)));
    };
    svg.addEventListener('pointermove', (ev) => {
        if (usageScrubPinnedTs != null && ev.buttons === 0)
            return;
        const idx = resolveBucketIdxFromEvent(ev);
        if (idx < 0)
            return;
        const ts = buckets[idx].t;
        if (ev.buttons === 1 && usageScrubPinnedTs != null) {
            usageScrubPinnedTs = ts;
        }
        if (usageScrubHoverTs !== ts) {
            usageScrubHoverTs = ts;
            applyUsageScrubState();
        }
    });
    svg.addEventListener('pointerleave', () => {
        if (usageScrubHoverTs != null) {
            usageScrubHoverTs = null;
            applyUsageScrubState();
        }
    });
    svg.addEventListener('click', (ev) => {
        const idx = resolveBucketIdxFromEvent(ev);
        if (idx < 0)
            return;
        const ts = buckets[idx].t;
        usageScrubPinnedTs = usageScrubPinnedTs === ts ? null : ts;
        usageScrubHoverTs = ts;
        applyUsageScrubState();
    });
    box.innerHTML = '';
    box.appendChild(svg);
    usageChartRuntime = {
        svg,
        series,
        buckets,
        values,
        sym,
        metric,
        windowTotal,
        avgPerBucket,
        barGroups,
        scrubGroup,
        scrubLine,
        scrubDot,
        W,
        padL,
        step,
        barW,
        padT,
        plotH,
        scaleMax,
    };
    applyUsageScrubState();
    // 图上一定要能看出"还有多少没画进来"：投影基线覆盖的更早历史没有逐时明细。
    const notes = [];
    if (Number(series.offChartCost) > 0.0001) {
        notes.push(`另有 ${usageMoney(series.offChartCost, sym)}（约 ${usageNum(series.offChartTokens)} token）属于更早的历史，只有累计值、没有逐时明细，因此不在上图里；所以本图合计会小于「总花费」。`);
    }
    if (series.countedSamples === 0) {
        notes.push('所选时间窗内没有采样：要么这段时间真的没调用，要么逐轮明细已被容量上限淘汰（累计总量仍然准确）。');
    }
    noteEl.textContent = notes.join(' ');
}
