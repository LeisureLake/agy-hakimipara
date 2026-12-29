# 插件消息接口 v1

已有钩子的上下文新增可选字段 `ctx.channelMessage`。兼容旧版本时可用 `ctx.channelMessage?.version === 1` 判断。原有字段和返回值保持不变。

| 字段 | 含义 |
| --- | --- |
| version | 数值 1 |
| platform | qq、wechat、discord 或 telegram |
| kind | private 或 group |
| source | message 表示单条消息，recent 表示唤醒时已有的近期文本摘要 |
| text | 当前钩子可见的文本，不能用作身份凭证 |

QQ 和微信的 onMessage 使用当前消息文本，定向斜杠命令使用改写后的文本。onBeforeWake 使用已有的 recentUserText，最多三条、合计截取 300 个字符。空摘要或未知渠道返回 null。

Discord 和 Telegram 适配器把单条消息传给内部回复处理器。只有通过主人私聊校验、开启记忆并已联动的哈基米之心能在 onBeforeWake 收到这条消息。主动发言时为 null。普通插件不会因此订阅外部平台的私聊或群聊。

消息对象只包含上表五个字段。不要从会话标识推断跨平台身份，不要将消息文本写入调试日志。
