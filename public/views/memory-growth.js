async function renderGrowthProfiles(payload) {
  const host = document.getElementById('growthProfiles');
  if (!host) return;
  try {
    const data = await api('/api/memory-v2/growth', payload ? 'POST' : 'GET', payload);
    if (!data?.ok) throw new Error('成长档案暂不可用');
    host.replaceChildren();
    const add = (parent, tag, text, cls = '') => {
      const el = document.createElement(tag);
      el.className = cls; el.textContent = text; parent.append(el); return el;
    };
    if (!data.profiles.length) add(host,'p','尚无已开启的会话。');
    for (const p of data.profiles) {
      const top = add(host,'div','','row');
      add(top,'strong',p.scope + (p.enabled ? ' · 成长中' : ' · 已暂停'));
      const control = (row, action, item) => {
        const btn = add(row,'button',action,'small');
        btn.type = 'button';
        btn.onclick = async () => {
          btn.disabled = true;
          try { await renderGrowthProfiles({scope:p.scope, action, item}); }
          finally { btn.disabled = false; }
        };
      };
      control(top,p.enabled ? '暂停' : '开启');
      if (p.enabled) add(top,'small','当前语气 · '+p.tone,'meta');
      if (p.group) add(top,'small','仅本群 · 不与私聊共享','meta');
      if (p.pendingTopic) add(host,'div','未完话题 · '+p.pendingTopic+'，仅在已批准的候选中优先考虑','meta');
      if (p.enabled && !p.group) control(top,p.linked ? '断开' : '联动');
      if (p.preview) add(host,'div','最近十分钟的成长提示预览 · '+p.preview.reason,'meta');
      for (const [k,days] of Object.entries(p.evidence)) {
        const row = add(host,'div','','row');
        add(row,'span', k+' · '+(p.interests.includes(k)?'兴趣':p.habits.includes(k)?'习惯':'观察中'));
        add(row,'small',days.join(' / '),'meta'); control(row,'撤销',k); control(row,'停用',k);
      }
      for (const k of p.blocked) control(add(host,'div',k+' · 已停用','row'),'恢复',k);
      for (const e of p.events.slice(0,6)) add(host,'div',new Date(e.at).toLocaleString()+' · '+e.why,'meta');
    }
  } catch { host.textContent = '读取或更新失败，请检查长期记忆设置并重新展开。'; }
}
