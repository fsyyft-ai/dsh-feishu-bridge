<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# Python 脚本与依赖管理

## 脚本选择与目录

- Agent 工作需要编写辅助脚本时，使用 Python；优先使用标准库，仅在确有需要时引入第三方依赖。插件本身的构建与测试使用 `package.json` 中的 npm 脚本。
- 脚本目录遵循 `.agents/rules/directory-structure.md`：技能专用脚本放在对应技能目录内，共享脚本放在 `.agents/scripts/`。

## Python 代码先落盘再执行

- 每次需要执行 Python 代码时，先将本次执行的代码保存为 `.agents/scripts/tmp/{yyMMdd-pid}/` 下的 `.py` 文件，再通过根目录 `.venv/bin/python` 执行该文件；一次性检查、数据处理和调试代码也必须遵守。
- `{yyMMdd-pid}` 使用执行当天的六位日期和当前执行 Shell 的进程 ID，例如 `261007-12345`；PID 在执行前通过 Shell 的 `$$` 获取，不使用尚未启动的 Python 进程 ID。不同任务使用各自目录，不覆盖其他任务脚本。
- 禁止使用 `python -c`、`python3 -c`、Python heredoc、管道或标准输入直接执行代码，也不要将一长串 Python 代码拼接在命令后。
- 调用已有技能或共享脚本时，在上述临时目录保存简短的 Python 入口脚本，再执行入口；可用标准库 `runpy.run_path` 调用原脚本，并按需设置 `sys.argv` 和原脚本目录的模块搜索路径，保持参数及导入行为正确。
- `.venv/bin/python -m pip ...`、`python3 -m venv .venv` 等标准工具命令不属于内联 Python 代码，可直接执行。

执行示例（目录和文件先创建完成，日期及 PID 替换为实际值）：

```bash
.venv/bin/python .agents/scripts/tmp/261007-12345/check_dependencies.py
```

## 执行与安装

- 复用项目根目录已有的 `.venv`，不要重复创建或覆盖现有环境。
- 以下命令均从项目根目录执行；运行脚本使用 `.venv/bin/python <脚本路径>`，无需依赖 shell 激活状态或全局 Python。
- 安装依赖使用 `.venv/bin/python -m pip install <包名>`；升级使用 `.venv/bin/python -m pip install --upgrade <包名>`；移除使用 `.venv/bin/python -m pip uninstall <包名>`。
- 每次安装、升级或移除第三方依赖后，同步更新根目录 `requirements.txt`（复数），确保清单与实际环境一致，并复核受影响的传递依赖。当前仓库没有该清单，首次引入共享依赖时再创建。
- 使用 `.venv/bin/python -m pip list` 和 `.venv/bin/python -m pip freeze` 核对环境。清单记录实际使用的第三方依赖及其传递依赖，采用可移植的 `包名==版本` 固定版本格式；不纳入 `pip`、`setuptools`、`wheel` 等环境管理或构建工具，不直接复制本地绝对路径、editable 路径或其他不可移植条目。
- 当前环境没有第三方依赖时，已有清单保留说明注释，不为填充清单而安装包。

## 新环境初始化

仅在根目录 `.venv` 不存在时创建虚拟环境：

```bash
python3 -m venv .venv
```

若根目录已有依赖清单，再安装清单中的依赖：

```bash
.venv/bin/python -m pip install -r requirements.txt
```
