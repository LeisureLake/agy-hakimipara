# 跨端身份与记忆桥（`cross-platform-identity-bridge`）

适用于 **HakimiPara 5.0（API 1 / Node.js 24）**。本插件用于维护 **QQ、微信（WeChat）、抖音（Douyin）、Discord（DS）、Telegram（TG）** 以及通用外部通道（`ext:*`）之间的跨端身份映射，将跨平台发言按目标会话严格隔离同步，并在唤醒时按话题智能注入记忆上下文。

## 权限声明

- **`capabilities: []`**：零网络、零文件系统、零子进程、零动态代码权限，无需额外申请 `hostAccess`。

## 各平台同步能力边界

| 平台 | 标识 / 会话键示例 | 自动跨端捕获（`onMessage`） | 手动/面板同步 |
| --- | --- | --- | --- |
| QQ | `qq:group:1001` / `1001` / `qq:private:2002` | 支持（实时不阻塞） | 支持 |
| 微信 | `wechat:group:2001` / `wx:2001` / `wechat:private:3003` | 支持（实时不阻塞） | 支持 |
| Discord (DS) | `ext:bot~discord:1:group:999` / `ds:999` | 宿主接入扩展钩子时自动支持 | 支持 |
| Telegram (TG) | `ext:bot~telegram:1:group:-100123456` / `tg:-100123456` | 宿主接入扩展钩子时自动支持 | 支持 |
| 抖音 (Douyin) | `douyin:group:room1` / `dy:room1` | 预留兼容（当前宿主尚未派发实时抖音消息事件） | 支持 |

## 安装方式

在 HakimiPara 控制台打开 **「插件商店 → 源与开发 → 本地安装自有插件」**，选择 `plugin.zip` 安装并启用即可。

## 配置项说明

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| `mappingsText` | `""` | 持久化跨端身份映射表（6 列文本、兼容 5 列旧格式或 JSON 数组） |
| `injectMode` | `"smart"` | `smart`（按新记录/话题/成员名注入）、`always`（每次注入）、`off`（关闭自动注入） |
| `autoCaptureOnMessage` | `true` | 在 `onMessage` 收到跨端消息时自动按映射同步（绝不回写来源会话自身） |
| `maxMemoryPerSession` | `24` | 每个目标会话最多保留的跨端发言条数（5–60） |
| `maxPromptChars` | `460` | 单次 `onBeforeWake` 注入字数上限（150–500） |
| `recordSyncToHistory` | `true` | `/xsync` 时同时记入当前会话近期历史（0-Token） |
| `allowNonOwnerManage` | `false` | 是否允许非主人成员执行映射增删与记忆清空 |

### `mappingsText` 写法示例

标准 6 列格式：`目标会话 | 来源平台 | 来源群/频道或* | 来源昵称[,别名] | 目标称呼 | 可选目标ID`

```text
# 以 # 开头的行会被忽略
qq:group:1001 | wechat | 2001 | 老王vx,王哥 | 老王 | 10001
qq:group:1001 | discord | 999 | Alice#1234,alice | 爱丽丝 | 10002
qq:group:1001 | telegram | -100123456 | BobTG,波波 | 小波 | 10003
qq:group:1001 | douyin | 深夜茶话会 | 小明同学,阿明 | 明哥 | 10004
wechat:group:2001 | qq | 1001 | 明哥 | 小明 | wxid_demo
```

兼容旧版 5 列格式（省略来源平台时默认 `douyin`），也支持 JSON 数组。通过命令或面板新增的映射默认保存在插件内存中，重启宿主前请在沙箱面板点击「复制持久化配置文本」并粘贴到设置项 `mappingsText` 保存。

## 斜杠命令

主命令（同时保留 `/dy-map`、`/dy-sync`、`/dy-mem` 作为兼容别名）：

- `/xid` 或 `/xid list [平台]`：查看当前会话的跨端映射（可按 `qq`/`wx`/`dy`/`ds`/`tg` 过滤）
- `/xid add 平台|来源群|来源昵称[,别名]|目标称呼[|可选ID]`：绑定映射
- `/xid del [平台] 来源昵称`：移除映射
- `/xid who [平台] 来源昵称`：查询该跨端成员对应当前会话的称呼
- `/xsync [平台] [来源群] 昵称：发言内容`：同步一条跨端发言到当前会话记忆
- `/xmem [list [平台|数量]|clear]`：查看或清空当前会话已同步的跨端记忆

## 投稿到官方 MOD 仓库

本插件的发布目录结构完全遵循 `agy-hakimipara` 的 `mods-registry` 规范：

```text
cross-platform-identity-bridge/
├── extension.json
├── index.mjs
├── README.md
├── LICENSE
└── assets/
    └── icon.svg
```

投稿时**仅提交上述纯净运行目录**（切勿提交 `REQUEST.md`、`package-lock.json`、开发脚本或真实聊天记录）。可通过控制台「插件商店 → 发布 / 投稿到 GitHub」发起零冲突纯源码 PR。

## 本地开发与验证

项目无第三方依赖，使用 Node.js 24 可擦除 TypeScript 语法构建。在确认源码可信后执行：

```sh
npm ci --offline
npm run dev
npm test
npm run check
npm run build
npm run pack
```

要检查陌生安装包，请在自己的可信模板目录执行 `npm run check -- ./candidate.zip`，不要运行陌生包中的脚本。
