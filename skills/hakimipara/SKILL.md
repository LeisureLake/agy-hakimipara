---
name: hakimipara
description: 打开和管理 AGY哈基米控制台 · HAKIMI☆PARA 插件（作者：Bilibili 陆嘉静；支持 NapCat / SnowLuma / OpenQQ / Lagrange / LLOneBot 等 OneBot v11 协议机器人的客户端内置管理台、群聊白名单、角色卡与实时围观面板）。当用户提到打开 AGY哈基米控制台、在反重力养猫、哈基米乐园、配置 OneBot 机器人、检查桥接状态时激活此技能。
---

# AGY哈基米控制台 · HAKIMI☆PARA 指南（作者：Bilibili 陆嘉静）

本插件通过内置常驻 Sidecar (`agy-hakimipara/cat_studio`) 在后台运行 OneBot v11 ↔ Antigravity 桥接服务，并在客户端直接渲染完整的可视化管理界面。

## 1. 在客户端内一键打开面板（三种永不失联入口）

1. **客户端左侧主导航栏全屏入口（最推荐）**：启用插件后，客户端最左侧主栏直接常驻 **「AGY哈基米控制台」** 图标，点击即可全屏打开完整控制台（不依赖任何聊天窗口状态）。
2. **在对话中直接唤起面板**：调用 `agy-hakimipara_console` MCP 服务的 `open_qq_cat_console` 工具，或在回复中向用户提供胶囊链接：
   ```markdown
   [AGY哈基米控制台](sidecar://agy-hakimipara/cat_studio/)
   ```
3. **系统浏览器免密全屏打开**：点击面板右上角的 `🌐` 按钮，或运行仓库根目录的 `打开猫猫控制台.bat`（`npm run console`）。

## 2. 运行时数据与配置位置

- **插件用户数据目录**：`~/.gemini/agy-hakimipara/`（支持 `npm run set-datadir` 跨盘重定向）
  - `config.json`：OneBot 连接模式（`ws-reverse` / `ws` / `hybrid`）、端口、白名单与仿真参数（注意：不要在公开对话或提交中回显 `accessToken` 或 `consoleToken` 明文）。
  - `roles/`：自定义哈基米人格卡 Markdown。
  - `cat-workspace/`：带 `PreToolUse` 安全守卫的隔离聊天工作区。
  - `state/`：会话映射、黑话库、表情收藏与用量账本。
- **默认反向 WebSocket 接入地址**：`ws://127.0.0.1:3120/onebot/v11/ws`（具体端口以 `config.json` 的 `consolePort` 为准）。

## 3. 常见接入指引

1. 点击 `[AGY哈基米控制台](sidecar://agy-hakimipara/cat_studio/)` 打开面板，切到 **「🔌 机器人接入」** 页。
2. 选择对应的 OneBot v11 框架预设卡片（推荐 **NapCat · 反向 WebSocket**、**OpenQQ**、**SnowLuma** 或 **LLOneBot / Lagrange**）。
3. 复制面板显示的反向 WebSocket 地址填入机器人框架的网络配置中，保存后在面板内一键勾选允许发言的群聊与管理员即可开始养哈基米！

## 4. 桌面客户端 ↔ QQ / B站 跨端共享记忆工具

当用户在桌面客户端希望与 QQ / B站 里的哈基米共享记忆，或询问猫猫在群里发生了什么趣事时，可直接调用 `agy-hakimipara_onebot` 服务中的桌面专属工具：
- `desktop_hakimi_memory_list`：查看全部跨端共享记忆（含 `owner` 主人私密层、`public` 公开日常层与 `group_fun` 猫猫群聊见闻）。
- `desktop_hakimi_memory_add`：将主人的近况、偏好或约定同步写入共享记忆本（默认 `visibility: "owner"` 仅对主人 QQ 私聊与主人 B站私信互通，对公开群聊物理隐藏；设为 `"public"` 则群聊也可自然提及）。
- `desktop_hakimi_memory_delete`：删除过时的共享记忆条目。
