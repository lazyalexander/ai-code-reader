import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GitHeadInfo, Project, ProjectAttachmentFile, WorkspaceRepo } from './types.js';

export type { GitHeadInfo };

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  'dist',
  'build',
  '.next',
  '.turbo',
]);

export interface TreeEntry {
  name: string;
  path: string;
  type: 'file' | 'dir';
  children?: TreeEntry[];
}

export function findRgBin(): string {
  if (process.env.RG_BIN && fs.existsSync(process.env.RG_BIN)) return process.env.RG_BIN;
  const binName = process.platform === 'win32' ? 'rg.exe' : 'rg';
  const home = os.homedir();
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(home, '.cargo', 'bin', binName),
          path.join(home, 'scoop', 'shims', binName),
          'C:\\ProgramData\\chocolatey\\bin\\rg.exe',
        ]
      : [
          path.join(home, '.local', 'bin', binName),
          path.join(home, '.cargo', 'bin', binName),
          '/opt/homebrew/bin/rg',
          '/usr/local/bin/rg',
          '/usr/bin/rg',
        ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return binName;
}

export function parseRgLineMatch(
  rawLine: string,
  rootPath: string
): { filePath: string; line: number; text: string } | null {
  const m = /^(.*?):(\d+):(.*)$/.exec(rawLine);
  if (!m) return null;
  const rawFile = m[1];
  const lineNum = Number(m[2]);
  if (!rawFile || !Number.isInteger(lineNum) || lineNum < 1) return null;
  const isWinAbs = /^[A-Za-z]:[\\/]/.test(rawFile) || /^\\\\/.test(rawFile);
  const rel = isWinAbs
    ? path.win32.relative(path.win32.resolve(rootPath), rawFile)
    : path.isAbsolute(rawFile)
    ? path.relative(path.resolve(rootPath), rawFile)
    : rawFile;
  const filePath = rel.replace(/^\.[\\/]+/, '').replace(/\\/g, '/');
  if (!filePath || filePath.startsWith('../')) return null;
  return { filePath, line: lineNum, text: m[3] };
}

export function resolveSafePath(rootPath: string, relPath = ''): string {
  const root = path.resolve(rootPath);
  const rootPrefix = root.endsWith(path.sep) ? root : root + path.sep;
  let target: string;
  if (path.isAbsolute(relPath)) {
    target = path.resolve(relPath);
  } else {
    const cleaned = relPath.replace(/^\/+/, '');
    target = path.resolve(root, cleaned);
  }
  if (target !== root && !target.startsWith(rootPrefix)) {
    throw new Error(`Path escapes project root: ${relPath}`);
  }
  if (fs.existsSync(target) && fs.existsSync(root)) {
    const realRoot = fs.realpathSync(root);
    const realRootPrefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
    const realTarget = fs.realpathSync(target);
    if (realTarget !== realRoot && !realTarget.startsWith(realRootPrefix)) {
      throw new Error(`Symlink escapes project root: ${relPath}`);
    }
  }
  return target;
}

export function listTree(rootPath: string, relDir = '', maxDepth = 2): TreeEntry[] {
  const dirPath = resolveSafePath(rootPath, relDir);
  if (!fs.existsSync(dirPath)) {
    throw new Error(`Directory not found: ${relDir}`);
  }

  function walk(absDir: string, currentRel: string, depth: number): TreeEntry[] {
    const dirents = fs.readdirSync(absDir, { withFileTypes: true });
    const entries: TreeEntry[] = [];

    dirents.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    for (const d of dirents) {
      if (d.isDirectory() && IGNORED_DIRS.has(d.name)) continue;
      if (d.name === '.DS_Store') continue;

      const rel = currentRel ? `${currentRel}/${d.name}` : d.name;
      const abs = path.join(absDir, d.name);

      if (d.isDirectory()) {
        const entry: TreeEntry = { name: d.name, path: rel, type: 'dir' };
        if (depth > 1) {
          entry.children = walk(abs, rel, depth - 1);
        }
        entries.push(entry);
      } else if (d.isFile()) {
        entries.push({ name: d.name, path: rel, type: 'file' });
      }
    }
    return entries;
  }

  return walk(dirPath, relDir.replace(/^\/+|\/+$/g, ''), maxDepth);
}

export function listAllFiles(rootPath: string, limit = 25000): string[] {
  const root = path.resolve(rootPath);
  if (!fs.existsSync(root)) return [];

  const rg = spawnSync(
    findRgBin(),
    [
      '--files',
      '-g', '!.git',
      '-g', '!node_modules',
      '-g', '!.venv',
      '-g', '!venv',
      '-g', '!__pycache__',
      '-g', '!dist',
      '-g', '!build',
    ],
    { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  );

  if (!rg.error && rg.status === 0 && rg.stdout) {
    return rg.stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((f) => f.replace(/\\/g, '/'))
      .slice(0, limit);
  }

  // Fallback recursive walk when rg is unavailable
  const realRoot = fs.realpathSync(root);
  const files: string[] = [];
  function walk(absDir: string, currentRel: string): void {
    if (files.length >= limit) return;
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of dirents) {
      if (files.length >= limit) return;
      if (d.name === '.DS_Store') continue;
      if (d.isDirectory() && IGNORED_DIRS.has(d.name)) continue;
      const rel = currentRel ? `${currentRel}/${d.name}` : d.name;
      const abs = path.join(absDir, d.name);
      try {
        const real = fs.realpathSync(abs);
        if (real !== realRoot && !real.startsWith(realRoot + path.sep)) continue;
      } catch {
        continue;
      }
      if (d.isDirectory()) {
        walk(abs, rel);
      } else if (d.isFile()) {
        files.push(rel);
      }
    }
  }
  walk(root, '');
  return files;
}

export function readFileSlice(
  rootPath: string,
  relPath: string,
  startLine?: number,
  endLine?: number
): { path: string; totalLines: number; startLine: number; endLine: number; content: string } {
  const normalized = normalizeRelPath(rootPath, relPath);
  const absPath = resolveSafePath(rootPath, normalized);
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${relPath}`);
  }
  if (stat.size > 2 * 1024 * 1024) {
    throw new Error(`File too large (>2MB): ${relPath}`);
  }
  if (startLine !== undefined && (!Number.isFinite(startLine) || startLine < 1)) {
    throw new Error(`Invalid startLine: ${startLine}`);
  }
  if (endLine !== undefined && (!Number.isFinite(endLine) || endLine < 1)) {
    throw new Error(`Invalid endLine: ${endLine}`);
  }

  const buf = fs.readFileSync(absPath);
  if (buf.subarray(0, 8192).includes(0)) {
    throw new Error(`Binary file cannot be read as text: ${normalized}`);
  }
  const raw = buf.toString('utf8');
  const lines = raw.split(/\r?\n/);
  const totalLines = lines.length;

  const s = Math.max(1, Math.floor(startLine ?? 1));
  const e = Math.min(totalLines, Math.floor(endLine ?? totalLines));
  const sliced = s <= e ? lines.slice(s - 1, e).join('\n') : '';

  return {
    path: normalized,
    totalLines,
    startLine: s,
    endLine: e,
    content: sliced,
  };
}

export function readFileAtCommit(
  rootPath: string,
  commit: string,
  relPath: string
): { path: string; totalLines: number; startLine: number; endLine: number; content: string; commit: string } {
  const cleanCommit = commit.trim();
  if (!/^[0-9a-fA-F]{4,40}$/.test(cleanCommit)) {
    throw new Error(`Invalid git commit ref: ${commit}`);
  }
  const normalized = normalizeRelPath(rootPath, relPath);
  if (!normalized || normalized === '..' || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) {
    throw new Error(`Path escapes project root: ${relPath}`);
  }

  const res = spawnSync(
    'git',
    ['-C', path.resolve(rootPath), 'show', `${cleanCommit}:${normalized}`],
    { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 + 65536 }
  );
  if (res.error) {
    throw new Error(`git show failed: ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(res.stderr?.trim() || `File ${normalized} not found at commit ${cleanCommit}`);
  }
  const raw = res.stdout;
  if (Buffer.byteLength(raw, 'utf8') > 2 * 1024 * 1024) {
    throw new Error(`File too large (>2MB) at ${cleanCommit}: ${normalized}`);
  }
  const lines = raw.split(/\r?\n/);
  return {
    path: normalized,
    totalLines: lines.length,
    startLine: 1,
    endLine: lines.length,
    content: raw,
    commit: cleanCommit,
  };
}

export interface SearchMatch {
  filePath: string;
  line: number;
  text: string;
}

export function searchRepo(rootPath: string, query: string, limit = 50): SearchMatch[] {
  const root = path.resolve(rootPath);
  if (!query.trim()) return [];

  const rg = spawnSync(
    findRgBin(),
    ['--line-number', '--no-heading', '--max-count', '5', '--color', 'never', '--', query, '.'],
    { cwd: root, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 }
  );

  if (!rg.error && (rg.status === 0 || rg.status === 1)) {
    const matches: SearchMatch[] = [];
    for (const rawLine of rg.stdout.split(/\r?\n/)) {
      if (!rawLine) continue;
      const parsed = parseRgLineMatch(rawLine, root);
      if (!parsed) continue;
      matches.push({
        filePath: parsed.filePath,
        line: parsed.line,
        text: parsed.text.slice(0, 300),
      });
      if (matches.length >= limit) break;
    }
    return matches;
  }

  // Fallback pure-Node text search when ripgrep binary is unavailable
  const needle = query.toLowerCase();
  const matches: SearchMatch[] = [];
  for (const relPath of listAllFiles(root, 4000)) {
    if (matches.length >= limit) break;
    try {
      const abs = path.join(root, relPath);
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 512 * 1024) continue;
      const buf = fs.readFileSync(abs);
      if (buf.subarray(0, 2048).includes(0)) continue;
      const lines = buf.toString('utf8').split(/\r?\n/);
      let countForFile = 0;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(needle)) {
          matches.push({
            filePath: relPath,
            line: i + 1,
            text: lines[i].slice(0, 300),
          });
          countForFile += 1;
          if (matches.length >= limit || countForFile >= 5) break;
        }
      }
    } catch {
      // ignore unreadable file
    }
  }
  return matches;
}

// --- Path / range validation (guards against AI-fabricated paths and line numbers) ---

export function normalizeRelPath(rootPath: string, p: string): string {
  const root = path.resolve(rootPath);
  let s = p.trim().replace(/^file:\/\//, '');
  s = s.replace(/#L\d+.*$/, '');
  if (path.isAbsolute(s)) {
    s = path.relative(root, s).split(path.sep).join('/');
  }
  const cleaned = s.replace(/\\/g, '/').replace(/^\/+/, '');
  const collapsed = path.posix.normalize(cleaned);
  return collapsed === '.' ? '' : collapsed;
}

export type RangeCheck =
  | { ok: true; path: string; totalLines: number | null }
  | { ok: false; error: string };

function suggestSimilar(rootPath: string, relPath: string): string[] {
  const base = path.basename(relPath);
  if (!base) return [];
  const root = path.resolve(rootPath);
  const rg = spawnSync(findRgBin(), ['--files', '--glob', `**/${base}`, '.'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
  });
  if (rg.error || !rg.stdout) return [];
  return rg.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(0, 3)
    .map((f) => f.replace(/^\.[\\/]+/, '').replace(/\\/g, '/'));
}

export function validateRange(
  rootPath: string,
  relPath: string,
  startLine?: number | null,
  endLine?: number | null
): RangeCheck {
  const normalized = normalizeRelPath(rootPath, relPath);
  let abs: string;
  try {
    abs = resolveSafePath(rootPath, normalized);
  } catch {
    return { ok: false, error: `路径不在项目根目录内: ${relPath}` };
  }

  if (!fs.existsSync(abs)) {
    const similar = suggestSimilar(rootPath, normalized);
    const hint = similar.length ? `（是否指: ${similar.join(', ')}）` : '';
    return { ok: false, error: `文件不存在: ${normalized}${hint}` };
  }
  const stat = fs.statSync(abs);
  if (!stat.isFile()) {
    return { ok: false, error: `不是文件: ${normalized}` };
  }

  if (startLine != null && startLine < 1) {
    return { ok: false, error: `${normalized}: 起始行必须 >= 1` };
  }
  if (startLine != null && endLine != null && endLine < startLine) {
    return { ok: false, error: `${normalized}: 结束行 ${endLine} 小于起始行 ${startLine}` };
  }

  if (stat.size > 2 * 1024 * 1024) {
    return { ok: true, path: normalized, totalLines: null };
  }

  const totalLines = fs.readFileSync(abs, 'utf8').split(/\r?\n/).length;
  if (startLine != null && startLine > totalLines) {
    return {
      ok: false,
      error: `${normalized}: 起始行 ${startLine} 超出文件总行数 ${totalLines}`,
    };
  }
  if (endLine != null && endLine > totalLines) {
    return {
      ok: false,
      error: `${normalized}: 结束行 ${endLine} 超出文件总行数 ${totalLines}`,
    };
  }
  return { ok: true, path: normalized, totalLines };
}

// --- Lightweight code context for explain prompts ---

export function describeContext(
  content: string,
  startLine: number,
  endLine: number,
  filePath: string
): { scope: string[]; imports: string[] } {
  const lines = content.split(/\r?\n/);

  const imports: string[] = [];
  for (let i = 0; i < Math.min(lines.length, 150) && imports.length < 40; i++) {
    if (/^(import |from \S+ import |#include )/.test(lines[i])) {
      imports.push(lines[i]);
      if (lines[i].includes('(') && !lines[i].includes(')')) {
        let j = i + 1;
        while (j < lines.length && j < i + 20 && imports.length < 60) {
          imports.push(lines[j]);
          if (lines[j].includes(')')) break;
          j++;
        }
        i = j;
      }
    }
  }

  const scope: string[] = [];
  if (/\.pyi?$/.test(filePath)) {
    let selIndent = 0;
    for (let i = startLine - 1; i <= Math.min(endLine, lines.length) - 1; i++) {
      if (lines[i].trim()) {
        selIndent = lines[i].length - lines[i].trimStart().length;
        break;
      }
    }
    let threshold = selIndent;
    for (let i = startLine - 1; i >= 0 && threshold > 0; i--) {
      const m = /^(\s*)(async\s+def|def|class)\s+([A-Za-z_]\w*)/.exec(lines[i]);
      if (m && m[1].length < threshold) {
        scope.unshift(`${m[2].replace(/\s+/g, ' ')} ${m[3]} (L${i + 1})`);
        threshold = m[1].length;
      }
    }
  }

  return { scope, imports };
}

// --- Git Head Info ---

export function getGitHeadInfo(rootPath: string): GitHeadInfo {
  const root = path.resolve(rootPath);
  const rev = spawnSync('git', ['-C', root, 'rev-parse', '--short', 'HEAD'], {
    encoding: 'utf8',
    timeout: 3000,
  });
  if (rev.error || rev.status !== 0) {
    return { commit: null, branch: null, dirty: false };
  }
  const commit = rev.stdout.trim() || null;

  const br = spawnSync('git', ['-C', root, 'rev-parse', '--abbrev-ref', 'HEAD'], {
    encoding: 'utf8',
    timeout: 3000,
  });
  const branch = br.status === 0 ? br.stdout.trim() || null : null;

  const st = spawnSync('git', ['-C', root, 'status', '--porcelain'], {
    encoding: 'utf8',
    timeout: 3000,
  });
  const dirty = st.status === 0 ? st.stdout.trim().length > 0 : false;

  let remoteUrl: string | null = null;
  const rem = spawnSync('git', ['-C', root, 'remote', 'get-url', 'origin'], {
    encoding: 'utf8',
    timeout: 3000,
  });
  if (rem.status === 0 && rem.stdout.trim()) {
    remoteUrl = normalizeRemoteUrl(rem.stdout.trim());
  }

  let upstreamRef: string | null = null;
  let upstreamCommit: string | null = null;
  const up = spawnSync('git', ['-C', root, 'rev-parse', '--abbrev-ref', '@{u}'], {
    encoding: 'utf8',
    timeout: 3000,
  });
  if (up.status === 0 && up.stdout.trim()) {
    upstreamRef = up.stdout.trim();
  } else {
    for (const candidate of ['origin/HEAD', 'origin/main', 'origin/master']) {
      const check = spawnSync('git', ['-C', root, 'rev-parse', '--verify', '--quiet', candidate], {
        encoding: 'utf8',
        timeout: 2000,
      });
      if (check.status === 0) {
        upstreamRef = candidate === 'origin/HEAD' ? 'origin/main' : candidate;
        const sym = spawnSync('git', ['-C', root, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], {
          encoding: 'utf8',
          timeout: 2000,
        });
        if (candidate === 'origin/HEAD' && sym.status === 0 && sym.stdout.trim()) {
          upstreamRef = sym.stdout.trim();
        }
        break;
      }
    }
  }
  if (upstreamRef) {
    const upRev = spawnSync('git', ['-C', root, 'rev-parse', '--short', upstreamRef], {
      encoding: 'utf8',
      timeout: 3000,
    });
    if (upRev.status === 0 && upRev.stdout.trim()) {
      upstreamCommit = upRev.stdout.trim();
    }
  }

  let headPublished = false;
  if (commit) {
    const pub = spawnSync('git', ['-C', root, 'branch', '-r', '--contains', 'HEAD'], {
      encoding: 'utf8',
      timeout: 3000,
    });
    headPublished = pub.status === 0 && pub.stdout.trim().length > 0;
  }

  return {
    commit,
    branch,
    dirty,
    remoteUrl,
    upstreamRef,
    upstreamCommit,
    headPublished,
  };
}

export function normalizeRemoteUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const ssh = s.match(/^git@([^:]+):(.+?)(?:\.git)?$/);
  if (ssh) {
    return `https://${ssh[1]}/${ssh[2]}`;
  }
  return s.replace(/\.git$/, '');
}

export function commitExists(rootPath: string, commit: string): boolean {
  const cleanCommit = commit.trim();
  if (!/^[0-9a-fA-F]{4,40}$/.test(cleanCommit)) return false;
  const res = spawnSync(
    'git',
    ['-C', path.resolve(rootPath), 'cat-file', '-e', `${cleanCommit}^{commit}`],
    { encoding: 'utf8', timeout: 3000 }
  );
  return res.status === 0;
}

/** Files changed between two commits (git diff --name-only base..current); null if unavailable. */
export function gitChangedFiles(rootPath: string, base: string, current: string): string[] | null {
  const re = /^[0-9a-fA-F]{4,40}$/;
  if (!re.test(base.trim()) || !re.test(current.trim())) return null;
  const res = spawnSync(
    'git',
    ['-C', path.resolve(rootPath), 'diff', '--name-only', `${base.trim()}..${current.trim()}`],
    { encoding: 'utf8', timeout: 10000, maxBuffer: 8 * 1024 * 1024 }
  );
  if (res.error || res.status !== 0) return null;
  return res.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
}

// --- Annotation Re-anchoring (handles line drift after git pull / edits) ---

export interface ReanchorResult {
  status: 'exact' | 'relocated' | 'stale';
  startLine: number;
  endLine: number;
}

export function reanchorSnippet(
  fileContent: string,
  startLine: number,
  endLine: number,
  codeSnippet: string,
  codeHash: string,
  hashFn: (s: string) => string
): ReanchorResult {
  const lines = fileContent.split(/\r?\n/);
  const total = lines.length;
  const clampedStart = Math.max(1, Math.min(startLine, total));
  const clampedEnd = Math.max(clampedStart, Math.min(endLine, total));

  const currentSlice = lines.slice(clampedStart - 1, clampedEnd).join('\n');
  if (hashFn(currentSlice) === codeHash) {
    return { status: 'exact', startLine: clampedStart, endLine: clampedEnd };
  }

  const trimmedSnippet = codeSnippet.replace(/\r\n/g, '\n').trim();
  if (!trimmedSnippet) {
    return { status: 'stale', startLine: clampedStart, endLine: clampedEnd };
  }

  const snippetLines = trimmedSnippet.split('\n');
  const winLen = snippetLines.length;

  // 1) Exact normalized hash match across sliding windows, preferring closest to original startLine
  let bestExactStart = -1;
  let bestExactDist = Infinity;
  for (let i = 0; i <= total - winLen; i++) {
    const candidate = lines.slice(i, i + winLen).join('\n');
    if (hashFn(candidate) === codeHash) {
      const dist = Math.abs(i + 1 - startLine);
      if (dist < bestExactDist) {
        bestExactDist = dist;
        bestExactStart = i + 1;
      }
    }
  }
  if (bestExactStart > 0) {
    return {
      status: 'relocated',
      startLine: bestExactStart,
      endLine: bestExactStart + winLen - 1,
    };
  }

  // 2) Fuzzy line-overlap match for minor in-block edits (requires >= 65% trimmed non-empty line match)
  const targetNorm = snippetLines.map((l) => l.trim()).filter(Boolean);
  if (targetNorm.length >= 2) {
    const firstKey = targetNorm[0];
    let bestStart = -1;
    let bestScore = 0;
    let bestDist = Infinity;

    for (let i = 0; i <= total - winLen; i++) {
      if (lines[i].trim() !== firstKey) continue;
      const candSet = new Set(lines.slice(i, i + winLen).map((l) => l.trim()).filter(Boolean));
      let hits = 0;
      for (const tl of targetNorm) {
        if (candSet.has(tl)) hits++;
      }
      const score = hits / targetNorm.length;
      const dist = Math.abs(i + 1 - startLine);
      if (score >= 0.65 && (score > bestScore || (score === bestScore && dist < bestDist))) {
        bestScore = score;
        bestDist = dist;
        bestStart = i + 1;
      }
    }

    if (bestStart > 0) {
      return {
        status: 'relocated',
        startLine: bestStart,
        endLine: Math.min(total, bestStart + winLen - 1),
      };
    }
  }

  return { status: 'stale', startLine: clampedStart, endLine: clampedEnd };
}

/** Scans configured workspace root directories (depth <= 2) for Git repositories. */
export function scanWorkspaceRepos(workspaceRoots: string[], maxDepth = 2): WorkspaceRepo[] {
  const seen = new Set<string>();
  const repos: WorkspaceRepo[] = [];

  const walk = (dir: string, workspaceRoot: string, depth: number) => {
    const resolved = path.resolve(dir);
    if (seen.has(resolved)) return;
    if (fs.existsSync(path.join(resolved, '.git'))) {
      seen.add(resolved);
      const info = getGitHeadInfo(resolved);
      repos.push({
        name: path.basename(resolved),
        rootPath: resolved,
        workspaceRoot,
        branch: info.branch,
        commit: info.commit,
        openedProjectId: null,
      });
      return;
    }
    if (depth >= maxDepth) return;
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(resolved, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of dirents) {
      if (!d.isDirectory()) continue;
      if (d.name.startsWith('.') || IGNORED_DIRS.has(d.name)) continue;
      walk(path.join(resolved, d.name), workspaceRoot, depth + 1);
    }
  };

  for (const root of workspaceRoots) {
    const resolvedRoot = path.resolve(root);
    if (!fs.existsSync(resolvedRoot)) continue;
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(resolvedRoot, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of dirents) {
      if (!d.isDirectory()) continue;
      if (d.name.startsWith('.') || IGNORED_DIRS.has(d.name)) continue;
      walk(path.join(resolvedRoot, d.name), resolvedRoot, 1);
    }
  }

  return repos.sort((a, b) => a.name.localeCompare(b.name));
}

/** Resolves the storage directory for a project's exported attachments (external bucket or <repo>/.codereader). */
export function resolveProjectAttachmentDir(
  project: Pick<Project, 'id' | 'name' | 'rootPath' | 'attachmentMode'>,
  attachmentsRoot: string
): string {
  if (project.attachmentMode === 'repo_local' && !project.rootPath.startsWith('github://')) {
    return path.join(path.resolve(project.rootPath), '.codereader');
  }
  const baseRoot = path.resolve(attachmentsRoot);
  const slug =
    project.name.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '_').replace(/^_+|_+$/g, '') || 'project';
  const dir = path.resolve(baseRoot, `${slug}-${project.id.slice(0, 8)}`);
  if (!dir.startsWith(baseRoot + path.sep)) {
    throw new Error('Invalid project attachment directory');
  }
  return dir;
}

/** Ensures `<entry>` is excluded locally in `.git/info/exclude` without modifying tracked `.gitignore`. */
export function ensureGitInfoExclude(repoRoot: string, entry = '.codereader/'): boolean {
  const infoDir = path.join(path.resolve(repoRoot), '.git', 'info');
  if (!fs.existsSync(infoDir)) return false;
  const excludeFile = path.join(infoDir, 'exclude');
  const existing = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, 'utf8') : '';
  const lines = existing.split(/\r?\n/).map((l) => l.trim());
  if (lines.includes(entry) || lines.includes(entry.replace(/\/$/, ''))) {
    return false;
  }
  const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
  fs.writeFileSync(excludeFile, `${existing}${prefix}${entry}\n`, 'utf8');
  return true;
}

export function listAttachmentFiles(attachmentDir: string): ProjectAttachmentFile[] {
  const categories: Array<'overlays' | 'plans' | 'diagrams'> = ['overlays', 'plans', 'diagrams'];
  const out: ProjectAttachmentFile[] = [];
  for (const cat of categories) {
    const dir = path.join(attachmentDir, cat);
    if (!fs.existsSync(dir)) continue;
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of dirents) {
      if (!d.isFile()) continue;
      const abs = path.join(dir, d.name);
      try {
        const stat = fs.statSync(abs);
        out.push({
          category: cat,
          name: d.name,
          filePath: abs,
          sizeBytes: stat.size,
          updatedAt: stat.mtime.toISOString(),
        });
      } catch {
        // skip unreadable file
      }
    }
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

