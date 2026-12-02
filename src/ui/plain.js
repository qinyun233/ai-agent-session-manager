import { StringDecoder } from 'node:string_decoder';
import { t } from '../i18n.js';
import { isWide, strWidth, relTime } from '../format.js';
import { sortSessions, sortLabel } from '../sessions.js';
import { launchAndExit, modelLabel } from '../commands.js';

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

export async function runPlain(cfg, initialSessions, initialSort, caps, choices) {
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
      const header = t('ui.headerPos', {
        sort: sortLabel(sort),
        model: modelLabel(choices, cfg.model),
        pos: rows.length ? cursor + 1 : 0,
        total: rows.length,
      });
      const lines = [truncateAscii(`------ ${header} ------`, width)];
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
      const header = t('ui.headerAll', {
        sort: sortLabel(sort),
        model: modelLabel(choices, cfg.model),
        n: rows.length,
      });
      write(`------ ${header} ------\n`);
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

    function open(session) {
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
      launchAndExit(cfg, session);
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
