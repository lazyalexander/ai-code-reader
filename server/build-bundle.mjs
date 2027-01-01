import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = path.dirname(fileURLToPath(import.meta.url));
const bundleDir = path.join(serverDir, 'bundle');

const serverRequire = createRequire(import.meta.url);
let esbuild;
try {
  esbuild = serverRequire('esbuild');
} catch {
  // Fallback when package manager nests esbuild inside tsx
  const tsxPkgPath = serverRequire.resolve('tsx');
  esbuild = createRequire(tsxPkgPath)('esbuild');
}

fs.rmSync(bundleDir, { recursive: true, force: true });
fs.mkdirSync(path.join(bundleDir, 'scripts'), { recursive: true });

for (const [entry, outName] of [
  ['src/index.ts', 'server.mjs'],
  ['src/mcpBridge.ts', 'gloss-mcp.mjs'],
]) {
  await esbuild.build({
    entryPoints: [path.join(serverDir, entry)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: path.join(bundleDir, outName),
    external: ['node:*'],
    banner: {
      js: 'import { createRequire as __codereaderRequire } from "node:module"; const require = __codereaderRequire(import.meta.url);',
    },
    logLevel: 'info',
  });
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
