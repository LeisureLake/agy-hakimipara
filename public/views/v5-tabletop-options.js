function fillTabletopConfigForm(e = {}) {
  typeof window < "u" && (window.__tabletopHydratingForm = !0);
  try {
    const a = e.enabled === !0, t = (b, f) => {
      const c = document.getElementById(b);
      c && (c.checked = !!f);
    };
    t("v2TabletopEnabled", a), t("v2TabletopAiHost", e.aiHost !== !1), t("v2TabletopAllowPrefixless", e.allowPrefixlessTrigger === !0);
    const o = e.enabledGames && typeof e.enabledGames == "object" ? e.enabledGames : {};
    t("v2TabletopGameSoup", o.turtle_soup !== !1), t("v2TabletopGameUndercover", o.undercover !== !1), t("v2TabletopGameBomb", o.number_bomb !== !1);
    const l = document.getElementById("v2TabletopIdleMin");
    l && (l.value = String(e.idleTimeoutMinutes ?? 15));
    const u = document.getElementById("v2TabletopAllowGroups");
    u && (u.value = Array.isArray(e.allowGroups) ? e.allowGroups.join(", ") : "");
    const m = document.getElementById("v2TabletopStatusPill");
    m && (m.textContent = a ? "已启用" : "未启用", m.className = a ? "pill g" : "pill");
  } finally {
    typeof window < "u" && (window.__tabletopHydratingForm = !1);
  }
}
async function loadTabletopConfig() {
  try {
    const e = await api("/api/tabletop/config");
    e?.ok && e.config && fillTabletopConfigForm(e.config);
  } catch {
    globalThis.noteFallback?.("social-v2-addons:fallback:loadTabletopConfig.api");
  }
}
function renderTabletopStatus(e = {}) {
  const a = Array.isArray(e.activeTables) ? e.activeTables : [], t = Array.isArray(e.packs) ? e.packs : [], o = e.bank || e.totals || {}, l = o.soupCount ?? o.turtleSoups ?? 0, u = o.pairCount ?? o.undercoverPairs ?? 0, m = document.getElementById("v2TabletopPackMsg");
  m && (l || u) && (m.textContent = `当前题库共 ${l} 碗海龟汤 · ${u} 组谁是卧底词对`);
  const b = document.getElementById("v2TabletopActiveTablesList");
  if (b)
    if (!a.length)
      b.innerHTML = '<span class="meta">当前暂无进行中的桌游桌局（群内发送 <code>.海龟汤</code>、<code>.谁是卧底</code> 或 <code>.数字炸弹</code> 即可开桌）。</span>';
    else {
      const c = [], s = Date.now();
      for (const n of a) {
        const i = n.gameType || n.game || "", p = document.createElement("div");
        p.className = "wake-monitor-item";
        const r = document.createElement("div");
        r.className = "wake-monitor-top";
        const d = document.createElement("strong"), g = n.gameLabel || (i === "turtle_soup" ? "海龟汤" : i === "number_bomb" ? "数字炸弹" : "谁是卧底"), E = Math.max(1, Math.ceil(Math.max(0, (Number(n.expiresAt) || 0) - s) / 6e4));
        d.textContent = `[${g}] ${n.sessionKey} · 入座 ${n.playerCount || 0} 人 · 距自动散桌约 ${E} 分钟`;
        const v = document.createElement("button");
        v.type = "button", v.className = "small is-subtle-danger", v.textContent = "强制散桌", v.addEventListener("click", async () => {
          (await api("/api/tabletop/tables/disband", "POST", { sessionKey: n.sessionKey }))?.ok && refreshTabletopStatus();
        }), r.append(d, v);
        const T = document.createElement("div");
        T.className = "meta";
        const k = Array.isArray(n.players) ? n.players.map((y) => `${y.seatNo}号 ${y.name}`).join("、") : "", w = i === "turtle_soup" ? `题目：《${n.title || n.puzzleTitle || "-"}》 · 已提问 ${n.questionCount || 0} 次 · 线索 ${n.hintsUsed || 0}/3` : i === "number_bomb" ? `当前区间：${n.range || "-"} · 第 ${n.round || 1} 轮` : `阶段：${n.phase === "lobby" ? "等待入座" : n.phase === "describe" ? `第 ${n.round} 轮发言` : `第 ${n.round} 轮投票`}`;
        T.textContent = `${w}${k ? ` · 座位：${k}` : ""}`, p.append(r, T), c.push(p);
      }
      b.replaceChildren(...c);
    }
  const f = document.getElementById("v2TabletopPacksList");
  if (f)
    if (!t.length)
      f.innerHTML = '<span class="meta">暂无已装载题包。</span>';
    else {
      const c = [];
      for (const s of t) {
        const n = document.createElement("div");
        n.className = "wake-monitor-item";
        const i = document.createElement("div");
        i.className = "wake-monitor-top";
        const p = document.createElement("strong");
        if (p.textContent = `${s.title || s.name || s.fileName} (${s.fileName}${s.builtin ? " · 内置题库" : ""})`, i.appendChild(p), !s.builtin) {
          const d = document.createElement("button");
          d.type = "button", d.className = "small is-subtle-danger", d.textContent = "移除题包", d.addEventListener("click", async () => {
            const g = await api("/api/tabletop/packs/delete", "POST", { id: s.id });
            g?.ok && renderTabletopStatus(g);
          }), i.appendChild(d);
        }
        const r = document.createElement("div");
        r.className = "meta", r.textContent = `海龟汤 ${s.soupCount || 0} 题 · 谁是卧底词对 ${s.pairCount ?? s.undercoverCount ?? 0} 组`, n.append(i, r), c.push(n);
      }
      f.replaceChildren(...c);
    }
}
async function refreshTabletopStatus() {
  try {
    const e = await api("/api/tabletop/status");
    e?.ok && renderTabletopStatus(e);
  } catch {
    globalThis.noteFallback?.("social-v2-addons:fallback:refreshTabletopStatus.api");
  }
}
document.getElementById("v2TabletopEnabled")?.addEventListener("change", function() {
  const e = document.getElementById("v2TabletopStatusPill");
  e && (e.textContent = this.checked ? "已启用" : "未启用", e.className = this.checked ? "pill g" : "pill");
});
let __tabletopAutoSaveTimer = null;
async function saveTabletopConfigFromUi({ silentToast: e = !1 } = {}) {
  const a = document.getElementById("v2TabletopSaveBtn");
  a && (a.disabled = !0);
  const t = document.getElementById("v2TabletopMsg");
  try {
    const o = {
      enabled: !!document.getElementById("v2TabletopEnabled")?.checked,
      aiHost: !!document.getElementById("v2TabletopAiHost")?.checked,
      allowPrefixlessTrigger: !!document.getElementById("v2TabletopAllowPrefixless")?.checked,
      enabledGames: {
        turtle_soup: document.getElementById("v2TabletopGameSoup")?.checked !== !1,
        undercover: document.getElementById("v2TabletopGameUndercover")?.checked !== !1,
        number_bomb: document.getElementById("v2TabletopGameBomb")?.checked !== !1
      },
      idleTimeoutMinutes: Number(document.getElementById("v2TabletopIdleMin")?.value) || 15,
      allowGroups: document.getElementById("v2TabletopAllowGroups")?.value || ""
    }, l = await api("/api/tabletop/config", "POST", { config: o });
    l?.ok && l.config ? (fillTabletopConfigForm(l.config), typeof renderV2FeatureHub == "function" && renderV2FeatureHub(), t && (t.textContent = "已自动保存并热生效", t.className = "meta ok"), typeof window < "u" && window.__lgAppleMotion?.showAutoSaveWhisper && window.__lgAppleMotion.showAutoSaveWhisper("section-v2-tabletop"), e || showConsoleToast("短局桌游设置已保存")) : t && (t.textContent = l?.error || "保存失败", t.className = "meta err");
  } catch (o) {
    t && (t.textContent = String(o?.message ?? o), t.className = "meta err");
  } finally {
    a && (a.disabled = !1);
  }
}
document.getElementById("v2TabletopSaveBtn")?.addEventListener("click", function() {
  __tabletopAutoSaveTimer && (clearTimeout(__tabletopAutoSaveTimer), __tabletopAutoSaveTimer = null), saveTabletopConfigFromUi({ silentToast: !1 });
});
for (const e of [
  "v2TabletopEnabled",
  "v2TabletopAiHost",
  "v2TabletopAllowPrefixless",
  "v2TabletopGameSoup",
  "v2TabletopGameUndercover",
  "v2TabletopGameBomb",
  "v2TabletopIdleMin",
  "v2TabletopAllowGroups"
])
  document.getElementById(e)?.addEventListener("change", (a) => {
    a && (a.__v2AutoSaveHandled = !0), !(typeof window < "u" && (window.__tabletopHydratingForm || window.__v2HydratingForm)) && (__tabletopAutoSaveTimer && clearTimeout(__tabletopAutoSaveTimer), __tabletopAutoSaveTimer = setTimeout(() => {
      __tabletopAutoSaveTimer = null, saveTabletopConfigFromUi({ silentToast: !0 });
    }, 280));
  });
document.getElementById("v2TabletopPackPickBtn")?.addEventListener("click", () => {
  document.getElementById("v2TabletopPackFileInput")?.click();
}), document.getElementById("v2TabletopPackFileInput")?.addEventListener("change", async (e) => {
  const a = e.target?.files?.[0];
  if (!a)
    return;
  const t = document.getElementById("v2TabletopPackMsg");
  try {
    const o = await a.text(), l = await api("/api/tabletop/packs/upload", "POST", { fileName: a.name, content: o });
    if (!l?.ok)
      throw new Error(l?.error || "导入题包失败");
    renderTabletopStatus(l), t && (t.textContent = `已导入题包 ${l.pack?.name || a.name}（海龟汤 ${l.pack?.soupCount || 0} · 卧底词 ${l.pack?.pairCount ?? l.pack?.undercoverCount ?? 0}）`, t.className = "meta ok");
  } catch (o) {
    t && (t.textContent = String(o?.message ?? o), t.className = "meta err");
  } finally {
    e.target.value = "";
  }
}), document.getElementById("v2TabletopPackPasteSaveBtn")?.addEventListener("click", async () => {
  const e = document.getElementById("v2TabletopPackNameInput")?.value?.trim() || "custom-tabletop.json", a = document.getElementById("v2TabletopPackContentInput")?.value || "", t = document.getElementById("v2TabletopPackMsg");
  try {
    const o = await api("/api/tabletop/packs/upload", "POST", { fileName: e, content: a });
    if (!o?.ok)
      throw new Error(o?.error || "保存题包失败");
    renderTabletopStatus(o);
    const l = document.getElementById("v2TabletopPackContentInput");
    l && (l.value = ""), t && (t.textContent = `已保存题包 ${o.pack?.fileName}`, t.className = "meta ok");
  } catch (o) {
    t && (t.textContent = String(o?.message ?? o), t.className = "meta err");
  }
}), document.getElementById("v2TabletopRefreshBtn")?.addEventListener("click", () => {
  loadTabletopConfig(), refreshTabletopStatus();
}), loadTabletopConfig(), refreshTabletopStatus();
