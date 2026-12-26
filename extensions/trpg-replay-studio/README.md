# TRPG 剧场 · AVG Replay 视频渲染工坊 (`trpg-replay-studio`)

吸收自开源项目 `omni-neko-agy-qq` 的 Python AVG 剧场视频渲染引擎（`replay_engine.py`），以独立社区 MOD 形态提供三栏不遮挡舞台、立绘自动抠黑底、骰点物理音效、多角色配音与 BGM 混音能力，彻底隔离 Python / ffmpeg 重依赖。

## 环境要求（按需安装）

- Python 3.10+、`ffmpeg`、`ffprobe`
- `pip install pillow edge-tts`

## 聊天指令（仅主人）

- `/剧场状态`：一键自检本机 Python、`ffmpeg`、`edge-tts` 与沙箱目录内的台本/成片列表。
- `/剧场模板`：在沙箱 `scripts/` 目录生成一份可运行的标准 TRPG Replay 示例台本 JSON。
- `/剧场渲染 <台本文件名.json>`：调用 `replay_engine.py` 将指定台本渲染为 MP4 视频并输出到 `output/` 目录。

## 声明权限说明

- `filesystem`：仅读写本插件沙箱 `~/.hakimi-trpg-replay/` 下的 `scripts/`、`assets/`、`output/` 目录，禁止路径穿越。
- `process`：仅用于检测环境版本与调用随包附带的 `replay_engine.py` 执行视频渲染。
