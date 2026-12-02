# ai-agent-session-manager

[中文](README.md) | [English](README.en.md)

A Node.js terminal TUI for managing AI agent sessions: list existing sessions on this machine, pick one, and resume it directly.

Currently only Claude Code sessions on Windows are supported; other agents (e.g. Codex) are not implemented yet.

![preview](pic/preview_en.jpg)

## ✨ Features

- 📋 Lists local Claude Code sessions; double-click to continue.
- 🖱️ Full mouse support: click headers to sort, scroll with the wheel, select multiple sessions and open them at once.
- 🤖 Model selection for this launch in the panel.
- 💻 Terminal-aware, so plain command-line windows work too.
- 🌐 Chinese and English UI, following the system with manual switching.

## 🧩 Requirements

- Node.js 18 or newer
- Windows 10/11, Windows Terminal recommended (see "Terminal support" for alternatives)
- Claude Code CLI installed, with `claude` available in PATH

## 📦 Install

```powershell
npm install -g ai-agent-session-manager
```

Then run `agent-sm`.

Or from source:

```powershell
git clone https://github.com/qinyun233/ai-agent-session-manager.git
cd ai-agent-session-manager
npm start
```

## 📖 Usage

The session list opens sorted by modification time, newest first.

- Dot after the project name: green = the session's claude process is still running, red = ended; the list appears first and liveness is refreshed in the background
- Click a header (project / working dir / updated / session) to sort by that column; click again to toggle ascending/descending
- Click to move the cursor, double-click or press Enter to open a session in another terminal window; the tool exits right away
- Ctrl+click checks/unchecks a session; Ctrl+Enter or Ctrl+double-click opens all checked sessions
- The model row selects the model for this launch: labels come from `ANTHROPIC_DEFAULT_*_MODEL` in `~/.claude/settings.json`, and the model name is passed to `claude --model`; choose "none" to pass nothing. Line mode has no selector and uses the claude default
- ↑↓ move, mouse wheel scrolls, Esc quits

### ⌨️ Shortcuts

Full-screen UI (terminal must support the mouse):

| Action | Description |
| --- | --- |
| Click header | Sort by that column; click again to toggle ascending/descending |
| Click model label | Select the model for this launch; "none" passes no `--model` |
| Ctrl+click | Check / uncheck a session |
| Ctrl+Enter / Ctrl+double-click | Open all checked sessions |
| ↑↓ | Move the selection |
| Wheel | Scroll the list |
| Enter / double-click | Open the current session |
| Esc | Quit |

Line mode (no mouse support or a legacy console): `↑↓` move, `Enter` open, `Esc` quit.

## 🖥️ Terminal support

Detected automatically; no manual choice needed:

- **Full-screen UI**: modern terminals such as Windows Terminal, VS Code terminal, WezTerm, ConEmu, Git Bash (mintty). At least 60 columns wide
- **Line mode**: the classic Windows PowerShell / cmd console. Shows 10 rows, ↑↓ scrolls, Enter opens the current session, hints on the last line

## 📟 Commands

### Common

| Command | Description |
| --- | --- |
| `agent-sm` | Start the interactive UI (full-screen or line mode chosen automatically) |
| `agent-sm --plain` | Force line mode: 10-row window, ↑↓ scroll, works in any PowerShell / cmd window |
| `agent-sm --tui` | Force the full-screen UI; may render badly on legacy consoles |

### More

| Command | Description |
| --- | --- |
| `agent-sm --list` | Print a plain-text list and exit |
| `agent-sm --json` | Print JSON and exit |
| `agent-sm --open <id-prefix>` | Resume the specified session directly |
| `agent-sm --sort time\|name\|path\|id` | Initial sort |
| `agent-sm --order asc\|desc` | Sort direction |
| `agent-sm --lang zh\|en` | UI language (with `npm start`, use `npm start -- --lang en`) |
| `agent-sm --no-mouse` | Disable mouse support |
| `agent-sm --config <path>` | Config file path |
| `agent-sm --version` | Show the current version |

## ⚙️ Config

The config file is `config.json` in the project root; you can also pass `--config <path>` or set `CLAUDE_SESSION_MANAGER_CONFIG`.

| Key | Description | Default |
| --- | --- | --- |
| `projectsDir` | Claude session directory, supports `~` | `~/.claude/projects` |
| `sessionsDir` | Running-session state directory, supports `~` | `~/.claude/sessions` |
| `command` | Command template for opening a session, must contain `{sessionId}`; should run in a new window | Windows: `start "" claude --resume {sessionId}` |
| `multiCommand` | Command template run once per checked session when opening in batch | On Windows: `start "" claude --resume {sessionId}` |
| `stateFile` | Where checked selections are saved and restored from | `~/.claude/agent-sm-state.json` |
| `lang` | UI language: `zh` / `en`, follows the system by default; a `--lang` choice is remembered | auto |
| `sort` | Initial sort: `time` / `name` / `path` / `id` | `time` |
| `order` | Sort direction: `asc` / `desc` | `desc` for time, `asc` otherwise |

Command templates also support `{cwd}`, `{projectDir}`, `{projectName}`, `{model}`; path-like values are quoted automatically. If a model is selected but the template has no `{model}`, `--model <id>` is appended. Commands run in the session's working directory, so switching to another agent only requires changing this template.

UI strings live in `locales/<lang>.json` (currently `zh` and `en`). Add a new file to support another language, then select it with `lang` or `--lang`.

## 🔄 Workflow

1. Read `config.json` on startup to determine session/state directories and the resume command.
2. Scan `projectsDir`: each `<uuid>.jsonl` is one session, and the file name is the session id; record the file mtime.
3. Open each session file only until the first `cwd` field to get the real working directory (project folder names are lossy-encoded and cannot be reversed).
4. Read `<pid>.json` files in `sessionsDir`, confirm the PID exists and the process name contains `claude`, and mark that session as running.
5. Sort and render the list; liveness refreshes every 2 seconds.
6. On selection, leave the TUI and run `command` in the session's working directory (by default `claude --resume <id>` in a new window, plus `--model <id>` when a model is selected), then exit. Batch open runs `multiCommand` for each checked session instead.