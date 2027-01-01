import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface RuntimeDescriptor {
  app: 'gloss';
  pid: number;
  port: number;
  host: string;
  mcpUrl: string;
  ownedBy: string;
  updatedAt: string;
}

export function parsePortEnv(raw: string | undefined, fallback = 3456): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 0 || num > 65535) return fallback;
  return num;
}

export function defaultRuntimeFilePath(): string {
  const override = process.env.GLOSS_RUNTIME_FILE?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), '.codereader', 'runtime.json');
}

export function writeRuntimeDescriptor(filePath: string, info: RuntimeDescriptor): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(info, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

export function readRuntimeDescriptor(filePath: string): RuntimeDescriptor | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<RuntimeDescriptor>;
    if (
      parsed.app !== 'gloss' ||
      typeof parsed.pid !== 'number' ||
      typeof parsed.port !== 'number' ||
      typeof parsed.mcpUrl !== 'string'
    ) {
      return null;
    }
    return parsed as RuntimeDescriptor;
  } catch {
    return null;
  }
}

export function removeRuntimeDescriptorIfOwned(filePath: string, pid: number): boolean {
  const current = readRuntimeDescriptor(filePath);
  if (!current || current.pid !== pid) return false;
  try {
    fs.unlinkSync(filePath);
    return true;
  } catch {
    return false;
  }
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

export function resolveBundledResource(relativePaths: string[], moduleDir: string): string | null {
  const candidates: string[] = [];
  const resDir = process.env.GLOSS_RESOURCE_DIR?.trim();
  if (resDir) {
    for (const rel of relativePaths) {
      candidates.push(path.resolve(resDir, rel));
    }
  }
  for (const rel of relativePaths) {
    candidates.push(path.resolve(moduleDir, rel));
    candidates.push(path.resolve(moduleDir, '..', rel));
  }
  for (const cand of candidates) {
    if (fs.existsSync(cand)) return cand;
  }
  return null;
}

export function isJsEntrypoint(binPath: string): boolean {
  return /\.(?:[cm]?js)$/i.test(binPath.trim());
}
