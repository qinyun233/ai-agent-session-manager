import { t } from './i18n.js';

export const RESET_FG = '\x1b[22;39m';
export const SELECTED_BG = '\x1b[48;5;240m';
export const CHECKED_BG = '\x1b[48;5;238m';

let COLORS = true;

export function setColors(enabled) {
  COLORS = enabled;
}

export function colorsEnabled() {
  return COLORS;
}

export function dim(s) {
  return COLORS ? `\x1b[2m${s}\x1b[0m` : s;
}

// 只复位前景色/亮度，保留选中行背景色
export function fg(code, text) {
  return COLORS ? `\x1b[${code}m${text}${RESET_FG}` : text;
}

export function isWide(cp) {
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

export function strWidth(s) {
  let w = 0;
  for (const ch of s) w += isWide(ch.codePointAt(0)) ? 2 : 1;
  return w;
}

export function truncate(s, width) {
  let w = 0;
  let out = '';
  for (const ch of s) {
    const cw = isWide(ch.codePointAt(0)) ? 2 : 1;
    if (w + cw > width) return w + 1 <= width ? out + '…' : out;
    w += cw;
    out += ch;
  }
  return s;
}

export function padEndW(s, width) {
  return s + ' '.repeat(Math.max(0, width - strWidth(s)));
}

export function timeColor(ms) {
  const age = Date.now() - ms;
  if (age < 3_600_000) return 32;
  if (age < 86_400_000) return 33;
  return 2;
}

export function relTime(ms) {
  const d = Date.now() - ms;
  if (d < 60_000) return t('time.justNow');
  if (d < 3_600_000) return t('time.minutes', { n: Math.floor(d / 60_000) });
  if (d < 86_400_000) return t('time.hours', { n: Math.floor(d / 3_600_000) });
  if (d < 30 * 86_400_000) return t('time.days', { n: Math.floor(d / 86_400_000) });
  return new Date(ms).toISOString().slice(5, 10).replace('-', '/');
}
