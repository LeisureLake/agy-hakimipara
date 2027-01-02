# Changelog

## v5.0.3 (2027-01-02)

- **QQ 空间配图**　适配反重力新版 `image-generator` 子代理，保留旧版 `generate_image` 支持。文案和配图分开执行，只接收本次会话新生成的图片。发帖前和配图前检查冷却与每日限额，避免在不能发布时继续生图。
- **实时监控**　修复 AGY CLI 中 `search_web` 等工具已完成却显示空结果的问题（#413）。优先显示事件中的返回内容，网页工具缺少结果时只读取当前会话对应步骤的有限预览，并遮盖疑似凭据。连续调用同名工具时，结果按调用编号显示。
- **独立运行**　修复连续启动 AGY CLI 子进程时可能误重启父桥接的问题，避免 QQ 空间文案和原生配图任务被中断。感谢 @evencyan 在 PR #414 中提供的修复方案。

本次更新保留原有后端、发帖开关和冷却配置。实时监控的补读结果仅用于展示。

## v5.0.2 (2027-01-02)

- **群记忆**　暂停群授权期间保留未过期的指定记忆，恢复后重新校验权限。群友单独 @ 机器人进行明确纠错时也能即时入库，引用回复沿用原有处理，避免重复记录。
- **提醒与任务**　重启后按北京时间识别 24 小时内错过的提醒，领取、重试和确认按原日期去重。单次提醒超过宽限期后停用。远程任务分开记录执行和投递结果，未确认的内容不会写入已发送历史。
- **归档清理**　删除前再次核对实时会话和正在运行的远程任务。无法核实绑定时暂停清理。
- **图片引用与改图**　真实消息 ID 优先于本地序号。明确指定原图时，编辑接口不支持、图片缺失、上传失败或 ComfyUI 工作流没有接入原图时停止生成，并退回未消耗的预占额度。仅自动参考允许降级，结果显示实际使用张数。
- **生图工作室**　启用备用 API 且已配置密钥时，留空地址使用表单标明的 OpenAI 默认地址，可能产生费用。清零冷却同时处理发图记录与工作室会话冷却，保留工作室的小时和每日用量。
- **本次正式更新还包含**　Codex CLI 聊天引擎和会话切换改进（感谢 @lunarobin0721-tech 的 PR #411），QQ 空间评论上下文、插件版本显示及共享记忆恢复改进。

升级不会找回旧版已删除的指定记忆。ComfyUI 改图需要工作流将原图连接到保存或预览节点，当前支持一张指定原图。

## v5.0.1 (2027-01-02)

- **新增 Codex CLI 推理引擎（致谢 [@lunarobin0721-tech](https://github.com/lunarobin0721-tech) 贡献 PR #411）**：支持在「高级 · AI 推理引擎与 API」中一键选择本机 `codex login` 的 ChatGPT 账号进行聊天推理与运行时无重启热切换，独立维护会话模型与思考强度。
- **preSleepWait 与 scopedMcp 租约加固**：修复群聊等待续期、主动逛 B 站与提醒投递下的 MCP 租约边界。
- **新增 3 个官方策略插件**：内置 image-search-policy（搜图路由）、	abletop-policy（桌游主持规则）与 	rpg-dice-policy（跑团骰娘规则）。
- **移动端网页控制台优化**：适配 iewport-fit=cover、100dvh 安全区、响应式插件管理表格与移动端侧栏自动居中。
- **修复 #405**：QQ 空间楼中楼拉取遇到私密/无权查看动态（code=-10031）或已删动态时准确映射为 403/404 并自动移出追踪队列，不再误报 HTTP 400 或持续重试。
- **文件写入与响应体释放加固**：优化 tomic-json-writer 瞬态锁重试与未读 HTTP 响应体释放。

## v5.0.0 (2027-01-01)

### ⚠️ 从 v4.9.10 升级至 v5.0.0 必读迁移说明
- **客户端内置引擎连接机制升级（#383）**：5.0 采用独立桌面宿主授权模型，`client-ls` 模式需由 5.0 桌面宿主显式注入本机地址与授权环境变量（`ANTIGRAVITY_LS_ADDRESS` / `ANTIGRAVITY_CSRF_TOKEN`）。若通过网页端直接独立启动桥接且未使用桌面宿主，请提前在「机器人接入」配置 `agy` CLI 或外部 API（OpenAI 兼容 / Gemini API），在线更新弹窗已内置连接前置检测与防断连二次确认。
- **群聊记忆跨私聊隐私默认收紧（#378）**：5.0 默认桥接不再自动把群聊消息聚合带入主人私聊（旧开关 `privateReadGroupMemory` 不再自动全局聚合），改由控制台「主人私聊总控」按群显式授权并在私聊按需查询（如「查项目群最近十条」）。

### 核心架构与新特性
- **5.0 模块化运行时与液态玻璃 Motion 4 控制台**：完成核心桥接、分层记忆、媒体管线与路由服务解耦，新增双节点消色差折射导航透镜、低功耗桌面轻量反馈及离线 AI 插件开发指南与单文件 SDK 打包工具。
- **生图工作室原生 Vertex AI 直连通道与群聊制图门控优化（#351 / #352 / #381 / #382）**：
  - 新增零反重力额度 `vertex-gemini` 生图通道（复用 `GOOGLE_APPLICATION_CREDENTIALS` 服务账号免依赖 OAuth2 与 `proxyAwareFetch` 系统代理直连，支持多参考图与常用 Gemini Image / Nano Banana 3 模型预设，#382），以及 AGY 与 Codex CLI 双向回退与 OpenAI 兼容兜底（#352）；
  - 放宽群聊制图意图识别（覆盖表格图、导图、架构图及引用图片重搞/重画），前置 `imagegenGuard.check()` 预检杜绝先扣费后拦截，并提供一键防烧钱限流预设（#381）。
- **自发生成图按天本地归档、引用改图防盲画与群聊看图兜底（#358 / #377 / #388 / #396）**：
  - 新增 `src/generated-image-archive.js`（默认保留 30 天，支持跨重启引用改图回查），引用图片缺失时主动拦截并回滚配额杜绝静默盲画；默认提高本地收藏表情画质（`1280px / 2 MiB`）并补齐控制台媒体设置面板（#396）；
  - 补强群聊 `classifyWakeVision` 对引用含图、图片后跨人裸 `@`、同人短间隔「图 + `@`」与口语识图追问的显式视觉预算判定及外部 API 冷图保护（#358），放行动图转码 `img_<hash>.mp4` 预检白名单（#388）。
- **免密钥 Google Lens 以图搜图与多引擎分流（#394）**：支持免密钥 Google Lens 默认搜图、`trace.moe` 动漫搜图、`SauceNAO` 插画搜图，以及可选 Cloud Vision / SerpApi 限额备用与结果缓存。
- **纯 `agy-cli` 模式 QQ 空间全链路支持与楼中楼修复（#336 / #353 / #354 / #386 / #387 / #392）**：支持无桌面环境下通过 `agy-cli` 执行说说撰写、图文巡检与原生配图，修复楼中楼评论详情接口 `taotao.qq.com` 代理域与 `parseQzoneJsonp` 解析，并过滤 `qzone_v6` 懒加载占位图。
- **长期记忆工具别名兼容、知识卡片沉淀、实时纠错落盘与星图均衡（#366 / #373 / #389 / #390 / #391 / #401）**：
  - 支持群聊提及群友昵称/外号时自动召回简要公开画像（绝不含 `user_id`，#373）、群聊公共知识多层隐私脱敏沉淀为全局「知识卡片」（#391）、喵星图谱按作用域均衡采样与全局共识 7:3 混排（#389），以及群聊画像按水位全量分批与记忆专用模型覆盖（#366）；
  - 为 `qq_get_history_context`（兼容 `id`）、`qq_slang_query`（兼容 `query`/`keyword`）、`qq_shared_memory_list`（兼容 `query`/`q`）与 `qq_search_history` 补齐参数别名（#401）；
  - 打通 `client_ls_slim` 下日常科普、口语纠错与自述设定的实时提取落盘与 `qq_shared_memory_add` 双写 SQLite L1 通道，并在控制台记忆页醒目提示夜间 AI 提炼开关状态（#401）；
  - 调整 `buildPromptInjection` 为整行优先级装配（优先保障发言人 `[画像]` 与 `[提及群友]` 完整不被尾部截断）并将默认 `injectMaxChars` 上调至 `680`（#401），离线睡眠与画像归纳超时上限放宽至 `45s~120s` 并支持自适应追赶、最老水位防饥饿与慢任务心跳保活（#390）。
- **群聊微策略、触发对象隔离、极速标签与稳定性闭环（#332 / #333 / #362 / #367 / #370 / #371 / #378 / #379 / #380 / #393 / #397）**：
  - 修复跨轮未读积压水位、多人插话说话人隔离、异步钩子目标有效性复核及技术崩溃/短求助句微策略分流（#367），`@` 显示群名片对齐（#332）与防刷 `@` 0 Token 冷却（#333）；
  - 修复 `promptDiet` 日程与跨群/旧话题稳定元数据去重指纹及同说话人连续追问识别（#378）；
  - 彻底收口 `companion.injectPrompt: false` 与 `affection.injectPromptStyle: false` 下的口吻软化旁路（#379），解耦黑话 `autoConfirm` 与研究阈值（#380），修复 Electron 桌宠画布内存句柄泄漏（#371）；
  - 修复 `<lookup/>` 续期只读租约 `cfg` 未定义卡死（#370）、控制台实时插话与提醒对齐零写工具极速标签（#362）、会话持久化与 OneBot 回执重试（#393）及市场工作流模板一致性（#397）。


## v4.6.0 (2026-12-25)

- **侧栏纵向液态玻璃双边缘物理弹簧与点击字体色散**：重构左侧导航栏胶囊动效（`public/views/router.js`、`public/styles/liquid-glass.css`），拆分为前沿/后沿独立物理弹簧（点击临界阻尼 `ζ=1.0` 零回弹、拖拽松手 `ζ=0.8` 动量回弹，保持真圆角与体积守恒微收）；新增胶囊重叠度实时点亮文字/图标、连续材质过渡，并在点击切页飞行时同步开启青品红双向色散与下方字体三通道 RGB 折射透镜。
- **生图补发并发隔离与私人备注代码层硬隔离（#165 / #239）**：同群多位成员并发生成时，严禁对未绑定产物按 `mtime` 推测归属；群聊联动记忆上下文代码层硬拦截私聊好友备注原文（`0` 字节入模，自动降级为公开群名片或脱敏标签）。
- **全局命令总览补齐与自动发版 CI 门禁（#255 / #256）**：为仅通过 `onMessage` 处理的旧插件补齐统一 `/` 前缀别名转发与 `/插件名 命令` 重名消歧；新增自动发布 GitHub Release 流水线（PR #256）并加装目标 tag 双平台 CI 全绿发布门禁。
- **插件市场同步更新（`mods-registry`）**：上架 6 个社区插件（含安全整改版 `media-parser@1.0.5` 与 #248～#252），并升级 `sing-cover@1.0.2` 随包内置零依赖 `hakimi_singer.py` 兼容服务端与一键启动脚本（#254）。

## v4.5.9 (2026-12-25)

- **统一 QQ 命令格式与 0-Token 全局 `/help` 命令总览（Closes #255）**：新增 `src/command-hub.js`，统一聚合控制台管理命令、宿主内置模块（跑团 / 桌游 / 求真 / 成语 / 视频提取）及所有已启用扩展插件；内置 0-Token `/help`（支持 `/帮助`、`/菜单`、分页 `/help <页码>`、按模块或具体命令查详情 `/help <名称>`），自动按群聊/私聊与管理员权限过滤；支持 `/跑团 <子指令>`、`/海龟汤`、`/桌游` 等统一 `/` 推荐前缀转写并保留原有 `.` / 纯文字兼容别名；支持 `/插件名 命令` 或 `/<插件ID> 命令` 重名消歧；`.help` 保留跑团语义并增加全局 `/help` 引导提示。
- **语音库无 `ffprobe` 环境 WAV 时长兜底解析**：为 `src/voice-core.js` 增加零依赖纯 Node RIFF/WAVE 头时长探测，修复无 `ffprobe` 环境下 WAV 语音时长返回 `null` 的问题。

## v4.5.8 (2026-12-24)

- **群名片与群名称身份感知（Closes #246）**：群聊入站非阻塞预热机器人自身群名片缓存（`group-member-reply-resolver.js`），系统身份提示词 `selfIdentityTextV2(key)` 自动注入当前群名称、群名片与全局 QQ 昵称；同时将当前群名片并入 `getSelfNickCandidates(key)`，群友不 `@` 直接喊群名片也能准确触发名字唤醒与自我识别。
- **QQ 空间发说说随文案动态配图（Closes #253）**：新增 `qzone.postImageMode` 配图策略（`dynamic` 随文案动态生图/降级选图、`gallery` 图库按文案关键词智能轮换且避免连续重复、`selfie` 固定主设图、`none` 纯文字），同时覆盖定时日程自主说说与智能体 `qq_qzone` 发布接口，并在控制台 QQ 空间页新增「说说配图策略」下拉项。

## v4.5.7 (2026-12-24)

### 核心新特性
- **B 站链接 + 原生短视频 + 省流总结打包合并转发（PR #245）**：新增 `bili_send_digest_forward` 工具与 `/api/socialV2/send-bili-digest-forward` 路由（支持主人会话及控制台开关授权群聊），自动将视频链接、时长不超过 300s 的受控原生 MP4 视频段与分段省流总结打包为单条合并转发聊天记录投递；内置 15s 单飞等待转后台任务轮询（`taskId`）防 MCP 超时，并抽取 `src/memory/schema-and-migrations.js` 保持 SQLite 主模块高净空。
- **本地视频、B 站看片与外链提取统一 14MB 零转码/压制上限**：将本地聊天视频（`src/native-media.js`）、B 站原生多模态看片（`src/bili-client.js`）及 `qq_extract_and_send_video` 纯观看模式（`sendToChat=false`）的零转码直存与 FFmpeg 压制目标上限统一收紧至 `14MB`，并引入按时长动态计算视频码率封顶（`computeTargetVideoBitrateKbps`），确保 60s~300s 视频单次压制稳定落在客户端内联读取安全线内。
- **QQ 原生黄豆小表情双向语义化与跨端 Emoji 自动降级（#236）**：新增 `src/qq-faces.js`（内置 118+ 官方稳定 OneBot/NTQQ 黄豆表情白名单字典），入站 `face` 段自动渲染为可读 `[表情:名称]`，出站支持在文本中自然穿插 `[表情:名称]` / `[face:id]` 交错发送原生 OneBot `face` 段（单气泡最多 5 个，超出自动降级 Unicode Emoji），微信与桌宠渠道自动无损降级为 Emoji，并配套只读检索工具 `qq_list_faces` 与控制台独立开关。
- **模型快照长消息智能折叠与按需 8000 字全文展开（#237）**：群聊长消息（默认 ≥380 字，自动豁免主人私聊及显式 `@`/引用机器人的消息）在模型快照中折叠为 120 字预览并标注 `folded: true, fullChars`；`qq_get_message_detail` 升级为本地内存 8000 字长文/公众号文章即时读取入口，仅在快照含折叠消息时按需注入 1 行展开提示。
- **微信 4.x（Whale）与 QQ 二代能力全面拉齐（#238）**：新增 `src/whale/parity-helpers.js`，支持 `lazyInboundMedia` 懒加载图片缓存、入站语音/视频落盘供 `qq_get_message_audio` / `qq_get_message_video` 读取、入站合并转发富媒体（保留图片/视频/3 层嵌套转发）虚拟 `forwardId`（`qq_get_forward_msg`）、公众号文章摘要与全文读取、入站 `event_type="recall"` 静默撤回归档、群成员同步，以及出站引用、真 `@`、消息撤回与音乐/链接卡片分享。
- **跨群联动成员微信非数字别名解析、同人绑定继承与备注隐私护栏（#239）**：`linkedGroups.memberAliases` 支持直接填写微信号、`wxid_*`、好友备注或昵称自动解析桥接数字 ID，默认继承全局 `identityLinks` 同人绑定，支持 4 档备注兜底优先级并在引用私聊好友备注时自动追加群聊防泄密护栏。
- **主人私聊可核对送达门控与长期记忆积压消化加固（PR #235, PR #243）**：合入可核对的主人私聊消息送达证明与多级并发/撤回/重连门控（PR #235）；修复长期记忆消化积压跳过已整理画像的问题，补齐 `profile_gen` / `delete-epoch` 守卫、基于主键的扫描游标、私聊画像独立整理入口及 `qq:private` 上下文兼容（PR #243）。

### 多视频链路加固、全仓审计修复（B1~B6）与性能优化
- **合并转发与单消息多视频全链路防超时加固（B1 + Forward Hardening）**：`qq_get_forward_msg` 与 `GET /api/images/video` 实施图文拆批隔离防连坐、客户端断连 `AbortController` 联动止损、服务端 `deadlineMs` + `minTranscodeBudgetMs`（15s）总预算守护与超时提前自动降级九宫格（`degradedByBudget: true`）；`saveLocalVideoCacheIndex` 升级为读后合并原子落盘支持双槽并行压制，`lookupLocalVideoCacheByMessage` 增加 `expectedCount` 防残缺缓存早退，超过 2 个视频支持 `videoOffset` 分页与剩余条数提示。
- **合并转发跨前缀归一与发送前零配额泄漏（B2, B3）**：`forward-message` 与 `forward-media` 统一打通裸键 `group:*` / `private:*` 与 `qq:group:*` / `qq:private:*` 跨前缀互访；`/api/send/*`、`send-voice`、`speak`、`send-sticker` 与 `send-bili-digest-forward` 全部将 `botPermissions.evaluate({ commit: true })` 推迟至预校验、去重、`dryRun`、概率门控及限频通过之后，彻底消除失败请求误扣发言与 `@` 配额。
- **省流单飞标已读、外链视频微信离线快返与 50MB 自动压制（B4, B5, B6）**：`pruneBiliDigestTasks` 保护活跃 `in_progress` 任务并在并发复用单飞（`joinedExistingInFlight`）时正常结算 `throughSeq` 标已读；`handleExtractAndSendVideoRoute` 在微信离线时立返 `503` 零配额损耗，支持异步零拷贝读取与微信 >50MB 视频自动压制至 45MB（仍超限返 `413`）；修复 `.mov` 直存缓存命中时的 `video/quicktime` MIME。
- **睡眠巩固分桶去重、热路径 `mtime:size` 缓存与音色并发探测（Perf 1~3）**：`runSleepConsolidation` 阶段 1 按 `visibility + owner_uid` 分桶并配合二元组集合基数上界剪枝，`POST /api/memory-v2/flush` 切换为异步让步 `flushBacklogAsync`；`local-video-cache.json` 与 `role.json` / `roles/*.md` 引入 `mtimeMs:size` 内存快照缓存；`GET /api/socialV2/voices` 升级为 6 路并发音频探测池。
- **Windows CI 8.3 短路径兼容与短标签/抖音锁/标已读修复（PR #232, PR #233, PR #234）**：修复 Windows `RUNNER~1` 8.3 短路径误判、极短标签连发拆条漏字（PR #232）、抖音 `douyin_get_comments` 页面独占锁（PR #233）及回合收尾 `throughSeq` 标已读对齐（PR #234）。

### 安全加固、CI 水位瘦身与插件市场同步
- **核心模块与单文件控制台包体大幅瘦身**：`src/bridge/mux-and-notice-runtime.js` 压降至 `1161` 行（上限 `1450`）、`src/routes/social-v2-media.js` 压降至 `1500` 行（上限 `1599`）、`public/views/memory.js` 压降至 `2385` 行（上限 `2499`）、`src/memory-sqlite.js` 保持 `3233` 行（上限 `3300`）、`buildMcpConsoleHtml()` 压降至 `3392.02 KB`（`3430 KB` 内控线下留出 `37.98 KB` 净空），全仓 `163/163` 测试套件与 4 阶段门禁全绿通过。
- **插件市场 `mods-registry` 四款扩展齐更（PR #240, PR #241, PR #242, PR #244）**：整合上架 `hakimi-scrapbook` v0.2.2（猫猫的私藏册：试阅手记、分层授权、折角随缘、追评回礼与可核对送达门控，PR #240）、`daily-luck` v1.4.0（今日人品，PR #241）、`group-duel` v1.12.0（恶魔轮盘，PR #242）与 `sing-cover` v1.0.0（自然点歌，PR #244），并解决全部 CodeRabbit 审查项。

## v4.5.6 (2026-12-23)

### 核心新特性
- **跨平台联动群记忆共享与可视化管理面板（#231）**：`socialV2.memoryV2.linkedGroups` 支持在 QQ 群与微信群（或同平台多群）之间建立双向（`both`）或单向（`source_to_target`）记忆联动，召回记忆自动携带 `[联动群记忆·群标签]` 来源标识；支持单轮最大关联条数/字数上限、复读冷却去重（`peerRepeatCooldownMin`）、跨群黑话词库同步（`shareSlang` 直连已确认黑话库）、近期原话摘要附带（`includePeerRecent`）及跨平台同一成员身份映射（`memberAliases`）；新增本地管理端 `/api/memory-v2/linked-groups` CRUD 接口与长期记忆页「跨平台联动群记忆」折叠配置面板（支持下拉选择已加入的 QQ/微信群、一键启停、编辑与删除）。
- **微信 4.x（Whale）跨机/容器流式文件拉取与扩展钩子同权（#230）**：新增受桥接鉴权与暂存目录真实路径边界（`stickerOutboxDir` / `fileOutboxDir`）保护的 `/api/stickers/file` 与 `/api/wechat/whale/bridge-actions/file` 流式下载端点（`fs.createReadStream` + `HEAD` 预检 + `mime`/`mediaKind` 元数据），打通 Docker 与跨机微信桥接发图、发表情与发文件；微信 4.x 适配器正式接入 `extensionManager` 斜杠命令（`runCommand`）与 `onMessage` 钩子（严格置于暂停、封闭模式与黑白名单守卫之后），完整支持 `blocked` 拦截回复、`extraPrompts` 上下文注入、`recordToHistory` SQLite 落库及非主人未知 `/` 指令静默过滤。
- **单文件内嵌 MCP 控制台包体大幅瘦身（PR #227 + 词法紧缩优化）**：引入基于 `acorn` 与 `tiny-inflate` 的单文件控制台压缩构建管线及视图层安全运算符紧缩，在保持 4 个脚本块与完整样式还原顺序的前提下，将 `buildMcpConsoleHtml()` 单文件体积压降至 `3398.68 KB`（在 `3500 KB` 硬门禁下留出 `101.32 KB` 充裕净空）。
- **扩展市场定时触发器可视化授权与宿主侧信道兼容（PR #224, PR #225）**：控制台兼容宿主侧信道页面的 `Host` / `Origin` / `CSP` 校验（PR #224）；插件市场已安装扩展面板新增 `onTick` 后台定时调度白名单开关、自定义轮询间隔与权限持久化保护（PR #225）。
- **多模态看图、超长图竖切分页与动态语音语气升级（#213, #214, #216, PR #210-#213）**：支持超长图智能竖切分页阅读、合并转发超过 5 张图翻页放大查看、B 站只读工具容错加固及 TTS 动态语音语气衔接（#213, #214）；分群唤醒频率与概率（`maxWakePerHour` / `probability`）支持在 `sessionWakeOverrides` 中独立持久化（PR #216）；拓宽口语化求语音意图识别正则 `VOICE_INTENT_RE`，避免被动提及或否定句误触（#207, PR #213）。

### Bug 修复与体验打磨
- **扩展上下文群名片透传与跨会话隔离（#222）**：为 `extCtx` 补齐 `senderName`、`senderCard`、`senderNickname`、`mentions` 以及锁定当前会话作用域的 `getGroupMemberName` / `getGroupMembers` 辅助方法，并统一归一化 `qq:group:` 缓存键。
- **生图纯预览回合发送状态修正与多用户产物隔离（#165, #223, PR #210）**：修复 `sendToChat=false` 或 `previewOnly=true` 时误标 `sendToolSucceeded` 导致后续正式回复被吞的问题（#223）；在 `turn/start` 快照绑定生图任务与请求者，防止同群多用户并发补发串图（#165）。
- **非 QQ 渠道提示词纯净度与微信黑白名单/群名展示修复（#229）**：`buildFirstTurnSystemEnvelope` 仅对 QQ V2 会话注入 `qq_send_message` 极速省流协议，不再污染微信、桌宠与通用渠道；修复微信 `isCandidateAllowedByWhitelist` 在黑名单模式下未校验全部候选 ID 的漏判问题，并移除历史记录中硬编码覆盖主人昵称为「主人」的逻辑；修复 `/api/socialV2/states` 与 `bilibili.js` 未 `await` 异步联系人缓存以及唤醒监控卡片 `getName(c.key, c)` 漏传会话对象导致待机微信群不显示中文群名的问题。
- **长期记忆星图、疑似梗过滤与 QQ 空间动态解析修复（#204, #205, #218, #219, #220, #221）**：修复星图 `ownerQQ` 识别、尾部人格锚点写回副作用及桌游/拍一拍系统通知误触疑似梗（#204, #218, #219, #220, PR #211）；扩展插件回复历史支持持久化写入 SQLite `raw_events` 并记录活动日志脱敏（#205, PR #212）；修复 QQ 空间 `feeds3_html_more` 非标准 JS 字面量转义解析，完善广告/头像图片过滤与已赞动态跳过（#221）。
- **Client-LS 零输出卡死自愈、抖音停止防拉起浏览器与测试时钟稳定性（#226, PR #228）**：新增 Client-LS SSE 零输出挂起自动重试恢复机制；修复停止抖音自主观看或退出桥接时意外拉起专用浏览器/新建标签及启动期取消竞态问题；本地视频缓存单测改为可控模拟时钟并使用 `fileURLToPath` 兼容非 ASCII 路径（#226, PR #228）。

### 安全加固与架构净空
- **安装与热更新全量清单校验**：`src/install-manifest.js` 完整纳管全仓 `342` 项运行时模块与样式模板，确保本地安装与 OTA 自更新零漏验且 `plugin.json` 严格后置落盘。
- **核心巨型模块拆分减负**：拆出 `src/whale/extension-and-admin-dispatch.js` 与 `src/memory/linked-groups.js` 等高内聚子模块，为 `whale-wechat-adapter.js`（腾出 `189` 行净空）与 `memory-sqlite.js`（腾出 `186` 行净空）释放充足演进空间，全仓 `157/157` 测试套件与 4 阶段离线评测全绿通过。
- **插件市场 `mods-registry` 安全同步**：合入 `hakimi-scrapbook` v0.1.6（PR #217），并为 `fluidsynth-composer` 内置 ZIP 解压器补齐单文件与累计膨胀字节上限，阻断潜在 ZIP 炸弹内存耗尽风险。

## v4.5.5 (2026-12-22)

- **合并备用 API 模型下拉选择、多服务商自适应思考配置与 DeepSeek V4 适配（PR #193）**：合入 `@AC-6567` 贡献的模型目录刷新与下拉选择器、DeepSeek / OpenAI / 通义千问 / 智谱 GLM / 百度千帆 / 硅基流动 / OpenRouter / Ollama 自适应思考强度与预算映射，以及 DeepSeek V4（`deepseek-flash` / `deepseek-v4-pro`）`reasoning_content` 与看图联动适配；补充独立只读 `/api/agy/external-models` 目录端点、推理内容独立淘汰预算、跨账号密钥指纹隔离及前端脚本未就绪安全回退。
- **修复 `qq_get_message_audio` 优先直连腾讯原始 URL 拿到未解码 SILK 导致无法听语音（#192）**：`fetchOneBotAvBuffer` 对音频消息优先调用 OneBot 网关 `get_record({ file, out_format: 'mp3' })` 获取已转码音频（兼容远程 Windows 网关路径提取安全文件名），并对本地/直连返回的原始 `#!SILK_V3` 缓冲做魔数识别与转码回退，同时保留无转码网关下的清晰诊断提示。
- **修复 `sendVoiceV2` 直接传递宿主机本地路径导致远程/容器化 OneBot 网关发语音失败（#195）**：发送 `record` 语音段时统一将已通过体积校验的音频文件编码为 `base64://...` 载荷投递，与图片/表情包跨机发送保持一致，彻底兼容 NeroNet、NapCat、LLOneBot、Lagrange 等本机与跨机部署。
- **补齐群聊成图补发与原请求者、当前会话、有效期及任务产物绑定的验收闭环（#165）**：`sniffWakePromptIntents` 在存在当轮未读消息时严格隔离历史回合生图意图残留，同步对齐 `mcp-onebot-safe` `group_readonly` 下 `imageSend` 工具注册策略；纯补发回合（`needsImageDelivery && !needsImageGen`）强制校验当前会话、原画图请求者、10 分钟有效期与已授权任务产物绑定，无匹配任务、跨群、其他成员插话或过期时返回明确 403 提示且不消耗配额。
- **修复 Bridge 重启后 `loadConfig()` 遗漏读取 `file.qzone` 导致 QQ 空间配置回退为默认关闭（#197）**：在 `src/bridge/config-and-token-guard.js` 启动加载配置时完整恢复 `cfg.qzone`，并扩展全仓路由持久化键静态守卫同步扫描 `fileObj.*`，避免重启后空间开关与定时任务丢失。
- **QQ 空间支持刷好友动态广场与拟人化低频自主点赞/评论互动（#198）**：`qzone-client.js` 与 `qq_qzone` 工具新增 `list_friend_feeds` 动作（解析好友动态流并支持白名单好友 `emotion_cgi_msglist_v6` 自动降级轮询），新增默认关闭的拟人化自主刷空间巡逻调度（支持 `all` / `whitelist` / `blacklist` 好友过滤、活跃时段、随机巡逻间隔、`like_only` / `like_and_comment` 策略与评论概率、`state/qzone-state.json` 跨日 `seenTids` 去重、风控自动熔断、出站防泄露守卫及公开共享记忆见闻记录）与控制台完整配置面板。
- **插件市场 `mods-registry` 合入 `hakimi-autostart-launcher` v1.1.0（PR #196）**：合入 `@guyuedai` 贡献的掉线自愈看门狗、跨端掉线通知与 `/巡检自愈` 指令升级（默认关闭自启、看门狗与自动登录）。
- **修复无 `ffmpeg` CI 环境的本地视频缓存测试探针（CI & Privacy Audit）**：`scripts/test-local-native-video-cache.mjs` 在调用 `resolveFfmpeg()` 后通过 `spawnSync(ff, ['-version'])` 校验可执行性，根除未预装 `ffmpeg` 的 Ubuntu / Windows Runner 抛出 `spawnSync ffmpeg ENOENT` 的问题。

## v4.5.4 (2026-12-22)

- **本地聊天视频看片能力与 B 站全面对齐（#187）**：`qq_get_message_video` 与合并转发内短视频新增分级时长点播（群友点播 10 分钟内完整直看、超长自动拼接头尾各 5 分钟；主人点播 30 分钟内完整直看、超长自动拼接头尾各 15 分钟，支持从头尾版自动升级为完整版；完整模式原片 ≤28MB 零转码直存）、1 天本地视频文件缓存 + 3 天 `saveNote` / `watchNote` 按内容哈希跨消息去重缓存（命中零拉流免重看省 token），以及群聊明确指向意图门控（群友互发本地视频未指向机器人时严禁主动拉流评片）。
- **`/agy` 远程派活智能会话路由与续接（#188）**：新增 `src/remote-task-routing.js`，为 `/agy`（及微信 `#agy`）增加五级会话复用决策（显式 `/agy 新建`、显式 `/agy 继续 T编号` / `/agy T编号`、0-Token 续接短语直通、同名目标直通、轻量语义分流器 `T编号/NEW/ASK`），复用原会话 `conversationId` 与模型 KV-Cache 且不消耗预热池；新增同会话并发续派串行排队与中途取消、重启后任务历史持久化续接、桌面端人工介入隐私防回流检测，并同步放行多管理员 `adminQQs` 派活权限。
- **OpenAI 兼容 TTS 可选保留内联表演标签（#189）**：`voice.tts` 与控制台 OpenAI 面板新增 `openaiPreserveMarkup` 开关（默认 `false`），开启后向本地 `Irodori-TTS v5` 等后端保留 `[sigh]`、`[chuckle]`、`<soft>...</soft>` 等内联情绪/表演标签，同时在聊天展示文本（`displayText`）中自动剥离标签。
- **桌面端 Antigravity 直接调用桥接工具鉴权修复（#190）**：为 `bili_read_video` 等全部 `bili_*`、`douyin_*` 与 `qq_qzone` MCP 工具在未传会话 `token` 时补齐 `desktopOwnerHeaders()` 回退，修复桌面端普通对话直接调用返回 `403 agent token 无效或未授权` 的问题，同时严格保持通用 `agentHeaders()` 不隐式携带桌面令牌（P0-3）及活跃非主人猫猫回合期间的跨会话隔离。
- **新增阿里云百炼（DashScope）原生语音合成引擎支持（#191）**：`src/tts-engine.js` 与控制台语音面板原生接入百炼 `SpeechSynthesizer`（`qwen-audio-3.1-tts-plus` / `cosyvoice` 等系统与声音复刻音色），支持自然语言语气指令（`dashscopeInstruction`）、角色专属声线绑定、密钥脱敏以及 `output.audio.url` 二次免鉴权安全拉取（内置内网/回环 SSRF 拦截）与 `output.audio.data` Base64 / 二进制直出解析。

## v4.5.3 (2026-12-22)

- **CI 契约与 Prefix Cache 护栏对齐**：将当轮疑似梗提示后置到 `statusLine` 之后以保持跨回合 Prefix Cache 恒定前缀，过滤带昵称呼语的日常寒暄（如“早安呀小猫～”）避免外部聊天后端闲聊挂载冗余工具，并精简薄壳协议查梗备注至 `<260` 字预算内。

## v4.5.2 (2026-12-22)

- **通用疑似梗识别、级联查梗与当场接梗**：新增 `src/meme-suspect.js` 并接入主唤醒构建器、宿主 `<lookup/>`、外部聊天工具嗅探与微信适配器。对未带“梗”字的短句、复读、疑似台词、“人名/尊称 + 异常事件”（如“康神开播了”）、字母缩写（如 `kskbl`）及追问纠偏（如“不是梗吗”）自动触发“先查本地 `slang` → 联网搜 `"完整原话" 是什么梗` → 原话/缩写 → 最后搜人名实体”四级级联，命中直接顺着接梗互动不做百科解释，仅兜底命中人名或未查到时按字面自然回应不硬编。
- **回复文本与跑团算术修复**：修复 `mdToPlain` 误吞紧邻乘号（`3*4*5`）与双下划线标识符（`__init__`）的问题，并对代码块/行内代码做前置保护；为跑团掷骰引擎（`.r` / `.rh`）补齐乘法（`*` / `×`）、除法（`/` / `÷`）与圆括号求值支持（如 CoC 车卡 `.r 3d6*5`、`.r (2d6+6)*5 体型`），不再将 `*5` 误切为投骰原因。
- **闹钟、控制台开关与媒体发送修复**：修复在设定时间刚过 5 分钟宽限期内新建闹钟（如 `08:03` 新建 `每天 08:00`）会立即误触发一次的问题；修复侧栏抖音开关重开后未调用 `douyinWatch.syncChatPoller()` 恢复私信自动回复的问题；修复 AI 编曲 `compose-music` 未登记 `sendToolSucceededSessions` 集合的问题；修复侧栏微信白名单跳转调用不存在的 `loadObContacts` 问题；修复微信 `wechat-send-file` 使用相对路径抛 `catWsRoot is not defined` 的问题。
- **退群重进、HTTP 断连、macOS 微信发现与凭据同步修复**：修复微信 `WinUiaDriver` 新进群/退群重进首条消息被 `prev === undefined` 吞掉及 QQ 退群重进残留禁言退避态导致首条消息丢失的问题；修复 `postOneBotJsonKeepAlive` 与桌宠本地管理请求在 HTTP 响应流中途断开时永久挂起的问题；修复 macOS `MacAxDriver` 自动发现会话失效（`discovered` 未定义及未接入 `onDiscoveredChats`）的问题；修复 `syncBotAgyHomeCredentials` 因缺少原子写函数导致凭据“上次同步时间”始终读回 `0` 的问题。

## v4.5.1 (2026-12-22)

- **紧急热修**：修复 `v4.5.0` 中 `src/bridge/incoming-command-and-chat-handler.js` 的 `dispatchIncoming` 漏解构 `quotedMessageId` 导致群聊与私聊消息入队直接抛出 `ReferenceError: quotedMessageId is not defined` 而无法回复的严重回归，并补充端到端回归测试。

## v4.4.9 (2026-12-21)

- B 站接入新增「白名单好友 UID ↔ 已加入群群友」双向身份绑定面板：支持从已加入的 QQ/微信群下拉选择群友一键绑定并自动并入 `allowMids`（内置防撞主人校验），B 站私信与评论互动自动识别对方群友身份并仅同步该群友在群内的公开印象、群内梗与 6 阶好感度（严格隔离主人私密记忆与其他私聊内容）。
- 插件商店 `qq-file-bridge` 开箱即用联动（#153）：商店安装、更新、启停或卸载时自动同步 `mcp_config.json` 并热刷新 MCP；内置兼容垫片支持猫猫在聊天沙盒中直接向 `qq_send_file` 传 `content + file_name` 免落盘生成发送文件；安全守卫仅在主人 QQ 私聊会话放行文件桥工具与 `~/.gemini/qq-file-bridge/downloads/` 读取。
- 声线与语音（TTS）面板打通本地 `GPT-SoVITS / HachiMic` 三项配置卡点：开启语音条合成时自动同步底层 `voice.enabled` 总开关，面板直连 `qq_speak` 主动发语音工具权限开关，新增自动转语音合成超时毫秒设置且 `gptsovits` 引擎默认放宽至 `15000` ms。
- 修复主人私聊发送网易云「一起听」邀请链接时后台自动进房与模型唤醒信息不同步导致的重复空转：唤醒前竞速等待入房并注入已入房提示，同时为 `ncm_room_join` 补齐 `url` / `link` / `roomId` 等参数别名折叠。
- 二代社交表情包设置新增「允许群聊偷来的表情跨群通用」开关（默认关闭）：开启后同平台群聊间可共用偷来的表情并自动隐去原群备注防串群，私聊表情始终严格隔离。
- 修复打开控制台或热更新插件后 QQ 空间模块自动关闭的问题：拦截未水合/隐藏态面板及浏览器密码自动填充触发的静默误保存，并在热更新重启后同步刷新 `agy-hakimipara_onebot` MCP 服务句柄。

## v4.4.8 (2026-12-21)

- B 站视频解析 `bili_read_video` 支持 `visual="native"` 下载受控视频片段供 `read_file` 原生多模态看画面与听音轨。

## v4.4.7 (2026-12-21)

- 修复「模型与思考强度」面板不显示群聊名称的问题，兼容 OneBot 标准信封返回、无前缀微信映射群号与本地微信名称映射回退，总览页加载时自动同步通讯录；模型卡片精简为模型名与厂商两行展示，并将全部 Gemini 系列模型排在同一行。
- 「AGY 生图工作室」新增生图白名单、主人豁免、全局与单人每日上限、最小冷却间隔及 `群号:QQ号=每日张数` 精确配额。非白名单会话不注入生图提示词，外部生图接口调用前零成本拦截，接口报错自动回滚不扣额度。
- 二代社交新增「按需召回」与「薄壳模式」出厂提示词档位：纯闲聊默认不注入生图参考图、B 站、表情包等长说明，黑话词库仅召回当前消息命中的词条，小本本与角色手账仅保留话题相关项，薄壳模式精简多档时间语气说教。
- 内置 `/成语` 解析扩展模块（#164），修复非 CLI 引擎下路径校验误拦保存并支持按 AGY 额度阈值自动切换备用 API（#163），宽松权限模式下放行内置 `webview_browser` 工具（#162）。
- 插件市场升级 `heybox-community` v2.0.0 全量版（合并只读与互动版并移除旧只读占位包，修复宿主命令与实例状态加载，#97、#166），同步上架 `game-watch` v2.2.0（#167）与 `quota-sense` v1.0.0（#169）。

## v4.4.6 (2026-12-20)

- API 接入新增通义千问（北京）、智谱 GLM、百度千帆预设和官方文档链接。切换到不同来源的 OpenAI 兼容接口时，请重新填写对应密钥。
- 小模型下拉框按账号返回的目录展示，移除 Gemini 3.8 Flash，优先推荐可用的 Gemini 4 Hydrogen Low 或其他 Low 档。旧配置请重新选择，语音合成设置不变。
- 多会话在单个会话大量积压时允许有限预读，减少其他会话等待。达到硬上限后仍会暂停读取以保护内存。
- 小模型后台任务可选择永久删除新完成的一次性 client-ls 语义会话。默认关闭，仅清理已确认归档且空闲的本轮会话，保留历史归档、群聊和预热会话（#155）。
- 插件市场单独上架小黑盒互动版、NapCat 连接助手和 QQ 文件桥。互动版与只读版可并存，扫码登录态在进程重启后失效。NapCat 需 Windows x64、自备运行时并编译本机组件。QQ 文件桥的独立 MCP 服务可读写和发送文件，请仅在可信环境中启用。

## v4.4.5 (2026-12-20)

- 修复进入和离开「微信接入」时，侧栏尺寸变化导致选中指示条跳到终点的问题。首次加载微信状态和联系人会等切换动画结束，快速切走时取消待执行的加载。
- 修复插件市场附件预审使用旧版宿主版本号的问题，审核报告显示实际附件大小和 SHA-256（#154）。

## v4.4.4 (2026-12-20)

- 从插件商店下载的插件集中到侧栏「已安装插件」，列表和抽屉模式均支持。本地扩展仍按原分类显示。
- 修复 QQ 和微信海龟汤 AI 汤主使用半角方括号时无法自动结案的问题，保留原有消息清理规则（#150）。
- 修复扩展设置中多行输入框上方的空白和窄屏布局，补齐微信接入、群聊与权限页面的切换动画（#151、#146）。
- B 站视频与动态评论改为每页最多 20 条，按需翻页并去重。用户动态请求补齐账号信息和 WBI 签名（#134、#136）。
- Discord 与 Telegram Token 改用系统凭据库。升级后首次读取会迁移旧配置。Linux 需要已解锁的 Secret Service，凭据库不可用时 Bot 暂停加载，旧配置仍可能含明文。更换电脑或数据路径后请重新输入 Token（#147）。
- 插件市场支持源码投稿审查和合并后自动打包，阻止降级和同版本改包（#148、#149）。

## v4.4.3 (2026-12-20)

- 修复二代仿真极速回复和控制台 AI 评估更新好感后未联动心情的问题，精简提示保留好感标签说明（#141）。
- 修复 QQ 官方机器人 Markdown 正文与兼容文本重复拼接的问题，保留普通文本复读（#142）。
- B 站账号页打开时验证登录状态，区分凭据过期与网络异常。刷新状态不再隐藏正在使用的二维码。

## v4.4.2 (2026-12-20)

- B 站白名单私信和历史消息自动缓存近期图片。视频热评与楼中楼支持按用户名、正文和配图筛选，可按需缓存图片。
- 新增只读的 B 站用户动态与动态评论查询。精简模式在登录后加载。
- 生图支持发送前仅预览，限制为当前会话近期生成的图片。
- QQ、微信支持独立群成长，默认关闭。主人可在目标群发送 `/成长 本群开启`，群成长档案按会话隔离。
- 控制台可查看成长依据、短时语气和提示匹配原因。撤销后可重新积累，停用后需手动恢复。
- 主人私聊优先考虑已批准的未完话题，继续遵守免打扰、冷却和未回复限制。

## v4.4.1 (2026-12-20)

- Telegram 和 Discord 在「接入与频道」下各有独立入口。
- 修复长括号动作旁白被 TTS 念出的问题，更新 Windows 安装修复。
- 网易云音乐客户端轮询改用轻量进程查询，减少 WMI 开销（#128）。
- AGY CLI 普通等待和睡前等待限制为 150 秒，避免 MCP 超时（#131）。
- QQ、微信主人私聊可单独设置每分钟、每小时、连发条数与单条字数，留空继承全局（#132）。
- B 站私信与评论支持通过 stickerId 使用 QQ 远程收藏表情，优先读取本地文件（#135）。

## v4.4.0 (2026-12-19)

- 新增 Discord、Telegram 官方 Bot 接入及双栏会话管理，支持白名单、按群或成员设置频率、消息预判与回复记录。
- 支持图片识别、语音转写、语音回复、图片与 GIF 收藏、关键词发图及群聊引用。
- 可选择本地保存文字记录，并绑定本人私聊读取主人共享记忆、联动哈基米之心。默认不绑定，群聊保持隔离。
- 配置说明见 [Discord 与 Telegram 接入](docs/chat-bots.md)。

## v4.2.1 (2026-12-19)

- 修复「群聊与权限」的动作权限表和通用桥接设置不加载的问题；读取失败可重试，未读取成功不能保存。统一显示 23 项动作（#123）。

## v4.2 (2026-12-19)

- 主人私聊新增「人格与成长」。在 reserved2 模式开启长期记忆后发送 `/成长 开启`，按会话积累兴趣和表达习惯。控制台可核对日期、停用或恢复单项。
- 可选插件「哈基米之心」v2.0.0 提供成长手记、梦境、心愿、兴趣星图和情绪曲线。发送 `/成长 联动` 授权插件读取摘要，再发送 `/心 开启`。停用插件不清除主体档案。
- 支持逐项授权私聊句尾联想和主动话题，提供短期反馈和撤销。修正私聊上下文水位及 B 站私信判定，支持配置图片发送额度和主人私聊独立额度。

## v4.1.14 (2026-12-18)

- 修复 AGY CLI 群聊极速模式在部分唤醒场景不主动读取当前会话图片的问题。保留原有只读授权、预缓存等待上限和普通聊天异步策略（#107 / #109）。
- 加入群聊离线回放和控制台主动搭话判断预览，使用虚构对话，不读取真实会话或改变线上发送策略（#103 / #104 / #108）。
- 夜间整理在同一会话、同一用户有至少三个不同日期的可核对原话时生成跨天习惯候选，仅供审阅，不进入模型提示或自动召回，不覆盖原有记忆（#102 / #110）。
- 新增仅发送 QQ 主人私聊纯文本的插件定时通知，默认关闭，需逐插件授权；不支持替插件唤醒模型、发送附件或群聊（#105 安全收窄版）。

## v4.1.13 (2026-12-18)

- 修复在线热更新完成后 `.self-update.lock` 因作用域错误未释放的问题，并为 MCP 控制台（`mcp-console-app.js`）补齐更新期间的桥接回收/拉起/热加载避让守卫（#85）。
- 加固 Windows 并发启动初始化：补充末次重试内容收敛校验、`AGENTS.md` 升级改走原子重试替换，以及冷启动默认配置与角色卡的原子创建，避免多入口并发触发 `EBUSY`（#90）。

## v4.1.12 (2026-12-18)

- QQ 和微信控制台支持清理本地好友、群聊缓存并暂停对应名单同步，可按需恢复。不删好友、不退群，保留聊天记录、白名单和身份绑定（#98）。
- 修复黑话自动提取的消息窗口过小导致高门槛无法触发的问题。窗口随门槛扩大，冷却和默认值不变（#96）。

## v4.1.11 (2026-12-18)

- 微信状态轮询不再加载整份联系人；联系人支持搜索和每页 50 条分页，保留现有记录和权限。
- 默认角色预设不再指定 Gemini 小猫，已有自定义角色保留；聊天按需注入听歌和闹钟说明，网易云一起听关闭时不再注册专用工具（#88）。
- ComfyUI 默认横图与竖图分别提升至 1280×720 和 720×1280；方图与自定义固定宽高不变（#89）。
- Windows 初始化不再反复改写内容相同的运行时配置，并在更新期间避免守护进程重启 Bridge（#91）。
- Windows Bridge 后台唤醒 AGY CLI 时不启动 CLI 自动更新器，手动运行和更新不变（#94）。

## v4.1.10 (2026-12-18)

- 修复 Antigravity Client-LS 工具长时间无结果时整轮卡住的问题。普通工具默认 150 秒，识别到的慢速生图、视频工具默认 300 秒；等待人工授权不计时，不自动切换模型。
- QQ 历史上下文查询支持 QQ 原生 `messageId`，保留 `eventId` 查询及原有会话访问限制（#92）。

## v4.1.9 (2026-12-17)

- 修复普通会话在宽松模式下调用 Swarm 留言板工具时重复要求授权；保守策略与猫猫沙箱不变。
- 修复 ComfyUI 未填写 seed 时固定出图种子为 0；默认随机，显式填写 0 仍然有效。

## v4.1.5 (2026-12-17)

### Web 壁纸 MCP 分块防断连、长期记忆原地归档与摘要保鲜、辅助会话归档闭环及液态玻璃交互与性能优化
- **Web 壁纸 MCP 超帧熔断与分块加载加固（PR #74 / #76，`src/mcp-console-app.js` / `src/routes/wallpaper-routes.js` / `src/wallpaper-engine.js` / `public/views/wallpaper-prism.js`）**：为 `qq_cat_api_proxy` 新增 3 MiB 单帧硬熔断守卫，`/api/ui-prefs/wallpaper/web-bundle` 支持 384 KiB 分块传输与超大包静态预览平滑降级，修复内嵌 MCP 模式下大体积 Web 壁纸击穿 JSON-RPC 行长上限导致侧边栏断连消失的问题；同步支持含空格/中文 URI 路径解码、CSS/JS 原文安全内联与独立 `Audio` 静音音量联动。
- **壁纸弹窗基线对齐与动图防重播（`public/styles/base.css` / `public/styles/liquid-glass.css` / `public/views/wallpaper-prism.js`）**：修正全站弹窗与表单行 `label` / `.meta` 垂直基线对齐及「轮播间隔」折行；壁纸列表结构未变时原地同步选中态且 URL 未变时不重赋 `img.src`，消除点击底栏静音/音量导致 GIF 从首帧重播的问题。
- **长期记忆原地归档零跳动、全站滚动保位与画像摘要自动保鲜（`public/views/core.js` / `public/views/memory*.js` / `src/memory/`）**：新增 `withPreservedScroll` 与 `handleDetailFactAction` 原地 DOM 归档/恢复/删除，解决第三列位移与滚动条重置及窄屏 `.mem-sidebar-pane` 叠层；画像表增量迁移 `summary_source` / `relation_source` 字段区分 AI 生成与手动编辑，支持随最新偏好与梗自动刷新公开/私聊摘要并严格保护人工修改。
- **Antigravity 2.41+ `semantic-aux` 辅助会话沙盒归档闭环（`src/bridge/aux-runtime-wiring.js` / `src/client-ls-runner.js`）**：为 `semantic-aux` 补齐 `rawEnvelope` / `registerSandbox` 沙盒标记，并在 `SendUserCascadeMessage` 非 404 异常分支补齐 `rearchiveDeferredAfterStop()`，消除侧边栏「运行中」会话残留与群聊协议前缀污染。
- **横向切页去残影、液态玻璃底部 Dock 防跳动与 GPU 降载优化（`public/views/router.js` / `public/views/liquid-glass.js` / `public/views/social-v2-proactive-and-groups.js`）**：移除横向切页 `.lg-tab-pop-exit` 双页叠画；修复切换动态壁纸后 WebGL 画布残留、底部 Dock 字重变化与缩放过冲引起的点击跳动（补齐 `scrollbar-gutter: stable` 与 `overflow: clip`）；跳过无固定透镜面板时的空跑 WebGL FBO 与滚动期聚光灯重绘，并加固跨平台 TTS 缓存清理与 Windows UTF-8 单测稳定性。

## v4.1.4 (2026-12-17)

### 控制台界面全面重构瘦身、液态玻璃滑块交互升级、空间日程/TTS/微信 4.x 修复与主人私聊外部扩展
- **控制台信息架构精简与开发者模式分层（`public/partials/` / `public/views/` / `public/styles/liquid-glass.css`）**：下线一代仿真模式前端入口与历史隐藏残留，合并表情包发送概率滑块；新增「开发者模式」开关，将高级行为参数、Prompt 开销诊断、底层折叠条与工具调用日志收拢至开发视图；强化 `Ctrl+K` 设置级全站同义词搜索与高亮跳转，运行总览新增 4×2 网格「核心能力」快捷开关卡。
- **侧栏导航与底部 Dock 重构、液态玻璃分段滑块升级**：移除侧栏分组「展开更多」折叠按钮直接完整呈现；「调试与运维」更名为「设置与维护」，「群聊与白名单」与「访问与安全」合并为「群聊与权限」并归入底部 Dock 切换、移至「机器人接入」下方，独立拆分「微信接入」专属页；移除旧版 `aboutme-gemini` 与 `gemini-rig` 桌宠皮肤及底层接口（仅保留 CrossPet 与自设头像）。
- **总览与发言模式紧凑排版与液态玻璃控件升级**：运行总览「正常接话 / 静默模式」升级为双选项液态玻璃分段滑块；发言模式与上下文瘦身护栏精简卡片高度与冗余小字，水话过滤与严格度、上下文 4 开关及核心滑块改为单行紧凑排布；「消息合并与回复节奏」三档按钮升级为液态玻璃分段滑块并与「语音自动转文字」开关右对齐同排；扩展玩法新增单行液态玻璃分段栏（基米求真 / QQ 空间 / TRPG 跑团 / 短局桌游）并隐藏重复卡头。
- **空间日程说说 #71、自动转语音幽灵双发与 Whale 4.x 托管修复（`src/bridge/` / `src/tts-engine.js` / `src/whale-bridge-launcher.js`）**：修复 QQ 空间日程说说触发异常（#71）、自动转语音超时回退导致文字与语音幽灵双发，以及 Whale 微信 4.x 托管引导 `exit(7)` 循环与 UIA 阻塞问题。
- **主人 QQ 私聊可选外部角色与记忆扩展接口（PR #72，`src/owner-context.js` / `docs/guides/OWNER_CONTEXT.md`）**：支持按需启用独立的主人私聊上下文扩展并复用统一扩展生命周期管理。

## v4.1.3 (2026-12-16)

### 精选梗库免审导入、遇陌生新梗自动联网秒查、防“CPU烧了”长考救援、全量 Bug 修复与五刀消息提速
- **内置精选热梗包一键免审导入与多格式批量导入导出（`src/slang-packs.js` / `src/routes/slang-admin-routes.js` / `public/views/slang-security.js`）**：内置 5 大精选零毒化热梗包（哈基米与猫猫热梗、二次元/B站/V圈与装扮收藏集标签、游戏/二游抽卡/电竞黑话、当代互联网生活热梗、群聊高频缩写，含「哈基米、南北绿豆、叮咚鸡、大狗叫、阿西噶、曼波」等 60+ 高频词条），支持控制台一键免审批直接入库生效；同时支持 JSON 数组、JSON 键值映射表、TSV/CSV、Markdown 列表及 `词条：含义` 纯文本粘贴或文件批量导入与 JSON 导出，并自动过敏感凭据与高危词硬护栏。
- **遇陌生新梗自动联网秒查与防“CPU烧了”长考熔断救援（`src/web-search.js` / `src/v2-hybrid-speedup.js` / `src/bridge/mux-pending-and-notices.js` / `src/whale-wechat-adapter.js`）**：扩展宿主 `<lookup type="web" query="..."/>` 极速联网代查，并在 `<lookup type="slang" query="..."/>` 本地词库未命中时自动回退公开网页与百科检索（`slang.onlineLookup` 默认开启），打通 Client-LS、AGY CLI、OpenAI/Gemini 外部 API、QQ 与微信 4.x 全通道；自动剥离 `[夏川玥玥收藏集_晕了]`、`[妮莉安表情包_哭哭]` 等装扮表情转写标签提取纯净查梗词，并在短句日常接梗意外触发防长思考熔断（`thinkingGuardTripped`）时自动转为「联网查梗 + 单轮极速接梗续写」，告别群友玩梗对暗号时回复“CPU 想冒烟了”。
- **零审批自动学梗流水线与控制台快捷台（`src/bridge/slang-runtime.js` / `src/routes/social-v2-wait-and-inspect.js` / `public/partials/08-access-ops-market.html`）**：开启 `autoConfirm` 时将候选提取研究门槛降至 `1` 次，支持 `qq_slang_submit` 附安全释义免审直转 `confirmed`，并在控制台「黑话词库」页新增「一键开启全自动学梗免审批」与「联网查梗并直接入库」快捷面板。
- **多图消息防落盘紧凑预算与读图“左右互搏”死锁根治（`src/routes/social-v2-wait-and-inspect.js` / `src/media-normalize.js` / `cat-workspace/.agents/plugins/qq-cat-runtime/guard-hook.mjs` / `cat-workspace/AGENTS.md`）**：同条消息含 2 张及以上图片时将内联总原始字节预算收紧至 `78 KB`（约 `104 KB` Base64）并跳过额外附带 `selfReferenceImage`（防止 2 张图膨胀为 3 张突破客户端 `~145 KB` 截断线），同时加强紧凑压缩档位并补齐 macOS GUI 最小 `PATH` 下 Homebrew `ffmpeg` 自动发现与系统 `/usr/bin/sips` 零依赖兜底；在 `guard-hook.mjs` 中原生兼容 `file` URI 形态的落盘 `media_*` / `output.txt` 读取，并在 `AGENTS.md` 与 `qq_get_message_images` 返回头中明确标注当前会话 `media_*` 已免弹窗预授权及 `imageIndex=1..N` 逐张内联兜底，彻底消除“多图落盘 + 禁读本机文件”左右互搏。
- **全量巡检 Bug 清零、五刀端到端消息提速与双端跑团/桌游同权**：修复微信 4.x `streamFirstBubble` 默认值与掩码丢失、含手账/表情/拍一拍标签时流式首泡重复发送、微信 `/reset` 与 `/new` 未旋转底层 AI 会话、`get_group_member_list` 跨群泄露私聊好友及数字 ID/原始 `wxid` 白名单双兼容，并为 `WhaleWeChatIdStore` 加装 `1.5s` `statSync` 节流缓存与紧凑 JSON 持久化；落地微信首泡流式直出 + 托管桥防抖降至 `380ms/1800ms`、外部多模态单回合直通内联图片 + 非直通 `Promise.all` 并发识图、Client-LS 深度思考期动态延长首泡冲刺 + 落盘后零 RPC 轮询、`smartMergeCadence` 路由保真及微信 KV-Cache 静态前缀稳定化；同时为微信 4.x 补齐 0-Token 海豹 TRPG（含 `.rh` 暗骰私发）与短局桌游（含 AI 汤主 `【汤底揭晓】` 自动收桌）免 `@` 同权运行。
- **反“屎山”四大核心模块职责拆分与 29 项 CI 行数硬护栏（`scripts/check-all.mjs`）**：将 `client-ls-runner.js`（`2801 -> 1392` 行）、`whale-wechat-adapter.js`（`3111 -> 2132` 行）、`trpg-dice.js`（`3057 -> 2030` 行）与 `console-admin.js`（`1985 -> 1721` 行）拆出 6 个高内聚子模块，并将 CI 物理行数硬预算扩容收紧至 29 项、回归测试套件扩容至 93 组。

## v4.1.2 (2026-12-16)

### 正式版全量合入：人格集市与角色共创、外部微信 4.x 双桥闭环、OpenAI 生图与代理防撞墙加固、海豹跑团与短局桌游
- **OpenAI 兼容生图加固与代理瞬断防回退直连（`src/ref-image-lib.js` / `src/system-proxy.js` / `src/bridge/wake-prompt-and-scheduler.js` / `src/onebot-mcp/extended-agent-tools.js`）**：默认生图模型升级为 `gpt-image-2.6-flare`，`gpt-image-*` 自动省略不兼容的 `response_format` 参数，Base URL 留空默认回退 `https://api.openai.com/v1` 并打通唤醒提示词与 `/api/socialV2/prompt` 工具暴露，生图与 MCP 长轮询超时放宽至 `160s` / `172s`，主设参考图 `/v1/images/edits` 遇 `404/405/501` 自动降级 `/v1/images/generations`；新增 `isLocalProxyUnreachableError`，仅在本地代理端口拒绝连接（`ECONNREFUSED`）时回退直连，根除代理节点瞬断误走直连导致的 `fetch failed`。
- **外部微信 4.x 全链路兼容与端到端识图（`src/whale-wechat-adapter.js` / `src/whale-bridge-launcher.js` / `src/bridge/lifecycle-and-whale-wiring.js`）**：自适应兼容 `Webrige`（`wechatauto 1.3.0.2` 顶层扁平模块布局与 `/api/wechat/send-permission` 二次发言范围校验）与 `whale_girl`（`1.2.10`），将微信入站图片/表情包归一化暂存至 `guard-hook.mjs` 白名单目录 `STATE_DIR/media-cache/img_*`，打通 `/api/vision`、纯图片 Webhook 与 `openai-compat`/`gemini-api` 多模态直传识图，并将控制台微信接入向导默认置顶 4.x 外部桥。
- **插件分离部署安全边界、macOS 沙盒热监听回退、Antigravity 2.41+ 归档防泄与架构瘦身（`#69` / `#70`）**：修复插件代码目录与用户数据目录分离部署下默认 `cat-avatar.png` 参考图被 `guard-hook.mjs` 拦截的问题，同时保持子代理 `send_message` 护栏零放宽（`#69`）；修复 macOS Seatbelt / 无 `FSEvents` 会话下目录级 `fs.watch` 报 `EMFILE` 导致免 CLI 日志唤醒与扩展分宿主热监听退化的问题（自动无损切换单文件 `kqueue` + 目录差量快照探测，`src/client-ls/transcript-and-trajectory.js` / `src/extensions-loader.js` / `src/plugin-host.js`）；修复 Antigravity 2.41+ 归档会话泄漏、离线视觉缓存盲拒写入、动态壁纸引擎与主题按钮令牌（`#70`）；修复重载插件不重启 `bridge.js` 与合并转发内嵌视频可见性，并将四大核心模块（`wake-prompt` / `mux-notice` / `extensions-loader` / `bridge.js`）模块化拆分压降至 CI 上限以下。
- **人格集市（`agy-soul`）与多模态角色共创工坊**：兼容 `agy-soul-cards` 人格集市、YAML Frontmatter + `{{char}}`/`{{user}}` 宏引擎、角色×伙伴隔离羁绊手账、角色卡多模态共创写卡/改卡（SHA-256 乐观锁）、桌宠头像与生图本人主设同步及零服务器 Discussions 热度引擎。
- **海豹核心（SealDice）六维跑团引擎与短局群聊桌游**：内置零依赖 0-Token 跑团骰娘（JSON/YAML 牌堆、55+ 词条 `.find` 规则速查词典、跨群卡/自动 DB/`&武器宏`、D&D 5e 法术位与短长休、FATE/无限/DX3/暗影狂奔骰池、`.team` 小队面板与 `.log` 染色剧本导出）及入座分流短局桌游状态机（50 道海龟汤、120 组谁是卧底、数字炸弹）。

## v4.1.1-beta.4 (2026-12-15)

### 海豹核心（SealDice）六维全量对标与进阶跑团引擎补齐
- **零依赖跑团规则速查词典（`src/trpg-helpdoc.js`）**：新增 `.find <词条>` / `.help <词条>` / `.查询` 本地 BM25 + CJK 双字切分检索引擎；内置 55+ 条 CoC 7（技能/孤注一掷/燃运/理智疯狂/重伤濒死/恐惧症/躁狂症）与 D&D 5e SRD（法术/状态/专注/借机/休整）核心词条，支持高置信度直出全文与多候选 `.find #序号` 翻页，并兼容 JSON / YAML 自定义词典包热导入（`trpg-docs/`）。
- **卡内变量代骰、自动 DB 与 `&武器宏`（`src/trpg-dice-pools-and-copy.js` / `src/trpg-dice.js`）**：支持 `.st &手枪=1d10+2` 武器伤害宏录入与导出、`.r 1d3+db` 根据 `STR+SIZ` 自动推导克苏鲁伤害加值、`.r {手枪}+2` 属性/宏变量展开（内置 4 层递归防死循环护栏）以及 `.st hp20/28` 斜杠上限快捷录卡。
- **D&D 5e 战斗与休整资源闭环**：新增 `.buff`（`hp+N` 临时生命护盾在 `.st hp-X` 时优先抵伤、`--over` 穿透护盾、以及技能临时检定修正）、`.ss` / `.法术位` 与 `.cast` / `.施法`（1~9 环可视化法术位管理）、`.短休`（生命骰回血封顶）与 `.长休`（一键回满 HP、恢复全部法术位、清空临时护盾/BUFF/死亡豁免并自动刷新 `.sn` QQ 群名片）。
- **多规则体系 0-Token 骰池**：原生支持 FATE / Fudge 命运骰（`.r 4df`）、无限恐怖 / 新黑暗世界（`.ww 10a8`）、双重十字 DX3（`.dx 8c8+2` 暴击波次与全 1 大失败）与暗影狂奔（`.rsr 10` 成功数与 Glitch 失误判定）。
- **小队面板、真随机起名、同群多骰避让与 0-Token 口癖文案（`src/trpg-team-and-names.js`）**：新增 `.team`（`join` / `add` / `rm` / `clr` / `draw` / `call` 及 `.team ra <技能>` 全队一键集体检定）、`.name [cn|en|jp]` 与 `.namednd [7大奇幻族裔]` 真随机姓名生成、`.botlist` 同群多骰防互刷与 `@其他骰子` 自动静默避让（同时支持 `@本骰娘 .指令` 前缀解包）、以及 `.setcopy`（`standard` / `neko` / `keeper`）0-Token 本地口癖播报文案。
- **控制台可视化工作台升级（`public/partials/07-social-engine.html` / `public/views/social-v2-addons.js`）**：新增 0-Token 口癖文案选择器、规则词典包上传与实时试搜、网页粘贴 `.st`/JSON 快捷导卡器、以及 `.log` 跑团日志控制台内按角色自动分色剧本预览器。

## v4.1.1-beta.3 (2026-12-15)

### 外部微信 4.x 桥托管启动器、Phase 2 出站闭环与多图看图防落盘修复
- **外部微信 4.x 桥接托管启动器（`src/whale-bridge-launcher.js` / `public/partials/02-onboarding.html` / `public/views/onboarding.js`）**：只读自动扫描 `Webrige`（`wechatauto 1.3.0.2`）与 `whale_girl`（`1.2.10`），在 `<STATE_DIR>/whale-bridge-managed/` 下零侵入生成沙盒配置（默认 `WEBRIGE_UIA_ONLY = False` 后台零抢焦点发送），支持退出码 `7` 自动热拉起与脱敏运行日志环。
- **微信 4.x Phase 2 出站队列与虚拟 OneBot 传输层（`src/whale-wechat-adapter.js`）**：补齐 `/api/stickers/{gate,pending,claim,ack,cancel}`、`/api/reminders/{due,ack}`、`/api/care{/due,/sent,}`、`/api/pat/ack` 与 `/api/wechat/whale/bridge-actions/{due,ack}`，并通过 `asOneBotTransport()` 无缝接入主桥多通道分发。
- **防空头承诺护栏与微信专属 MCP 工具（`src/empty-promise-guard.js` / `src/onebot-mcp/extended-agent-tools.js`）**：拦截有口头承诺却漏调工具的空回复并触发单轮自动补救；新增 `wechat_pat`（微信拍一拍）与 `wechat_send_file`（受 `cat-workspace` / `brain` / `media-cache` 真实路径沙盒与敏感审计保护）。
- **多图 MCP 内联预算与落盘看图放行（`src/media-normalize.js` / `src/client-ls-runner.js` `#68`）**：`qq_get_message_images` 引入 `120 KB` 总内联字节预算、零依赖纯 Node PNG 降采样兜底（`shrinkPngInPureNode`）与 `imageIndex` 单图高清放大；同步合入 `main` `#68` 允许当前会话对 MCP 卸载临时媒体 `media_*` 条件调用 `read_file`。

### 海豹核心（SealDice）兼容 0-Token 跑团骰娘底座
- **海豹格式 JSON / YAML 牌堆引擎（`src/trpg-deck.js`）**：支持 `.draw` / `.draw keys` / `.draw list` / `.draw reload`，完整兼容 `::权重::` / `[::权重::]`、不放回子牌堆 `{牌组}` 与放回引用 `{%牌组}` / `#{DRAW-牌组}`、`_` 前缀隐藏子牌堆、`[1d6]` 内联骰表达式与 `{$t玩家}` 占位符；内置塔罗牌、今日运势、今天吃什么、调查线索牌堆，支持控制台可视化热导入与网页试抽。
- **跨群多角色卡与自动群名片同步（`src/trpg-dice.js`）**：新增 `.pc`（`new` / `tag` / `load` / `save` / `list` / `show` / `del` / `unbind`）跨群角色卡实时血量/理智同步、`.st export` 标准导卡备份串导出、以及 `.sn`（`coc` / `dnd` / `auto` / `off` / 自定义模板）属性变动自动联动 OneBot `setGroupCard`。
- **双人对抗、代骰、先攻推进与规则扩展**：新增 `.rav` / `.rcv` CoC 7 双人对抗检定、全检定指令 `@群友` 代骰、`.init next` / `.init ed` 战斗轮先攻行动指针推进、`.set coc|dnd` 与 `.ds` D&D 5e 死亡豁免检定、以及 `.bot on|off` 分群静默开关。
- **跑团日志录制与多格式导出（`src/trpg-log.js`）**：新增 `.log`（`new` / `on` / `off` / `end` / `stat` / `list` / `get` / `del`），默认自动过滤括号开头的场外话（OOC），支持控制台一键导出纯文本剧本 TXT、海豹染色器兼容 JSON（`version: 100`）与独立排版 HTML。
- **AI KP 带团与动态只读 MCP 门控打通（`src/v2-hybrid-speedup.js` / `src/routes/trpg.js`）**：在群聊 `scopedReadOnlyMcp: "auto"` 模式下识别跑团意图按需解锁 `qq_roll_dice` 与 `qq_trpg_sheet`，扩展 `draw_deck` 抽牌与 `init_next` 推进动作，并将 KP 公屏骰点与扣血调整自动记入活跃跑团日志。

### 短局群聊桌游状态机（海龟汤 / 谁是卧底 / 数字炸弹）
- **入座玩家精准分流（`src/tabletop-games.js`）**：单群维护活跃牌桌座位表（`.上桌` / `.退桌` / `.牌桌` / `.散桌`），未入座旁观群友正常水群 100% 零拦截零打扰，入座玩家括号场外话与 TRPG 骰子指令原样直通。
- **15 分钟无操作自动散桌与跨重启快照持久化**：每次有效桌内交互自动顺延定时器并原子落盘 `tabletop-active.json`，进程热重启后按剩余时间无缝续接牌桌；超时自动揭晓未完汤底/卧底词底/隐藏炸弹并释放入座分流。
- **50 汤 + 120 组卧底词对本地大题库与自定义题包（`src/tabletop-builtin-bank.js` / `src/routes/tabletop.js`）**：内置 50 道分级精选海龟汤（含 3 级 0-Token 提示、AI 人设汤主 `【汤底揭晓】` 自动结案与离线本地关键词双模裁判）、120 组 8 大领域谁是卧底词对（支持 3~12 人、白板模式、私聊受阻自动群内引导 `.查词`、防抢话轮流描述、私聊暗投与平票 PK）及 `.数字炸弹`（开口中）0-Token 短局游戏；支持 `.json` / `.yaml` 自定义题包热导入并加装 Agent 令牌 `403` 防偷看护栏。

## v4.1.1-beta.2 (2026-12-15)

- **微信 4.x / Docker 外部桥接兼容网关**：新增 `src/whale-wechat-adapter.js` 与 `src/routes/whale-wechat-routes.js`，支持外部微信 Webhook 推送、心跳探活与控制台接入向导可视化配置。

## v4.1.1-beta.1 (2026-12-14)

- 合入微信并发通道 8 项修复与 `AGENTS.md` 生图指引优化，修复 Windows CRLF 单元测试兼容。
