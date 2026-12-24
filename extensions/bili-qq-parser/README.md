# QQ 群 B 站视频直链自动解析器 (`bili-qq-parser`)

- **作者**：`Unpppppppp(tob)`
- **版本**：`1.0.0`
- **协议**：MIT

丢进群里的 B 站链接和小程序分享卡片，自动转成能直接点开播放的 MP4 发到群里（全程 0-Token，不经过 AI 模型）。

## 核心特性

- **自动识别**：支持 `b23.tv`、`bili2233.cn`、`bilibili.com/video/BV...` / `av...` 以及 QQ 群 B 站分享卡片。
- **国内直连不走代理**：底层解析器执行时自动屏蔽系统代理变量，电脑开着梯子也不影响下载速度。
- **防爆群保护**：默认限制 **≤480p、50MB / 10 分钟**；超限或下载失败时自动降级发送「封面图 + 标题 + UP 主 + 原链接」。
- **60 秒防复读**：同一个群里 60 秒内发同一个链接不会重复触发。
- **阅后即焚**：视频发完立刻删除 `.runtime/cache/` 里的临时文件，不占硬盘。

## 运行依赖

本扩展为轻量插件包（不含百兆级二进制），请确保本机具备以下环境：

1. **Python 3.10+** 并安装依赖：
   ```bash
   pip install -U yt-dlp httpx
   ```
2. **ffmpeg**（推荐加入系统 PATH，或在插件设置中指定 `ffmpegPath`；未安装时自动回退单文件 MP4）。
3. 协议端开启 **OneBot v11 本机 HTTP API**（默认 `http://127.0.0.1:3000`，可在控制台插件设置面板中修改）。

## 常用指令

- `/bili-parser`：查看 Python / `yt-dlp` / `httpx` / `ffmpeg` 自检状态与解析统计
- `/bili-parser help`：查看帮助

## 如何获取 `biliSessdata`（可选但强烈建议）

1. 电脑浏览器打开并登录 `bilibili.com`。
2. 按 `F12` 打开开发者工具 → 切到 `Application`（应用）→ 左侧 `Cookies` → 点 `https://www.bilibili.com`。
3. 复制 `SESSDATA` 的值填入控制台本插件的 **B 站 SESSDATA** 配置项即可。
