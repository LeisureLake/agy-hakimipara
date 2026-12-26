# Office 文档工坊 · 群文件解析与生成 (`office-doc-studio`)

灵感来自开源社区项目 `omni-neko-agy-qq`，以独立沙箱插件形态为 **AGY 哈基米控制台** 提供轻量 Office 文档解析与生成能力，不污染主程序依赖。

## 核心能力

1. **纯 Python 标准库解析 `.docx` / `.xlsx`**（内置 `parse-office.py`，零 `pip` 依赖，兼容 WPS 导出的非标准表格 XML，内置 Zip Bomb 解压体积上限保护）。
2. **纯文本 / Markdown / CSV / JSON 直读与字数统计**（零外部依赖，无 Python 环境也可使用）。
3. **一键生成文档**：支持在可视化面板或主人命令中生成 `.md`、`.html`、`.csv` 及 Word 可直接打开的 `.doc`（UTF-8 HTML 兼容格式），产物统一落盘在插件沙箱 `workspace/` 目录内。

## 聊天指令（仅主人）

- `/文档`：查看文档工坊状态、Python 环境与沙箱工作目录内文件列表。
- `/解析文档 <文件名>`：解析沙箱 `workspace/` 下的 `.docx` / `.xlsx` / `.md` / `.txt` / `.csv` 文件并返回摘要预览。
- `/生成文档 <文件名> <内容>`：在沙箱 `workspace/` 内生成指定文档。

## 声明权限说明

- `filesystem`：仅用于读写本插件沙箱 `workspace/` 目录下的文档，严格禁止路径穿越访问目录外文件。
- `process`：仅用于调用随包附带的 `parse-office.py` 解析 `.docx` / `.xlsx` 压缩包 XML。
