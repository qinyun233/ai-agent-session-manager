import { t } from './i18n.js';

export function printPlain(sessions) {
  console.log([t('col.project'), t('col.status'), t('col.cwd'), t('col.time'), t('col.id')].join('\t'));
  for (const s of sessions) {
    console.log([
      s.projectName,
      s.alive ? t('ui.alivePlain') : t('ui.deadPlain'),
      s.cwd ?? t('ui.unknownCwd'),
      new Date(s.mtimeMs).toLocaleString(),
      s.id,
    ].join('\t'));
  }
}

export function printHelp() {
  console.log(t('help.text'));
}
