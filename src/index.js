#!/usr/bin/env node
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LOCALES_DIR = path.join(ROOT, 'locales');

let T = {};

function readLocale(lang) {
  try {
    return JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, `${lang}.json`), 'utf8'));
  } catch {
    return null;
  }
}

function availableLangs() {
  try {
    return fs.readdirSync(LOCALES_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
  } catch {
    return ['zh'];
  }
}

function setLang(lang) {
  const data = readLocale(lang);
  T = data ?? readLocale('zh') ?? {};
  return data ? lang : 'zh';
}

function initLanguage(args, cfg, persistedLang) {
  const requested = args.lang ?? persistedLang ?? cfg.lang ?? detectLang();
  const langs = availableLangs();
  if (requested && !langs.includes(requested)) {
    setLang('zh');
    console.warn(t('warn.unknownLang', { lang: requested }));
    return 'zh';
  }
  const lang = setLang(requested);
  if (args.lang) writeState(cfg.stateFile, { lang });
  return lang;
}

function detectLang() {
  const env = process.env;
  const raw = env.AGENT_SM_LANG || env.LC_ALL || env.LANG || '';
  if (/^zh/i.test(raw)) return 'zh';
  if (/^en/i.test(raw)) return 'en';
  const loc = Intl.DateTimeFormat().resolvedOptions().locale || '';
  return /^zh/i.test(loc) ? 'zh' : 'en';
}

function t(key, vars) {
  let v = T;
  for (const part of key.split('.')) {
    v = v?.[part];
    if (v == null) return key;
  }
  if (typeof v !== 'string') return key;
  return v.replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? String(vars[k]) : m));
}

setLang('zh');

const DEFAULT_CONFIG = {
  projectsDir: '~/.claude/projects',
  sessionsDir: '~/.claude/sessions',
  command: 'claude --resume {sessionId}',
  multiCommand: process.platform === 'win32'
    ? 'start "" claude --resume {sessionId}'
    : 'claude --resume {sessionId}',
  stateFile: '~/.claude/agent-sm-state.json',
  sort: 'time',
  order: null,
};

const SORT_MODES = ['time', 'name', 'path', 'id'];
const MODEL_ALIASES = ['sonnet', 'opus', 'haiku', 'fable'];
let MODEL_CHOICES = [{ value: null, label: t('ui.none') }];

// 从 ~/.claude/settings.json 的 env 读取别名对应的真实模型名
function loadModelChoices() {
  const choices = [{ value: null, label: t('ui.none') }];
  let env = {};
  try {
    const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
    const settings = JSON.parse(fs.readFileSync(path.join(configDir, 'settings.json'), 'utf8'));
    env = settings.env ?? {};
  } catch {
    // 没有配置就用内置别名
  }
  const read = (key) => process.env[key] ?? env[key];
  for (const alias of MODEL_ALIASES) {
    const key = `ANTHROPIC_DEFAULT_${alias.toUpperCase()}_MODEL`;
    const model = read(key);
    if (!model) continue;
    const label = read(`${key}_NAME`) || model;
    choices.push({ value: model, label });
  }
  if (choices.length === 1) {
    for (const alias of ['sonnet', 'opus', 'haiku']) choices.push({ value: alias, label: alias });
  }
  return choices;
}

function modelLabel(value) {
  const hit = MODEL_CHOICES.find((c) => c.value === (value ?? null));
  return hit ? hit.label : String(value ?? t('ui.none'));
}
const COLUMNS = [
  { key: 'name', labelKey: 'col.project', width: 20 },
  { key: 'path', labelKey: 'col.cwd', flex: true },
  { key: 'time', labelKey: 'col.time', width: 10 },
  { key: 'id', labelKey: 'col.session', width: 8 },
];
const LEFT = 5;
const GAP = 2;
const LIST_START = 4;

function parseArgs(argv) {
  const args = { list: false, json: false, help: false, config: null, open: null, sort: null, order: null, lang: null, plain: false, tui: false, mouse: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--lang') args.lang = argv[++i] ?? null;
    else if (a.startsWith('--lang=')) args.lang = a.slice('--lang='.length);
    else if (a === '--list') args.list = true;
    else if (a === '--json') args.json = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--plain') args.plain = true;
    else if (a === '--tui') args.tui = true;
    else if (a === '--mouse') args.mouse = true;
    else if (a === '--no-mouse') args.mouse = false;
    else if (a === '--sort') args.sort = argv[++i] ?? null;
    else if (a.startsWith('--sort=')) args.sort = a.slice('--sort='.length);
    else if (a === '--order') args.order = argv[++i] ?? null;
    else if (a.startsWith('--order=')) args.order = a.slice('--order='.length);
    else if (a === '--open') args.open = argv[++i] ?? null;
    else if (a.startsWith('--open=')) args.open = a.slice('--open='.length);
    else if (a === '--config') args.config = argv[++i] ?? null;
    else if (a.startsWith('--config=')) args.config = a.slice('--config='.length);
    else if (!a.startsWith('-') && args.lang == null && availableLangs().includes(a)) args.lang = a;
    else console.warn(t('warn.unknownArg', { arg: a }));
  }
  return args;
}

function expandHome(p) {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

async function loadConfig(configPath) {
  const file = configPath
    ?? process.env.CLAUDE_SESSION_MANAGER_CONFIG
    ?? path.join(ROOT, 'config.json');
  let user = {};
  try {
    user = JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(t('error.configRead', { file, err: err.message }));
    console.warn(t('warn.configMissing', { file }));
  }
  const cfg = { ...DEFAULT_CONFIG, ...user };
  cfg.lang = user.lang == null || String(user.lang).trim() === '' ? null : String(user.lang).trim().toLowerCase();
  const base = path.dirname(path.resolve(file));
  cfg.projectsDir = path.resolve(base, expandHome(String(cfg.projectsDir)));
  cfg.sessionsDir = path.resolve(base, expandHome(String(cfg.sessionsDir ?? DEFAULT_CONFIG.sessionsDir)));
  cfg.stateFile = path.resolve(base, expandHome(String(cfg.stateFile ?? DEFAULT_CONFIG.stateFile)));
  if (!String(cfg.command).includes('{sessionId}')) {
    throw new Error(t('error.commandPlaceholder'));
  }
  const sort = normalizeSort(cfg.sort, cfg.order);
  cfg.sort = sort.mode;
  cfg.order = sort.order;
  return cfg;
}

function normalizeSort(mode, order) {
  const m = String(mode ?? 'time').toLowerCase();
  if (!SORT_MODES.includes(m)) throw new Error(t('error.sortMode', { modes: SORT_MODES.join('/'), mode }));
  const o = order == null ? null : String(order).toLowerCase();
  if (o != null && o !== 'asc' && o !== 'desc') throw new Error(t('error.sortOrder', { order }));
  return { mode: m, order: o ?? (m === 'time' ? 'desc' : 'asc') };
}

function sortLabel({ mode, order }) {
  return `${t(`sort.${mode}`)}${order === 'asc' ? '↑' : '↓'}`;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function sortSessions(sessions, { mode, order }) {
  const sign = order === 'asc' ? 1 : -1;
  const key = {
    time: (s) => s.mtimeMs,
    name: (s) => s.projectName,
    path: (s) => s.cwd ?? '',
    id: (s) => s.id,
  }[mode];
  return [...sessions].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    let r;
    if (typeof ka === 'number') r = ka - kb;
    else if (mode === 'id') r = ka.localeCompare(kb);
    else r = collator.compare(ka, kb);
    return r * sign || a.id.localeCompare(b.id);
  });
}

function safeParse(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

// 只取第一个 cwd 字段，找到即停止，不读会话其余内容
async function readSessionCwd(file) {
  let handle;
  const decoder = new StringDecoder('utf8');
  try {
    handle = await fsp.open(file, 'r');
    const chunkSize = 16 * 1024;
    const buf = Buffer.alloc(chunkSize);
    let offset = 0;
    let leftover = '';
    while (offset < 1024 * 1024) {
      const { bytesRead } = await handle.read(buf, 0, chunkSize, offset);
      if (!bytesRead) break;
      offset += bytesRead;
      const lines = (leftover + decoder.write(buf.subarray(0, bytesRead))).split('\n');
      leftover = lines.pop() ?? '';
      for (const line of lines) {
        const rec = safeParse(line);
        if (rec && typeof rec.cwd === 'string' && rec.cwd) return rec.cwd;
      }
    }
    return null;
  } finally {
    await handle?.close();
  }
}

// sessions 目录下是 <pid>.json 状态文件，进程还在就视为存活
function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function isClaudeProcess(name) {
  return typeof name === 'string' && name.toLowerCase().includes('claude');
}

// tasklist 一次拿到所有进程名，用于确认 PID 确实是 claude 进程（防 PID 复用）
async function getProcessNames() {
  if (process.platform !== 'win32') return null;
  try {
    const { stdout } = await execFileAsync('tasklist', ['/FO', 'CSV', '/NH'], {
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
      encoding: 'utf8',
    });
    const map = new Map();
    for (const line of stdout.split(/\r?\n/)) {
      const m = line.match(/^"([^"]*)","(\d+)"/);
      if (m) map.set(Number(m[2]), m[1].toLowerCase());
    }
    return map;
  } catch {
    return null;
  }
}

async function readAliveStates(sessionsDir) {
  const alive = [];
  let files;
  try {
    files = (await fsp.readdir(sessionsDir)).filter((n) => n.endsWith('.json'));
  } catch {
    return alive;
  }
  if (!files.length) return alive;

  const [parsed, procNames] = await Promise.all([
    Promise.all(files.map(async (n) => {
      try {
        return JSON.parse(await fsp.readFile(path.join(sessionsDir, n), 'utf8'));
      } catch {
        return null; // 单个状态文件损坏就跳过
      }
    })),
    getProcessNames(),
  ]);

  for (const data of parsed) {
    if (!data || typeof data.pid !== 'number' || !data.sessionId) continue;
    if (!isPidAlive(data.pid)) continue;
    if (procNames && !isClaudeProcess(procNames.get(data.pid))) continue;
    alive.push({
      sessionId: String(data.sessionId).toLowerCase(),
      cwd: data.cwd ? String(data.cwd).toLowerCase() : null,
    });
  }
  return alive;
}

async function applyAliveStatus(sessions, sessionsDir) {
  const states = await readAliveStates(sessionsDir);
  const ids = new Set(states.map((s) => s.sessionId));
  const aliveCwds = new Set(states.filter((s) => s.cwd).map((s) => s.cwd));
  let changed = false;
  for (const s of sessions) {
    const alive = ids.has(s.id.toLowerCase());
    if (s.alive !== alive) changed = true;
    s.alive = alive;
  }

  // resume 后状态文件里的 sessionId 可能和会话文件名不一致，退化为按 cwd 匹配最新会话
  const matchedCwds = new Set(sessions.filter((s) => s.alive && s.cwd).map((s) => s.cwd.toLowerCase()));
  const fallbackCwds = new Set([...aliveCwds].filter((cwd) => !matchedCwds.has(cwd)));
  if (fallbackCwds.size) {
    const newestByCwd = new Map();
    for (const s of sessions) {
      if (!s.cwd) continue;
      const cwd = s.cwd.toLowerCase();
      if (!fallbackCwds.has(cwd)) continue;
      const cur = newestByCwd.get(cwd);
      if (!cur || s.mtimeMs > cur.mtimeMs) newestByCwd.set(cwd, s);
    }
    for (const s of newestByCwd.values()) {
      if (!s.alive) {
        s.alive = true;
        changed = true;
      }
    }
  }
  return changed;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

async function scanSessions(projectsDir) {
  let projectDirs;
  try {
    projectDirs = (await fsp.readdir(projectsDir, { withFileTypes: true })).filter((e) => e.isDirectory());
  } catch (err) {
    throw new Error(t('error.projectsRead', { dir: projectsDir, err: err.message }));
  }

  const sessions = [];
  for (const pd of projectDirs) {
    const dir = path.join(projectsDir, pd.name);
    let names;
    try {
      names = await fsp.readdir(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const file = path.join(dir, name);
      try {
        const st = await fsp.stat(file);
        if (!st.isFile()) continue;
        sessions.push({
          id: name.slice(0, -'.jsonl'.length),
          file,
          projectDirName: pd.name,
          mtimeMs: st.mtimeMs,
          cwd: null,
        });
      } catch {
        // 单个会话读不到就跳过
      }
    }
  }

  await mapLimit(sessions, 16, async (s) => {
    s.cwd = await readSessionCwd(s.file);
    s.projectName = s.cwd ? path.basename(s.cwd) : s.projectDirName;
  });

  return sessions;
}

function isWide(cp) {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f)
  );
}

function strWidth(s) {
  let w = 0;
  for (const ch of s) w += isWide(ch.codePointAt(0)) ? 2 : 1;
  return w;
}

function truncate(s, width) {
  let w = 0;
  let out = '';
  for (const ch of s) {
    const cw = isWide(ch.codePointAt(0)) ? 2 : 1;
    if (w + cw > width) return w + 1 <= width ? out + '…' : out;
    w += cw;
    out += ch;
  }
  return out;
}

function padEndW(s, width) {
  return s + ' '.repeat(Math.max(0, width - strWidth(s)));
}

let COLORS = true;

function dim(s) {
  return COLORS ? `\x1b[2m${s}\x1b[0m` : s;
}

function relTime(ms) {
  const d = Date.now() - ms;
  if (d < 60_000) return t('time.justNow');
  if (d < 3_600_000) return t('time.minutes', { n: Math.floor(d / 60_000) });
  if (d < 86_400_000) return t('time.hours', { n: Math.floor(d / 3_600_000) });
  if (d < 30 * 86_400_000) return t('time.days', { n: Math.floor(d / 86_400_000) });
  return new Date(ms).toISOString().slice(5, 10).replace('-', '/');
}

function buildCommand(cfg, session, cwd, template = cfg.command) {
  const model = cfg.model ? String(cfg.model) : '';
  const values = {
    sessionId: session.id,
    cwd,
    projectDir: path.dirname(session.file),
    projectName: session.projectName ?? '',
    model,
  };
  let tpl = String(template);
  if (!model) tpl = tpl.replace(/--model\s+\{model\}/g, '').replace(/\{model\}/g, '');
  const cmd = tpl.replace(/\{(\w+)\}/g, (m, key) => {
    if (!(key in values)) return m;
    const v = String(values[key]);
    if (key === 'sessionId' || key === 'projectName') return v;
    return v ? `"${v}"` : '';
  });
  return model && !String(template).includes('{model}') ? `${cmd} --model "${model}"` : cmd;
}

// 批量打开：每个会话单独起一个进程/窗口，不占用当前终端
function launchMulti(cfg, list) {
  for (const session of list) {
    const cwd = session.cwd && fs.existsSync(session.cwd) ? session.cwd : process.cwd();
    const cmd = buildCommand(cfg, session, cwd, cfg.multiCommand);
    try {
      spawn(cmd, { cwd, detached: true, stdio: 'ignore', shell: true }).unref();
    } catch (err) {
      console.error(t('error.multiFail', { id: session.id, err: err.message }));
    }
  }
}

function readState(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function writeState(file, patch) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ ...readState(file), ...patch }, null, 2)}\n`);
  } catch {
    // 状态保存失败不影响使用
  }
}

function loadSelection(file) {
  const data = readState(file);
  return new Set(Array.isArray(data.selected) ? data.selected.map(String) : []);
}

function saveSelection(file, sessions) {
  writeState(file, { selected: sessions.filter((s) => s.checked).map((s) => s.id) });
}

function launch(cfg, session) {
  const cwd = session.cwd && fs.existsSync(session.cwd) ? session.cwd : null;
  if (!cwd) {
    console.warn(t('warn.cwdMissing', { cwd: session.cwd ?? t('warn.cwdUnrecorded'), dir: process.cwd() }));
  }
  const workDir = cwd ?? process.cwd();
  const cmd = buildCommand(cfg, session, workDir);
  console.log(dim(`> ${cmd}  (cwd: ${workDir})`));
  return new Promise((resolve) => {
    const child = spawn(cmd, { cwd: workDir, stdio: 'inherit', shell: true, env: process.env });
    child.on('error', (err) => {
      console.error(t('error.launchFail', { err: err.message }));
      resolve(1);
    });
    child.on('exit', (code, signal) => {
      if (signal) console.log(dim(t('ui.signal', { signal })));
      resolve(code ?? 1);
    });
  });
}

function printPlain(sessions) {
  console.log([t('col.project'), t('col.status'), t('col.cwd'), t('col.time'), t('col.id')].join('\t'));
  for (const s of sessions) {
    console.log([s.projectName, s.alive ? t('ui.alivePlain') : t('ui.deadPlain'), s.cwd ?? t('ui.unknownCwd'), new Date(s.mtimeMs).toLocaleString(), s.id].join('\t'));
  }
}

// 识别终端能力：是否交互、是否支持 ANSI、是否能接收鼠标事件
function detectCapabilities(args) {
  const env = process.env;
  const tty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const term = String(env.TERM || '');

  // 现代终端：Windows Terminal、VS Code、WezTerm、ConEmu、Git Bash/mintty 等
  const modern = Boolean(env.WT_SESSION)
    || env.TERM_PROGRAM === 'vscode'
    || env.TERM_PROGRAM === 'WezTerm'
    || env.TERM_PROGRAM === 'Apple_Terminal'
    || env.ConEmuANSI === 'ON'
    || Boolean(env.ANSICON)
    || Boolean(term);

  // 老式 Windows 控制台对备用屏/256 色/宽字符支持不一致，默认不用全屏界面
  const ansi = tty && term !== 'dumb' && (process.platform === 'win32' ? modern || args.tui : true);

  const color = ansi && !env.NO_COLOR;
  let mouse = false;
  if (tty) {
    if (process.platform === 'win32') {
      mouse = modern && /xterm|256color|vscode|wezterm/i.test(`${term} ${env.TERM_PROGRAM ?? ''}`)
        || Boolean(env.WT_SESSION)
        || env.ConEmuANSI === 'ON'
        || Boolean(env.ANSICON);
    } else {
      mouse = /xterm|screen|tmux|rxvt|alacritty|kitty|wezterm/i.test(term) || Boolean(env.TERM_PROGRAM);
    }
  }
  if (args.mouse != null) mouse = args.mouse && tty;
  return { tty, ansi, color, mouse };
}

// 普通终端回退：不使用全屏/备用屏/光标定位，只靠回车覆盖底部状态行
// 探测终端是否支持光标定位（DSR 应答）；不支持就只能用整表输出
function probeCursorOps() {
  if (!process.stdin.isTTY) return Promise.resolve(false);
  return new Promise((resolve) => {
    let buf = '';
    let settled = false;
    let timer = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      process.stdin.removeListener('data', onData);
      resolve(value);
    };
    const onData = (chunk) => {
      buf += chunk.toString('utf8');
      if (/\x1b\[\d+;\d+R/.test(buf)) finish(true);
    };
    try {
      process.stdin.setRawMode(true);
    } catch {
      finish(false);
      return;
    }
    process.stdin.resume();
    process.stdin.on('data', onData);
    timer = setTimeout(() => finish(false), 300);
    process.stdout.write('\x1b[6n');
  });
}

async function runPlain(cfg, initialSessions, initialSort) {
  let sessions = initialSessions;
  let sort = initialSort;
  let sorted = sortSessions(sessions, sort);
  let rows = sorted;
  let cursor = 0;
  let top = 0;
  let renderedLines = 0;
  let statusLen = 0;
  let ended = false;
  let busy = false;
  let escTimer = null;
  const decoder = new StringDecoder('utf8');
  let pending = '';
  const inPlace = await probeCursorOps();
  const VIEW = 10;

  return new Promise((resolve) => {
    const widthOf = () => Math.max(30, process.stdout.columns || 80);
    const write = (s) => process.stdout.write(s);

    function truncateAscii(s, width) {
      let w = 0;
      let out = '';
      for (const ch of s) {
        const cw = isWide(ch.codePointAt(0)) ? 2 : 1;
        if (w + cw > width - 2) return out + '..';
        w += cw;
        out += ch;
      }
      return s;
    }

    function clearStatus() {
      if (statusLen) write('\r' + ' '.repeat(statusLen) + '\r');
      statusLen = 0;
    }

    function ensureVisible() {
      if (!inPlace) return;
      if (cursor < top) top = cursor;
      if (cursor >= top + VIEW) top = cursor - VIEW + 1;
    }

    function viewLines() {
      const width = widthOf() - 1;
      const lines = [truncateAscii(`------ ${t('ui.headerPos', { sort: sortLabel(sort), model: modelLabel(cfg.model), pos: rows.length ? cursor + 1 : 0, total: rows.length })} ------`, width)];
      for (let i = 0; i < VIEW; i++) {
        const idx = top + i;
        if (idx >= rows.length) {
          lines.push('');
          continue;
        }
        const s = rows[idx];
        lines.push(truncateAscii(`${idx === cursor ? '>' : ' '}${String(idx + 1).padStart(3)}. ${s.alive ? '*' : '-'} ${s.projectName}  ${s.cwd ?? t('ui.cwdUnknown')}  ${relTime(s.mtimeMs)}`, width));
      }
      lines.push(truncateAscii(`[${t('hint.move')}] [${t('hint.open')}] [${t('hint.exit')}]`, width));
      return lines;
    }

    function redraw() {
      const lines = viewLines();
      if (renderedLines) write(`\x1b[${renderedLines - 1}A`);
      write('\r');
      lines.forEach((line, i) => {
        write('\x1b[2K' + line);
        if (i < lines.length - 1) write('\r\n');
      });
      renderedLines = lines.length;
      statusLen = 0;
    }

    function showStatus() {
      if (inPlace) {
        redraw();
        return;
      }
      const width = widthOf();
      const cur = rows[cursor];
      const label = cur ? `${cursor + 1}. ${cur.projectName}` : t('ui.noSession');
      const text = `> ${label} (${rows.length ? cursor + 1 : 0}/${rows.length})  [${t('hint.move')}] [${t('hint.open')}] [${t('hint.exit')}]`;
      const line = truncateAscii(text, width - 1);
      const pad = ' '.repeat(Math.max(0, statusLen - strWidth(line)));
      write('\r' + line + pad);
      statusLen = Math.max(statusLen, strWidth(line));
    }

    function printList() {
      if (inPlace) {
        renderedLines = 0;
        write('\n');
        redraw();
        return;
      }
      clearStatus();
      write(`------ ${t('ui.headerAll', { sort: sortLabel(sort), model: modelLabel(cfg.model), n: rows.length })} ------\n`);
      if (!rows.length) write(`${t('ui.noMatch')}\n`);
      rows.forEach((s, i) => {
        const line = `${i === cursor ? '>' : ' '}${String(i + 1).padStart(3)}. ${s.alive ? '*' : '-'} ${s.projectName}  ${s.cwd ?? t('ui.cwdUnknown')}  ${relTime(s.mtimeMs)}  ${s.id.slice(0, 8)}`;
        write(truncateAscii(line, widthOf()) + '\n');
      });
      showStatus();
    }

    function move(delta) {
      if (!rows.length) return;
      cursor = Math.max(0, Math.min(rows.length - 1, cursor + delta));
      ensureVisible();
      showStatus();
    }

    function handleKey(key) {
      if (ended || busy) return;
      switch (key) {
        case 'up': move(-1); break;
        case 'down': move(1); break;
        case 'enter': open(rows[cursor]); break;
        case 'escape': quit(); break;
        case 'left': case 'right': case 'other': break;
      }
    }

    function quit() {
      if (ended) return;
      ended = true;
      if (escTimer) clearTimeout(escTimer);
      if (inPlace) {
        write('\n');
        renderedLines = 0;
      } else {
        clearStatus();
        write('\n');
      }
      detach();
      resolve();
    }

    function attach() {
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.on('data', onData);
    }

    function detach() {
      process.stdin.removeListener('data', onData);
      try {
        process.stdin.setRawMode(false);
      } catch {
        // 流已关闭时忽略
      }
      process.stdin.pause();
    }

    async function open(session) {
      if (busy || !session) return;
      busy = true;
      detach();
      if (inPlace) {
        write('\n');
        renderedLines = 0;
      } else {
        clearStatus();
        write('\n');
      }
      await launch(cfg, session);
      try {
        sessions = await scanSessions(cfg.projectsDir);
        await applyAliveStatus(sessions, cfg.sessionsDir);
      } catch (err) {
        console.error(err.message ?? err);
      }
      sorted = sortSessions(sessions, sort);
      rows = sorted;
      cursor = Math.min(cursor, Math.max(0, rows.length - 1));
      attach();
      printList();
      busy = false;
    }

    function onData(chunk) {
      pending += decoder.write(chunk);
      pump();
    }

    function pump() {
      while (pending.length) {
        const ch = pending[0];
        if (ch === '\x1b') {
          const arrow = pending.match(/^\x1b\[(A|B)/);
          if (arrow) {
            pending = pending.slice(arrow[0].length);
            handleKey(arrow[1] === 'A' ? 'up' : 'down');
            continue;
          }
          const csiU = pending.match(/^\x1b\[(\d+);(\d+)u/);
          if (csiU) {
            pending = pending.slice(csiU[0].length);
            if (Number(csiU[1]) === 13 && (Number(csiU[2]) & 4)) handleKey('ctrl-enter');
            continue;
          }
          const csi = pending.match(/^\x1b\[[0-9;?]*[A-Za-z]/);
          if (csi) {
            pending = pending.slice(csi[0].length);
            continue;
          }
          if (pending.length === 1) {
            if (!escTimer) {
              escTimer = setTimeout(() => {
                escTimer = null;
                if (pending === '\x1b') {
                  pending = '';
                  handleKey('escape');
                } else {
                  pump();
                }
              }, 40);
            }
            return;
          }
          pending = pending.slice(1);
          continue;
        }
        if (ch === '\x00' || ch.codePointAt(0) === 0xfffd) {
          if (pending.length < 2) return;
          const code = pending[1];
          pending = pending.slice(2);
          handleKey({ H: 'up', P: 'down' }[code] ?? 'other');
          continue;
        }
        if (ch === '\r' || ch === '\n') {
          pending = pending.slice(1);
          handleKey('enter');
          continue;
        }
        if (ch === '\x03') {
          pending = pending.slice(1);
          quit();
          continue;
        }
        const cp = String.fromCodePoint(pending.codePointAt(0));
        pending = pending.slice(cp.length);
        handleKey(cp);
      }
    }

    printList();
    attach();
  });
}

function printHelp() {
  console.log(t('help.text'));
}

// ---------- 交互界面 ----------

function computeLayout(width) {
  const fixed = COLUMNS.filter((c) => !c.flex).reduce((n, c) => n + c.width, 0);
  const flexWidth = Math.max(10, width - LEFT - fixed - GAP * (COLUMNS.length - 1));
  let x = LEFT;
  const cells = COLUMNS.map((c) => {
    const w = c.flex ? flexWidth : c.width;
    const cell = { key: c.key, labelKey: c.labelKey, width: w, x };
    x += w + GAP;
    return cell;
  });
  return { cells };
}

function sessionCell(s, key) {
  switch (key) {
    case 'name': return s.projectName ?? '';
    case 'path': return s.cwd ?? t('ui.unknownCwd');
    case 'time': return relTime(s.mtimeMs);
    case 'id': return s.id.slice(0, 8);
    default: return '';
  }
}

const RESET_FG = '\x1b[22;39m';
const SELECTED_BG = '\x1b[48;5;240m';
const CHECKED_BG = '\x1b[48;5;238m';

// 只复位前景色/亮度，保留选中行背景色
function fg(code, text) {
  return COLORS ? `\x1b[${code}m${text}${RESET_FG}` : text;
}

function timeColor(ms) {
  const age = Date.now() - ms;
  if (age < 3_600_000) return 32;
  if (age < 86_400_000) return 33;
  return 2;
}

function renderHeader(cells, sort) {
  const parts = cells.map((c) => {
    const active = sort.mode === c.key;
    const marker = active ? (sort.order === 'asc' ? ' ↑' : ' ↓') : '';
    const text = padEndW(truncate(t(c.labelKey) + marker, c.width), c.width);
    if (!COLORS) return text;
    return active ? `\x1b[1m\x1b[36m${text}\x1b[0m` : `\x1b[1m${text}\x1b[0m`;
  });
  return ' '.repeat(LEFT) + parts.join(' '.repeat(GAP));
}

function renderRow(cells, s, selected, width) {
  const parts = cells.map((c) => {
    const raw = sessionCell(s, c.key);
    if (c.key === 'name') {
      const label = truncate(raw, Math.max(1, c.width - 2));
      const pad = ' '.repeat(Math.max(0, c.width - strWidth(label) - 2));
      const dot = s.alive === undefined ? fg(2, '●') : fg(s.alive ? 32 : 31, '●');
      return fg(36, label) + ' ' + dot + pad;
    }
    const shown = truncate(raw, c.width);
    const pad = ' '.repeat(Math.max(0, c.width - strWidth(shown)));
    if (c.key === 'time') return fg(timeColor(s.mtimeMs), shown) + pad;
    return fg(2, shown) + pad;
  });
  const used = LEFT + cells.reduce((n, c) => n + c.width, 0) + GAP * (cells.length - 1);
  const mark = selected ? '>' : ' ';
  const boxPlain = s.checked ? '[x]' : '[ ]';
  const box = COLORS ? (s.checked ? fg(32, boxPlain) : fg(2, boxPlain)) : boxPlain;
  const line = `${mark}${box} ` + parts.join(' '.repeat(GAP)) + ' '.repeat(Math.max(0, width - used));
  if (selected && COLORS) return SELECTED_BG + line + '\x1b[0m';
  if (s.checked && COLORS) return CHECKED_BG + line + '\x1b[0m';
  return line;
}

function runTui(cfg, initialSessions, initialSort, caps) {
  return new Promise((resolve) => {
    let sessions = initialSessions;
    let sort = initialSort;
    let sorted = sortSessions(sessions, sort);
    let filtered = sorted;
    let cursor = 0;
    let top = 0;
    let viewH = 1;
    let layout = computeLayout(100);
    let busy = false;
    let ended = false;
    let attached = false;
    let aliveRefreshing = false;
    let aliveTimer = null;
    let lastClick = { index: -1, at: 0 };
    let lastCtrlClick = { index: -1, at: 0 };
    let modelChips = [];
    const decoder = new StringDecoder('utf8');
    let pending = '';
    let escTimer = null;

    const enableScreen = () => process.stdout.write('\x1b[?1049h\x1b[?25l' + (caps.mouse ? '\x1b[?1000h\x1b[?1006h' : ''));
    const disableScreen = () => process.stdout.write((caps.mouse ? '\x1b[?1000l\x1b[?1006l' : '') + '\x1b[?25h\x1b[?1049l');

    function attach() {
      attached = true;
      enableScreen();
      process.stdout.on('resize', onResize);
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.on('data', onData);
      render();
    }

    function detach() {
      attached = false;
      process.stdin.removeListener('data', onData);
      process.stdout.removeListener('resize', onResize);
      try {
        process.stdin.setRawMode(false);
      } catch {
        // 流已关闭时忽略
      }
      process.stdin.pause();
      disableScreen();
    }

    function quit() {
      if (ended) return;
      ended = true;
      if (escTimer) clearTimeout(escTimer);
      clearInterval(aliveTimer);
      detach();
      resolve();
    }

    async function refreshAlive() {
      if (ended || aliveRefreshing) return;
      aliveRefreshing = true;
      try {
        const changed = await applyAliveStatus(sessions, cfg.sessionsDir);
        if (changed && attached && !ended) render();
      } finally {
        aliveRefreshing = false;
      }
    }

    function onResize() {
      render();
    }

    function onData(chunk) {
      pending += decoder.write(chunk);
      pump();
    }

    function pump() {
      while (pending.length) {
        const ch = pending[0];
        if (ch === '\x1b') {
          const mouse = pending.match(/^\x1b\[<(\d+);(\d+);(\d+)([Mm])/);
          if (mouse) {
            pending = pending.slice(mouse[0].length);
            onMouse(Number(mouse[1]), Number(mouse[2]) - 1, Number(mouse[3]) - 1, mouse[4] === 'M');
            continue;
          }
          const arrow = pending.match(/^\x1b\[(A|B)/);
          if (arrow) {
            pending = pending.slice(arrow[0].length);
            handleKey(arrow[1] === 'A' ? 'up' : 'down');
            continue;
          }
          const csiU = pending.match(/^\x1b\[(\d+);(\d+)u/);
          if (csiU) {
            pending = pending.slice(csiU[0].length);
            if (Number(csiU[1]) === 13 && (Number(csiU[2]) & 4)) handleKey('ctrl-enter');
            continue;
          }
          const csi = pending.match(/^\x1b\[[0-9;?]*[A-Za-z]/);
          if (csi) {
            pending = pending.slice(csi[0].length);
            continue;
          }
          if (pending.length === 1) {
            if (!escTimer) {
              escTimer = setTimeout(() => {
                escTimer = null;
                if (pending === '\x1b') {
                  pending = '';
                  handleKey('escape');
                } else {
                  pump();
                }
              }, 40);
            }
            return;
          }
          pending = pending.slice(1);
          continue;
        }
        // 0xE0 不是合法 UTF-8，解码后是 U+FFFD
        if (ch.codePointAt(0) === 0xfffd) {
          if (pending.length < 2) return;
          const code = pending[1];
          pending = pending.slice(2);
          handleKey({ H: 'up', P: 'down' }[code] ?? 'other');
          continue;
        }
        // 老式 Windows 控制台的按键是 \x00 / \xe0 + 扫描码，不是 ANSI 序列
        // 0xE0 不是合法 UTF-8，解码后会变成替换字符，这里一并识别
        if (ch === '\x00' || ch === '\xe0' || ch === '�') {
          if (pending.length < 2) return;
          const code = pending[1];
          pending = pending.slice(2);
          handleKey({ H: 'up', P: 'down' }[code] ?? 'other');
          continue;
        }
        if (ch === '\r' || ch === '\n') {
          pending = pending.slice(1);
          handleKey('enter');
          continue;
        }
        if (ch === '\x03') {
          pending = pending.slice(1);
          handleKey('escape');
          continue;
        }
        const cp = String.fromCodePoint(pending.codePointAt(0));
        pending = pending.slice(cp.length);
        handleKey(cp);
      }
    }

    function onMouse(code, x, y, press) {
      if (!press) return;
      if (code & 64) {
        if ((code & 3) === 0) move(-3);
        else move(3);
        return;
      }
      if ((code & 3) !== 0 || (code & 32)) return;
      const ctrl = Boolean(code & 16);
      if (y === 1) {
        for (const chip of modelChips) {
          if (x >= chip.x && x < chip.x + chip.width) {
            cfg.model = chip.model;
            render();
            return;
          }
        }
        return;
      }
      if (y === 2) {
        for (const c of layout.cells) {
          if (x >= c.x && x < c.x + c.width) {
            clickHeader(c.key);
            return;
          }
        }
        return;
      }
      if (y >= LIST_START && y < LIST_START + viewH) {
        const idx = top + (y - LIST_START);
        if (idx >= filtered.length) return;
        if (ctrl) {
          const now = Date.now();
          if (lastCtrlClick.index === idx && now - lastCtrlClick.at < 450) {
            lastCtrlClick = { index: -1, at: 0 };
            toggleChecked(idx); // 撤销第一次点击的切换
            openChecked();
            return;
          }
          lastCtrlClick = { index: idx, at: now };
          toggleChecked(idx);
          cursor = idx;
          render();
          return;
        }
        const now = Date.now();
        if (lastClick.index === idx && now - lastClick.at < 450) {
          lastClick = { index: -1, at: 0 };
          open(filtered[idx]);
          return;
        }
        lastClick = { index: idx, at: now };
        cursor = idx;
        render();
      }
    }

    function checkedTargets() {
      return sessions.filter((s) => s.checked);
    }

    function toggleChecked(idx) {
      const s = filtered[idx];
      if (!s) return;
      s.checked = !s.checked;
      saveSelection(cfg.stateFile, sessions);
    }

    function openChecked() {
      if (busy || ended) return;
      const targets = checkedTargets();
      if (!targets.length) return;
      launchMulti(cfg, targets);
      render();
    }

    function setSort(next) {
      sort = next;
      sorted = sortSessions(sessions, sort);
      filtered = sorted;
      cursor = 0;
      top = 0;
      lastClick = { index: -1, at: 0 };
      render();
    }

    function clickHeader(key) {
      setSort(sort.mode === key
        ? { mode: key, order: sort.order === 'asc' ? 'desc' : 'asc' }
        : normalizeSort(key));
    }

    function move(delta) {
      if (!filtered.length) return;
      cursor = Math.max(0, Math.min(filtered.length - 1, cursor + delta));
      render();
    }

    function handleKey(key) {
      if (ended || busy) return;
      switch (key) {
        case 'up': move(-1); break;
        case 'down': move(1); break;
        case 'enter': open(filtered[cursor]); break;
        case 'escape': quit(); break;
        case 'ctrl-enter': openChecked(); break;
        case 'left': case 'right': case 'other': break;
      }
    }

    function render() {
      if (ended) return;
      const width = process.stdout.columns || 100;
      const height = Math.max(8, process.stdout.rows || 30);
      if (width < 60) {
        process.stdout.write(`\x1b[H\x1b[J${t('ui.narrow', { width })}\x1b[K`);
        return;
      }
      layout = computeLayout(width);
      viewH = Math.max(1, height - 6);

      if (cursor < top) top = cursor;
      if (cursor >= top + viewH) top = cursor - viewH + 1;
      top = Math.max(0, Math.min(top, Math.max(0, filtered.length - viewH)));

      const checkedN = sessions.filter((s) => s.checked).length;
      const title = truncate(t('ui.title', { n: sessions.length }) + (checkedN ? t('ui.selected', { n: checkedN }) : ''), width);
      const meta = t('ui.meta', { sort: sortLabel(sort), model: modelLabel(cfg.model), dir: cfg.projectsDir });
      const metaRoom = width - strWidth(title);
      const titleLine = (COLORS ? `\x1b[1m\x1b[36m${title}\x1b[0m` : title)
        + (metaRoom > 6 ? dim(truncate(meta, metaRoom)) : '');

      let sx = 0;
      let modelLine = '';
      const add = (plain, styled) => {
        modelLine += styled === undefined ? plain : styled;
        sx += strWidth(plain);
      };
      const modelLabelText = ` ${t('ui.model')}: `;
      add(modelLabelText, dim(modelLabelText));
      modelChips = [];
      for (const choice of MODEL_CHOICES) {
        const label = `[${choice.label}]`;
        const active = (cfg.model ?? null) === choice.value;
        const shown = active && !COLORS ? `*${label}` : label;
        if (sx + strWidth(shown) + 1 > width - 1) break;
        const styled = !COLORS ? shown : (active ? `\x1b[7m${label}\x1b[0m` : dim(label));
        modelChips.push({ model: choice.value, x: sx, width: strWidth(shown) });
        add(shown, styled);
        add(' ', ' ');
      }

      const lines = [];
      lines.push(titleLine);
      lines.push(modelLine);
      lines.push(renderHeader(layout.cells, sort));
      lines.push(dim(' ' + '─'.repeat(Math.max(0, width - 1))));
      for (let i = 0; i < viewH; i++) {
        const idx = top + i;
        lines.push(idx < filtered.length ? renderRow(layout.cells, filtered[idx], idx === cursor, width) : '');
      }
      const bracket = (keys) => keys.map((k) => `[${t(k)}]`).join(' ');
      const hint1 = caps.mouse
        ? bracket(['hint.move', 'hint.openDbl', 'hint.check', 'hint.batch'])
        : bracket(['hint.move', 'hint.open']);
      const hint2 = caps.mouse
        ? bracket(['hint.headerSort', 'hint.modelClick', 'hint.wheel', 'hint.exit'])
        : bracket(['hint.exit']);
      const legend = (COLORS ? '\x1b[32m●\x1b[0m' : '*') + dim(` ${t('ui.alive')}  `)
        + (COLORS ? '\x1b[31m●\x1b[0m' : '-') + dim(` ${t('ui.dead')}  `);
      lines.push(legend + dim(truncate(hint1, Math.max(0, width - 24))));
      lines.push(dim(truncate(hint2, width)));

      process.stdout.write('\x1b[H' + lines.map((l) => l + '\x1b[K').join('\r\n') + '\x1b[J');
    }

    async function open(session) {
      if (busy || !session) return;
      busy = true;
      detach();
      await launch(cfg, session);
      console.log(dim(t('ui.refreshing')));
      try {
        sessions = await scanSessions(cfg.projectsDir);
        const selected = loadSelection(cfg.stateFile);
        for (const s of sessions) s.checked = selected.has(s.id);
        sorted = sortSessions(sessions, sort);
      } catch (err) {
        console.error(err.message ?? err);
      }
      filtered = sorted;
      cursor = Math.min(cursor, Math.max(0, filtered.length - 1));
      busy = false;
      attach();
      refreshAlive();
    }

    aliveTimer = setInterval(refreshAlive, 2000);
    aliveTimer.unref?.();
    attach();
    refreshAlive();
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    setLang(args.lang ?? detectLang());
    printHelp();
    return;
  }
  const cfg = await loadConfig(args.config);
  cfg.lang = initLanguage(args, cfg, readState(cfg.stateFile).lang);
  MODEL_CHOICES = loadModelChoices();
  const initialSort = normalizeSort(
    args.sort ?? cfg.sort,
    args.order ?? (args.sort ? undefined : cfg.order),
  );
  const sessions = sortSessions(await scanSessions(cfg.projectsDir), initialSort);
  if (!fs.existsSync(cfg.sessionsDir)) {
    console.warn(t('warn.sessionsMissing', { dir: cfg.sessionsDir }));
  }
  const savedSelection = loadSelection(cfg.stateFile);
  for (const s of sessions) s.checked = savedSelection.has(s.id);
  if (!sessions.length) {
    console.log(t('error.noSessions', { dir: cfg.projectsDir }));
    return;
  }
  if (args.list) {
    await applyAliveStatus(sessions, cfg.sessionsDir);
    printPlain(sessions);
    return;
  }
  if (args.json) {
    await applyAliveStatus(sessions, cfg.sessionsDir);
    console.log(JSON.stringify(sessions.map(({ id, cwd, projectName, mtimeMs, file, alive }) => ({ id, alive: Boolean(alive), cwd, projectName, mtimeMs, file })), null, 2));
    return;
  }
  if (args.open) {
    const q = args.open.toLowerCase();
    const hits = sessions.filter((s) => s.id.toLowerCase().startsWith(q));
    if (!hits.length) throw new Error(t('error.openNone', { prefix: args.open }));
    if (hits.length > 1) throw new Error(t('error.openMultiple', { prefix: args.open, list: hits.map((s) => `  ${s.id}  ${s.projectName}  ${s.cwd ?? ''}`).join('\n') }));
    process.exitCode = await launch(cfg, hits[0]);
    return;
  }
  const caps = detectCapabilities(args);
  if (!caps.tty) {
    await applyAliveStatus(sessions, cfg.sessionsDir);
    printPlain(sessions);
    console.log(`\n${t('ui.nonTty')}`);
    return;
  }
  const cols = process.stdout.columns || 100;
  const rows = process.stdout.rows || 30;
  const tooSmall = cols < 60 || rows < 10;
  if (args.plain || !caps.ansi || tooSmall) {
    if (!args.plain) {
      if (!caps.ansi) console.log(t('ui.degradedAnsi', { keys: t('ui.plainKeys') }));
      else if (tooSmall) console.log(t('ui.degradedSmall', { cols, rows, keys: t('ui.plainKeys') }));
    }
    await applyAliveStatus(sessions, cfg.sessionsDir);
    await runPlain(cfg, sessions, initialSort, caps);
    return;
  }
  COLORS = caps.color;
  await runTui(cfg, sessions, initialSort, caps);
}

main().catch((err) => {
  process.stdout.write('\x1b[?1000l\x1b[?1006l\x1b[?25h\x1b[?1049l');
  console.error(err.message ?? err);
  process.exit(1);
});