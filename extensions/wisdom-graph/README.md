# 知识智慧图谱 (`wisdom-graph` v2.0.0)

适用于 HakimiPara 4.1.6+ / 5.0 BETA（Extension API 1，Node.js >= 24，零外部依赖）。

## 核心特性

1. **三层情景-策略记忆路由**
   - 底层保留 `memory-v2.sqlite` 原始账本（只读访问），抽取 `claim` / `prescription` / `fact` / `note` 节点并锚定 `tuple_id` + 原文 span；
   - 中层构建 `(o, s, a, r, g)` 情景五元组，跨场景（`>= 2` 场合）提纯抽象策略，孤例留候选；
   - 顶层维护 22 项受控意图词表、v0.4 消歧规则与 `cat_word_graphs` NPMI 共现词图配平，低置信或无路由边时自动回退 `fallback_broad`。
2. **四项负反馈闭环升级**
   - **反讽/阴阳怪气三态分流**：正词与反讽线索或异常标点同现时降级为 `ambiguous`，写入 `ambiguous_feedback` 待审队列，不误加正分；
   - **隐式负反馈**：同一用户 2 分钟内重复发相似问题（Jaccard `>= 0.5`）自动记负反馈；
   - **频刷阻尼**：同会话同内容 10 分钟冷却窗 + `1 / log2(1 + hits)` 阻尼；
   - **边级负反馈**：`/图谱扣分 <node_id> [意图名] [原因]` 支持仅扣单条 `(intent_id, node_id)` 路由边，不连坐同一节点在其他高层意图下的权重。
3. **桥接极简注入预算**
   - `onBeforeWake` 严格控制在 460 字以内：1 行决策卡 + 最多 2 条展开笔记 + 原话 `tuple_id` 索引；
   - 群聊严格过滤 `visibility = 'private'` 节点，禁止泄露私密手账。

## 权限说明

- `filesystem`：只读读取本机 `memory-v2.sqlite`、`cat-diary.md`、角色卡文件，并读写独立索引库 `wisdom-graph.sqlite`。
- 不申请 `network`、`process`、`dynamic-code` 权限，运行期 0-Token。

## 斜杠指令

- `/图谱状态` — 查看元组、节点、路由边、二刷反馈、模糊队列与策略统计
- `/图谱查询 <问题>` — 预览意图路由与桥接决策卡
- `/图谱重建` — （仅主人）全量幂等重建图谱
- `/图谱扣分 <node_id> [意图名] [原因]` — （仅主人）写入边级或节点级 `-0.4` 负样本
