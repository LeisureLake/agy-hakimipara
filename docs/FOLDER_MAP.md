# 仓库目录地图（FOLDER_MAP）

> 说明 `agy-hakimipara` 的仓库代码结构与运行时数据隔离边界。

## 一、代码目录与用户数据目录分离

当以 Google Antigravity 插件（或默认无本地 `config.json`）方式启动时，`src/runtime-paths.js` 会严格区分只读代码目录与可写数据目录：

- **代码目录（`CODE_ROOT`）**：本仓库或 `~/.gemini/config/plugins/agy-hakimipara/`（只读代码、前端控制台与初始化模板）。
- **用户数据目录（`DATA_DIR`）**：默认 `~/.gemini/agy-hakimipara/`（也可通过环境变量 `QQ_CAT_DATA_DIR` 指定），存放 `config.json`、`state/`、`audio/`、用户编辑后的 `roles/` 与猫猫隔离工作区 `cat-workspace/`。

`state/contacts-cache.json` 中的 `dismissedFriendUids` 控制是否从通讯录补齐空私聊卡片。QQ 兼容裸号和 `qq:<id>`，微信只用 `wechat:<id>`。删除私聊档案时先保存隐藏键，再删除 SQLite 档案。快照写入失败时档案保留，修复数据目录写权限后可直接重试，无需等待通讯录同步。私聊档案隐藏后，群成员页仍可自动保存公开字段。若要恢复私聊，请在保存全部修改时确认，或主动整理私聊画像。

回退到只读裸号的旧版前，请停服并在受限的本地目录备份快照。旧版可能重新显示空卡片，此时已删除的档案仍为空。请勿将微信隐藏键改成裸号，以免误隐藏同号 QQ 好友。重新升级后核对两个平台的卡片，若旧版改写了快照，在停服时按平台核对并补回仍需隐藏的键。

## 二、仓库内部路径职责

| 路径 | 职责说明 |
| --- | --- |
| `plugin.json` | Google Antigravity 原生插件清单 |
| `sidecars/cat_studio/` | Antigravity 右侧辅助面板（Aux Pane）Sidecar 守护入口 |
| `skills/qq-cat/` | 在客户端对话中唤起猫猫控制台面板的配套 Skill |
| `src/` | 桥接核心（`bridge.js`）、原生 OneBot v11 协议栈（`onebot-client.js`）、AGY 会话调度（`agy-client.js`）、安全 MCP 服务与核心库 |
| `cat-workspace/` | 猫猫专属隔离工作区模板（含 `AGENTS.md` 仿真提示词与 `guard-hook.mjs` PreToolUse 沙箱守卫） |
| `public/console.html` | 可视化管理控制台（含三步 OneBot 接入向导、白名单勾选器、实时思考流与账本看板） |
| `roles/` | 内置通用人格卡模板与写作说明 |
| `assets/` | 插件矢量图标、默认头像与内置表情包资源 |
| `scripts/` | 本地插件安装脚本、启动/停止辅助脚本、自动化测试与发布前隐私扫描器 |
| `config.example.json` | 脱敏配置模板 |

## 三、`scripts/` 脚本说明

| 脚本 | 用途 |
| --- | --- |
| `install-local.mjs` | 将本仓库一键安装/更新至 `~/.gemini/config/plugins/agy-hakimipara` |
| `launch-cat.ps1` / `stop-cat.ps1` | Windows 独立后台模式一键启动与优雅停止脚本 |
| `stop-bridge-instance.mjs` | 校验锁文件 PID 与监听端口归属后安全停止当前桥接实例 |
| `harden-state-acl.mjs` / `diagnose-acl.mjs` | Windows NTFS ACL 权限收紧与继承链只读诊断 |
| `privacy-scan.mjs` | 发布前离线隐私与敏感信息扫描（支持工作树与 `--history` 全历史扫描） |
| `check-onebot-status.mjs` / `send-test-group.mjs` | 命令行连通性诊断与测试群消息发送辅助工具 |
| `test-*.mjs` | 离线自动化回归测试套件（由 `npm test` 统一执行） |
