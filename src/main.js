import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, loadConfig } from './config.js';
import { initLanguage, setLang, detectLang, t } from './i18n.js';
import {
  scanSessions, applyAliveStatus, loadSelection, readState, writeState,
  sortSessions, normalizeSort,
} from './sessions.js';
import { loadModelChoices, launch } from './commands.js';
import { detectCapabilities } from './terminal.js';
import { printPlain, printHelp } from './output.js';
import { setColors } from './format.js';
import { runTui } from './ui/tui.js';
import { runPlain } from './ui/plain.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

export async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.version) {
    console.log(`${pkg.name} ${pkg.version}`);
    return;
  }
  if (args.help) {
    setLang(args.lang ?? detectLang());
    printHelp();
    return;
  }

  const cfg = await loadConfig(args.config);
  cfg.lang = initLanguage(args, cfg, readState(cfg.stateFile).lang);
  if (args.lang) writeState(cfg.stateFile, { lang: cfg.lang });
  const choices = loadModelChoices();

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
    console.log(JSON.stringify(sessions.map(({ id, cwd, projectName, mtimeMs, file, alive }) => ({
      id, alive: Boolean(alive), cwd, projectName, mtimeMs, file,
    })), null, 2));
    return;
  }
  if (args.open) {
    const q = args.open.toLowerCase();
    const hits = sessions.filter((s) => s.id.toLowerCase().startsWith(q));
    if (!hits.length) throw new Error(t('error.openNone', { prefix: args.open }));
    if (hits.length > 1) {
      throw new Error(t('error.openMultiple', {
        prefix: args.open,
        list: hits.map((s) => `  ${s.id}  ${s.projectName}  ${s.cwd ?? ''}`).join('\n'),
      }));
    }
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
    await runPlain(cfg, sessions, initialSort, caps, choices);
    return;
  }

  setColors(caps.color);
  await runTui(cfg, sessions, initialSort, caps, choices);
}
