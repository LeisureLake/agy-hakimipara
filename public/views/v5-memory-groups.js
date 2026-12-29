function memoryGroupChoices(e) {
  const { groups: r, names: o } = collectMemScopes(e);
  for (const t of e?.facts ?? []) {
    if (t.visibility !== "dm")
      r.add(normalizeMemGroupId(t.scope));
  }
  const a = ["global"];
  for (const t of r) {
    if (!t || isMemPrivate(t))
      continue;
    a.push(t.startsWith("wechat:") ? "wechat:group:" + t.slice(7) : "group:" + t);
  }
  return { names: o, scopes: a };
}
async function loadMemGroupTab() {
  const e = document.getElementById("memGroupScopeList");
  if (!e)
    return;
  const r = memUiState.overview;
  const { names: o, scopes: a } = memoryGroupChoices(r);
  if (!a.includes(memUiState.selectedGroupScope))
    memUiState.selectedGroupScope = "global";
  e.innerHTML = a.map((t) => {
    const s = normalizeMemGroupId(t);
    const n = t === "global" ? "全局共享记忆" : formatMemScopeOption(s, o);
    const l = t === memUiState.selectedGroupScope;
    return `<button type="button" class="mem-member-item${l ? " is-selected" : ""}" data-gscope-select="${esc(t)}">
      <div class="mem-avatar-wrap"><span>${t === "global" ? "🌐" : "群"}</span></div>
      <div class="mem-member-body">
        <div class="mem-member-name">${esc(n)}</div>
        <div class="mem-member-sub">${esc(t)}</div>
      </div>
    </button>`;
  }).join("");
  e.querySelectorAll("[data-gscope-select]").forEach((t) => {
    t.addEventListener("click", () => {
      const s = t.dataset.gscopeSelect;
      memUiState.selectedGroupScope = s;
      memUiState.animateNextGroup = true;
      e.querySelectorAll("[data-gscope-select]").forEach((l) => {
        l.classList.toggle("is-selected", l.dataset.gscopeSelect === s);
      });
      const n = document.getElementById("memV2FactScope");
      if (n)
        n.value = s;
      void fetchMemGroupDetail(s);
      if (memUiState.factsQuery)
        void refreshSqliteMemoryOverview();
    });
  });
  await fetchMemGroupDetail(memUiState.selectedGroupScope);
}
let episodeReq = 0;
function createEpisodeCard(e, r, o, a) {
  const t = "/api/memory-v2/episodes";
  const s = document.createElement("article");
  s.className = "mem-fact-item";
  const n = e.note || e.excerpts.map((d) => d.who + " · " + d.text).join(" / ").slice(0, 160);
  s.innerHTML = '<div class="mem-card-head"><strong>' + esc(e.start) + " – " + esc(e.end.slice(-5)) + '</strong><span class="meta">' + Number(e.count) + " 条" + (e.pinned ? " · 已固定" : "") + (e.hidden ? " · 已停用" : "") + (e.note ? " · 已更正" : "") + '</span></div><div style="overflow-wrap:anywhere;margin:6px 0">' + esc(n || "无可展示摘录") + '</div><div class="row" style="gap:6px;flex-wrap:wrap"></div><div class="meta" style="white-space:pre-wrap;overflow-wrap:anywhere"></div>';
  const l = s.querySelector(".row");
  let m = false;
  let p = false;
  const i = [];
  function c(d) {
    for (const g of i)
      g.disabled = d;
  }
  const u = s.lastElementChild;
  for (const [d, g] of [
    ["source", "原文"],
    ["edit", "更正"],
    ["pin", e.pinned ? "取消固定" : "固定"],
    ["hide", e.hidden ? "恢复" : "停用"]
  ]) {
    const h = document.createElement("button");
    h.type = "button";
    h.className = "small";
    h.textContent = g;
    i.push(h);
    h.onclick = async () => {
      if (m || p || o !== episodeReq)
        return;
      if (d === "source" && u.textContent) {
        u.replaceChildren();
        return;
      }
      const w = async (E) => {
        if (m || o !== episodeReq)
          return;
        m = true;
        c(true);
        try {
          const f = await api(t, "POST", { scope: r, id: e.id, action: d, note: E });
          if (o !== episodeReq)
            return;
          if (!f.ok)
            throw Error(f.error);
          if (d === "source") {
            u.textContent = f.items.map((b) => "#" + b.id + " " + new Date(b.at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }) + " " + b.who + " · " + b.text).join("\n") || "原文已裁剪或含敏感内容";
          } else
            await a();
        } catch (f) {
          if (o !== episodeReq)
            return;
          if (p)
            showConsoleToast(String(f instanceof Error ? f.message : f));
          else
            u.textContent = String(f instanceof Error ? f.message : f);
        } finally {
          m = false;
          c(p || o !== episodeReq);
        }
      };
      if (d !== "edit")
        return w();
      const S = document.createElement("textarea"), v = document.createElement("button");
      S.value = e.note;
      S.maxLength = 220;
      S.placeholder = "更正后仅召回这段说明，留空恢复原摘录";
      v.type = "button";
      v.className = "small primary";
      v.textContent = "保存更正";
      p = true;
      c(true);
      const y = document.createElement("button");
      y.type = "button";
      y.className = "small";
      y.textContent = "取消";
      y.onclick = () => {
        if (m)
          return;
        p = false;
        c(false);
        u.replaceChildren();
      };
      v.onclick = async () => {
        if (m || !p || o !== episodeReq)
          return;
        v.disabled = y.disabled = S.disabled = true;
        try {
          await w(S.value);
        } finally {
          v.disabled = y.disabled = S.disabled = o !== episodeReq;
        }
      };
      u.replaceChildren(S, v, y);
      S.focus();
    };
    l.append(h);
  }
  return s;
}
async function loadEpisodes(e, r = 0, o = "", { keepPosition: a = false } = {}) {
  const t = ++episodeReq;
  const s = document.getElementById("groupEpisodes");
  if (!s)
    return;
  s.hidden = !/^(?:qq:)?group:\d+$/.test(e);
  if (s.hidden)
    return;
  const n = (i) => document.getElementById("episode" + i);
  const l = n("Rows"), m = n("Stats");
  if (!a) {
    l.replaceChildren();
    m.textContent = "正在整理本群记录…";
  }
  n("Query").value = o;
  n("Search").onclick = () => loadEpisodes(e, 0, n("Query").value);
  n("Query").onkeydown = (i) => {
    if (i.key === "Enter" && !i.isComposing)
      n("Search").click();
  };
  n("Prev").disabled = n("Next").disabled = true;
  const p = "/api/memory-v2/episodes";
  try {
    const i = await api(p + "?" + new URLSearchParams({
      scope: e,
      offset: String(r),
      q: o
    }));
    if (t !== episodeReq)
      return;
    if (!i.ok)
      throw Error(i.error);
    const c = i.input + i.cached, u = i.stats || {};
    m.textContent = (i.enabled ? "本群回忆" : "自动回忆已关闭") + " · 累计注入 " + (u.calls || 0) + " 次 · 有摘录 " + (u.hits || 0) + " 次 · " + (u.chars || 0) + " 字符 ｜ 今日输入 " + c.toLocaleString() + " Token · 缓存 " + (c ? (i.cached * 100 / c).toFixed(1) + "%" : "—") + (u.last_ids ? " ｜ 上次引用 " + (JSON.parse(u.last_ids).map((g) => "#" + g).join(" ") || "无") : "");
    n("Prev").disabled = r === 0;
    n("Next").disabled = !i.more;
    n("Prev").onclick = () => loadEpisodes(e, Math.max(0, r - 20), o);
    n("Next").onclick = () => loadEpisodes(e, r + 20, o);
    const d = document.createDocumentFragment();
    if (!i.items.length) {
      d.append(document.createTextNode("没有符合条件的回忆"));
    }
    for (const g of i.items) {
      d.append(createEpisodeCard(g, e, t, () => loadEpisodes(e, r, o, { keepPosition: true })));
    }
    withPreservedScroll(l, () => {
      l.replaceChildren(d);
    });
    if (!a && typeof animateMemPane === "function")
      animateMemPane(l, false);
  } catch (i) {
    if (t !== episodeReq)
      return;
    m.textContent = i instanceof Error ? i.message : String(i);
    if (a) {
      const c = document.createElement("button");
      c.type = "button";
      c.className = "small";
      c.textContent = "重新加载";
      c.onclick = () => {
        if (t !== episodeReq)
          return;
        c.disabled = true;
        void loadEpisodes(e, r, o, { keepPosition: true });
      };
      m.append(c);
    }
  }
}
async function fetchMemGroupDetail(e) {
  void loadEpisodes(e);
  const r = ++memUiState.groupReqSeq;
  const o = () => r === memUiState.groupReqSeq && e === memUiState.selectedGroupScope;
  const a = document.getElementById("memGroupSummaryInput");
  const t = document.getElementById("memSaveGroupSumBtn");
  const s = memUiState.groupDetail?.scope === e;
  if (!s) {
    memUiState.groupDetail = null;
    if (a)
      a.value = a.defaultValue = "";
    renderMemFactsList();
  }
  if (a)
    a.disabled = true;
  if (t)
    t.disabled = true;
  const n = memUiState.overview;
  const l = n?.groupNames || {};
  const m = document.getElementById("memV2FactScope");
  if (m)
    m.value = e;
  const p = normalizeMemGroupId(e);
  const i = document.getElementById("memGroupTitleLabel");
  if (i) {
    i.textContent = e === "global" ? "🌐 全局共享记忆 (global)" : "👥 " + formatMemScopeOption(p, l);
  }
  try {
    const c = await api("/api/memory-v2/group-detail?scope=" + encodeURIComponent(e));
    if (!o())
      return;
    if (!c?.ok || c.scope !== e)
      throw Error("group detail unavailable");
    memUiState.groupDetail = c;
    if (a && (!s || a.value === a.defaultValue)) {
      a.value = a.defaultValue = c.summary || "";
    }
    renderMemFactsList();
  } catch {
    if (!o())
      return;
    globalThis.noteFallback?.("memory-audit-wiki:fallback:fetchMemGroupDetail.api");
    showConsoleToast("群画像加载失败，请刷新后重试。");
  } finally {
    if (o() && memUiState.groupDetail?.scope === e) {
      if (a)
        a.disabled = false;
      if (t)
        t.disabled = false;
    }
  }
  if (r === memUiState.groupReqSeq && memUiState.animateNextGroup) {
    memUiState.animateNextGroup = false;
    animateMemPane(document.getElementById("memGroupDetailPane"), false);
  }
}
async function saveSelectedGroupSummary() {
  const e = document.getElementById("memGroupSummaryInput");
  const r = document.getElementById("memSaveGroupSumBtn");
  const o = memUiState.selectedGroupScope;
  const a = memUiState.groupDetail;
  if (!e || e.disabled || !r || r.disabled || !a || a.scope !== o)
    return;
  const t = memUiState.groupReqSeq;
  const s = e.value.trim();
  if (s.length > 400) {
    showConsoleToast("群画像摘要最多保存 400 个字符，请缩短后再保存。");
    return;
  }
  const n = () => t === memUiState.groupReqSeq && o === memUiState.selectedGroupScope;
  r.disabled = true;
  try {
    const l = await api("/api/memory-v2/group-summary", "POST", { scope: o, summary: s });
    if (!n())
      return;
    if (!l?.ok)
      throw Error("save failed");
    a.summary = s;
    e.defaultValue = s;
    showConsoleToast("✅ 已保存群画像摘要");
  } catch {
    if (n())
      showConsoleToast("群画像摘要保存失败，请重试。");
  } finally {
    if (n())
      r.disabled = false;
  }
}
document.getElementById("memGroupsRefreshBtn")?.addEventListener("click", () => void loadMemGroupTab());
document.getElementById("memSaveGroupSumBtn")?.addEventListener("click", () => void saveSelectedGroupSummary());
