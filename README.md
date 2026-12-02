# ai-agent-session-manager

[中文](README.md) | [English](README.en.md)

使用 Node.js 实现的终端 TUI，用于管理 AI Agent 的会话记录：列出本机已有的会话，选中后直接恢复继续。

目前只实现了 Windows 下 Claude Code 的会话管理，其他 agent（如 Codex）尚未接入。

![界面预览](pic/效果_zh.jpg)

## ✨ 特色

- 📋 自动列出本机 Claude Code 会话，双击即可继续。
- 🖱️ 完整的鼠标操作：点击表头排序、滚轮浏览、勾选多个会话一键打开。
- 🤖 面板内可选择本次使用的模型。
- 💻 终端自适应，普通命令行窗口同样可用。
- 🌐 中英文界面，跟随系统并支持切换。

## 🧩 环境

- Node.js 18 及以上
- Windows 10/11，推荐使用 Windows Terminal（其他终端见「终端兼容」）
- 已安装 Claude Code CLI，`claude` 命令在 PATH 中

## 📦 安装

```powershell
npm install -g ai-agent-session-manager
```

安装后运行 `agent-sm` 启动。

也可以从源码运行：

```powershell
git clone https://github.com/qinyun233/ai-agent-session-manager.git
cd ai-agent-session-manager
npm start
```

## 📖 使用

启动后显示会话列表，按修改时间倒序，最新的在最前面。

- 项目名后的圆点：绿色 = 该会话的 claude 进程仍在运行，红色 = 已结束；启动时先显示列表，存活状态随后在后台刷新
- 点击表头（项目 / 工作目录 / 更新时间 / 会话）：按该列排序，再点一次切换正序/倒序
- 单击选中，双击或 Enter 在另一个终端窗口打开会话，工具随即退出
- Ctrl+左键 勾选 / 取消勾选，Ctrl+Enter 或 Ctrl+双击 批量打开所有勾选的会话
- 模型行选择本次启动的模型：标签显示 `~/.claude/settings.json` 里 `ANTHROPIC_DEFAULT_*_MODEL` 对应的名称，选中后把该模型名传给 `claude --model`；选「无」表示不传。逐行模式没有选择器，使用 claude 默认模型
- ↑↓ 移动、滚轮滚动，Esc 退出

### ⌨️ 快捷键

全屏界面（需要终端支持鼠标）：

| 操作 | 说明 |
| --- | --- |
| 点击表头 | 按该列排序，再点一次切换正序/倒序 |
| 点击模型标签 | 选择本次启动的模型，「无」表示不传 `--model` |
| Ctrl+左键 | 勾选 / 取消勾选会话 |
| Ctrl+Enter / Ctrl+双击 | 批量打开所有已勾选的会话 |
| ↑↓ | 移动选中项 |
| 滚轮 | 上下滚动列表 |
| Enter / 双击 | 打开当前会话 |
| Esc | 退出 |

逐行模式（无鼠标支持或老式控制台）：`↑↓` 移动、`Enter` 打开、`Esc` 退出。

## 🖥️ 终端兼容

启动时自动判断，用哪种界面不需要手动选：

- **全屏界面**：Windows Terminal、VS Code 终端、WezTerm、ConEmu、Git Bash（mintty）等现代终端。窗口宽度至少 60 列
- **逐行模式**：Windows 自带的 PowerShell / cmd 经典窗口。只显示 10 行列表，用 ↑↓ 滚动，Enter 打开当前会话，操作提示在最后一行

## 📟 命令

### 常用

| 命令 | 说明 |
| --- | --- |
| `agent-sm` | 启动交互界面，自动选择全屏或逐行模式 |
| `agent-sm --plain` | 强制逐行模式：10 行窗口、↑↓ 滚动，适合任何 PowerShell / cmd 窗口 |
| `agent-sm --tui` | 强制全屏界面，老式控制台可能显示异常 |

### more

| 命令 | 说明 |
| --- | --- |
| `agent-sm --list` | 输出纯文本列表后退出 |
| `agent-sm --json` | 输出 JSON 后退出 |
| `agent-sm --open <id前缀>` | 直接恢复指定会话 |
| `agent-sm --sort time\|name\|path\|id` | 指定初始排序 |
| `agent-sm --order asc\|desc` | 指定排序方向 |
| `agent-sm --lang zh\|en` | 指定界面语言（用 `npm start` 时要写成 `npm start -- --lang en`） |
| `agent-sm --no-mouse` | 关闭鼠标支持 |
| `agent-sm --config <path>` | 指定配置文件 |
| `agent-sm --version` | 显示当前版本 |

## ⚙️ 配置

配置文件为项目根目录的 `config.json`，也可用 `--config <path>` 或环境变量 `CLAUDE_SESSION_MANAGER_CONFIG` 指定。

| 配置项 | 说明 | 默认值 |
| --- | --- | --- |
| `projectsDir` | Claude 会话记录目录，支持 `~` | `~/.claude/projects` |
| `sessionsDir` | 运行中会话的状态目录，支持 `~` | `~/.claude/sessions` |
| `command` | 打开会话的命令模板，必须包含 `{sessionId}`；应在新窗口运行 | Windows: `start "" claude --resume {sessionId}` |
| `multiCommand` | 批量打开时每个勾选会话执行的命令模板 | Windows: `start "" claude --resume {sessionId}` |
| `stateFile` | 勾选状态的保存位置，启动时自动恢复 | `~/.claude/agent-sm-state.json` |
| `lang` | 界面语言：`zh` / `en`，默认跟随系统；用 `--lang` 指定后会记住 | 自动 |
| `sort` | 初始排序：`time` / `name` / `path` / `id` | `time` |
| `order` | 排序方向：`asc` / `desc` | 时间 `desc`，其余 `asc` |

命令模板另支持 `{cwd}`、`{projectDir}`、`{projectName}`、`{model}` 占位符，路径类会自动加引号。在面板里选了模型但模板没有 `{model}` 时，会自动在命令末尾追加 `--model <别名>`；命令会在会话的工作目录下执行，因此换成其他 agent 只需改这一项。

界面文案放在 `locales/<lang>.json`（目前有 `zh` 和 `en`），新增一个语言文件即可扩展，用 `lang` 或 `--lang` 选择。

## 🔄 工作流程

1. 启动时读取 `config.json`，确定会话目录、状态目录和恢复命令。
2. 扫描 `projectsDir`：每个 `<uuid>.jsonl` 文件就是一个会话，文件名即会话 id，同时记录文件修改时间。
3. 逐个打开会话文件，只读到第一个 `cwd` 字段就停止，得到会话的真实工作目录（项目文件夹名是有损编码，无法反推路径）。
4. 读取 `sessionsDir` 下按 PID 命名的状态文件，确认 PID 存在、且进程名是 claude，标记该会话为运行中。
5. 按配置排序并渲染列表；界面每 2 秒刷新一次存活状态。
6. 选中会话后退出 TUI，在该会话的工作目录下执行 `command`（默认在新窗口运行 `claude --resume <会话id>`，指定了模型时追加 `--model <模型>`），工具随即退出。批量打开时对每个勾选的会话分别执行 `multiCommand`。