import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

const server = spawn(
  path.join(rootDir, 'server/node_modules/.bin/tsx'),
  ['watch', 'src/index.ts'],
  { cwd: path.join(rootDir, 'server'), stdio: 'inherit' }
);

const web = spawn(
  path.join(rootDir, 'web/node_modules/.bin/vite'),
  ['--port', '5173'],
  { cwd: path.join(rootDir, 'web'), stdio: 'inherit' }
);

function shutdown() {
  server.kill('SIGTERM');
  web.kill('SIGTERM');
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.on('exit', (code) => {
  if (code !== null && code !== 0) process.exitCode = code;
  web.kill('SIGTERM');
});

web.on('exit', (code) => {
  if (code !== null && code !== 0) process.exitCode = code;
  server.kill('SIGTERM');
});
