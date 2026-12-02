import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { promisify } from 'node:util';
import { t } from './i18n.js';

const execFileAsync = promisify(execFile);

export const SORT_MODES = ['time', 'name', 'path', 'id'];

export function normalizeSort(mode, order) {
  const m = String(mode ?? 'time').toLowerCase();
  if (!SORT_MODES.includes(m)) throw new Error(t('error.sortMode', { modes: SORT_MODES.join('/'), mode }));
  const o = order == null ? null : String(order).toLowerCase();
  if (o != null && o !== 'asc' && o !== 'desc') throw new Error(t('error.sortOrder', { order }));
  return { mode: m, order: o ?? (m === 'time' ? 'desc' : 'asc') };
}

export function sortLabel({ mode, order }) {
  return `${t(`sort.${mode}`)}${order === 'asc' ? '↑' : '↓'}`;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function sortSessions(sessions, { mode, order }) {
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

export async function scanSessions(projectsDir) {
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

export async function applyAliveStatus(sessions, sessionsDir) {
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

export function readState(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

export function writeState(file, patch) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ ...readState(file), ...patch }, null, 2)}\n`);
  } catch {
    // 状态保存失败不影响使用
  }
}

export function loadSelection(file) {
  const data = readState(file);
  return new Set(Array.isArray(data.selected) ? data.selected.map(String) : []);
}

export function saveSelection(file, sessions) {
  writeState(file, { selected: sessions.filter((s) => s.checked).map((s) => s.id) });
}
