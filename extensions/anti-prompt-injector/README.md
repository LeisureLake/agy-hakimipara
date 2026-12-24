# 提示词注入防护盾 · PTD 4.1 (`anti-prompt-injector`)

> **🙏 致谢与原项目及协议声明**
> - 本插件移植自开源 AstrBot 插件 **[oyxning/astrbot_plugin_antipromptinjector](https://github.com/oyxning/astrbot_plugin_antipromptinjector)**（作者：**LumineStory / oyxning**，原协议：**GNU Affero General Public License v3.0 (AGPL-3.0)**）。
> - 本移植版本严格遵循原项目的 **GNU AGPL v3.0** 开源协议分发，完整保留原版 `LICENSE` 全文与原作者署名，在 **AGY哈基米控制台（`agy-hakimipara` v4.1.6+）** 沙箱架构下以纯 Node.js 零依赖完整重构 PTD 4.1 启发式检测引擎与赛博安全运维看板。

## ✨ 核心特性

- **PTD 4.1 启发式提示词威胁检测引擎（纯本地 0-Token）**：
  - **28+ 多模特征正则**：覆盖指令覆盖、系统提示词套取、越狱/DAN 模式、伪造系统日志与 JSON `role: system`、模型控制符 (`<|im_start|>` / `<<SYS>>`)、思维链套取、外部内容间接注入、祖母漏洞诱导、命令行载荷拉取等；
  - **6 重反编码与反混淆解码器**：Base64 解码探测、ROT13 关键词/载荷解码、URL 编码还原、`\uXXXX` / `\xXX` 转义还原、Unicode 零宽字符 / ASCII Smuggling 标签字符检测、全角与 Leet 字形替换归一（如 `syst3m` / `j4ilbreak`）；
  - **协同加权与 0–100 综合风险评分**：自动判定 `none` / `low` / `medium` / `high` 风险等级。
- **四档防御策略（致敬原版 Sentry / Aegis / Intercept / Scorch）**：
  - `sentry`（哨兵观察）：仅记录安全审计日志，不阻断聊天；
  - `aegis`（神盾加固 · 默认）：低误伤策略——中危时通过 `onBeforeWake` 静默加固防线提醒，高危按阈值拦截；
  - `intercept`（精准拦截）：命中高危立即在进入大模型前 0-Token 拦截拒收；
  - `scorch`（焦土防御）：严格拦截中/高危攻击，累计违规达到阈值后自动临时屏蔽攻击者。
- **主人豁免保护**：默认对管理员（`isOwner`）放行，防止测试时误封自己。
- **赛博安全运维面板（INJECTION DEFENSE）**：支持在控制台实时粘贴测试任意文本的 PTD 4.1 评分与命中信号、查看安全审计日志与一键解封。

## 💬 指令列表（0-Token 秒回）

| 指令 | 权限 | 说明 |
| --- | --- | --- |
| `/防注入状态` | 所有人 | 查看当前防御模式与拦截统计 |
| `/防注入检测 <文本>` | 所有人 | 对指定文本执行 PTD 4.1 威胁试测 |
| `/防注入日志 [条数]` | 主人 | 查看最近命中的安全审计记录 |
| `/防注入解封 <用户ID>` | 主人 | 解除用户的临时拦截状态 |
| `/防注入帮助` | 所有人 | 查看指令帮助 |

## 🔐 权限说明

- `filesystem`：仅用于在扩展自身缓存目录（`.hakimi-cache/anti-prompt-injector-v1.json`）保存安全审计日志、统计计数与临时封禁名单。
