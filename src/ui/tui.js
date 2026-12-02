import { StringDecoder } from 'node:string_decoder';
import { t } from '../i18n.js';
import {
  dim, fg, truncate, padEndW, strWidth, relTime, timeColor, colorsEnabled,
  SELECTED_BG, CHECKED_BG,
} from '../format.js';
import { sortSessions, normalizeSort, sortLabel, applyAliveStatus, saveSelection } from '../sessions.js';
import { launchAndExit, launchMulti, modelLabel } from '../commands.js';

const COLUMNS = [
  { key: 'name', labelKey: 'col.project', width: 20 },
  { key: 'path', labelKey: 'col.cwd', flex: true },
  { key: 'time', labelKey: 'col.time', width: 10 },
  { key: 'id', labelKey: 'col.session', width: 8 },
];
const LEFT = 5;
const GAP = 2;
const LIST_START = 4;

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

function renderHeader(cells, sort) {
  const parts = cells.map((c) => {
    const active = sort.mode === c.key;
    const marker = active ? (sort.order === 'asc' ? ' ↑' : ' ↓') : '';
    const text = padEndW(truncate(t(c.labelKey) + marker, c.width), c.width);
    if (!colorsEnabled()) return text;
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
  const box = colorsEnabled() ? (s.checked ? fg(32, boxPlain) : fg(2, boxPlain)) : boxPlain;
  const line = `${mark}${box} ` + parts.join(' '.repeat(GAP)) + ' '.repeat(Math.max(0, width - used));
  if (selected && colorsEnabled()) return SELECTED_BG + line + '\x1b[0m';
  if (s.checked && colorsEnabled()) return CHECKED_BG + line + '\x1b[0m';
  return line;
}

export function runTui(cfg, initialSessions, initialSort, caps, choices) {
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
      if (!aliveTimer) {
        aliveTimer = setInterval(refreshAlive, 2000);
        aliveTimer.unref?.();
      }
      render();
    }

    function detach() {
      attached = false;
      if (aliveTimer) {
        clearInterval(aliveTimer);
        aliveTimer = null;
      }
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
        if (ch === '\x00') {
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

      const colored = colorsEnabled();
      const checkedN = sessions.filter((s) => s.checked).length;
      const title = truncate(t('ui.title', { n: sessions.length }) + (checkedN ? t('ui.selected', { n: checkedN }) : ''), width);
      const meta = t('ui.meta', { sort: sortLabel(sort), model: modelLabel(choices, cfg.model), dir: cfg.projectsDir });
      const metaRoom = width - strWidth(title);
      const titleLine = (colored ? `\x1b[1m\x1b[36m${title}\x1b[0m` : title)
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
      for (const choice of choices) {
        const label = `[${choice.label}]`;
        const active = (cfg.model ?? null) === choice.value;
        const shown = active && !colored ? `*${label}` : label;
        if (sx + strWidth(shown) + 1 > width - 1) break;
        const styled = !colored ? shown : (active ? `\x1b[7m${label}\x1b[0m` : dim(label));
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
      const legend = (colored ? '\x1b[32m●\x1b[0m' : '*') + dim(` ${t('ui.alive')}  `)
        + (colored ? '\x1b[31m●\x1b[0m' : '-') + dim(` ${t('ui.dead')}  `);
      lines.push(legend + dim(truncate(hint1, Math.max(0, width - 24))));
      lines.push(dim(truncate(hint2, width)));

      process.stdout.write('\x1b[H' + lines.map((l) => l + '\x1b[K').join('\r\n') + '\x1b[J');
    }

    function open(session) {
      if (busy || !session) return;
      busy = true;
      detach();
      launchAndExit(cfg, session);
    }

    attach();
    refreshAlive();
  });
}
