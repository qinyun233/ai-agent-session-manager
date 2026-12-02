// 识别终端能力：是否交互、是否支持 ANSI、是否能接收鼠标事件
export function detectCapabilities(args) {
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
