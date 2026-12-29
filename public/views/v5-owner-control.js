const ownerControlFlags = {
  recent: "最近消息和成员",
  history: "检索历史",
  memory: "群长期记忆",
  replies: "按需查回复",
  send: "确认后代发",
  share: "逐条批准指定记忆"
};
const ownerControlModes = {
  off: "完全隔离",
  read: "单向读取",
  control: "主人总控",
  both: "指定双向互通"
};
function ownerControlElement(t, e = "") {
  const n = document.createElement(t);
  n.textContent = e;
  return n;
}
function ownerControlButton(t, e) {
  const n = ownerControlElement("button", t);
  n.type = "button";
  n.addEventListener("click", e);
  return n;
}
function ownerControlField(t, e, n) {
  const o = ownerControlElement("label", t + " ");
  const r = ownerControlElement("input");
  r.type = e;
  if (e === "checkbox")
    r.checked = n === "true";
  else
    r.value = n;
  if (e !== "checkbox")
    r.style.maxWidth = "100%";
  o.style.display = "inline-flex";
  o.style.alignItems = "center";
  o.style.flexWrap = "wrap";
  o.style.gap = "0.45rem";
  o.append(r);
  return { el: o, input: r };
}
function ownerControlDate(t) {
  if (!t)
    return "";
  const e = new Date(t);
  return new Date(t - e.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
}
function ownerControlPreset(t, e) {
  const n = e !== "off";
  return {
    id: t.id,
    name: t.name,
    mode: e,
    recent: n,
    history: n,
    memory: n,
    replies: n,
    send: e === "control" || e === "both",
    share: e === "both"
  };
}
function ownerControlCard(t, e, n) {
  const o = e ?? ownerControlPreset(t, "off");
  const r = ownerControlElement("details");
  r.className = "settings-group";
  const c = ownerControlElement("summary");
  c.style.overflowWrap = "anywhere";
  const s = ownerControlElement("select");
  s.dataset.aqSkip = "1";
  s.setAttribute("aria-label", "按群预设 " + t.name);
  for (const [a, p] of Object.entries(ownerControlModes))
    s.add(new Option(p, a));
  s.value = o.mode;
  const g = ownerControlField("暂停", "checkbox", String(o.paused === true));
  const u = ownerControlElement("div");
  u.className = "row";
  u.style.flexWrap = "wrap";
  const f = /* @__PURE__ */ new Map();
  for (const a of Object.keys(ownerControlFlags)) {
    const p = ownerControlField(ownerControlFlags[a], "checkbox", String(o[a] === true));
    f.set(a, p.input);
    u.append(p.el);
  }
  const m = ownerControlField("每次条数（1–20）", "number", String(o.limit ?? 10));
  const w = ownerControlField("查询小时数（1–720）", "number", String(o.hours ?? 24));
  const l = ownerControlField("有效期至（留空表示长期授权）", "datetime-local", ownerControlDate(o.expiresAt));
  Object.assign(m.input, { min: "1", max: "20", required: true });
  Object.assign(w.input, { min: "1", max: "720", required: true });
  const b = ownerControlElement("p");
  const h = (a) => {
    const p = s.value;
    const v = ownerControlPreset(t, p);
    const k = [];
    for (const [x, C] of f) {
      if (a)
        C.checked = v[x];
      C.disabled = !v[x];
      if (C.checked && !C.disabled)
        k.push(ownerControlFlags[x]);
    }
    const O = g.input.checked || l.input.value && Date.parse(l.input.value) <= Date.now();
    c.textContent = t.name + "（" + t.id + "） · " + ownerControlModes[p] + (O ? " · 已暂停或到期" : "");
    b.textContent = "主人可用 " + (O ? "无" : k.join("、") || "无") + "。本群可见 " + (O ? "无" : k.filter((x) => x === ownerControlFlags.send || x === ownerControlFlags.share).join("、") || "无") + "。";
  };
  r.addEventListener("change", (a) => h(a.target === s));
  const i = ownerControlButton("撤销本群授权", () => {
    s.value = "off";
    h(true);
  });
  const d = ownerControlElement("div");
  d.style.cssText = "display:grid;gap:12px;padding:12px;grid-template-columns:repeat(auto-fit,minmax(min(215px,100%),1fr))";
  u.style.gridColumn = b.style.gridColumn = "1 / -1";
  d.append(s, g.el, u, m.el, w.el, l.el, b, i, ownerControlButton("清除本群指定记忆", n));
  r.append(c, d);
  h(false);
  function y() {
    const a = ownerControlPreset(t, s.value);
    for (const [p, v] of f)
      a[p] = v.checked && !v.disabled;
    return {
      ...a,
      paused: g.input.checked,
      limit: m.input.valueAsNumber,
      hours: w.input.valueAsNumber,
      expiresAt: l.input.value ? Date.parse(l.input.value) : 0
    };
  }
  return { panel: r, read: y };
}
function renderOwnerControl(t, e, n) {
  const o = e.policy;
  const r = ownerControlElement("form");
  r.style.cssText = "display:grid;gap:12px;min-width:0;grid-template-columns:minmax(0,1fr)";
  const c = ownerControlField("启用主人私聊总控", "checkbox", String(o.enabled));
  const s = ownerControlElement("p", "QQ 机器人 " + (o.botId || "未连接") + " · 主人 " + (o.ownerId || "未配置") + " · 已批准指定记忆 " + e.memoryCount + " 条");
  const g = ownerControlElement("p", "只有主人从 QQ 私聊明确查询时才读取，不订阅、不推送。默认最近 10 条，最多 20 条，群材料合计最多 1,200 字节。未选择的群保持隔离。");
  const u = ownerControlElement("p", "试试“查项目群最近十条”“回复项目群第 1 条，说八点到”“记住，项目群周五开会，只在这个群生效”。代发与共享记忆需要分别确认。引用回执可按需查回复。");
  const f = new Map(e.available.map((i) => [i.id, i]));
  for (const i of o.groups)
    if (!f.has(i.id))
      f.set(i.id, i);
  const m = [];
  const w = ownerControlElement("p", "试试“今天项目群发生了什么”“搜索项目群关于测试版本的消息”“查项目群长期记忆”。长期记忆只查授权时段内能核实机器人、角色和群来源的本地记录。启用指定共享后，本群相关提问可将已批准的资料送入本轮模型请求。撤销不会删除已经送达的消息。");
  r.append(s, c.el, g, u, w);
  for (const i of f.values()) {
    const d = ownerControlCard(i, o.groups.find((y) => y.id === i.id), () => {
      if (confirm("清除该群指定记忆？未保存的设置将丢失。"))
        void n({ clearGroup: i.id, version: o.version });
    });
    m.push(d);
    r.append(d.panel);
  }
  if (!m.length)
    r.append(ownerControlElement("p", "未找到可授权的 QQ 群，请先检查机器人连接和群白名单。"));
  const l = ownerControlElement("button", "保存逐群授权");
  l.type = "submit";
  const b = ownerControlButton("紧急关闭并撤销全部授权", () => {
    void n({ policy: { ...o, enabled: false, groups: [] } });
  });
  b.className = "danger";
  l.className = "primary";
  const h = ownerControlElement("div");
  h.style.cssText = "display:flex;flex-wrap:wrap;gap:8px";
  h.append(l, ownerControlButton("刷新", () => {
    void n();
  }), b);
  r.append(ownerControlElement("p", "撤销或修改须保存生效。紧急关闭立即生效。"), h);
  r.addEventListener("submit", (i) => {
    i.preventDefault();
    if (!confirm("保存将使原有授权和回执失效，请确认已逐群检查可见范围。"))
      return;
    const d = c.input.checked ? m.map((y) => y.read()).filter((y) => y.mode !== "off") : [];
    void n({ policy: { ...o, enabled: c.input.checked, groups: d } });
  });
  t.replaceChildren(r);
}
async function initOwnerControl() {
  const t = document.getElementById("ownerControlHost");
  if (!t)
    return;
  const e = ownerControlElement("p");
  e.setAttribute("role", "status");
  t.replaceChildren(e);
  let n = 0;
  async function o(r) {
    if (!t || !t.contains(e))
      return;
    const c = ++n;
    e.textContent = r ? "正在提交授权变更…" : "正在读取授权…";
    try {
      const s = await api("/api/owner-control", r ? "POST" : "GET", r);
      if (!t.contains(e) || n !== c)
        return;
      if (!s.policy || s.ok === false || !Array.isArray(s.available))
        throw Error("invalid response");
      renderOwnerControl(t, s, o);
      e.textContent = r ? "已更新授权" : "";
      t.prepend(e);
    } catch {
      if (n === c)
        e.textContent = "操作未确认。请检查控制台认证和连接，刷新后核对实际状态。";
    }
  }
  await o();
}
