# AGY 连续任务 · 多轮对话桥 (`agy-multiturn`)

面向主人的 **Antigravity 连续多轮远程任务** 独立扩展（HAKIMI☆PARA MOD，升级安全，零核心代码修改）。

## 核心特性

- **真正的多轮连续会话**：首次执行通过 Antigravity Desktop Language Server (`CreateConversation` + `StartCascade` 回退) 创建持久会话，后续追问通过 `SendUserCascadeMessage` 在同一 `conversationId` 上无缝续聊；轮次间静止于 `RUN_STATE_IDLE`，没有 10 分钟超时断崖。
- **随时切后台 / 挂起与接回无缝切换**：发送 `/mt-pause`（`/暂停`）即可立即将前台 QQ 切回日常猫猫聊天，同时**不中断**正在后台运行的 Antigravity 轮次（完成后自动以非侵入前缀通知，若处于空闲态则挂起保留上下文）；随时发送 `/mt-continue [追问]`（`/mt-resume` / `/继续`）即可无缝接回原会话。
- **私聊自然追问 + 群聊防劫持**：私聊开启连续任务后，主人直接发送普通消息即可自动追问并静默拦截日常猫猫回复；切后台/挂起（`paused: true`）期间所有普通消息（含「结束」等日常用语）均直接放行给日常聊天；前台活跃状态下发送「结束 / 结束任务 / 退出连续任务」或任意状态下发送 `/mt-end` 即可结束会话。群聊绝不劫持普通消息，统一通过 `/mt <追问>` 触发。
- **独立后台执行器**：通过 `detached` 后台 Node 进程 (`turn-worker.mjs`) 串行消费 FIFO 队列，完全绕开 Hakimipara 3 秒钩子超时限制，也不受 `shared` Worker 重启影响。
- **支持 `||` 首泡流式进展与桌面授权提示**：实时捕获模型进展首泡与桌面端权限等待状态，并通过通用 OneBot v11 HTTP API 安全分段回推（自动转义 `[CQ:`）。
- **通用 OneBot v11 兼容**：支持 NapCat / LLOneBot / Lagrange.OneBot / OpenQQ / SnowLuma 等任意标准 OneBot v11 正向 HTTP 后端，自动发现配置且绝不泄露任何 Token。
- **零侵入沙箱安全**：绝不注入 `<!-- qq-cat-sandbox -->` 标记，绝不写入 `client-ls-registry.json`，并内置可视化控制台沙箱面板。

## 命令一览（0-Token · 仅主人/管理员）

| 命令 | 别名 | 说明 |
|---|---|---|
| `/mt [--pro\|--flash\|--flash_lite] <任务>` | `/连续` | 开启或继续当前会话的连续多轮任务（若已挂起则自动恢复）；无参数时显示帮助与状态 |
| `/mt-pause` | `/暂停` | 切回正常日常聊天：若当前轮次正在运行则转入后台继续跑（完成后自动通知），若空闲则挂起保留上下文 |
| `/mt-continue [追问]` | `/mt-resume`、`/继续` | 接回后台运行中或已挂起的连续任务会话；支持附带追问内容直接继续执行或入队 |
| `/mt-cancel` | `/中断` | 仅中断当前正在执行的轮次（前台或后台均适用），保持会话与挂起状态不变 |
| `/mt-end` | `/结束` | 结束连续任务会话（支持前台与后台/挂起态，若正在执行则先取消），恢复日常聊天 |
| `/mt-new [任务]` | — | 轮换为全新的 Antigravity 会话（保持连续模式开启） |
| `/mt-status` | — | 查看当前连续会话状态（区分后台运行中 / 已挂起 / 运行中 / 待命）、排队数及 LS / OneBot 健康 |

## 架构概览

```text
QQ (主人消息 / 命令)
  └─▶ Hakimipara Extension Hook (<50ms 返回)
        ├─ commands (/mt, /mt-pause, /mt-continue, /mt-cancel, /mt-end, /mt-new, /mt-status)
        └─ hooks.onMessage (私聊前台活跃会话 -> { block: true, reply }；paused: true -> {} 放行日常聊天)
              └─▶ session-store.mjs (原子落盘 + FIFO 队列 + 正交 paused / status 状态机)
                    └─▶ turn-worker.mjs (detached 后台执行器)
                          ├─▶ antigravity-client.mjs (Connect-RPC / agy-cli 回退)
                          └─▶ onebot-http.mjs (通用 OneBot v11 分段回推)
```

## 安装与上架

1. **本地 ZIP 导入**：打开 AGY 哈基米控制台 →「插件市场」→「导入本地扩展」，选择 `agy-multiturn-v0.2.1.zip` 安装并启用。
2. **GitHub MOD 商店提交**：将 `agy-multiturn/` 目录提交至社区插件市场 `market-catalog/src/agy-multiturn/`，配合 `market-index-entry.json` 中的 `sha256` / `sizeBytes` / `path` 即可通过 `scripts/market-check.mjs` 与发布审计。

## License

MIT
