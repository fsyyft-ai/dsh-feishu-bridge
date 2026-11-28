# Copyright (c) 2027 fsyyft-ai
# Licensed under the MIT License. See the LICENSE file in the project root.
# SPDX-License-Identifier: MIT

"""初始化当前仓库的 Agent 软链接和 Python 虚拟环境。"""

import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory


LINKS = (
    ("AGENTS.md", ".agents/AGENTS.md", False),
    (".claude", ".agents", True),
    (".dsh", ".agents", True),
)


def is_checkout_placeholder(link, target):
    """识别 Git 在关闭软链接支持时检出的、仅包含目标路径的占位文件。"""
    expected = target.encode("utf-8")
    return (
        link.name == "AGENTS.md"
        and not link.is_symlink()
        and link.is_file()
        and link.stat().st_size == len(expected)
        and link.read_bytes() == expected
    )


def check_link(link, target):
    """在任何写入之前验证已有路径，并返回应执行的操作。"""
    if link.is_symlink():
        if link.resolve() == (link.parent / target).resolve():
            return "keep"
    elif not os.path.lexists(link):
        return "create"
    elif is_checkout_placeholder(link, target):
        return "replace-placeholder"
    raise RuntimeError(f"{link} 已存在且不是指向 {target} 的软链接，请先检查这个路径。")


def apply_link(link, target, is_directory, action):
    """建立相对软链接。替换 Git 占位文件前，先确认软链接可创建。"""
    if action == "keep":
        print(f"保留软链接 {link.name} → {target}")
        return

    try:
        if action == "create":
            link.symlink_to(target, target_is_directory=is_directory)
        else:
            with TemporaryDirectory(prefix=".init-link-", dir=link.parent) as temporary:
                staged = Path(temporary) / link.name
                staged.symlink_to(target, target_is_directory=is_directory)
                if not is_checkout_placeholder(link, target):
                    raise RuntimeError(f"{link} 已在初始化过程中更改，请检查后重试。")
                staged.replace(link)
    except OSError as error:
        if os.name == "nt" and getattr(error, "winerror", None) == 1314:
            raise RuntimeError("Windows 未授予创建软链接的权限。请启用开发者模式或使用具备该权限的 PowerShell。") from error
        raise
    print(f"建立软链接 {link.name} → {target}")


def initialize(root):
    """复用现有虚拟环境，且仅在仓库提供依赖清单时安装依赖。"""
    if not (root / ".agents" / "AGENTS.md").is_file():
        raise RuntimeError(f"{root} 缺少 .agents/AGENTS.md，请检查仓库检出是否完整。")

    links = [
        (root / name, target, is_directory, check_link(root / name, target))
        for name, target, is_directory in LINKS
    ]
    environment = root / ".venv"
    interpreter = environment / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    existing = os.path.lexists(environment)
    requirements = root / "requirements.txt"

    if existing:
        if environment.is_symlink() or not (environment / "pyvenv.cfg").is_file() or not interpreter.is_file():
            raise RuntimeError(f"{environment} 不是当前平台可用的虚拟环境，请先检查。")
        # 通过环境解释器核对 sys.prefix，避免把依赖安装到系统 Python。
        subprocess.run([str(interpreter), "-I", __file__, "--verify-venv"], check=True, cwd=root)
    if os.path.lexists(requirements) and not requirements.is_file():
        raise RuntimeError(f"{requirements} 无法作为依赖清单读取，请先检查。")

    for link in links:
        apply_link(*link)

    if existing:
        print("复用现有 .venv")
    else:
        # 独占创建目录，避免两个初始化进程同时写入同一个环境。
        environment.mkdir()
        print("创建 .venv", flush=True)
        subprocess.run([sys.executable, "-m", "venv", str(environment)], check=True, cwd=root)

    if requirements.is_file():
        print("从 requirements.txt 安装 Python 依赖", flush=True)
        subprocess.run([str(interpreter), "-I", "-m", "pip", "install", "-r", str(requirements)], check=True, cwd=root)
    print("项目初始化完成。Python 解释器：" + str(interpreter))


def main():
    """从脚本位置确定仓库根目录，并向调用入口报告错误。"""
    root = Path(__file__).resolve().parents[3]
    try:
        if sys.version_info < (3, 8):
            raise RuntimeError("初始化需要 Python 3.8 或更新版本。")
        if sys.argv[1:] == ["--verify-venv"]:
            prefix = Path(sys.prefix).resolve()
            if sys.prefix == sys.base_prefix or prefix != (root / ".venv").resolve():
                raise RuntimeError(f"{sys.executable} 未运行在项目的 .venv 中。")
        elif len(sys.argv) == 1:
            initialize(root)
        else:
            raise RuntimeError("初始化脚本无需额外参数。")
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        print(f"初始化失败：{error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
