# 专属音色自然点歌 (`sing-cover` v1.0.4)

识别主人自然语言点歌（如「清唱一下晴天」「给我唱首周杰伦的稻香」）以及 `/唱`、`/清唱`、`/唱歌状态` 指令，随包内置零第三方依赖的 `server/hakimi_singer.py` 本地服务端。

## v1.0.4 安全与体验升级 (`#254`)
- **宿主受控发声权限闭环（零 OneBot Token 暴露）**：扩展在触发点歌时由宿主桥接器动态签发强绑定当前 `sessionKey` 的一次性 HMAC 投递票据（`X-Ext-Delivery-Ticket`），异步合成完毕后统一回调宿主 `POST /api/socialV2/ext-deliver-voice`，完整执行 **会话白名单、静默免打扰时段、群权限配额矩阵、音频魔数校验与发送链串行化**，默认彻底禁用直连 OneBot 旁路。
- **服务端鉴权与参数防注入**：支持 `HAKIMI_SINGER_AUTH_TOKEN`（`X-Singer-Token` 恒定时间比对），默认强制绑定 `127.0.0.1` 回环；外部 `HAKIMI_SINGER_SYNTH_CMD` 采用预分词单元素替换（`shell=False`），杜绝歌名参数注入；缓存目录拦截符号链接穿越、限制单曲 `<= 12MB` 并采用临时文件 `os.replace` 原子转正。
- **有界异步队列与零引擎优雅降级**：支持最多 3 首排队与 `GET /jobs/<jobId>` 状态查询；当本机尚未部署外部 RVC / Seed-VC 翻唱引擎或服务未启动时，自动优雅降级引导调用宿主内置 `qq_share_music` 发送原曲可播放音乐卡片。

## 快速启动

```powershell
# Windows PowerShell（推荐设置鉴权密钥，并在控制台扩展设置填入相同密钥）
$env:HAKIMI_SINGER_AUTH_TOKEN = "replace-with-your-local-secret"
# 自检模式可填 builtin:tone；接入 Seed-VC / RVC 时填实际 CLI 模板：
# $env:HAKIMI_SINGER_SYNTH_CMD = "python inference.py --song {song} --mode {mode} --ref {ref} --out {output}"
python .\server\hakimi_singer.py
```
