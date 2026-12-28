function renderHookDiagnostics(items) {
    if (!items?.length)
        return '';
    const names = {
        onMessage: '消息',
        onBeforeWake: '唤醒前',
        onAfterReply: '回复后',
        onTick: '后台任务',
        onMessageSummary: '消息摘要',
    };
    const now = Date.now();
    const rows = items.map(({ id, hookHealth: h, tickHealth: t }) => {
        const until = Math.max(h?.slowRetryAt || 0, h?.circuitOpenUntil || 0, t?.retryAt || 0);
        const cooldowns = (h?.cooldowns || [])
            .filter((c) => c.until > now)
            .map((c) => esc(names[c.name] || '其他') +
            (c.cause === 'error' ? '异常' : '慢调用') +
            '冷却剩余 ' +
            Math.ceil((c.until - now) / 1000) +
            ' 秒');
        if (t && t.retryAt > now)
            cooldowns.push('后台任务重试还需 ' + Math.ceil((t.retryAt - now) / 1000) + ' 秒');
        const stages = (h?.stages || []).map((s) => esc(names[s.name] || '其他') +
            ' ' +
            Number(s.p50) +
            ' / ' +
            Number(s.p95) +
            '（' +
            Number(s.count) +
            ' 次）');
        return ('<tr><td>' +
            esc(id) +
            '</td><td>' +
            (stages.join('<br>') || '—') +
            '</td><td>' +
            (Number(h?.slowCount) || 0) +
            ' / ' +
            (Number(h?.timeouts) || 0) +
            '</td><td>' +
            (cooldowns.join('<br>') ||
                (until > now ? '后台冷却剩余 ' + Math.ceil((until - now) / 1000) + ' 秒' : '无冷却')) +
            '</td></tr>');
    });
    return ('<details><summary>逐插件钩子耗时与冷却状态</summary><div style="overflow:auto"><table><thead><tr><th>插件</th><th>最近 128 次内 P50 / P95（ms）</th><th>累计慢调用 / 超时</th><th>刷新时状态</th></tr></thead><tbody>' +
        rows.join('') +
        '</tbody></table></div></details>');
}
function renderPluginDiagnostics(stats) {
    const d = stats?.diagnostics;
    const chat = stats?.chatDiagnostics;
    const names = { onMessage: '消息', onBeforeWake: '唤醒前', command: '命令' };
    const waitHtml = chat
        ? `<div class="meta">聊天等待 · P50 / P95（ms）</div>
    <div>${chat.stages.map((s) => `${names[s.name] || '其他'} ${Number(s.p50)} / ${Number(s.p95)}（${Number(s.count)} 次）`).join(' · ') || '暂无样本'}</div>
    <div class="meta">后台观察 · 等待 ${Number(chat.queued)} · 执行 ${Number(chat.active)} · 完成 ${Number(chat.completed)} · 丢弃 ${Number(chat.dropped)} · 超时 ${Number(chat.timeouts)} · 异常 ${Number(chat.errors)}</div>`
        : '';
    if (!d)
        return waitHtml
            ? `<section class="market-diagnostics">${waitHtml}<button type="button" class="small" data-refresh-diagnostics>刷新诊断</button></section>`
            : '';
    const labels = {
        ready: '运行中',
        recovering: '恢复中',
        backoff: '恢复失败，稍后重试',
        idle: '空闲',
        offline: '离线，下次调用时恢复',
        closed: '已关闭',
        failed: '加载失败',
    };
    const hostRows = (d.hosts || [])
        .map((h) => {
        const quota = h.workQuota;
        const queue = quota
            ? ' · 管理任务 ' + Number(quota.running) + '/' + Number(quota.total) + ' · 限流 ' + Number(quota.rejected)
            : '';
        const r = h.resources;
        const usage = r ? `${(Number(r.rss) / 1048576).toFixed(1)} MiB · CPU ${Number(r.cpuMs)} ms` : '暂无采样';
        return `<tr><td>${h.name === 'shared' ? '共享宿主' : '编曲工坊'}</td>
      <td>${labels[h.state] || '未知'}</td><td>${Number(h.pid) || '—'}</td>
      <td>${Number(h.pending)}</td><td>${Number(h.timeouts)} / ${Number(h.recoveries)}</td><td>${usage}${queue}</td></tr>`;
    })
        .join('');
    const rows = [...d.plugins].sort((a, b) => b.p95 - a.p95);
    return `<section class="market-diagnostics">
    <div><strong>插件运行诊断</strong> · ${labels[d.state] || '未知'}
      <button type="button" class="small" data-refresh-diagnostics>刷新诊断</button></div>
    <div class="meta">在途 ${Number(d.pending)} · 宿主超时 ${Number(d.timeouts)} · 自动恢复 ${Number(d.recoveries)} · 恢复失败 ${Number(d.failures)}</div>
    ${d.preparing || d.draining ? `<div class="meta">新进程准备中 ${Number(d.preparing || 0)} · 等待旧进程完成请求 ${Number(d.draining || 0)}</div>` : ''}
    ${hostRows
        ? `<table><thead><tr><th>进程</th><th>状态</th><th>PID</th><th>在途</th><th>超时 / 恢复</th><th>内存与累计 CPU</th></tr></thead>
      <tbody>${hostRows}</tbody></table>
      <div class="meta">最近一次调用返回时采样，仅统计宿主进程，不含外部渲染程序。</div>`
        : ''}
    ${waitHtml}
    ${rows.length
        ? `<table><thead><tr><th>插件</th><th>样本</th><th>异常</th><th>P50 (ms)</th><th>P95 (ms)</th></tr></thead>
      <tbody>${rows.map((r) => `<tr><td>${esc(r.id)}</td><td>${Number(r.count)}</td><td>${Number(r.errors)}</td><td>${Number(r.p50)}</td><td>${Number(r.p95)}</td></tr>`).join('')}</tbody></table>`
        : ''}
    <div class="meta">每个插件最近 128 次已完成调用，含抛出异常的调用。宿主超时单独统计。</div>
  </section>`;
}
