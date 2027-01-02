import { mutateExtensionRoot } from './v5/extension-common.js';
import { createPublishSettings, probeGhCliToken, REPO_SLUG_RE, } from './v5/extension-publish-settings.js';
export { maskGithubToken } from './v5/extension-publish-settings.js';
import { DEFAULT_MOD_REPO, DEFAULT_MOD_BRANCH, SEMVER_RE, detectCapabilitiesInFiles, normalizeLocalExtensionInput, auditExtensionFileEntries, fileBytes, isPlainObject, inferMetaFromScriptSource, generateDefaultReadme, generateDefaultMitLicense, collectInstalledFiles, persistExtensionChanges, } from './v5/extension-package.js';
export { DEFAULT_MOD_REPO, DEFAULT_MOD_BRANCH, SEMVER_RE, detectCapabilitiesInFiles, normalizeLocalExtensionInput, auditExtensionFileEntries, isTestPlaceholderExtension, } from './v5/extension-package.js';
import { createGitRequest, submitRegistryChange, } from './v5/extension-publish-git.js';
const message = (e) => (e instanceof Error ? e.message : String(e));
/**
 * 本地插件安装归一化、静态安全审计、确定性打包与 GitHub MOD 仓库一键发布器
 * (src/extension-publisher.js)
 *
 * 零第三方依赖（纯 Node 内置 crypto / fs / os / path / child_process）：
 * 1. 支持 4 种本地安装输入：.zip 压缩包（自动剥离 macOS __MACOSX 与单层包裹目录）、
 *    浏览器文件夹/多文件上传、单个 .mjs/.js 脚本（自动补齐标准目录结构）、本机磁盘路径导入；
 * 2. 与 scripts/market-check.mjs 对齐的静态能力扫描、反混淆校验与敏感凭据防泄漏扫描；
 * 3. 一键导出确定性 <id>-v<version>.zip，或通过 GitHub REST Git Data API（免本机 git 仓库）
 *    自动提交 Pull Request / 维护者直推至 LeisureLake/agy-hakimipara 的 mods-registry 分支。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CONSOLE_MODULES, normalizeCapabilities, normalizeExtensionModule, } from './extension-modules.js';
import { ID_RE, MARKET_SCHEMA_VERSION, compareVersions, createZipBuffer } from './extension-zip.js';
import { proxyAwareFetch } from './system-proxy.js';
import { isRemoteExtensionSpec, resolveRemoteExtensionInput } from './market-remote-import.js';
export function suggestNextPatchVersion(ver) {
    const m = String(ver || '1.0.0')
        .trim()
        .match(/^(\d+)\.(\d+)\.(\d+)/);
    if (!m)
        return '1.0.1';
    return `${Number(m[1])}.${Number(m[2])}.${Number(m[3]) + 1}`;
}
export function buildModsRegistryReadme(remoteIndex, repoSlug = DEFAULT_MOD_REPO) {
    const rows = (Array.isArray(remoteIndex.modules) ? remoteIndex.modules : []).map((m) => `| \`${m.id}\` | ${m.name} | \`${m.version}\` | \`${m.module}\` (${m.capsuleLabel || m.name}) | \`${(m.capabilities || []).join(', ') || 'none'}\` | \`${m.sizeBytes} B\` |`);
    const authoringDocUrl = `https://github.com/${repoSlug}/blob/main/docs/guides/EXTENSION_AUTHORING.md`;
    return [
        '# AGY哈基米控制台 · 官方插件市场索引分支 (`mods-registry`)',
        '',
        `> 本分支为独立 orphan 分支，托管 \`${repoSlug}\` 插件商店的精选扩展包与 \`index.json\` 索引。`,
        '> 所有 `test-*` 仅测试用占位包均已剔除；每个扩展包均通过 `scripts/market-check.mjs` 静态安全与能力审计。',
        '',
        `- 索引地址：\`${remoteIndex.assetsBase}index.json\``,
        `- 收录插件数：**${rows.length}**`,
        '',
        '| 插件 ID | 名称 | 版本 | 归属模块 / 胶囊 | 权限声明 | 包体积 |',
        '|---|---|---|---|---|---|',
        ...rows,
        '',
        '## 安装与试装',
        '',
        '- **商店一键安装**：打开 AGY哈基米控制台 → **「插件商店」** 搜索对应插件点击安装或更新即可生效，无需修改控制台源码。',
        '- **未合并 PR / 社区仓库试装（`v4.1.6+`）**：在「插件商店」远端导入输入框直接填写 `pr:<编号>`（如 `pr:78`）、GitHub PR / 仓库 / Gist 链接或 HTTPS `.zip` 地址，即可一键安全试装。',
        '',
        '## 开发与投稿规范（v4.1.6+）',
        '',
        `> 完整规范请查阅主分支文档：[插件开发与投稿规范 (EXTENSION_AUTHORING.md)](${authoringDocUrl})`,
        '',
        '- **目录必填文件**：`extensions/<id>/` 下必须包含 `extension.json`、`index.mjs`（或 `index.js`）、`README.md`、`LICENSE`，且 `extension.json` 的 `id` 需匹配 `/^[a-z][a-z0-9-]{1,39}$/` 并与目录名一致（禁止软链接、代码混淆与硬编码密钥）。',
        '- **模块与能力对齐**：`module` 须填 `daily`（日常工作台）/ `behavior`（聊天行为）/ `channels`（接入与频道）/ `ops`（管理与运维）；`capabilities` 数组必须与源码用到的 `network` / `filesystem` / `process` / `dynamic-code` / `plugin-config` / `onebot` / `external-mcp` 严格对齐。',
        '- **v4.1.6+ 通用扩展原语**：支持通过 `setupGuide.panelAction` + `postMessage` 在控制台内嵌 `<iframe sandbox="allow-scripts">` 可视化面板（HTML ≤ 512KB，物理隔离 Token），以及在 `hooks.onBeforeWake` 中依据 `isOwnerSession` 与 `recentUserText` 按话题按需返回 `extraPrompt`（闲聊 0 额外 Token）。',
        '- **零冲突投稿（推荐）**：在控制台「插件商店 → 发布到 GitHub MOD 仓库」免先安装直选源码或 `.zip` 提交纯源码 PR（仅改动 `extensions/<id>/*`，合并后由 Actions 自动打包更新 `packages/`、`index.json` 与本文件）；也支持提交标题以 `[MOD投稿]` 开头的 Issue 并上传 `.zip` 附件由机器人只读审查，发布需合并源码 PR。',
        '',
    ].join('\n');
}
function buildPrSummaryMarkdown({ entry, audit, fileCount, }) {
    const capsText = entry.capabilities.length > 0
        ? entry.capabilities.map((c) => `\`${c}\``).join(', ')
        : '无特殊敏感权限 (`[]`)';
    const lines = [
        '### 🧩 AGY哈基米插件市场 MOD 投稿与安全审查报告',
        '',
        '| 项目 | 内容 |',
        '|---|---|',
        `| **插件 ID** | \`${entry.id}\` |`,
        `| **显示名称 / 胶囊** | ${entry.name}（\`${entry.capsuleLabel}\`） |`,
        `| **版本号** | \`v${entry.version}\` |`,
        `| **归属模块** | ${CONSOLE_MODULES.find((m) => m.id === entry.module)?.label || entry.module} (\`${entry.module}\`) |`,
        `| **作者 / 协议** | ${entry.author} · \`${entry.license}\` |`,
        `| **权限声明** | ${capsText} |`,
        `| **安装包路径** | \`${entry.path}\`（共 ${fileCount} 个源码文件，\`${entry.sizeBytes} B\`） |`,
        `| **确定性 SHA-256** | \`${entry.sha256}\` |`,
        `| **本地静态安全审计** | ${audit.ok ? '✅ 已通过（必填文件、权限对齐、反混淆与凭据脱敏扫描）' : '⚠️ 待修复'} |`,
        '',
        '#### 功能简介',
        '',
        entry.description || '（无）',
        '',
        '> 由 AGY哈基米控制台「插件商店 → 发布到 GitHub MOD 仓库」自动打包生成。',
    ];
    return lines.join('\n');
}
/**
 * 创建插件本地准备、ZIP 导出与 GitHub MOD 仓库发布控制器。
 */
export function createExtensionPublisher({ extensionManager, stateDir = '', fetcher = proxyAwareFetch, probeGhTokenFn = probeGhCliToken, rememberProtectedCredential = null, log = () => { }, } = {}) {
    const resolvedStateDir = stateDir || extensionManager?.stateDir || '';
    const settingsFile = resolvedStateDir ? path.join(resolvedStateDir, 'github-mod-publisher.json') : '';
    const { readSavedSettings, writeSavedSettings, resolveAuthToken, getPublishConfig, updatePublishConfig, } = createPublishSettings({ rememberProtectedCredential, settingsFile, probeGhTokenFn });
    function manager() {
        if (!extensionManager)
            throw new Error('Extension manager unavailable');
        return extensionManager;
    }
    const ghRequest = createGitRequest(fetcher);
    const inspection = { manager, readSavedSettings, resolveAuthToken, fetcher, getPublishConfig };
    function inspectForPublish(id, options = {}) {
        const inspect = () => inspectPackage(inspection, id, options);
        if (!extensionManager || hasPackageInput(options.rawInput))
            return inspect();
        return mutateExtensionRoot(extensionManager.extensionsDir, inspect);
    }
    const publishToGithub = publishPackage.bind(null, {
        ghRequest,
        inspectForPublish,
        log,
        readSavedSettings,
        writeSavedSettings,
        resolveAuthToken,
    });
    async function verifyGithubAuth({ githubToken = '', repo = '' } = {}) {
        const saved = readSavedSettings();
        const targetRepo = REPO_SLUG_RE.test(String(repo || '').trim()) ? String(repo).trim() : saved.repo;
        const auth = resolveAuthToken(githubToken);
        if (!auth.token) {
            return {
                ok: false,
                status: 400,
                error: '未检测到 GitHub Token 或本机 gh CLI 登录态，请先粘贴 GitHub Personal Access Token',
            };
        }
        try {
            const userRes = await ghRequest(auth.token, '/user');
            const repoRes = await ghRequest(auth.token, `/repos/${targetRepo}`, { allow404: true });
            const login = String(userRes.data?.login || '');
            const canDirectPush = Boolean(repoRes.ok && repoRes.data?.permissions?.push);
            return {
                ok: true,
                login,
                name: String(userRes.data?.name || login),
                repo: targetRepo,
                branch: saved.branch,
                repoFound: repoRes.ok,
                canDirectPush,
                authSource: auth.source,
                maskedToken: auth.maskedToken,
            };
        }
        catch (err) {
            return {
                ok: false,
                status: isPlainObject(err) && err.status === 401 ? 401 : 400,
                error: isPlainObject(err) && err.status === 401
                    ? 'GitHub Token 无效或已过期，请检查 Token 权限（需 public_repo 或对应仓库 Contents + Pull requests 写权限）'
                    : message(err),
            };
        }
    }
    async function exportZipPackage(id, { patch = null, autoFix = true, persistChanges = false, rawInput = null } = {}) {
        const inspected = await inspectForPublish(id, {
            patch,
            autoFix,
            persistChanges: persistChanges && !rawInput,
            rawInput,
        });
        return {
            ok: true,
            id: inspected.id,
            fileName: inspected.zipFileName,
            zipBase64: inspected.zipBuf.toString('base64'),
            sha256: inspected.sha256,
            sizeBytes: inspected.sizeBytes,
            registryEntry: inspected.registryEntry,
            audit: inspected.audit,
            reviewMarkdown: inspected.reviewMarkdown,
            issueFallbackUrl: inspected.issueFallbackUrl,
        };
    }
    return {
        getPublishConfig,
        updatePublishConfig,
        verifyGithubAuth,
        inspectForPublish,
        exportZipPackage,
        publishToGithub,
    };
}
function locateInstalledExtensionOnDisk(manager, id) {
    const cleanId = String(id || '').trim();
    if (!ID_RE.test(cleanId)) {
        throw new Error(`插件 ID「${cleanId}」格式不合法（须以小写字母开头，仅含小写字母/数字/-，2~40 字符）`);
    }
    const extRoot = manager().extensionsDir;
    const dirPath = path.join(extRoot, cleanId);
    if (fs.lstatSync(dirPath, { throwIfNoEntry: false })?.isDirectory()) {
        return { kind: 'directory', dirPath, singleFilePath: '' };
    }
    for (const ext of ['.mjs', '.js']) {
        const fp = path.join(extRoot, `${cleanId}${ext}`);
        if (fs.lstatSync(fp, { throwIfNoEntry: false })?.isFile()) {
            return { kind: 'file', dirPath: '', singleFilePath: fp };
        }
    }
    const rec = manager()
        .list()
        .find((x) => x.id === cleanId);
    if (rec?.fileName) {
        const candidate = path.join(extRoot, rec.fileName);
        if (rec.isDirectory) {
            const subDir = path.dirname(candidate);
            if (fs.lstatSync(subDir, { throwIfNoEntry: false })?.isDirectory()) {
                return { kind: 'directory', dirPath: subDir, singleFilePath: '' };
            }
        }
        else if (fs.lstatSync(candidate, { throwIfNoEntry: false })?.isFile()) {
            return { kind: 'file', dirPath: '', singleFilePath: candidate };
        }
    }
    throw new Error(`本地未找到已安装插件「${cleanId}」`);
}
function hasPackageInput(rawInput) {
    return Boolean(isPlainObject(rawInput) &&
        (rawInput.zipBase64 ||
            (Array.isArray(rawInput.files) && rawInput.files.length > 0) ||
            rawInput.localPath ||
            rawInput.remoteUrl));
}
async function loadPublishFiles({ manager, fetcher, readSavedSettings, resolveAuthToken }, id, { rawInput = null, patch = null }) {
    const hasRawInput = hasPackageInput(rawInput);
    let cleanId = String(id || '').trim();
    let located = { kind: 'raw', dirPath: '', singleFilePath: '' };
    let loadedRec = null;
    let fileEntries = [];
    let wasRawSingleFile = false;
    if (hasRawInput && rawInput) {
        const savedForRemote = readSavedSettings();
        const authForRemote = resolveAuthToken();
        let effectiveRaw = { ...rawInput };
        const remoteCandidate = String(rawInput.remoteUrl || (isRemoteExtensionSpec(rawInput.localPath) ? rawInput.localPath : '')).trim();
        if (remoteCandidate) {
            const fetchedRemote = await resolveRemoteExtensionInput(remoteCandidate, {
                fetcher,
                defaultRepo: savedForRemote.repo,
                githubToken: authForRemote.token,
                overrideId: rawInput.overrideId || cleanId,
                overrideName: rawInput.overrideName || patch?.name || '',
            });
            effectiveRaw = { ...rawInput, ...fetchedRemote };
        }
        if (!effectiveRaw.overrideId && cleanId && ID_RE.test(cleanId)) {
            effectiveRaw.overrideId = cleanId;
        }
        const rawHadSingleOnly = Array.isArray(effectiveRaw.files) &&
            effectiveRaw.files.length === 1 &&
            !String(effectiveRaw.files[0]?.path || '')
                .toLowerCase()
                .endsWith('extension.json');
        const normalizedRaw = normalizeLocalExtensionInput(effectiveRaw);
        wasRawSingleFile = Boolean(normalizedRaw.autoWrapped && rawHadSingleOnly);
        cleanId = normalizedRaw.id;
        fileEntries = [...normalizedRaw.files.entries()];
    }
    else {
        located = locateInstalledExtensionOnDisk(manager, cleanId);
        loadedRec =
            manager()
                .list()
                .find((x) => x.id === cleanId) || null;
        if (located.kind === 'directory') {
            fileEntries = await collectInstalledFiles(located.dirPath);
        }
        else {
            fileEntries = [['index.mjs', await fs.promises.readFile(located.singleFilePath)]];
        }
    }
    const fileMap = new Map(fileEntries);
    return { fileMap, cleanId, loadedRec, located, hasRawInput, wasRawSingleFile };
}
function prepareManifest({ fileMap, cleanId, loadedRec }, { patch = null, autoFix = false }) {
    let manifest = null;
    if (fileMap.has('extension.json')) {
        try {
            manifest = JSON.parse(fileBytes(fileMap, 'extension.json')
                .toString('utf8')
                .replace(/^\uFEFF/, ''));
        }
        catch {
            manifest = null;
        }
    }
    const entryName = fileMap.has('index.mjs') ? 'index.mjs' : fileMap.has('index.js') ? 'index.js' : '';
    const entryCode = entryName ? fileBytes(fileMap, entryName).toString('utf8') : '';
    const inferred = inferMetaFromScriptSource(entryCode);
    const scan = detectCapabilitiesInFiles(fileMap);
    if (isPlainObject(patch) || autoFix) {
        const base = isPlainObject(manifest) ? { ...manifest } : {};
        const modInput = patch?.module ?? base.module ?? loadedRec?.module ?? inferred.module ?? 'ops';
        const modNorm = normalizeExtensionModule(modInput);
        const nextName = String(patch?.name ?? base.name ?? loadedRec?.name ?? inferred.name ?? cleanId)
            .trim()
            .slice(0, 60) || cleanId;
        const nextVerRaw = String(patch?.version ?? base.version ?? loadedRec?.version ?? inferred.version ?? '1.0.0').trim();
        const nextVer = SEMVER_RE.test(nextVerRaw) ? nextVerRaw : base.version || '1.0.0';
        const nextDesc = String(patch?.description ??
            base.description ??
            loadedRec?.description ??
            inferred.description ??
            `${nextName} 扩展插件`)
            .trim()
            .slice(0, 200);
        const nextAuthor = String(patch?.author ?? base.author ?? loadedRec?.author ?? inferred.author ?? 'HAKIMI☆PARA Community')
            .trim()
            .slice(0, 60) || 'HAKIMI☆PARA Community';
        const nextLicense = String(patch?.license ?? base.license ?? loadedRec?.license ?? inferred.license ?? 'MIT')
            .trim()
            .slice(0, 32) || 'MIT';
        const finalizeManifest = () => {
            const nextHomepage = String(patch?.homepage ?? base.homepage ?? loadedRec?.homepage ?? inferred.homepage ?? '')
                .trim()
                .slice(0, 200);
            const nextCapsuleLabel = String(patch?.capsuleLabel ?? base.capsuleLabel ?? loadedRec?.capsuleLabel ?? nextName)
                .trim()
                .slice(0, 40) || nextName;
            const nextTags = patch?.tags !== undefined
                ? (Array.isArray(patch.tags) ? patch.tags : String(patch.tags || '').split(/[,，\s]+/))
                    .map((t) => String(t || '')
                    .trim()
                    .slice(0, 24))
                    .filter(Boolean)
                    .slice(0, 10)
                : Array.isArray(base.tags) && base.tags.length
                    ? base.tags
                    : [modNorm.moduleLabel];
            const baseCaps = normalizeCapabilities(Array.isArray(patch?.capabilities)
                ? patch.capabilities
                : base.capabilities || loadedRec?.capabilities || []);
            const nextCaps = autoFix ? normalizeCapabilities([...baseCaps, ...scan.capabilities]) : baseCaps;
            manifest = {
                ...base,
                id: cleanId,
                name: nextName,
                version: nextVer,
                description: nextDesc,
                module: modNorm.module,
                capsuleId: String(base.capsuleId || loadedRec?.capsuleId || cleanId)
                    .trim()
                    .slice(0, 64),
                capsuleLabel: nextCapsuleLabel,
                tags: nextTags,
                author: nextAuthor,
                license: nextLicense,
                homepage: nextHomepage,
                api: Number(base.api ?? 1) || 1,
                minPluginVersion: String(base.minPluginVersion || '3.1.5'),
                requires: Array.isArray(base.requires) ? base.requires : [],
                capabilities: nextCaps,
            };
            delete manifest.placeholder;
            fileMap.set('extension.json', Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'));
            if (autoFix && !fileMap.has('README.md')) {
                fileMap.set('README.md', Buffer.from(generateDefaultReadme(manifest), 'utf8'));
            }
            if (autoFix && !fileMap.has('LICENSE')) {
                fileMap.set('LICENSE', Buffer.from(generateDefaultMitLicense(nextAuthor), 'utf8'));
            }
            // 若入口源码中硬编码了旧 version，与新 manifest.version 同步避免 market-check 报错
            if (entryName && inferred.version && inferred.version !== manifest.version) {
                const syncedCode = entryCode.replace(/(\bversion\s*:\s*['"`])([^'"`\r\n]+)(['"`])/, `$1${manifest.version}$3`);
                if (syncedCode !== entryCode) {
                    fileMap.set(entryName, Buffer.from(syncedCode, 'utf8'));
                }
            }
        };
        finalizeManifest();
    }
    return manifest;
}
/**
 * 检查、补齐（可选落盘）并打包任意本地已安装的插件。
 */
async function inspectPackage(ports, id, options = {}) {
    const { manager, readSavedSettings, getPublishConfig } = ports;
    const { autoFix = false, patch = null, persistChanges = false, repo, branch } = options;
    const files = await loadPublishFiles(ports, id, options);
    const { fileMap, cleanId, loadedRec, located, hasRawInput, wasRawSingleFile } = files;
    const diskChanged = persistChanges && !hasRawInput && (isPlainObject(patch) || autoFix);
    const before = diskChanged ? new Map(fileMap) : null;
    const manifest = prepareManifest(files, options);
    if (before) {
        const host = manager();
        await persistExtensionChanges({
            root: host.extensionsDir, id: cleanId, located, before, after: fileMap,
            pause: () => host.pauseWatch?.(cleanId),
            resume: () => host.resumeWatch?.(),
        });
        await host.reload({ changedEntry: cleanId });
    }
    const sortedEntries = [...fileMap.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const saved = readSavedSettings();
    const audit = auditExtensionFileEntries(cleanId, fileMap, {
        repo: repo || saved.repo,
        branch: branch || saved.branch,
    });
    const latestRec = hasRawInput
        ? null
        : manager()
            .list()
            .find((x) => x.id === cleanId) || loadedRec;
    if (latestRec?.loadFailed) {
        audit.ok = false;
        audit.errors.push(`当前扩展在沙箱中加载失败：${latestRec.lastError || '未知运行错误'}`);
    }
    const zipBuf = createZipBuffer(sortedEntries);
    const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');
    const effManifest = audit.manifest || manifest || {};
    const ver = SEMVER_RE.test(String(effManifest.version || '')) ? String(effManifest.version) : '1.0.0';
    const zipFileName = `${cleanId}-v${ver}.zip`;
    const modNorm = normalizeExtensionModule(effManifest.module || latestRec?.module || 'ops');
    const today = new Date().toISOString().slice(0, 10);
    const field = (manifestValue, loadedValue, fallback = '') => String(manifestValue || loadedValue || fallback);
    const registryEntry = {
        id: cleanId,
        name: field(effManifest.name, latestRec?.name, cleanId),
        version: ver,
        description: field(effManifest.description, latestRec?.description),
        module: modNorm.module,
        capsuleId: field(effManifest.capsuleId, latestRec?.capsuleId, cleanId),
        capsuleLabel: String(effManifest.capsuleLabel || latestRec?.capsuleLabel || effManifest.name || cleanId),
        tags: Array.isArray(effManifest.tags) ? effManifest.tags.slice(0, 10) : [],
        ...audit.marketMetadata,
        author: field(effManifest.author, latestRec?.author, 'HAKIMI☆PARA Community'),
        license: field(effManifest.license, latestRec?.license, 'MIT'),
        homepage: field(effManifest.homepage, latestRec?.homepage),
        api: Number(effManifest.api ?? 1) || 1,
        minPluginVersion: String(effManifest.minPluginVersion || '3.1.5'),
        requires: Array.isArray(effManifest.requires) ? effManifest.requires : [],
        capabilities: normalizeCapabilities(effManifest.capabilities),
        path: `packages/${zipFileName}`,
        sha256,
        sizeBytes: zipBuf.length,
        publishedAt: String(effManifest.publishedAt || today),
        updatedAt: today,
    };
    const reviewMarkdown = buildPrSummaryMarkdown({
        entry: registryEntry,
        audit,
        fileCount: sortedEntries.length,
    });
    const issueTitle = `[MOD投稿] ${registryEntry.name} (${registryEntry.id}@v${registryEntry.version})`;
    const issueBody = `${reviewMarkdown}\n\n---\n**附件上传提示**：请将导出的 \`${zipFileName}\` 直接拖入下方评论框完成附上。`;
    const issueFallbackUrl = `https://github.com/${saved.repo}/issues/new?title=${encodeURIComponent(issueTitle)}&body=${encodeURIComponent(issueBody)}`;
    return {
        ok: true,
        id: cleanId,
        diskChanged,
        wasSingleFile: hasRawInput
            ? Boolean(wasRawSingleFile && !autoFix)
            : located.kind === 'file' && !diskChanged,
        fromRawInput: hasRawInput,
        fileList: sortedEntries.map(([rel, b]) => ({ path: rel, sizeBytes: b.length })),
        sortedEntries,
        zipBuf,
        zipFileName,
        sha256,
        sizeBytes: zipBuf.length,
        registryEntry,
        audit,
        reviewMarkdown,
        issueFallbackUrl,
        publishConfig: getPublishConfig(),
    };
}
/**
 * 通过 GitHub REST Git Data API 将已安装插件一键提交至 MOD 仓库（PR 模式或维护者直推模式）。
 */
async function publishPackage({ ghRequest, inspectForPublish, log, readSavedSettings, writeSavedSettings, resolveAuthToken, }, id, { mode = 'pr', patch = null, autoFix = true, githubToken = '', rememberToken = false, repo = '', branch = '', allowSameVersionOverwrite = false, rawInput = null, sourceOnlyPr = 'auto', } = {}) {
    const publishMode = mode === 'direct' ? 'direct' : 'pr';
    let useSourceOnlyPr = publishMode === 'pr' && sourceOnlyPr === true;
    const saved = readSavedSettings();
    const targetRepo = REPO_SLUG_RE.test(String(repo || '').trim()) ? String(repo).trim() : saved.repo;
    const targetBranch = String(branch || saved.branch || DEFAULT_MOD_BRANCH).trim();
    if (!REPO_SLUG_RE.test(targetRepo)) {
        return { ok: false, status: 400, error: '目标 GitHub MOD 仓库地址无效' };
    }
    if (rememberToken && typeof githubToken === 'string' && githubToken.trim()) {
        writeSavedSettings({ repo: targetRepo, branch: targetBranch, githubToken: githubToken.trim() });
    }
    const auth = resolveAuthToken(githubToken);
    if (!auth.token) {
        return {
            ok: false,
            status: 400,
            error: '缺少 GitHub 访问凭证：请在面板中粘贴 GitHub Personal Access Token（或在本机登录 gh CLI），也可使用「导出 .zip + 免 Token 网页投稿」',
        };
    }
    const inspected = await inspectForPublish(id, {
        patch,
        autoFix,
        persistChanges: Boolean(!rawInput && (patch || autoFix)),
        rawInput,
        repo: targetRepo,
        branch: targetBranch,
    });
    if (!inspected.audit.ok) {
        return {
            ok: false,
            status: 400,
            error: `发布前安全与规范检查未通过：${inspected.audit.errors.join('；')}`,
            audit: inspected.audit,
        };
    }
    const [upstreamOwner = '', repoName = ''] = targetRepo.split('/');
    const userRes = await ghRequest(auth.token, '/user');
    const login = String(userRes.data?.login || '').trim();
    if (!login) {
        return { ok: false, status: 401, error: '无法识别当前 GitHub 账号身份' };
    }
    const upstreamRepoRes = await ghRequest(auth.token, `/repos/${targetRepo}`);
    if (publishMode === 'pr' && sourceOnlyPr === 'auto') {
        const wfProbe = await ghRequest(auth.token, `/repos/${targetRepo}/contents/.github/workflows/mods-registry.yml`, { allow404: true });
        useSourceOnlyPr = Boolean(wfProbe.ok);
    }
    const canDirectPush = Boolean(upstreamRepoRes.data?.permissions?.push);
    if (publishMode === 'direct' && !canDirectPush) {
        return {
            ok: false,
            status: 403,
            error: `当前账号 @${login} 没有 ${targetRepo} 的直接推送权限，请改用「提交 Pull Request 投稿」模式`,
        };
    }
    const { baseCommitSha, baseTreeSha, existingTreeItems, currentIndex } = await readRegistrySnapshot(ghRequest, auth.token, targetRepo, targetBranch);
    const update = planRegistryUpdate(currentIndex, inspected.registryEntry, targetRepo, targetBranch, publishMode, allowSameVersionOverwrite);
    if (!update.ok)
        return update;
    const { entry, prevHit, nextIndexJson, nextReadmeMd, nextIndex } = update;
    return submitRegistryChange(ghRequest, log, {
        token: auth.token,
        targetRepo,
        targetBranch,
        login,
        upstreamOwner,
        repoName,
        publishMode,
        canDirectPush,
        entry,
        existingTreeItems,
        parentCommitSha: baseCommitSha,
        parentTreeSha: baseTreeSha,
        prevHit,
        inspected,
        nextIndexJson,
        nextReadmeMd,
        nextIndex,
        sourceOnly: useSourceOnlyPr,
    });
}
async function readRegistrySnapshot(ghRequest, token, targetRepo, targetBranch) {
    // 1. 读取上游 mods-registry 最新基准提交、目录树与 index.json
    const baseRefRes = await ghRequest(token, `/repos/${targetRepo}/git/ref/heads/${encodeURIComponent(targetBranch)}`);
    const baseCommitSha = String(baseRefRes.data?.object?.sha || '');
    const baseCommitRes = await ghRequest(token, `/repos/${targetRepo}/git/commits/${baseCommitSha}`);
    const baseTreeSha = String(baseCommitRes.data?.tree?.sha || '');
    const fullTreeRes = await ghRequest(token, `/repos/${targetRepo}/git/trees/${baseTreeSha}?recursive=1`);
    const existingTreeItems = Array.isArray(fullTreeRes.data?.tree) ? fullTreeRes.data.tree : [];
    const indexContentRes = await ghRequest(token, `/repos/${targetRepo}/contents/index.json?ref=${encodeURIComponent(targetBranch)}`, { allow404: true });
    let currentIndex = {
        schema: MARKET_SCHEMA_VERSION,
        generatedAt: new Date().toISOString(),
        assetsBase: `https://raw.githubusercontent.com/${targetRepo}/${targetBranch}/`,
        modules: [],
        revoked: [],
    };
    if (indexContentRes.ok && indexContentRes.data?.content) {
        const decoded = Buffer.from(String(indexContentRes.data.content).replace(/\s+/g, ''), 'base64').toString('utf8');
        const parsed = JSON.parse(decoded.replace(/^\uFEFF/, ''));
        if (isPlainObject(parsed))
            currentIndex = parsed;
    }
    return { baseCommitSha, baseTreeSha, existingTreeItems, currentIndex };
}
function planRegistryUpdate(currentIndex, registryEntry, targetRepo, targetBranch, publishMode, allowSameVersionOverwrite) {
    const entry = { ...registryEntry };
    const prevModules = Array.isArray(currentIndex.modules) ? currentIndex.modules : [];
    const prevHit = prevModules.find((m) => m && m.id === entry.id);
    if (prevHit) {
        const cmp = compareVersions(entry.version, prevHit.version);
        if (cmp < 0) {
            return {
                ok: false,
                status: 409,
                error: `远端 MOD 仓库已收录更高版本 ${entry.id} v${prevHit.version}（当前提交 v${entry.version}），请升级版本号后再提交`,
            };
        }
        if (cmp === 0 &&
            prevHit.sha256 !== entry.sha256 &&
            !(publishMode === 'direct' && allowSameVersionOverwrite)) {
            const suggested = suggestNextPatchVersion(prevHit.version);
            return {
                ok: false,
                status: 409,
                needVersionBump: true,
                suggestedVersion: suggested,
                error: `远端 MOD 仓库已存在 ${entry.id} v${prevHit.version}，请将版本号递增为 ${suggested} 后再提交`,
            };
        }
        if (cmp === 0 &&
            prevHit.sha256 === entry.sha256 &&
            publishMode === 'pr') {
            const suggested = suggestNextPatchVersion(prevHit.version);
            return {
                ok: false,
                status: 409,
                alreadyPublished: true,
                needVersionBump: true,
                suggestedVersion: suggested,
                error: `远端 MOD 仓库已收录完全相同的 ${entry.id} v${prevHit.version}（源码无改动），无需重复提交空 PR；如需更新请修改后将版本号递增为 ${suggested}`,
            };
        }
        if (prevHit.publishedAt)
            entry.publishedAt = prevHit.publishedAt;
    }
    const revokedHit = (Array.isArray(currentIndex.revoked) ? currentIndex.revoked : []).find((r) => r && r.id === entry.id && Array.isArray(r.versions) && r.versions.includes(entry.version));
    if (revokedHit) {
        return {
            ok: false,
            status: 400,
            error: `版本 v${entry.version} 在远端撤回名单中（${revokedHit.reason || '已撤回'}），请升级新版本号再提交`,
        };
    }
    const nextModules = [...prevModules.filter((m) => m && m.id && m.id !== entry.id), entry].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const nextIndex = {
        schema: MARKET_SCHEMA_VERSION,
        generatedAt: new Date().toISOString(),
        assetsBase: String(currentIndex.assetsBase || `https://raw.githubusercontent.com/${targetRepo}/${targetBranch}/`),
        modules: nextModules,
        revoked: Array.isArray(currentIndex.revoked) ? currentIndex.revoked : [],
    };
    const nextIndexJson = `${JSON.stringify(nextIndex, null, 2)}\n`;
    const nextReadmeMd = buildModsRegistryReadme(nextIndex, targetRepo);
    return { ok: true, entry, prevHit, nextIndexJson, nextReadmeMd, nextIndex };
}
