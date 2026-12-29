# 安全基线与威胁模型（agy-hakimipara）

> 本文汇总项目已实现的安全边界、残余风险与发布前回归清单，与面向使用者的 [`RULES.md`](../../RULES.md) 配套。

---

## 一、威胁模型

| 威胁主体 | 能力假设 | 防御目标 |
| --- | --- | --- |
| **QQ 群友 / 陌生人** | 能发送任意文本、图片、表情、合并转发与提示注入话术 | 严禁触发本地命令、读取本机文件、修改配置或向白名单外发送消息 |
| **被提示注入的模型** | 可能尝试调用任意工具名、伪造跨群 `key` 或在回复中夹带敏感路径 | 由 `guard-hook.mjs` 拦截非白名单工具，由桥接核验会话令牌与出站脱敏 |
| **本机其他低权限登录用户** | 可浏览文件系统 | Windows 启动自动收紧 `state/` 与 `config.json` 的 NTFS ACL |
| **恶意网页（诱导点击）** | 尝试通过 DNS Rebinding 或跨站表单访问 `127.0.0.1` 控制台或使模型探测内网 | Host/Origin 校验、定长比较令牌鉴权、`safe-fetch.js` 全解析防 SSRF |

---

## 二、已实现的安全防线

### 1. 准入与身份验证
- **默认拒绝白名单**：`allow.groups` / `allow.private` 为空且 `allowAllWhenEmpty: false`（默认）时拒绝一切会话；黑名单 `deny` 优先于 `allow`。
- **管理员强匹配**：仅 `String(event.user_id) === String(cfg.ownerQQ)` 享有管理指令权限与 `closed-agent` 私聊准入。

### 2. 猫猫工作区工具沙箱（Fail-Closed）
- **PreToolUse 硬拦截**：`cat-workspace/.agents/plugins/qq-cat-runtime/guard-hook.mjs` 在工具执行前运行，默认拒绝一切未知工具、异常 JSON、本地 Shell（`run_command`）、文件修改及通用子代理（`self` / `research` / `browser`）。
- **最小 MCP 暴露面**：仅允许 `onebot`、`onebot-host`、`web-search-safe` 三个内置 MCP 服务及 `generate_image` 画图能力；无踢人、禁言、退群等群管破坏性接口。
- **动态资源目录锁**：`qq_send_voice` 严格校验 `realpath` 位于语音库目录内；图片读取仅限允许的缓存/生成目录。

### 3. 出站审计与防串群
- **会话令牌绑定（`SELF_KEY`）**：每个 QQ 会话持有独立随机 `x-agent-token`，模型携带该令牌调用桥接时只能操作所属会话，跨会话读写一律 `403`。
- **敏感内容拦截**：出站文本经过 `SENSITIVE_RE` 扫描，命中本机磁盘路径或凭据赋值形态整条阻断；已知内部令牌发送前自动脱敏。
- **防 CQ 注入与防 `@all`**：出站文本包为纯文本消息段并转义 `[CQ:`，`atUserId` 仅允许正整数。

### 4. 控制台与 Sidecar 安全
- **仅监听回环**：固定桥接端口（默认 `3120`）与 Antigravity Sidecar 动态面板端口均绑定 `127.0.0.1`。
- **双通道鉴权**：独立浏览器访问强制要求 `x-console-token`（192-bit 随机值，`crypto.timingSafeEqual` 定长比对）并启用 `X-Frame-Options: DENY`；Antigravity 客户端内嵌 Sidecar 端口仅对本机回环开放并注入专属会话凭证，同时严防 `x-agent-token` 访问任何管理路由。

### 5. 防 SSRF 网络层（`src/safe-fetch.js`）
- 仅允许 `http:` / `https:` 且端口限于 `80/443/8080/8443`；拒绝内嵌账号密码 URL。
- 对 DNS 解析返回的全部 IPv4/IPv6 地址逐一校验私网、回环、链路本地、NAT64/IPv4-mapped 等保留段，并直连已校验 IP 以消除 DNS Rebinding 时间窗；每跳重定向均重新执行全套校验。

---

## 三、发布前必跑检查清单

```bash
npm test                    # 运行 OneBot 协议栈、AGY 客户端、PreToolUse 守卫与核心纯函数全量单测
npm run privacy-scan        # 扫描工作树中的潜在 QQ 号、本机绝对路径、高熵密钥与敏感文件
```
