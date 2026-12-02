#!/usr/bin/env node
import { main } from './main.js';

main().catch((err) => {
  process.stdout.write('\x1b[?1000l\x1b[?1006l\x1b[?25h\x1b[?1049l');
  console.error(err.message ?? err);
  process.exit(1);
});
