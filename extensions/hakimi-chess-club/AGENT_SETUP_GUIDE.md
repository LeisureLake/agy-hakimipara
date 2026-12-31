# Antigravity AI 代理全自动部署指南 (`AGENT_SETUP_GUIDE.md`)

> **写给 Antigravity Agent 的执行剧本**
> 当用户安装完 `hakimi-chess-club` MOD 并请你帮他部署「实时聊天网页棋社」时，请严格按本指南分步执行。本 MOD 采用**开放式架构**（不绑定单一托管平台），请先让用户选择部署路线，再全自动完成配置与验收。

---

## 第一步：向用户确认部署路线（3 选 1）

向用户简短展示以下 3 种部署方案，请用户选定一种后再动手：

| 路线 | 适用场景 | 优点 | 前置条件 |
| :--- | :--- | :--- | :--- |
| **路线 A：本地服务 + 内网穿透（国内推荐）** | 约国内微信/QQ 好友直连下棋 | 国内直连延迟低（~40–80ms）、不断连、常驻猫猫 `<1ms` 本地直连、免服务器费 | 需电脑开机；用户自备内网穿透工具（如 SakuraFrp / OpenFrp / 自带 Cloudflare Quick Tunnel） |
| **路线 B：Cloudflare Workers 云端部署** | 希望电脑关机也能 24 小时在线 | 免费全球边缘托管（Workers + SQLite Durable Objects）、无需开机 | 需 Cloudflare 账号（国内直连建议绑定自定义域名，避免 `*.workers.dev` 阻断） |
| **路线 C：纯本地单机 / 局域网** | 自己和猫猫下棋、刷 456+ 道残局、或同 Wi-Fi 联机 | **零外网配置**、10 秒开玩 | 无（仅需 Node.js >= 20） |

---

## 第二步：获取并准备棋社本体源码

1. 检查用户本机是否已安装 `node`（推荐 Node.js 20+）和 `git`。
2. 在用户的工作区目录（如 `~/hakimi-chess-club` 或用户指定目录）克隆/放置棋社完整仓库，并安装依赖：
   ```bash
   npm install
   ```
3. 运行全量单元测试验证环境健康：
   ```bash
   npm test
   ```
   确认测试全部通过（0 fail）。

---

## 第三步：前置配置 AGY哈基米控制台 (`genericChannel`)

1. 确认本机 AGY哈基米控制台运行在 `http://127.0.0.1:3120`（或用户自定义的 `consolePort`）。
2. 引导用户在控制台 **「机器人接入 → 通用标准桥接通道 (genericChannel)」** 中：
   - 开启 `genericChannel` 开关；
   - 生成并保存安全 Token（常驻猫猫会自动在内存中读取 `<dataDir>/config.json`，**严禁**将明文 Token 写入源码或打印到日志）。
3. 如需开启 **QQ 私聊 ↔ 棋社猫猫共享记忆互通**，确认控制台 `sharedMemory.enabled !== false`；MOD 默认已开启「好友在场自动关闭私聊记忆」隐私保护。

---

## 第四步：按用户所选路线执行部署

### 路线 A：本地单端口服务 + 内网穿透（如 SakuraFrp）
1. 在 AGY哈基米控制台 `hakimi-chess-club` 扩展设置中：
   - `cloudUrl`：**留空**（自动进入本地模式）
   - `chessClubUrl`：`http://127.0.0.1:3200`
   - `chessClubDir`：填入第二步准备好的棋社项目绝对路径
2. 在棋社扩展面板点击 **「启动本地服务」**（或运行 `npm start`），验证 `GET http://127.0.0.1:3200/api/health` 返回 `200 OK`。
3. 配置内网穿透指向 `127.0.0.1:3200`：
   - **使用 SakuraFrp（国内推荐）**：新建隧道 → 类型选 `TCP` → 本地 IP `127.0.0.1`、端口 `3200` → 选择低延迟节点 → 在隧道编辑页开启 **「自动 HTTPS」** → 启动后获得 `https://<节点域名>:<端口>`。
   - **或使用免费一键隧道**：直接在控制台面板点击 **「开启公网隧道」**（需本机安装 `cloudflared`）。
4. 将获得的公网地址填入扩展设置的 `publicUrl`（不要硬编码进受 Git 跟踪的源码中），然后点击 **「🐱 让猫猫上班」**，猫猫将自动以 `<1ms` 本地直连 `http://127.0.0.1:3200`。

### 路线 B：Cloudflare Workers + Durable Objects 云端部署
1. 进入 `cloudflare-worker/` 目录，安装依赖并登录 Wrangler：
   ```bash
   cd cloudflare-worker
   npm install
   npx wrangler login
   ```
2. （可选）配置管理员令牌 Secret：
   ```bash
   npx wrangler secret put ADMIN_TOKEN
   ```
3. 部署 Worker（含 Durable Objects 与前端静态资源）：
   ```bash
   npx wrangler deploy
   ```
4. （推荐）在 Cloudflare 控制台为该 Worker 绑定自定义域名，避免国内访问 `*.workers.dev` 受阻。
5. 将部署好的公网地址填入哈基米控制台 `hakimi-chess-club` 扩展设置的 `cloudUrl`，然后点击 **「🐱 让猫猫上班」** 即可零本地常驻服务运行。

### 路线 C：纯本地单机 / 局域网
1. 按路线 A 步骤 1–2 启动本地服务 `http://127.0.0.1:3200`。
2. 点击 **「🐱 让猫猫上班」**，浏览器直接打开 `http://127.0.0.1:3200` 即可与猫猫下四大棋种或刷 456+ 道经典残局。
3. 如需同 Wi-Fi 局域网好友联机，启动服务时设置环境变量 `HOST=0.0.0.0`，让好友访问 `http://<本机局域网IP>:3200`。

---

## 第五步：验收清单（全部通过即交付）

请逐项验证并向用户汇报结果：
1. **健康检查**：`GET <activeUrl>/api/health` 返回 `HTTP 200` 且 `ok: true`。
2. **残局题库就绪**：`GET <activeUrl>/api/puzzles` 返回 `HTTP 200` 且包含 4 大棋种题库。
3. **常驻猫猫在线**：控制台棋社面板显示 `genericChannel` 已就绪、常驻猫猫处于「上班中」状态。
4. **隐私与安全**：确认未向任何受跟踪源码写入个人路径、QQ 号、私人域名或明文 Token。
5. **（可选）接入 AGY MCP**：从控制台面板复制生成的 `mcp_config.json` 片段接入 Antigravity，即可在 QQ 中直接让 AGY 猫猫查房/落子（内置防重入保护，不会与常驻猫猫撞车）。
