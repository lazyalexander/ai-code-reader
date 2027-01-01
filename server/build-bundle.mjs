import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = path.dirname(fileURLToPath(import.meta.url));
const bundleDir = path.join(serverDir, 'bundle');
const esbuildBin = path.join(
  serverDir,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild'
);

fs.rmSync(bundleDir, { recursive: true, force: true });
fs.mkdirSync(path.join(bundleDir, 'scripts'), { recursive: true });

for (const [entry, outName] of [
  ['src/index.ts', 'server.mjs'],
  ['src/mcpBridge.ts', 'gloss-mcp.mjs'],
]) {
  execFileSync(
    esbuildBin,
    [
      path.join(serverDir, entry),
      '--bundle',
      '--platform=node',
      '--format=esm',
      `--outfile=${path.join(bundleDir, outName)}`,
      '--external:node:*',
      '--banner:js=import { createRequire as __codereaderRequire } from "node:module"; const require = __codereaderRequire(import.meta.url);',
    ],
    { stdio: 'inherit', shell: process.platform === 'win32' }
  );
}

fs.copyFileSync(
  path.join(serverDir, 'scripts/py_dep_graph.py'),
  path.join(bundleDir, 'scripts/py_dep_graph.py')
);

const pyrightSrc = path.join(serverDir, 'node_modules/pyright');
const pyrightDest = path.join(bundleDir, 'pyright');
if (fs.existsSync(pyrightSrc)) {
  fs.cpSync(pyrightSrc, pyrightDest, {
    recursive: true,
    dereference: true,
    filter: (src) => !src.endsWith('.map'),
  });
}

console.log(`[build-bundle] Ready at ${bundleDir}`);
