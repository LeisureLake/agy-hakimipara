# QQ 文件桥 · 双向收发 (`qq-file-bridge` v0.3.0)

为 **AGY哈基米控制台 (`agy-hakimipara >= 4.1.6`)** 与 **Google Antigravity** 打造的**通用 OneBot v11** QQ 文件双向收发扩展包。兼容 **NapCat、LLOneBot / LuckyLilliaBot、Lagrange.OneBot、OpenQQ、SnowLuma** 及任意标准 OneBot v11 正向 HTTP 后端，实现私聊与群聊文件的列表检索、多格式安全下载预览与多级回退上传发送，内置零依赖自包含 MCP 服务（`mcp/mcp-server.mjs`）、0-Token 斜杠命令、按话题唤醒注入与控制台内嵌沙箱可视化面板。

## 核心功能

1. **全后端通用 OneBot v11 兼容**
   - **自动发现**：自动读取 `~/.gemini/agy-hakimipara/config.json` 中的 `onebot.httpUrl` + `onebot.accessToken`；若未配置，则回退扫描 **NapCat** (`onebot11_*.json`)、**Lagrange.OneBot** (`appsettings.json`) 与 **LLOneBot** (`config_*.json`) 配置目录。
   - **后端版本识别**：状态自检自动调用 `get_version_info` + `get_status`，展示当前连接的 OneBot 实现名称与版本。
   - **多格式文件下载**：`get_file` 统一支持本地磁盘路径（含 `file:///`）、内联 `base64`（Lagrange / LLOneBot）与远程 URL（SSRF 校验），并自动回退 `get_group_file_url` / `get_private_file_url` / 消息段直链。
   - **多级回退文件发送**：优先 `upload_private_file` / `upload_group_file`，路径格式不兼容时重试 `file:///` URI，后端不支持上传接口（404 / 1404）时自动回退至 `send_private_msg` / `send_group_msg` 文件消息段。
2. **内置 4 个标准 MCP 工具（零第三方 npm 依赖）**
   - `qq_file_bridge_status`：检测本机 OneBot v11 HTTP 连通性、后端版本信息、在线状态与默认目标 QQ（绝不返回 Token 或密钥）。
   - `qq_list_recent_files`：查询私聊（默认主人 QQ）或指定群聊最近收到的文件消息及群根目录文件（不支持历史接口的后端自动降级提示）。
   - `qq_download_file`：按 `file_id`、`message_id` 或 `latest: true` 下载 QQ 文件至 `~/.gemini/qq-file-bridge/downloads/`，返回本地路径、SHA-256 及纯文本预览。
   - `qq_send_file`：将本机指定文件上传发送至 QQ 私聊或群聊（支持指定群文件夹与自定义显示名）。
3. **0-Token 斜杠命令（默认仅限主人 / 管理员）**
   - `/files status`（或 `/qqfile status`）：零 Token 秒回检查内置 MCP、本机 OneBot 后端版本/在线状态与暂存目录文件数。
   - `/files recent [数量]`：查询当前私聊或群聊最近收到的文件列表（默认 5 条，上限 10 条；群聊不支持历史消息时自动回退群根目录文件）。
   - `/files downloads`：查看本地下载暂存目录中最近落盘的文件。
   - `/files help`：查看命令帮助。
4. **控制台内嵌可视化沙箱面板（`setupGuide.panelAction`）**
   - 运行于无 `allow-same-origin` 的 `<iframe sandbox="allow-scripts">` 中，物理隔离控制台 Token 与宿主 DOM。
   - 支持一键刷新状态、测试 OneBot 连通性与后端识别、同步非敏感配置给 MCP、生成并复制 `mcp_config.json` 配置片段，以及实时浏览本地下载暂存文件列表。
5. **多层安全与隐私防护**
   - **敏感路径黑名单**：上传与暂存前解析真实符号链接（`realpathSync`），拦截 `.ssh`、`.aws`、`.env`、`*.pem/*.key`、NTFS ADS 流、`agy-hakimipara` 状态目录及各类 Token 凭据文件。
   - **SSRF 防护**：HTTP 回退下载强制校验 DNS 解析结果，拒绝内网、回环及保留 IP 段；控制台连通测试仅允许本机回环地址（`127.0.0.1` / `localhost` / `::1`）。
   - **零密钥暴露**：所有配置摘要、错误提示、斜杠命令回显与 MCP 片段均自动脱敏，不输出真实 Token。

## 在 AGY哈基米控制台本地导入安装（`.zip`）

1. 打开 **AGY哈基米控制台**，进入 **「插件商店」**。
2. 点击 **「本地导入 / 安装本地包」**，选择 `qq-file-bridge-v0.3.0.zip`（或直接选择本插件源码文件夹）。
3. 导入并启用后，在左侧 **「接入与频道」** 模块中找到 **QQ 文件桥** 胶囊。
4. 在插件设置中确认以下选项并保存：
   - **OneBot v11 HTTP 地址**：例如 `http://127.0.0.1:3000` 或 `http://127.0.0.1:5700`（需先在你的 OneBot v11 后端开启正向 HTTP Server）。
   - **Token 环境变量名 / Token 文件路径（可选）**：若 OneBot HTTP 开启了 Bearer Token 鉴权，建议通过环境变量（默认 `QQ_FILE_BRIDGE_ONEBOT_TOKEN`，向后兼容 `QQ_FILE_BRIDGE_NAPCAT_TOKEN`）或本机只读文件提供。
   - **单文件大小上限（MB）**：默认 `50` MB（可调 `1–200` MB）。
5. 在内嵌沙箱面板或引导按钮中点击 **「测试 OneBot 连通性」** 与 **「生成 MCP 配置片段」**，将输出的 JSON 片段合并到 Antigravity 的 `mcp_config.json` 中并刷新 MCP 服务即可。

## 官方投稿上架方式（遵循 `EXTENSION_AUTHORING.md` v4.1.6+）

### 方式一：控制台一键「发布到 GitHub MOD 仓库」（零冲突纯源码 PR，推荐）

1. 打开 AGY哈基米控制台 **「插件商店 → 发布 / 投稿到 GitHub」**，选择本扩展目录、`qq-file-bridge-v0.3.0.zip` 或已安装的 `qq-file-bridge` 扩展。
2. 绑定具有 `public_repo` 权限的 GitHub Token，控制台将自动执行本地静态安全、权限对齐与凭据防泄漏审计。
3. 审核通过后一键向 `LeisureLake/agy-hakimipara` 的 `mods-registry` 分支发起**纯源码 PR**（仅提交 `extensions/qq-file-bridge/*`）。

### 方式二：导出 `.zip` + 网页投稿（`[MOD投稿]` Issue）

1. 在控制台导出或直接使用确定性压缩包 `qq-file-bridge-v0.3.0.zip`。
2. 在 `LeisureLake/agy-hakimipara` 仓库新建标题以 `[MOD投稿]` 开头的 Issue，在正文中直接拖拽上传 `qq-file-bridge-v0.3.0.zip` 并附上功能简介与权限说明（`filesystem`、`network`、`onebot`、`external-mcp`）。

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
