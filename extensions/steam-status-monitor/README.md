# Steam 状态监控 · 开黑雷达 (`steam-status-monitor`)

> **🙏 致谢与原项目声明**
> - 本插件移植自开源 AstrBot 插件 **[Maoer233/astrbot_plugin_steam_status_monitor](https://github.com/Maoer233/astrbot_plugin_steam_status_monitor)**（作者：**Maoer / Maoer233**，原协议：**MIT**）。
> - 在严格保留原项目 **MIT 开源协议与原作者著作权署名** 的前提下，完整移植其多格式 Steam ID 解析、官方批量状态查询、180 秒网络抖动防误报游玩会话状态机与凌晨 04:00 日界线游玩排行榜至 **AGY哈基米控制台（`agy-hakimipara` v4.1.6+）** 沙箱架构。

## ✨ 核心特性

- **多格式 Steam 标识识别**：支持 17 位 `SteamID64`、8–10 位 **Steam 好友码（AccountID32）**、个人主页链接（`steamcommunity.com/profiles/...`）与自定义 Vanity 链接（`steamcommunity.com/id/...`）。
- **官方批量 API + 免 Key 公开 XML 双通道**：
  - 填写 Steam Web API Key 后采用官方 `GetPlayerSummaries/v2` 单次最多 100 账号批量查询（避免 429 限流），并支持 `/steam recent` 查询近两周常玩；
  - 未填写 API Key 时自动回退至 Steam 社区公开 XML 主页（`?xml=1`），开箱即可体验！
- **游玩会话状态机（忠实移植原版 `session.py`）**：
  - `idle → playing → confirming_exit → closed` 四态纯函数状态机；
  - 同一游戏 **180 秒网络波动/重连防抖**，不重复结算假退出；切换不同游戏立即结算上一局并记录时长。
- **凌晨 04:00 日界线时长排行**：熬夜开黑自然归属当晚，支持 `/steam rank [天数]` 按天汇总游玩时长。
- **控制台 Steam 雷达看板**：实时在线/游戏中卡片、一键增删监控玩家、状态变更时间线与游玩时长榜。
- **按话题唤醒联动 & 可选定时通知**：群聊提到“谁在打游戏 / Steam / 开黑”时按需注入实时战况（日常 0 额外 Token）；在 `config.json` 授权 `onTick` 后可向主人私聊推送好友开黑提醒。

## 💬 指令列表（0-Token 秒回）

| 指令 | 说明 |
| --- | --- |
| `/steam` 或 `/steam list` / `/steam who` | 刷新并展示本群监控列表的实时状态 |
| `/steam add <SteamID/好友码/主页链接> [备注]` | 绑定 Steam 账号到本群监控列表 |
| `/steam del <SteamID/好友码/备注>` | 从本群监控列表移除 |
| `/steam check <SteamID/好友码/主页链接>` | 临时查询任意玩家状态 |
| `/steam recent <SteamID/好友码/备注>` | 查询玩家近两周游玩游戏与时长（需配置 Steam API Key） |
| `/steam rank [天数]` | 查看群内游玩时长排行榜（默认 7 天） |
| `/steam on` / `/steam off` | 开启或暂停本群监控 |
| `/steam help` | 查看帮助 |

## 🔐 权限说明

- `network`：访问 Steam 官方 Web API (`api.steampowered.com`) 与 Steam 社区公开主页 (`steamcommunity.com`)。
- `filesystem`：仅在插件自身 `.hakimi-cache/steam-monitor-v1.json` 保存监控名单、会话状态机与游玩时长日志。
