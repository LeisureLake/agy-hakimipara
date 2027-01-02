# 🐾 AGY哈基米控制台 · HAKIMI☆PARA (`agy-hakimipara`) ![Version](https://img.shields.io/badge/version-v5.0.3-blue)

<p align="left">
  <img src="assets/author-avatar.jpg" width="76" height="76" alt="Bilibili 陆嘉静" style="border-radius:16px;vertical-align:middle;margin-right:12px" />
  <b>作者：Bilibili 陆嘉静 · 当前版本：v5.0.3</b>
</p>

> **在 Google Antigravity 客户端里开一座哈基米乐园（HAKIMI☆PARA）**  
> 原生全屏/侧边栏液态玻璃控制台 · 一键在线热更新 · 支持 **NapCat / OpenQQ / SnowLuma / LLOneBot / Lagrange** 等任意标准 **OneBot v11** 机器人

---

## Discord 和 Telegram Bot

在控制台「接入与频道」中分别打开「Telegram 接入」或「Discord 接入」，支持白名单私聊、群聊和分话题文本回复。参见[接入和排错说明](docs/chat-bots.md)。

## ✨ 项目亮点

- **🎲 海豹兼容 0-Token 跑团骰娘底座 & 短局群聊桌游状态机（v4.1.1-beta.3）**：内置零模型消耗真随机骰点核心，完整兼容海豹 JSON/YAML `.draw` 权重牌堆、`.pc` 跨群多角色卡与 `.st export` 导卡串、`.sn` 自动群名片、`.rav` 双人对抗与 `@代骰`、`.init next` 先攻推进及 `.log` 跑团日志多格式导出（TXT / 海豹染色 JSON / HTML）；同时基于「入座玩家分流 + 15 分钟自动散桌 + 跨重启快照恢复」架构内置 **海龟汤（50 汤双模裁判）、谁是卧底（120 组词对 0-Token 状态机）与数字炸弹**，未入座群友水群 100% 零打扰。
- **🧩 原生 Antigravity 客户端插件**：在桌面端辅助面板打开控制台。宿主授权桥接使用内置 Language Server 后，无需另装 agy CLI。也可以选择独立 CLI 或外部 API。
- **🔌 标准 OneBot v11 全协议适配**：纯 Node.js 原生实现 RFC 6455 正向 WebSocket、反向 WebSocket（推荐，零端口配置）与 HTTP API 混合通道，支持在线测试连通性与一键免重启热切换。
- **🧭 三步可视化接入向导**：内置 NapCatQQ、OpenQQ、SnowLuma、LLOneBot、Lagrange.OneBot 预设卡片、本机配置文件一键导入令牌、反向 WS 地址一键复制、连通性实时诊断，以及**一键拉取群列表/好友列表勾选白名单与主人 QQ**，告别手改 `config.json`。
- **🐾 二代群聊仿真状态机（`reserved2`）**：
  - 猫猫不会机械地有求必应，而是像真实群友一样自主阅读未读消息、看图识梗、斗表情包（**主包精简内置 64 张带完整情绪标签的「哈基米」核心贴图**，安装与更新体积直降 80%+，开箱即可直接斗图并自动同步 QQ 收藏表情；同时在控制台「猫猫形象 → 表情包管理」内置 **官方扩展表情包一键下载商店**，可按需一键安装/卸载 54 张「Gemini 猫娘」Q 版贴纸与 88 张「Gemini Flash」中文配字梗图至独立用户数据目录）、调节唤醒阈值与安静潜水。
  - 支持调用本机 OpenAI `Codex` CLI（只读沙箱 `qq_codex_generate_image`）或 Antigravity 内置生图（`image-generator`）生成/改图发群、联网查资料（防 SSRF 加固）、阅读合并转发聊天记录、按群隔离学习群黑话。
- **📺 原生 Bilibili（B 站）扫码连接与视觉看片互动**：
  - 控制台内置零外部依赖 **「📺 B站接入」** 页面，支持手机哔哩哔哩 App 扫一扫秒连或 Cookie 备用导入（凭据仅存本机 `state/` 并自动 `0o600` 保护，绝不回显或外传）。
  - 群友或主人在聊天中发送 `BV` 号或 `b23.tv` 视频链接时，哈基米可直接拉取视频简介、WBI 官方/AI 字幕、热门评论，并在无字幕或需要看画面时自动调用本机 **FFmpeg 抽取 `3×3` 九宫格雪碧图**（无 FFmpeg 自动降级高清封面，仅耗 1 张图 Token 即可看清分镜与硬字幕）；同时支持后台 0-Token 静默监听私信/通知与按作息窗口静默选题逛 B 站分享（全程不自动点赞防 `-403` 风控），并在群聊接入页内置**热闹大群周额度防吸干预警与一键省流档**。
- **🧹 AstrBot 式上下文定量换新、BM25 精准召回与并发熔断护栏**：
  - 针对持久化会话长期累积导致历史上下文膨胀问题，内置「上下文 Token 上限（默认 `65k`）+ 连续对话轮数上限（默认 `15` 轮）+ 冷场缓存防暴击（空闲 `55` 分钟防全价重算）」三道自动瘦身闸门、一步到位收尾（`qq_send_message` 内联 `throughSeq` + `stickerId`）与控制台一键无损瘦身按钮。
  - **BM25 按话题精准检索记忆 + `stream-json` 常驻热进程池 + `429` 熔断器**：内置零依赖中英文二元分词与 Okapi BM25 混合召回算法（按当前聊天话题精准捞出老记忆）；`agy-cli` 模式内置双向 `stream-json` 常驻热进程池省去冷启动开销，配合跨群全局并发信号量与 `429 / 403` 自动熔断器严防风控；同时支持 **QQ 小程序/网页 JSON & XML 分享卡片自动解析**、**群禁言自动闭嘴退避**与 **`@全体成员` 群公告防误触**。
  - **⚡ v3.4.12 Astra 全链路延迟与吞吐优化（Perf 1–14 · 详见 [`docs/PERF349.md`](docs/PERF349.md)）**：免 CLI `client-ls` 首字采样在慢状态 RPC 期间持续监听磁盘日志并低频补查内存轨迹；预建会话不占全局槽位、前台拥堵动态预留并发配额；`runtime.db` 支持 350ms 单会话增量落盘，`reserved2` 入站保序并行解析群昵称与语音并支持撤回释放；`sendToQQ` 发送回执返回与同会话冷却解耦，配合话题/印象摘要去重、`guidedWake` 160 字符短句快发以及控制台「全链路耗时 / 慢回复榜单 / 续聊缓存」观测面板。
- **🧠 跨端分级共享记忆账本 + ✨ 哈基米桌面透明悬浮桌宠（桌面客户端 ↔ 悬浮桌宠 ↔ 主人 QQ / 微信私聊 ↔ 公开群聊同一灵魂）**：
  - **v3.4.11 原版 Hagemi × CrossPet 桌面透明悬浮桌宠融合（按需独立下载立绘 · 主包保持极速轻量更新）**：内置完整 **哈基米桌面透明置顶悬浮桌宠**（主分支仅含轻量代码与骨骼映射，确保日常在线热更新秒级完成；在控制台「猫猫形象 → 🐾 GEMINI 桌宠」或执行 `npm run pet:setup && npm run pet` 即可按需一键下载校验 `~6.4MB` CrossPet 55 主姿态 / 238 张分层立绘包并飘到桌面所有应用之上：支持像素级点击穿透、可拖可甩碰撞回弹、贴边偷看、摇晃眩晕、`Ctrl+Alt+H` / `⌃⌥H` 一键隐藏、`📷` 看看你的屏幕、复用 Antigravity 内置模型多轮对话、设置分页、`XS~XL` 一键换大小、小鱼干配额/雨滴状态面板、**压缩上下文坐行李箱 (`compact.webp`)** 与 `focusMode` 专注免打扰；角色立绘源自 **CrossPet** `lokicorvus` 及贡献者 `CC BY-NC-SA 4.0`，猫娘人设原作 **B站 `@ZipZipPipe`**，悬浮引擎致谢 `KCFindstr/hagemi-pet-agy` `MIT`），并与 **主人 QQ 私聊 + 主人微信私聊** 三端双向实时互通 **猫的记忆** 及角色专属 TTS 声线绑定。
  - 打通平时在桌面 Antigravity 客户端对话的 AI 与手机 QQ 私聊、微信私聊、B 站私信及群聊里的哈基米：支持在桌面直接调用 `desktop_hakimi_memory_*` 读写共享记忆，出门用手机找猫猫无缝接着聊，猫猫在群里遇到的趣事（`group_fun`）也会记回来讲给你听。
  - **双层物理隔离防泄密**：分为 `🔒 owner`（仅桌面客户端 + 桌宠 + 控制台 + 主人 QQ/微信私聊 + 主人 B 站私信可见，且跨平台数字 ID 零撞号隔离）与 `🌐 public`（脱敏日常层，敏感路径/凭据自动降级或拦截），公开群聊在服务端物理剥离私密层且配额分区隔离，绝不泄露桌面工作隐私。
- **🛡️ 硬件级安全沙箱与一键在线热更新**：
  - 猫猫运行在独立隔离工作区，由 `PreToolUse` 钩子（`guard-hook.mjs`）物理拦截一切 Shell 命令执行、本机文件读写与跨工作区逃逸。
  - 代码与用户数据彻底分离：运行时配置、令牌与记忆保存在独立数据目录（支持 `npm run set-datadir` 任意迁盘，Windows 自动收紧 NTFS ACL），更新或分享插件绝不泄露个人隐私与 API 凭据。
  - **内置 Commit 差量极速在线热更新**：作者推送到 GitHub 后，所有用户在控制台顶栏点击 **「⬆ 在线更新」**（或运行 `npm run update`）即可通过 Commit-SHA 差量校验极速拉取变更文件并自动热重启（兜底内置纯 Node.js 原生 UTF-8 `.tar.gz` 解包器，免 Git、免系统 `tar.exe` 完美支持中文 Windows 下的 Emoji 与特殊字符文件名），白名单、角色卡、扩展表情包与猫的记忆 100% 保留。

---

## 🚀 快速开始

### 前置要求

1. **Node.js** `>= 22.13.0`
2. **Google Antigravity 桌面客户端**。独立版使用内置引擎时，需要桌面宿主在启动桥接时显式提供本机服务地址和授权。仅登录客户端或从网页更新不会授予这些权限。
3. 任一支持 **OneBot v11** 标准协议的 QQ 机器人框架（推荐 **NapCatQQ**、**OpenQQ**、**LLOneBot / LuckyLilliaBot** 或 **Lagrange.OneBot**）

---

### 方式一：安装为 Google Antigravity 客户端插件（推荐）

1. 克隆仓库并安装依赖：
   ```bash
   git clone https://github.com/LeisureLake/agy-hakimipara.git
   cd agy-hakimipara
   npm install
   ```
2. 一键安装到本机 Antigravity 插件目录（`~/.gemini/config/plugins/agy-hakimipara`）：
   ```bash
   npm run install:plugin
   # 若本机已安装 agy CLI，也可执行：agy plugin install .
   ```
3. 打开或刷新 **Google Antigravity** 客户端（提供三种永远打得开的入口，任选其一）：
   - **左侧主栏全屏打开（最推荐）**：直接点击客户端**最左侧主导航栏**常驻的 **「AGY哈基米控制台」** 图标，全屏铺开完整管理台；
   - **右侧辅助面板 / 对话唤起**：点击任意对话右侧面板的 `+` 菜单选择 **「AGY哈基米控制台」**，或对 AI 说 **「打开 AGY哈基米控制台」**；
   - **系统浏览器免密全屏**：点击控制台右上角的 `🌐` 按钮，或双击仓库内的 `打开猫猫控制台.bat`（`npm run console`）。
   - 用户配置与会话数据自动存放在 `~/.gemini/agy-hakimipara/`，重装更新插件不会丢失数据。

### 方式二：独立命令行 / 桌面脚本运行

如果不嵌入客户端侧边栏，也可以直接独立启动：

```bash
npm start
# Windows 用户可直接双击：一键启动猫猫.bat（会自动拉起桥接并免密打开浏览器；停止运行双击：一键停止猫猫.bat）
```

启动后也可手动在浏览器打开本地控制台（默认 `http://127.0.0.1:3120`），输入首次启动自动生成的访问令牌（默认位于数据目录 `state/console-token` 文件中，或在 `config.json` 自定义 `consoleToken`）即可管理。

---

## 🔌 三步接入你的 OneBot 机器人

打开控制台左侧置顶的 **「🔌 机器人接入」** 页面，按页面引导 1 分钟即可完成配置：

### 第 1 步：连接 OneBot 协议端（以 NapCatQQ 反向 WS 为例）

1. 在控制台第 1 步点击 **「NapCatQQ · 反向 WebSocket（最省心推荐）」** 卡片，复制页面生成的反向 WS 地址：
   ```text
   ws://127.0.0.1:3120/onebot/v11/ws
   ```
2. 打开 **NapCatQQ WebUI** → **网络配置** → **新建** → **Websocket客户端（反向WS）**：
   - **URL**：粘贴上面的 `ws://127.0.0.1:3120/onebot/v11/ws`
   - **Token**：如在猫猫控制台设置了 `Access Token`，两端填写相同的值（纯本机回环也可留空）
   - 勾选 **启用** 并保存。
3. 回到猫猫控制台点击 **「保存并立即重连」**，1~3 秒内顶部状态灯即变为绿色 **「已连接：猫猫昵称 (QQ号)」**。

> **其他框架同样开箱即用**：
> - **[OpenQQ (`feijx3/OpenQQ`)](https://github.com/feijx3/OpenQQ)**：原生支持「OpenQQ · 反向 WebSocket」（在 `127.0.0.1:17860` WebUI 或 `config/openqq.json` 的 `reverseWs` 添加 `ws://127.0.0.1:3120/onebot/v11/ws`）与「OpenQQ · 正向 WebSocket」（`3001` 端口，可选 HTTP `5700` 端口），支持一键从 `openqq.json` 导入 16+ 位令牌。
> - **SnowLuma**：本仓库不打包任何私有组件，但支持通过标准 OneBot v11 协议连接你本机自行运行的 SnowLuma（预设 `WS 3001 + HTTP 3000`），并支持从 `config/onebot_*.json` 一键导入令牌。
> - **LLOneBot / LuckyLilliaBot**：QQ 设置 → LLOneBot → 开启反向 WebSocket，填入 `ws://127.0.0.1:3120/onebot/v11/ws`。
> - **Lagrange.OneBot**：在 `appsettings.json` 的 `Implementations` 中添加 `ReverseWebSocket`（`Host: 127.0.0.1`, `Port: 3120`, `Suffix: /onebot/v11/ws`）。

### 第 2 步：一键勾选放行群聊与主人 QQ

1. 连上机器人后，在控制台第 2 步点击 **「🔄 从机器人读取群与好友列表」**。
2. 勾选允许猫猫说话的 **QQ 群**（白名单外的所有群默认静默丢弃，保障账号安全）。
3. 从好友下拉框选择（或直接输入）你的个人大号作为 **管理员 QQ（`ownerQQ`）**，点击 **「保存白名单与主人设置」**。

### 第 3 步：选择推理引擎、模型与人格卡

> **从 4.9.10 网页升级后显示未连接**：先看「模型与思考 → AI 推理引擎」里的诊断。若未配置授权宿主或授权无效，保存工作后，通过支持授权的桌面宿主重新启动插件及桥接，再点「检测并保存」。若已授权仍无法连接，请检查宿主服务。宿主不支持授权时，请配置已登录的 agy CLI 或外部 API。切勿将令牌粘贴到网页、工单或配置文件。

1. 在第 3 步确认 **AI 推理引擎**。自动模式优先选择已授权且可用的内置引擎，若连接失败则尝试已安装的 agy CLI。仅客户端模式不回退到 CLI。在顶部栏选择可用模型。
2. 在左侧 **「人格与角色」** 页选择内置角色卡（默认 `星空猫娘`，另含 `小猫`、`傲娇助手` 等），或新建属于你的专属猫猫人设，立刻在群里 `@` 它开聊！

---

## 🎮 四种运行模式与群内管理指令

可在控制台顶部一键切换四种运行模式：

| 模式 | 说明 |
| --- | --- |
| **`reserved2`（二代仿真 · 默认推荐）** | 拟真度最高：文本不自动死板转发，猫猫通过 MCP 工具自主读消息、发表情包、发图、等待后续或转入潜水 |
| **`reserved`（一代仿真）** | 观望 / 活跃 / 试探 / 退场状态机，自动分句回复 |
| **`chat`（普通对话）** | 白名单群与私聊常规问答模式 |
| **`closed-agent`（仅主人私聊）** | 仅响应 `ownerQQ` 私聊，拒绝一切群聊触发 |

管理员（`ownerQQ`）可在白名单群或私聊中直接发送硬拦截指令（不消耗模型额度）：
- `/role <角色名>`：切换角色卡（如 `/role 星空猫娘`）
- `/role off`：关闭角色卡
- `/silent` / `/active`：开启静默模式 / 恢复活跃
- `/reset`：重置当前群会话上下文
- `/status`：查看当前会话、模型与白名单状态
- `/model` / `/model list` / `/model <编号或关键词> [0-5]` / `/model effort [0-5]`：查看当前模型与可用列表、按编号或关键词热切换模型，以及用 `0-5` 或英文调整思考强度

---

### NovelAI 私聊点单（可选）

在本机浏览器登录完整模式控制台，打开「AGY 生图工作室 → NovelAI 私聊点单」。默认关闭，和现有主生图接口独立。主动配图、群聊、空间配图及故障回退都不会调用 NovelAI。

1. 在 [NovelAI 账户设置](https://docs.novelai.net/en/text/usersettings/account/) 获取持久令牌（Persistent API Token），仅填入本机面板。不要发给机器人。
2. 选择模型和画幅，勾选允许主人点单，点击「保存点单设置」。令牌写入系统凭据库，Linux 需要可用的 Secret Service。留空可保留已存令牌，清除令牌会关闭点单。面板不会自动试画。
3. 在主人 QQ 私聊单独发送 `/nai` 查看帮助和今日用量。查帮助不会生图或扣费。需保持发图工具开启、会话未暂停，使用能提供实时消息来源、消息编号与时间的 OneBot v11 连接。

主人 QQ 私聊保留 `/nai` 指令，即使尚未配置或已经关闭点单，描述也不会转交给同名扩展或普通聊天。若有待答问题或审批，先处理原问题，再自行决定是否重新点单。描述里的网易云邀请链接不会触发「一起听」。

默认不附加画风。正向前缀、后缀和负向词均可留空。描述不自动翻译。下列示例发送后可能产生费用。

| 主人发送的文字 | 效果 |
| --- | --- |
| `/nai a cat by the window, moonlit lake` | 按保存的参数生成一张图 |
| `/nai 横 distant mountains at dusk` | 本次横幅，也可换成「方」或「竖」 |
| `/nai 方 原样 a tiny lighthouse` | 本次方图，跳过正向前缀和后缀，保留负向词 |

只有主号本人在 QQ 私聊直接发送的指令能点单。副管理员、插话、引用、附件和语音转写不触发。仅把画面描述、明确设置的提示词和绘图参数交给 [NovelAI 图像 API](https://image.novelai.net/docs/)，不自动翻译、不读取参考图库或聊天历史。可先与猫猫讨论构图，再自行复制描述点单。不要在提示词中包含私人资料。输出使用不透明 PNG，重新编码后仅发回原私聊。

**费用与撤回**　每次请求一张，按 [NovelAI 订阅规则](https://docs.novelai.net/en/subscription/) 计费。V5 的 Opus 用量耗尽或步数超过 28 时可能消耗 Anlas。默认每天 10 次，间隔 15 秒，按北京时间零点重置，主人也受此限制。发起请求时计次，超时或失败不自动重试。撤回可以阻止尚未发出的请求或迟到的图片，已发给服务商的请求可能产生费用。断线或更改设置后不补发旧图。

固定提示词及参数保存在数据目录的 `state/novelai.json`，限额文件 `state/novelai-usage.json` 只记录次数与时间。令牌不会随这些文件迁移。运行 `node --test scripts/novelai.test.mjs` 可用虚构数据检查协议、权限和发图路径，无需真实令牌。

---

### QQ 以图搜图（可选）

在 QQ 私聊里随图发送 `/搜图`，也可以引用一条图片消息后发送 `/搜图`。群聊需要同时 @ 机器人。默认查第一张，`/搜图 2` 查第二张。有附图时只从本条选择，找不到目标时不会改搜最近的图片。也支持 `以图搜图` 和 `查图出处`。

在控制台「发言模式 → 功能与工具开关 → 表情与多媒体 → 以图搜图」中勾选启用及允许外发，点击「保存搜图设置」。功能默认关闭，仅主人和管理员可用。可单独允许成员使用，仍受会话白名单、忽略名单、暂停和读图开关限制。引用图片需要 OneBot 支持 `get_msg`。

- **Google Lens（新配置默认）**。无需密钥。桥接用 `playwright-core` 在后台独立启动本机 Edge、Chrome 或 Chromium，操作 [Google 按图搜索网页](https://support.google.com/websearch/answer/1325808?hl=zh-Hans)。不使用个人浏览器资料或反重力账号，不自动安装浏览器。网页需要登录、验证或同意时停止，网页改版、网络限制或浏览器沙箱不可用也可能导致失败。更新源码后请安装新依赖，可将环境变量 `HAKIMI_TEST_BROWSER` 设为浏览器可执行文件的绝对路径，再运行 `node --test scripts/repair-image.mjs` 离线检查浏览器流程。
- **Cloud Vision（可选）**。可设为首选，或明确勾选为备用。仅当启用备用且 Lens 出错或没有可用匹配时，才把同一张图片再发给 [Web Detection](https://docs.cloud.google.com/vision/docs/detecting-web) 一次，可能[按量计费](https://cloud.google.com/vision/pricing)。之前已启用的旧版 Vision 配置会保留首选引擎，可在面板切换到 Lens。
- 使用 Cloud Vision 时，请在 Google Cloud 项目启用 [Cloud Vision API](https://console.cloud.google.com/apis/library/vision.googleapis.com)，设置结算、配额和仅限该 API 的密钥。启动前设置 `HAKIMI_GOOGLE_VISION_API_KEY`，或在面板填入密钥。环境变量优先。面板密钥存在本机数据目录的 `state/reverse-image-search.json`，请勿分享。

#### 加速与选图

- **预热**。桥接启动、保存设置和完成 Lens 查询后，若已启用 Lens 和预热，提前打开一个独立的空白搜图页。预热不传图片，同一时间最多保留一个待用页面，闲置 90 秒释放。每次上传独占一个浏览器，完成即关闭。遇到人工验证时暂停 Lens 两分钟。
- **缓存**。默认在内存中保留最多 128 条匹配结果，15 分钟过期。每次仍从 QQ 读取指定的图片，用内容指纹核对。账号、会话、搜图指令类别和设置相同才会复用。不存原图，不缓存失败与空结果。关闭缓存并保存会清空记录。
- **智能调度**。可在「配置动漫和插画搜图」中分别授权第三方服务，默认都不授权。启用后使用本机 FFmpeg 抽取小尺寸像素样本，结合比例、平涂面积和边缘判断图片类型。分类可能出错。FFmpeg 缺失、格式不支持或类型不明确时直接使用首选 Google 引擎。分类不会调用聊天模型。
- 每次最多尝试一种已授权的专用服务。若服务繁忙、超时（5 秒）或没有可信候选，同一张图会再发给首选 Google 服务。若首选 Lens 且另行启用 Cloud Vision 备用，最多可能向三个服务发图。均直接上传，不经公共图床。

| QQ 指令 | 行为 |
| --- | --- |
| `/搜图` | 优先查同会话缓存，未命中时按授权和图片类型选择服务 |
| `/搜图 动漫` | 优先 [trace.moe](https://trace.moe/about) 查动画场景、集数和时间点，免密钥，需单独授权 |
| `/搜图 插画 2` | 第二张图优先查 [SauceNAO](https://saucenao.com/)，需单独授权并配置 `HAKIMI_SAUCENAO_API_KEY` 或在面板填写专用密钥 |
| `/搜图 通用` | 跳过分类和第三方服务，只用 Google |

未授权的专用指令会提示管理员配置，不会擅自发图。动画和插画候选分别按相似度至少 90% 和 85% 筛选。相似度不能视为正确率，匹配页面也可能是转载。原来的关键词搜图仍可用。

只提交指定的一张图片，不附聊天正文、QQ 号或媒体下载地址。图片可能含隐私或定位元数据，请只搜索获准分享的内容。桥接接受 JPEG、PNG、WebP 和 GIF，单图最多 6 MiB，也受下载限制及引擎格式支持限制。同一会话发起新外部检索间隔至少 10 秒，缓存命中可直接回复。每个桥接进程最多并发 2 次、每分钟 12 次。撤回可阻止尚未开始的上传、备用请求或后续回复，已经发出的请求无法撤销。

---

## 🔒 安全架构与隐私保护

本项目在架构上将 QQ 群友视作**完全不可信输入**，默认开启多层物理隔离：

1. **PreToolUse 零信任工具沙箱**：[`guard-hook.mjs`](cat-workspace/.agents/plugins/qq-cat-runtime/guard-hook.mjs) 拦截猫猫会话中的每一次工具调用，严禁 `run_command`、任意文件读写与子代理逃逸；仅放行 `onebot`、`onebot-host`、`web-search-safe` 三个安全 MCP 服务与 `generate_image` 画图能力。
2. **发送目标双重白名单**：所有发送动作在桥接服务端强制核对会话身份令牌（`SELF_KEY`）与 `allow.groups` / `allow.private` 白名单，杜绝跨群串话或诱导外发。
3. **SSRF 防护与出站脱敏**：内置网页抓取器 [`safe-fetch.js`](src/safe-fetch.js) 校验 DNS 解析后的真实 IP，阻断私网/回环/云元数据地址；出站消息自动执行敏感路径与凭据特征拦截。
4. **发布前隐私扫描**：内置 [`privacy-scan.mjs`](scripts/privacy-scan.mjs)，提交或开源发布前运行 `npm run privacy-scan` 即可离线扫描全仓库与 Git 历史中的潜在 QQ 号、本机路径与高熵密钥。

### 客户端 PreToolUse 钩子策略与 MCP 权限放行

插件根目录的 [hooks.json](hooks.json) 与 [hooks/client-guard.mjs](hooks/client-guard.mjs) 注册了插件级条件 `PreToolUse` 钩子，作用于 Antigravity 客户端的全部对话：

1. **QQ 猫猫会话**：自动识别注册会话、工作区与首轮沙箱标记，强制执行严格的零信任工具白名单（严禁 Shell 命令、任意文件读写与子代理逃逸）。
2. **用户普通日常对话**：由于 Antigravity `PreToolUse` 协议要求返回合法 `decision`（不能输出 `{}`），默认启用 **`conservative`（保守策略）**——仅自动 `allow` `read_file` / `view_file` / `list_dir` / `find_by_name` / `grep_search` / `ask_question` / `update_focus` / `update_steps` 等无副作用只读与进度工具；`write_file`、`edit_file`、`mcp_*`、`call_mcp_tool`、`invoke_subagent`、`run_command` 等操作一律返回 `ask` 沿用客户端自身的权限确认与 Always Allow 缓存（同时防止猫猫会话漏登记时发生 fail-open 误放行）。
3. **可选切换与更新持久化**：如需恢复旧版便捷体验，可在控制台「访问与安全 → 安全与权限策略」中将 `normalSessionPolicy` 切换为 `permissive`（保存在独立数据目录 `config.json`，在线更新不会覆盖）。

Antigravity 桌面客户端默认可能会对新插件的 MCP 工具询问是否 Allow；由于猫猫会话在后台静默归档运行，建议在 **Antigravity Settings → Permissions → MCP** 中添加以下 3 条 `Allow` 规则（同时控制台「机器人接入 → 第 4 步」支持逐条一键复制）：

```text
agy-hakimipara_onebot/*
agy-hakimipara_onebot-host/*
agy-hakimipara_web-search-safe/*
```

此外插件内置自动兜底机制：即使未提前设置而卡在权限等待，桥接检测到后也会自动将该会话临时取消归档并带 `[需授权]` 标题浮现到左侧栏供点击 Allow，授权完成运行结束后再自动重新归档。

详细安全设计见 [RULES.md](RULES.md) 与 [docs/guides/SECURITY_BASELINE.md](docs/guides/SECURITY_BASELINE.md)。

---

## 📁 目录结构

```text
agy-hakimipara/
├── plugin.json                # Google Antigravity 插件清单
├── mcp_config.json            # 插件内置安全 MCP 服务声明（供免 CLI 客户端引擎直接挂载）
├── hooks.json                 # 插件级条件 PreToolUse 钩子清单（猫猫会话强沙箱，普通会话默认保守策略）
├── hooks/client-guard.mjs     # 客户端会话级沙箱守卫路由
├── desktop/                   # 哈基米桌面透明置顶悬浮窗 Electron 宿主 (按需拉起)
├── sidecars/cat_studio/       # 客户端右侧辅助面板控制台 Sidecar 入口
├── sidecars/pet/              # 哈基米悬浮桌宠 Sidecar 守护进程与骨骼映射（立绘按需下载至独立数据目录）
├── skills/hakimipara/         # 客户端内唤醒面板的配套 Skill
├── public/console.html        # 可视化管理控制台（含三步 OneBot 接入向导与实时思考监视器）
├── src/
│   ├── bridge.js              # 桥接核心服务、状态机、安全审计与 HTTP/WS 路由
│   ├── onebot-client.js       # 原生零依赖 OneBot v11 适配器（反向WS / 正向WS / HTTP）
│   ├── agy-client.js          # 双引擎统一调度器（客户端内置引擎 / AGY CLI 热切换）
│   ├── client-ls-runner.js    # 免 CLI 客户端内置 Language Server 原生会话与流式日志驱动
│   ├── runtime-paths.js       # 代码目录与用户数据目录（~/.gemini/agy-hakimipara）隔离层
│   ├── mcp-onebot-safe.js     # 供猫猫调用的受限 QQ 动作 MCP Server
│   ├── mcp-host-server.js     # 只读网关探活 MCP Server
│   └── mcp-web-search-safe.js # 防 SSRF 安全联网搜索与网页读取 MCP Server
├── cat-workspace/             # 猫猫专属隔离工作区模板（AGENTS.md 仿真提示词 + PreToolUse 守卫）
├── roles/                     # 内置角色卡模板（默认星空猫娘、小猫、傲娇助手等）
├── assets/                    # 插件图标与内置表情包资源
└── scripts/                   # 本地安装器、自动化测试与发布前隐私扫描工具
```

---

## 🧪 开发与测试

```bash
# 5.0 独立包自检，验证安装文件、桌面预加载脚本及会话路由
npm run check:runtime

# 独立包不附带 195 个旧版测试脚本。缺失时开发命令会报错退出，不会用自检冒充回归。
# 如已持有原始 Git 仓库，可在当前终端设置 HAKIMI_TEST_GIT_REPO 指向本地仓库。
# PowerShell 示例   $env:HAKIMI_TEST_GIT_REPO = (Resolve-Path ../agyhakimipara).Path
npm run test:onebot
npm run test:agy
npm test

# 设置后仅从本地 Git 正式标签 v4.9.10 读取套件和夹具，临时复制程序运行，结束后清理。
# 全量回归还需本地含提交 0169d308a15d46ef653d45cd5d1766f4657e8663 的扩展库对象、
# 可用 Python 3 和符号链接支持。Windows 发布验收仍建议使用源码工程的专用验证器。
# 不设置该变量时，调度器使用开发目录内已有测试。npm run check 同样需要完整开发目录。

# 运行发布前敏感信息与隐私扫描
npm run privacy-scan
```

---

## 📄 开源许可与致谢

- 本项目基于 [Derpyu520/qq-bridge](https://github.com/Derpyu520/qq-bridge) 演进重构，移除了全部第三方专有/非标 SDK 依赖，重构为面向 **Google Antigravity** 与标准 **OneBot v11** 生态的原生客户端插件。
- 遵循 [**PolyForm Noncommercial License 1.0.0**](LICENSE)（仅限非商业用途使用、修改与分发，分发时须保留 [`LICENSE`](LICENSE) 与 [`NOTICE.md`](NOTICE.md) 中的署名声明）。

### 社区贡献致谢

- 感谢 [@lunarobin0721-tech](https://github.com/lunarobin0721-tech) 贡献 **Codex CLI 推理引擎**（PR #411，支持本机 ChatGPT 账号登录与运行时无重启热切换）。
