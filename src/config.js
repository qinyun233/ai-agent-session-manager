import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { t, availableLangs } from './i18n.js';
import { normalizeSort } from './sessions.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export const DEFAULT_CONFIG = {
  projectsDir: '~/.claude/projects',
  sessionsDir: '~/.claude/sessions',
  command: process.platform === 'win32'
    ? 'start "" claude --resume {sessionId}'
    : 'claude --resume {sessionId}',
  multiCommand: process.platform === 'win32'
    ? 'start "" claude --resume {sessionId}'
    : 'claude --resume {sessionId}',
  stateFile: '~/.claude/agent-sm-state.json',
  sort: 'time',
  order: null,
};

export function parseArgs(argv) {
  const args = {
    list: false, json: false, help: false, version: false, config: null,
    open: null, sort: null, order: null, lang: null, plain: false, tui: false, mouse: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--lang') args.lang = argv[++i] ?? null;
    else if (a.startsWith('--lang=')) args.lang = a.slice('--lang='.length);
    else if (a === '--list') args.list = true;
    else if (a === '--json') args.json = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--version' || a === '-v') args.version = true;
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

export async function loadConfig(configPath) {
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
