"""生成路径统一为正斜杠的 ZIP，兼容控制台严格的本地文件头校验。"""
import argparse
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


def 打包(来源: Path, 输出: Path):
    来源 = 来源.resolve()
    输出 = 输出.resolve()
    if not 来源.is_dir() or 输出.is_relative_to(来源):
        raise ValueError("来源必须是目录，输出必须在来源目录之外")
    输出.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(输出, "w", ZIP_DEFLATED, compresslevel=9) as 压缩包:
        for 文件 in sorted(来源.rglob("*")):
            if 文件.is_symlink():
                raise ValueError("安装包不允许符号链接")
            if 文件.is_file():
                压缩包.write(文件, 文件.relative_to(来源.parent).as_posix())


if __name__ == "__main__":
    参数 = argparse.ArgumentParser()
    参数.add_argument("source", type=Path)
    参数.add_argument("output", type=Path)
    配置 = 参数.parse_args()
    打包(配置.source, 配置.output)
