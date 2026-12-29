# B 站看图、动态与生图自检

## B 站私信和评论

白名单私信唤醒和 `bili_get_dm_messages` 会优先缓存近期图片。成功时消息包含 `localImagePath`，可以用 `read_file` 查看。下载失败时仍可阅读文字。

`bili_read_video` 支持以下可选参数。

- `commentQuery` 匹配用户名或正文中的关键词。
- `picturesOnly: true` 只返回带图片的评论。
- `cacheImages: true` 给命中的图片添加 `pictures[].localImagePath`。

查询范围为接口首屏热评和其中附带的楼中楼。楼中楼带有 `parent`，即使上层评论没有命中也能找到它。筛选结果不代表全站或全部历史评论。

## 只读动态

先开启 B 站联动。精简模式在 B 站登录后按需加载以下两个工具，沿用视频读取权限。

1. 用 `bili_get_user_dynamics` 传入字符串 `mid` 查看近期动态。
2. 将结果中的 `commentType` 和字符串 `commentOid` 原样交给 `bili_read_dynamic_comments`。可用 `query` 和 `picturesOnly` 筛选。

两个工具都接受 `limit` 和 `cacheImages`。没有新增发布动态或评论权限。每批最多尝试 3 个不同图片地址，单图最多 4 MiB、1600 万像素，缓存由现有媒体清理机制管理。

## 生图自检

`qq_send_generated_image` 传 `previewOnly: true` 时直接返回图片，不发送消息、不占群发图额度。确认后用原路径省略该参数才会发送。

支持当前会话的 brain 目录直属图片，以及原生 `generate_image` 成功回执中登记的 cat-workspace 直属图片。回执仅在当前进程内有效，时间窗口为 10 分钟。图片须为 PNG、JPEG、WebP 或 GIF，限制同上。未登记的工作区文件、链接和其他会话图片不可预览。

## 成长预览

在主人私聊中发送 `/成长 开启` 后，可在控制台的成长档案查看最近十分钟的匹配原因、跨天依据和停用状态。预览不发送消息。停用后恢复会重新积累依据。群聊和其他联系人的原文不会带入主人私聊。
