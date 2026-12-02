import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

export function availableLangs() {
  try {
    return fs.readdirSync(LOCALES_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
  } catch {
    return ['zh'];
  }
}

export function setLang(lang) {
  const data = readLocale(lang);
  T = data ?? readLocale('zh') ?? {};
  return data ? lang : 'zh';
}

export function detectLang() {
  const env = process.env;
  const raw = env.AGENT_SM_LANG || env.LC_ALL || env.LANG || '';
  if (/^zh/i.test(raw)) return 'zh';
  if (/^en/i.test(raw)) return 'en';
  const loc = Intl.DateTimeFormat().resolvedOptions().locale || '';
  return /^zh/i.test(loc) ? 'zh' : 'en';
}

export function t(key, vars) {
  let v = T;
  for (const part of key.split('.')) {
    v = v?.[part];
    if (v == null) return key;
  }
  if (typeof v !== 'string') return key;
  return v.replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? String(vars[k]) : m));
}

export function initLanguage(args, cfg, persistedLang) {
  const requested = args.lang ?? persistedLang ?? cfg.lang ?? detectLang();
  const langs = availableLangs();
  if (requested && !langs.includes(requested)) {
    setLang('zh');
    console.warn(t('warn.unknownLang', { lang: requested }));
    return 'zh';
  }
  return setLang(requested);
}

setLang('zh');
