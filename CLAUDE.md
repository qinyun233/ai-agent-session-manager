# ai-agent-session-manager

读取 Claude Code 的会话记录，用交互列表选择并 `--resume` 继续。纯 Node，无第三方依赖。npm 包名 `ai-agent-session-manager`，命令别名 `agent-sm`。

## 运行

```powershell
npm start                          # 交互界面
npm run list                       # 纯文本列表
node src/index.js --json           # JSON 输出
node src/index.js --open <id前缀>  # 直接进入某会话
node src/index.js --sort name      # 按项目名排序（time | name | path | id）
node src/index.js --sort time --order asc
node src/index.js --version        # 显示版本
node src/index.js --lang en        # 切换语言（会记住）
```

## 代码结构

- `src/index.js`：入口，调用 `main()` 并统一处理异常/终端恢复
- `src/main.js`：流程编排（参数 → 配置 → 扫描 → 输出或进入 UI）
- `src/config.js`：默认配置、参数解析、配置加载
- `src/i18n.js`：语言检测、`locales/` 加载、`t()`
- `src/format.js`：字符宽度、截断、颜色、相对时间
- `src/sessions.js`：扫描会话、读 cwd、存活判断、排序、勾选状态读写
- `src/commands.js`：命令模板替换、单会话启动、批量启动、模型列表
- `src/terminal.js`：终端能力检测
- `src/output.js`：`--list` / `--help` 输出
- `src/ui/tui.js`：全屏界面
- `src/ui/plain.js`：逐行模式与 DSR 探测

交互界面操作：

- 项目名后的圆点：绿色 = 会话进程仍在运行，红色 = 已结束（每 2 秒刷新）
- 点击表头：按该列排序，再点一次切换正序/倒序
- 点击模型标签：选择本次启动的模型（模型行）
- Ctrl+左键：勾选 / 取消勾选会话
- Ctrl+Enter / Ctrl+双击：批量打开已勾选的会话
- ↑↓ / 滚轮：移动、滚动；Enter / 双击行：打开会话；Esc 退出

鼠标事件使用 SGR 协议（`?1000` + `?1006`），需要 Windows Terminal 等现代终端；旧版 conhost 不支持时只能用键盘。

## 配置（config.json）

- `projectsDir`：会话目录，支持 `~`，默认 `~/.claude/projects`
- `sessionsDir`：运行中会话的状态目录，支持 `~`，默认 `~/.claude/sessions`
- `command`：恢复命令模板，必须含 `{sessionId}`；另支持 `{cwd}` `{projectDir}` `{projectName}` `{model}`（路径类占位符会自动加引号）
- `multiCommand`：批量打开时每个勾选会话执行的命令模板，默认 Windows 下 `start "" claude --resume {sessionId}`
- `stateFile`：勾选状态文件，默认 `~/.claude/agent-sm-state.json`
- `lang`：界面语言 `zh` / `en`，默认按 `AGENT_SM_LANG` / `LC_ALL` / `LANG` / 系统 locale 判断；优先级 `--lang` > 状态文件里记住的值 > 配置 `lang`。用 `--lang` 指定后会写进 `stateFile`，下次沿用。
- `sort`：`time` | `name` | `path` | `id`，默认 `time`
- `order`：`asc` | `desc`；默认 time 为 desc，其余 asc

配置路径优先级：`--config <path>` > 环境变量 `CLAUDE_SESSION_MANAGER_CONFIG` > 项目根目录 `config.json`。

## 实现要点

- 一个 `<uuid>.jsonl` 即一个会话，文件名就是会话 id。
- 存活判断：读 `sessionsDir` 下的 `<pid>.json`，先用 `process.kill(pid, 0)` 确认 PID 存在，再用 `tasklist` 确认该 PID 的进程名包含 `claude`（防止 PID 被复用时误判）；非 Windows 或 `tasklist` 失败时退化为只查 PID。resume 后状态文件里的 `sessionId` 可能与会话文件名不一致，若某个 cwd 有存活进程但没有 id 匹配，则把该 cwd 下最新的会话标为存活。
- 项目文件夹名是有损编码，`:` `\` `_` `-` 和中文都变成 `-`，不能反推真实路径；因此只读 jsonl 的第一个 `cwd` 字段，找到即停止，不读标题和正文。
- 界面是自己用 ANSI 转义序列画的（`src/index.js` 的 `runTui`），没有用 inquirer 等库，因为那些库不支持鼠标点击。
- 终端能力检测在 `detectCapabilities`：stdin/stdout 都是 TTY 才进交互界面；Windows 上默认认为支持 ANSI；鼠标只按环境变量启发式判断（WT_SESSION、TERM_PROGRAM、ConEmuANSI、TERM 等），可用 `--mouse` / `--no-mouse` 覆盖。
- `isTTY` 为假时直接输出纯文本列表；`--plain`、非现代终端或窗口小于 60x10 时走 `runPlain`：列表只打印一次，底部状态行用 `\r` 覆盖更新，支持 ↑↓/Enter/Esc，不使用备用屏、光标定位和鼠标。
- 老式 Windows 控制台（非 Windows Terminal 等）默认降级到 `runPlain`；`--tui` 可强制全屏。
- `runPlain` 启动时发送 DSR（`\x1b[6n`）探测光标定位能力：有应答则用 10 行窗口原地重绘（`\x1b[NA` + `\x1b[2K`），无应答则输出完整列表，只更新底部状态行。两套路径共用同一套按键处理。
- `NO_COLOR` 只关颜色，TUI 仍在；此时选中行用行首 `>` 标记。
- 老式 Windows 控制台（非 Windows Terminal）的方向键等按键不是 ANSI 序列，而是 `\x00` / `\xe0` + 扫描码（H/P/K/M 等）；`\xe0` 会被 UTF-8 解码成替换字符 ``，解析时要一并识别。
- 模型选择在 TUI 的模型行：`ANTHROPIC_DEFAULT_{SONNET,OPUS,HAIKU,FABLE}_MODEL` 的值作为传给 `claude --model` 的模型名，`_NAME` 只用于显示；没有配置时退回 sonnet/opus/haiku 别名。「无」表示不传 `--model`。只支持鼠标点击标签，没有命令行参数，逐行模式也没有选择器，直接用默认。
- 命令模板支持 `{model}`；设置模型但模板不含该占位符时，自动在命令末尾追加 `--model "<模型>"`。
- 勾选状态保存在 `stateFile`，每次切换复选框立即写入，启动时按会话 id 恢复，再按 id 过滤到现有会话。
- 批量打开对每个勾选会话调用 `launchMulti`：`spawn(multiCommand, { cwd, detached, stdio:'ignore', shell:true }).unref()`。注意 Windows 下配置里不要写 `cmd /c ...`，`shell:true` 外层已经套了 cmd，嵌套会破坏引号/重定向；默认命令是 `start "" claude ...`。
- TUI 启动不等存活检测：`alive === undefined` 时渲染灰色圆点，`refreshAlive()` 立即在后台跑一次 `tasklist`，之后每 2 秒刷新；`--list` / `--json` / 逐行模式仍在输出前同步检测，保证结果准确。
- 单会话启动用 `launchAndExit`：恢复终端后以 detached/stdio:ignore 执行 `command`（Windows 默认 `start "" claude ...` 新开窗口），等这个启动进程结束后当前进程直接退出；`detach()` 会清掉存活定时器。非 Windows 退化为同终端 inherit 等待。
- 批量打开仍用 `launchMulti`（detached），不退出当前界面。
- `--list` / `--json` / `--open` 不进入交互界面，可用于脚本或管道。
- i18n：所有界面文案经 `t(key, vars)` 从 `locales/<lang>.json` 读取，新增语言只需加文件；`--help` 在读取配置前执行，所以先调用 `initLanguage(args, { lang: null })` 再打印。帮助全文放在 `help.text`。