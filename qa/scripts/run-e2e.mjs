import { spawnSync } from 'node:child_process';
import { startDev, waitUp } from './devserver.mjs';
const dev = startDev();
let code = 1;
try {
  await waitUp();
  code = spawnSync('npx', ['cypress', 'run', '--config-file', 'cypress.config.cjs', '--browser', 'electron', ...process.argv.slice(2)], { stdio: 'inherit' }).status ?? 1;
} finally { dev.kill(); }
process.exit(code);
