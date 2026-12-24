# 流媒体聚合解析（media-parser）

- **插件 ID**：`media-parser`
- **版本**：`1.0.4`
- **作者**：`seele`
- **所属模块**：`channels`（接入与频道）
- **开源协议**：`AGPL-3.0`
- **声明权限**：`network`、`filesystem`、`process`

## 功能简介

群里或私聊有人贴出 B站、抖音、小红书等 **31 个平台**的分享链接或 QQ 分享卡片时，自动解析并把**视频、图集、语音和正文**发回会话——**全程不经过大模型，0 Token 消耗**。

- **支持 31 个平台**：B站（含番剧与多 P）、抖音（含图集与背景音乐）、快手、AcFun、红果短剧、网易云音乐、喜马拉雅、微博、小红书、闲鱼、今日头条、小黑盒、雪球、微信公众号/视频号、知乎、百度贴吧、NGA、虎扑、豆瓣、V2EX、掘金、CSDN、博客园、Gitee、TikTok、YouTube、Steam、Twitter/X、Pixiv、GitHub、GitLab。
- **合并转发卡片防刷屏**：默认将「标题 → 视频/图集 → 简介」合成一张 QQ「群聊的聊天记录」卡片；若协议端提示媒体指纹未缓存，自动降级为「文字卡片 + 单独媒体」。
- **开箱即用**：插件随包附带 Python 解析引擎（`engine.tar.gz`），首次启用自动解压到数据目录创建虚拟环境并安装依赖。

## 运行环境要求

1. **Python 3.10+**：首次自动建虚拟环境并安装依赖（约 30~60 秒，仅首次执行）。
2. **OneBot HTTP API**：需在哈基米控制台的 `config.json` 中配置 `onebot.httpUrl`（如 SnowLuma / NapCat 的 HTTP 接口），用于发送解析后的视频/图片/卡片。
3. **ffmpeg（推荐）**：用于 B站 / YouTube 等 DASH 高清流音视频轨合并。

## 快捷指令

- `/mp` 或 `/mp status`：查看解析引擎状态、通道配置与解析统计
- `/mp card on|off`：开关聊天记录卡片模式（仅管理员）
- `/mp textonly on|off`：开关知乎/V2EX 等纯文本链接认领（仅管理员）
- `/mp restart`：重启本地 Python 解析引擎（仅管理员）

## 开源声明

本扩展适配移植自本地 media-parser 方案，内嵌 Python 解析引擎派生自 [drdon1234/astrbot_plugin_media_parser](https://github.com/drdon1234/astrbot_plugin_media_parser)（AGPL-3.0），完整源码与 `LICENSE` 随包附带；本插件同样遵循 **AGPL-3.0** 协议发布。
