# 开发需求

用户需求：
将跨端身份与记忆桥扩展为支持 QQ、微信（WeChat）、抖音（Douyin）、Discord（DS）、Telegram（TG）的全平台插件，达到可直接提交官方 MOD 仓库的标准。

设计摘要：
- 插件 ID：`cross-platform-identity-bridge`（与发布目录名严格一致）
- 规范版本：HakimiPara 5.0 / API 1 / Node.js 24 / 可擦除语法 TypeScript
- 最小权限：`capabilities: []`，零高危系统权限，不申请 `hostAccess`
- 平台覆盖：QQ、微信、抖音、Discord、Telegram 及通用外部通道（`ext:*`）
- 同步方式：支持 `onMessage` 实时跨端自动捕获（绝不回写来源会话自身）、斜杠命令 `/xid` / `/xsync` / `/xmem`（兼容 `/dy-map` / `/dy-sync` / `/dy-mem`），以及控制台内嵌沙箱面板批量导入
- 记忆隔离：严格按 `targetSessionKey` 隔离，通过 `onBeforeWake` 智能按话题/成员名/新记录注入 `extraPrompt`（上限 ≤ 500 字）
