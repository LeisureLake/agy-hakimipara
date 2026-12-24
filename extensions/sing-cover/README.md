# 专属音色自然点歌 (`sing-cover`)

- 插件 ID：`sing-cover`
- 版本：`1.0.2`
- 所属模块：`behavior`（聊天行为）
- 声明权限：`network`

## 快速启动本地后端（随包内置，零第三方 Python 依赖）

本插件已在 `server/` 目录随包提供原创零依赖 Python 兼容服务端 `hakimi_singer.py` 与一键启动脚本：

1. **Windows PowerShell**：
   ```powershell
   cd "<DATA_DIR>\extensions\sing-cover\server"
   .\start-singer.ps1
   ```
2. **macOS / Linux**：
   ```bash
   cd "<DATA_DIR>/extensions/sing-cover/server"
   bash ./start-singer.sh
   ```
3. **验证服务就绪**：
   ```bash
   curl http://127.0.0.1:3199/healthz
   ```
   返回 `{"ok": true, ...}` 后，在控制台插件设置点击「检查本地唱歌服务状态」即可显示在线。

## 曲库缓存与翻唱合成接入

- **方式 A（零显卡立即可用 · 成品曲库缓存）**：将准备好的成品歌声 `.wav` / `.mp3` / `.ogg` / `.silk` 放入 `server/cache/`（或通过 `HAKIMI_SINGER_CACHE_DIR` 指向控制台语音库目录），文件名包含歌名（如 `晴天_伴奏.wav`、`晴天_清唱.wav`），点歌时自动命中并触发 `qq_send_voice` 秒发。
- **方式 B（接入本地 Demucs + Seed-VC 实时翻唱）**：将 5～15 秒干声参考音频放到 `server/ref_voice.wav`（无需 BreezeBlue 强制授权，自备音色或 BreezeBlue 导出干声均可），并设置环境变量 `HAKIMI_SINGER_SYNTH_CMD` 指向你的合成命令模板（支持 `{song}`、`{mode}`、`{output}`、`{ref}` 占位符）。

## 可用命令

- `/唱 <歌名>`：带伴奏演唱指定歌曲（默认仅主人可用）
- `/清唱 <歌名>`：纯人声清唱指定歌曲
- `/唱歌状态`：查看本地 `hakimi-singer` 在线状态、声纹就绪与缓存数
