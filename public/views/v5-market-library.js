function renderMarketSourcePanel(t) {
  if (!t?.panelSource)
    return;
  syncMarketSectionHeading();
  const e = marketState?.sourceInfo || {};
  const l = getMarketModulesMeta();
  const o = JSON.stringify([
    e.sourceMode || "auto",
    e.registryUrl || "",
    e.allowRemoteImages !== false,
    Boolean(e.fallbackUsed),
    e.fallbackReason || "",
    l.map((a) => `${a.id}:${a.label}`)
  ]);
  if (t.panelSource.__mktSourceSig === o && t.panelSource.innerHTML !== "")
    return;
  t.panelSource.__mktSourceSig = o;
  const n = l.map((a) => `<option value="${esc(a.id)}">${esc(a.label)} (${esc(a.id)})</option>`).join("");
  t.panelSource.innerHTML = `<div class="market-dev-card" style="margin-bottom:14px">
    <h4>插件开发者中心</h4>
    <p class="meta">下载一份 MD 发给 AI 即可开始开发 · 含 5.0 规范、模板与打包工具</p>
    <button type="button" class="small primary" id="sourceDeveloper">开发我的插件</button>
  </div><div class="market-dev-card" style="margin-bottom:14px">
    <h4>随包插件组合</h4>
    <p class="meta">只补装缺少的插件，保留已安装版本与设置。安装后请在「已安装」逐项授权。不改变运行模式。</p>
    <div class="row u-mt-8" style="flex-wrap:wrap;gap:8px">
      <select id="mktBundle" aria-label="插件组合" style="min-width:0;flex:1">
        <option value="lite">轻量 · 不加装插件</option>
        <option value="standard">标准 · 成语解析、群聊复读</option>
        <option value="full">完整 · 标准加外链视频、搜索排序</option>
        <option value="enhanced">增强 · 点歌、事实核查、表情学习策略</option>
      </select>
      <button type="button" class="small" id="mktApplyBundle">应用组合</button>
    </div>
  </div><div class="market-dev-grid">
    <div class="market-dev-card">
      <h4 class="u-m-0">${MKT_ICO.upload}本地安装自有插件</h4>
      <div class="meta">支持拖拽上传 <code>.zip</code> 压缩包、单个 <code>.mjs / .js</code> 脚本或整个插件目录，也可直接粘贴本机路径安装；自动扫描敏感权限并热加载挂载胶囊。</div>
      <label for="mktQuickLocalPath">本机插件路径（可选快捷导入）</label>
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <input type="text" id="mktQuickLocalPath" class="u-flex-1-min180" placeholder="例如 ~/my-plugin 或留空打开拖拽面板">
        <button type="button" class="small" id="mktQuickLocalInstallBtn">路径导入</button>
      </div>
      <div class="row u-mt-8" style="gap:8px;flex-wrap:wrap">
        <button type="button" class="small primary" data-mkt-open-local-modal="1">${MKT_ICO.upload}打开文件 / 文件夹拖拽安装器</button>
      </div>
    </div>

    <div class="market-dev-card">
      <h4 class="u-m-0">${MKT_ICO.send}提交已装插件到 GitHub MOD 仓库</h4>
      <div class="meta">把任意已安装并调试好的插件一键补齐标准清单、静态安全体检、生成确定性 <code>&lt;id&gt;-v&lt;version&gt;.zip</code>，直连提交到 <code>LeisureLake/agy-hakimipara</code> 的 <code>mods-registry</code> 分支。</div>
      <div class="meta u-mt-4">• <b>社区投稿</b>：自动 Fork 并创建带安全审计表的 Pull Request（或免 Token 网页投稿）<br>• <b>仓库维护者</b>：一键直推 <code>mods-registry</code> 立即更新索引上架商店</div>
      <div class="row u-mt-8" style="gap:8px;flex-wrap:wrap">
        <button type="button" class="small primary" data-mkt-open-publish-hub="1">${MKT_ICO.send}打开发布与投稿工作台</button>
      </div>
    </div>

    <div class="market-dev-card">
      <h4 class="u-m-0">${MKT_ICO.globe}插件市场索引源</h4>
      <div class="meta">默认「自动」优先读取你的 GitHub 官方商店源，离线或网络异常时自动无感回退本地内置源。</div>
      <label for="mktSourceMode">索引模式</label>
      <select id="mktSourceMode">
        <option value="auto"${e.sourceMode === "auto" ? " selected" : ""}>自动（远端优先，失败自动兜底本地源）</option>
        <option value="github"${e.sourceMode === "github" ? " selected" : ""}>GitHub 官方商店源 (LeisureLake)</option>
        <option value="local"${e.sourceMode === "local" ? " selected" : ""}>仅本地内置源 (market-catalog)</option>
        <option value="gitee"${e.sourceMode === "gitee" ? " selected" : ""}>Gitee 国内镜像</option>
        <option value="custom"${e.sourceMode === "custom" ? " selected" : ""}>自定义索引 URL</option>
      </select>
      <label for="mktRegistryUrl">自定义索引 URL（选填）</label>
      <input type="url" id="mktRegistryUrl" value="${esc(e.registryUrl || "")}" placeholder="https://.../index.json">
      <label class="row"><input type="checkbox" id="mktAllowRemoteImages"${e.allowRemoteImages !== false ? " checked" : ""}>加载外部图标和预览图</label>
      <div class="meta">浏览时，外部图片服务器可以看到你的 IP 地址和访问时间。关闭后仍可查看本地包内图片。</div>
      ${e.fallbackUsed ? `<div class="meta">当前已自动回退至本地内置源（${esc(e.fallbackReason || "远端暂不可达")}）</div>` : ""}
      <div class="row u-mt-8" style="gap:8px">
        <button type="button" class="small primary" id="mktSaveSourceBtn">保存并刷新索引</button>
      </div>
    </div>

    <div class="market-dev-card">
      <h4 class="u-m-0">${MKT_ICO.puzzle}新建本地插件模板</h4>
      <div class="meta">在数据目录生成包含 <code>extension.json</code>、<code>index.mjs</code>、<code>README.md</code>、<code>LICENSE</code> 的标准目录插件并自动热加载。</div>
      <label for="mktNewId">插件 ID *（小写字母开头，含小写字母/数字/-）</label>
      <input type="text" id="mktNewId" placeholder="例如 my-cool-helper">
      <label for="mktNewName">胶囊显示名称 *</label>
      <input type="text" id="mktNewName" placeholder="例如 群聊实用小助手">
      <label for="mktNewModule">归属侧边栏模块 *</label>
      <select id="mktNewModule">${n}</select>
      <label for="mktNewDesc">功能简介</label>
      <input type="text" id="mktNewDesc" placeholder="一句话描述插件用途">
      <div class="row u-mt-8" style="gap:8px;align-items:center">
        <button type="button" class="small primary" id="mktCreateScaffoldBtn">一键生成并热加载</button>
        <span class="meta" id="mktScaffoldMsg"></span>
      </div>
    </div>
  </div>`;
  t.panelSource.querySelector?.("#sourceDeveloper")?.addEventListener?.("click", () => void openDeveloperCenter());
  t.panelSource.querySelector?.("#mktApplyBundle")?.addEventListener?.("click", () => {
    const a = t.panelSource.querySelector("#mktBundle");
    if (a)
      void installMarketBundle(a.value);
  });
  upgradeMarketDynamicControls(t.panelSource);
}
function restoreDeveloperPage() {
  try {
    if (location.hash === "#market" && sessionStorage.getItem("market.developer") === "1")
      void openDeveloperCenter();
  } catch {
    globalThis.noteFallback?.("market:developer:restore");
  }
}
if (typeof window.addEventListener === "function")
  window.addEventListener("load", restoreDeveloperPage, { once: true });
document.getElementById("extOpenMarketBtn")?.addEventListener?.("click", () => {
  void openExtensionMarket({ tab: "browse" });
});
document.getElementById("marketLocalInstallBtn")?.addEventListener?.("click", () => {
  openLocalInstallModal();
});
document.getElementById("marketOpenPublishBtn")?.addEventListener?.("click", () => {
  void openModPublishModal("");
});
document.getElementById("localInstallCloseTopBtn")?.addEventListener?.("click", closeLocalInstallModal);
document.getElementById("localInstallCancelBtn")?.addEventListener?.("click", closeLocalInstallModal);
document.getElementById("localInstallModalOverlay")?.addEventListener?.("click", (t) => {
  if (t.target?.id === "localInstallModalOverlay")
    closeLocalInstallModal();
});
document.getElementById("localInstallPickFileBtn")?.addEventListener?.("click", (t) => {
  t.stopPropagation?.();
  const e = document.getElementById("localInstallFileInput");
  if (e) {
    e.value = "";
    e.click();
  }
});
document.getElementById("localInstallPickDirBtn")?.addEventListener?.("click", (t) => {
  t.stopPropagation?.();
  const e = document.getElementById("localInstallDirInput");
  if (e) {
    e.value = "";
    e.click();
  }
});
document.getElementById("localInstallFileInput")?.addEventListener?.("change", (t) => {
  const e = Array.from(t.target?.files || []);
  if (e.length)
    void handleBrowserFileInstall(e.map((l) => ({ relPath: l.name, file: l })));
});
document.getElementById("localInstallDirInput")?.addEventListener?.("change", (t) => {
  const e = Array.from(t.target?.files || []);
  if (e.length)
    void handleBrowserFileInstall(e.map((l) => ({ relPath: l.webkitRelativePath || l.name, file: l })));
});
document.getElementById("localInstallByPathBtn")?.addEventListener?.("click", () => {
  const t = document.getElementById("localInstallPathInput")?.value?.trim() || "";
  if (!t) {
    setLocalInstallStatus("请输入本机路径、pr:编号（如 pr:78）或 GitHub/HTTPS 插件链接", true);
    return;
  }
  const e = collectLocalInstallModalOverrides();
  if (isRemoteExtensionSpecClient(t)) {
    void installLocalExtension({ remoteUrl: t, ...e });
  } else {
    void installLocalExtension({ localPath: t, ...e });
  }
});
const __localDropZone = document.getElementById("localInstallDropZone");
if (__localDropZone) {
  __localDropZone.addEventListener?.("click", (t) => {
    if (t.target?.closest?.("button"))
      return;
    const e = document.getElementById("localInstallFileInput");
    if (e) {
      e.value = "";
      e.click();
    }
  });
  __localDropZone.addEventListener?.("dragover", (t) => {
    t.preventDefault?.();
    __localDropZone.classList?.add("is-dragover");
  });
  __localDropZone.addEventListener?.("dragleave", () => {
    __localDropZone.classList?.remove("is-dragover");
  });
  __localDropZone.addEventListener?.("drop", async (t) => {
    t.preventDefault?.();
    __localDropZone.classList?.remove("is-dragover");
    try {
      const e = await extractDroppedFileRecords(t.dataTransfer);
      if (e.length) {
        await handleBrowserFileInstall(e);
      }
    } catch (e) {
      setLocalInstallStatus(e?.message || String(e), true);
    }
  });
}
const __marketSourcePill = document.getElementById("marketSourcePill");
if (__marketSourcePill) {
  if (__marketSourcePill.style)
    __marketSourcePill.style.cursor = "pointer";
  __marketSourcePill.addEventListener?.("click", () => {
    void refreshExtensionMarket({ force: true });
  });
}
document.getElementById("marketMainTabs")?.addEventListener?.("click", (t) => {
  const e = document.getElementById("marketMainTabs");
  const l = t.target?.closest?.(".v2-main-tab") || getMarketTabButtons(e).find((n) => n === t.target || n.contains?.(t.target));
  const o = l?.dataset?.marketTab || l?.getAttribute?.("data-market-tab");
  if (!o)
    return;
  setMarketTab(o, { animate: true });
});
