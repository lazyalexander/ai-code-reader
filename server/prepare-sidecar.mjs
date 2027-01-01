import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NODE_VERSION = process.env.GLOSS_NODE_VERSION || 'v22.24.0';
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const binariesDir = path.join(rootDir, 'src-tauri', 'binaries');

function detectHostTarget() {
  const platform = process.platform;
  const arch = process.arch;
  if (platform === 'darwin' && arch === 'arm64') {
    return {
      triple: 'aarch64-apple-darwin',
      nodePlatform: 'darwin-arm64',
      ext: '',
      archiveExt: 'tar.gz',
      isWindows: false,
    };
  }
  if (platform === 'darwin' && arch === 'x64') {
    return {
      triple: 'x86_64-apple-darwin',
      nodePlatform: 'darwin-x64',
      ext: '',
      archiveExt: 'tar.gz',
      isWindows: false,
    };
  }
  if (platform === 'linux' && arch === 'x64') {
    return {
      triple: 'x86_64-unknown-linux-gnu',
      nodePlatform: 'linux-x64',
      ext: '',
      archiveExt: 'tar.gz',
      isWindows: false,
    };
  }
  if (platform === 'linux' && arch === 'arm64') {
    return {
      triple: 'aarch64-unknown-linux-gnu',
      nodePlatform: 'linux-arm64',
      ext: '',
      archiveExt: 'tar.gz',
      isWindows: false,
    };
  }
  if (platform === 'win32' && arch === 'x64') {
    return {
      triple: 'x86_64-pc-windows-msvc',
      nodePlatform: 'win-x64',
      ext: '.exe',
      archiveExt: 'zip',
      isWindows: true,
    };
  }
  throw new Error(`Unsupported host platform for sidecar: ${platform}/${arch}`);
}

const target = detectHostTarget();
const outPath = path.join(binariesDir, `gloss-node-${target.triple}${target.ext}`);

if (fs.existsSync(outPath) && !process.argv.includes('--force')) {
  console.log(`[prepare-sidecar] Already present: ${outPath}`);
  process.exit(0);
}

const archiveName = `node-${NODE_VERSION}-${target.nodePlatform}.${target.archiveExt}`;
const baseUrl = `https://nodejs.org/dist/${NODE_VERSION}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gloss-sidecar-'));

try {
  const shasumPath = path.join(tmpDir, 'SHASUMS256.txt');
  const archivePath = path.join(tmpDir, archiveName);

  execFileSync('curl', ['-fsSL', `${baseUrl}/SHASUMS256.txt`, '-o', shasumPath], { stdio: 'inherit' });
  const shasums = fs.readFileSync(shasumPath, 'utf8');
  const expectedLine = shasums.split(/\r?\n/).find((line) => line.trim().endsWith(` ${archiveName}`));
  if (!expectedLine) {
    throw new Error(`Could not find ${archiveName} in SHASUMS256.txt`);
  }
  const expectedSha = expectedLine.trim().split(/\s+/)[0];

  console.log(`[prepare-sidecar] Downloading ${baseUrl}/${archiveName} ...`);
  execFileSync('curl', ['-fsSL', `${baseUrl}/${archiveName}`, '-o', archivePath], { stdio: 'inherit' });

  const actualSha = crypto.createHash('sha256').update(fs.readFileSync(archivePath)).digest('hex');
  if (actualSha !== expectedSha) {
    throw new Error(`SHA256 mismatch for ${archiveName}: expected ${expectedSha}, got ${actualSha}`);
  }

  fs.mkdirSync(binariesDir, { recursive: true });

  if (target.isWindows) {
    const extractDir = path.join(tmpDir, 'unzipped');
    fs.mkdirSync(extractDir, { recursive: true });
    try {
      // Built-in Windows 10/11 bsdtar handles .zip directly without PowerShell Archive module bugs
      execFileSync('tar', ['-xf', archivePath, '-C', extractDir], { stdio: 'inherit' });
    } catch {
      const qArchive = archivePath.replace(/'/g, "''");
      const qDest = extractDir.replace(/'/g, "''");
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${qArchive}', '${qDest}')`,
        ],
        { stdio: 'inherit' }
      );
    }
    const extractedBin = path.join(extractDir, `node-${NODE_VERSION}-${target.nodePlatform}`, 'node.exe');
    if (!fs.existsSync(extractedBin)) {
      throw new Error(`Expected extracted binary missing: ${extractedBin}`);
    }
    fs.copyFileSync(extractedBin, outPath);
  } else {
    const member = `node-${NODE_VERSION}-${target.nodePlatform}/bin/node`;
    const buf = execFileSync('tar', ['-xzOf', archivePath, member], { maxBuffer: 200 * 1024 * 1024 });
    fs.writeFileSync(outPath, buf);
    fs.chmodSync(outPath, 0o755);
  }

  console.log(`[prepare-sidecar] Installed ${outPath}`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
