// Starts the real Vite dev server on port 5199 with FAKE backend/Supabase URLs so nothing live can be reached.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const PORT = 5199;
export const URL_ = `http://127.0.0.1:${PORT}`;
export function startDev() {
  const child = spawn(path.join(root, 'node_modules/.bin/vite'), ['--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
    cwd: root, stdio: ['pipe', fs.openSync('/tmp/vite-run.log', 'w'), fs.openSync('/tmp/vite-run.log', 'a')], // open stdin: vite exits when stdin closes
    env: { ...process.env, BROWSER: 'none', VITE_SUPABASE_URL: 'http://127.0.0.1:54321', VITE_SUPABASE_ANON_KEY: 'qa-fake-anon-key', VITE_BACKEND_URL: 'http://127.0.0.1:3999' },
  });
  return child;
}
export async function waitUp(timeoutMs = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { const r = await fetch(URL_); if (r.ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('dev server did not start');
}
