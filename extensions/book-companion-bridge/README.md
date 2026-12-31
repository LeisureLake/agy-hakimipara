# 猫猫共读书房 (`book-companion-bridge`)

配合内置附带的 Antigravity MCP 插件 **`book-companion`** 使用，让 QQ 猫猫与 Antigravity 桌面端共享同一个本地书架（支持 `.epub` / `.txt` / `.md`）与阅读进度。

## 特点

- **双端共享进度**：在 Antigravity 桌面端读到一半，切换到 QQ 主人私聊可直接接着往下读，进度与读书笔记实时同步。
- **零第三方依赖**：纯 Node.js 原生解析 `.epub`、`UTF-8 / UTF-16 / GBK` `.txt` 与 `.md`。
- **防剧透与省流**：每次只按设定字数（默认 4000 字）推进阅读，讨论后将精简摘要写入本地书签 JSON。
- **严格隐私隔离**：QQ 端仅限**主人私聊**可用，所有群聊与非主人私聊一律静默隔离、不泄露书架。

## 安装与启用（两步走）

1. 在控制台安装并启用本扩展 `book-companion-bridge`，在设置页填入你的本地电子书目录（例如 `D:\books\猫猫书架`），保存。
2. 点击扩展面板中的 **「一键安装配套 AGY 插件 (book-companion)」** 按钮（或手动将本目录下的 `agy-plugin/` 复制为 `~/.gemini/config/plugins/book-companion/`）。
3. 在控制台 `config.json` 的 `security.allowedExternalMcpServers` 中添加 `"book-companion_books"` 以允许 QQ 猫猫安全调用这 4 个阅读工具，重启或重载 Antigravity 后即可开读！
