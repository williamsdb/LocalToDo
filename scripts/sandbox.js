import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = mkdtempSync(join(tmpdir(), 'localtodo-sandbox-'));
const server = fileURLToPath(new URL('../server.js', import.meta.url));
let stopped = false;

function cleanup() {
  rmSync(directory, { recursive: true, force: true });
}

const child = spawn(process.execPath, [server], {
  env: { ...process.env, HOST: '127.0.0.1', PORT: '0', DATA_DIR: directory },
  stdio: 'inherit'
});

function stop() {
  if (stopped) return;
  stopped = true;
  child.kill('SIGTERM');
}

process.once('SIGINT', stop);
process.once('SIGTERM', stop);
process.once('SIGHUP', stop);

child.once('error', error => {
  console.error(error.message);
  process.exitCode = 1;
});
child.once('close', (code, signal) => {
  cleanup();
  console.log('LocalToDo sandbox database removed.');
  process.exitCode = stopped || signal === 'SIGINT' ? 0 : code ?? 1;
});
