# 专属音色自然点歌 (`sing-cover`)

- 插件 ID：`sing-cover`
- 版本：`1.0.1`
- 所属模块：`behavior`（聊天行为）
- 声明权限：`network`

## 使用前置条件（重要）

本插件是 **纯前端桥接扩展**，安装包内 **不包含** 翻唱推理引擎或模型权重。使用前需在本地自行部署并启动兼容下述 HTTP 协议的翻唱后端服务（`hakimi-singer`，默认监听 `http://127.0.0.1:3199`）：

- **后端开放说明**：`hakimi-singer` 目前为本地自部署伴奏分离 + 声纹转换工作流（基于开源 [Demucs](https://github.com/facebookresearch/demucs) 与 [Seed-VC](https://github.com/Plachtaa/seed-vc)），尚未随控制台打包分发，需具备本地 Python 3.10+、FFmpeg 及推荐 NVIDIA CUDA 显卡环境。
- **音色说明**：不强制依赖 BreezeBlue 授权——只需为本地后端提供任意 5～15 秒清晰干声参考音频（`.wav`），即可使用用户自备音色或 BreezeBlue 导出音频进行翻唱/清唱。

## 后端 HTTP 协议与就绪验收

1. **健康检查 `GET /healthz`**
   - 预期返回 `200 OK` 及 JSON：
     ```json
     { "ok": true, "refVoiceReady": true, "busy": false, "cachedCount": 0 }
     ```
   - 终端验证命令：`curl http://127.0.0.1:3199/healthz`
2. **提交点歌任务 `POST /jobs/sing`**
   - 请求体：`{ "sessionKey": "...", "song": "晴天", "acappella": false, "sendToQQ": true, "sendCachedDirectly": true }`
   - 预期返回：`{ "status": "cached" | "queued" | "busy", "voiceName"?: "...", "currentSong"?: "...", "sentDirectly"?: true }`

## 可用命令

- `/唱 <歌名>`：带伴奏演唱指定歌曲（默认仅主人可用）
- `/清唱 <歌名>`：纯人声清唱指定歌曲
- `/唱歌状态`：查看本地 `hakimi-singer` 在线状态、声纹就绪与缓存数

## 常见状态诊断

- **`ECONNREFUSED`（端口未监听）**：说明本地未启动 `hakimi-singer` 后端或端口配置与后端不一致。
- **`TIMEOUT`（请求超时）**：说明本地服务响应过慢、正在阻塞或端口被其他程序占用。
- **`HTTP_ERROR` / `INVALID_RESPONSE`**：端口上运行的服务不是兼容 `/healthz` 的 `hakimi-singer` 接口。
