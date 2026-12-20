# 小黑盒互动版 · 混合 MCP、逛贴与记忆联动 (`heybox-interactive` v2.0.0)

为 **AGY 哈基米控制台 (`agy-hakimipara >= 4.1.6`)** 打造的零第三方依赖自包含小黑盒（Heybox）社区扩展包。

## 核心能力

1. **内置零依赖独立 MCP 服务（`mcp/mcp-server.mjs`，共 10 个工具）**
   - 只读类：`heybox_status`、`heybox_feed`、`heybox_read_post`、`heybox_search`、`heybox_game`
   - 互动类（全部受控制台开关与每日配额硬限制，设为 `0` 视为禁止）：`heybox_like`、`heybox_comment`、`heybox_post`、`heybox_share`、`heybox_dm_owner`
   - 完整兼容纯数字 `link_id` 与手机小黑盒 App 分享的十六进制 `link_id`（如 `0a7c73026a01`），自动提取帖子正文与热评中的图片 URL。
2. **混合架构（轻量 HTTP 读 + 专用 Chrome CDP 写）**
   - 刷首页、读帖、搜帖、查游戏库、按喜好逛贴继续走纯 HTTP（零浏览器内存占用）。
   - 发帖（含最多 9 张配图自动上传至官方图床）与公开评论优先走独立的本地 Chrome/Edge CDP 浏览器（默认端口 `9323`，独立配置目录，不与内置抖音 `9322` 冲突），适配小黑盒官方 ProseMirror 富文本编辑器与新版签名。
   - 严格限制仅访问 `xiaoheihe.cn` 域名；遇到登录弹窗或人机验证立即中止交还用户，绝不自动绕过。
3. **控制台内嵌可视化沙箱面板（`setupGuide.panelAction`）**
   - 运行于无 `allow-same-origin` 的 `<iframe sandbox="allow-scripts">` 中，物理隔离控制台 Token 与宿主 DOM。
   - 支持直接展示登录状态、专用浏览器在线状态，并一键生成可复制到 `mcp_config.json` 的配置片段。
4. **0-Token 斜杠命令与严格权限边界**
   - `/heybox`：所有写操作（`like` / `comment` / `newpost`）及含个人数据/记忆的命令均强制校验 `isOwner === true`，白名单群内普通群友无法越权操作。
   - 所有权限开关（点赞、评论、发帖、配图、私信）默认关闭防误发；每日配额支持并发锁与失败回滚。

## 权限声明说明

- `network`：访问 `api.xiaoheihe.cn` / `www.xiaoheihe.cn` 公开与登录接口。
- `filesystem`：将非敏感配置、状态与登录态持久化至 `~/.gemini/heybox-interactive/state`（原子写入 `0o600`）。
- `process`：按用户点击启动或关闭独立的本地 Chrome/Edge CDP 浏览器进程（默认端口 `9323`）。
- `external-mcp`：提供内置独立 MCP 服务（`mcp/mcp-server.mjs`），可在控制台一键生成 `mcp_config.json` 片段接入 Antigravity。

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源；部分小黑盒 Web API 签名算法参考自开源项目 `dph-heybox`（MIT License）。
