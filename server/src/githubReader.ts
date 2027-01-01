import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GitHeadInfo, TreeEntry } from './fsReader.js';

export interface GitHubRepoRef {
  owner: string;
  repo: string;
}

export function isGitHubVirtualPath(rootPath: string): boolean {
  return rootPath.startsWith('github://');
}

export function parseGitHubOwnerRepo(input: string): GitHubRepoRef | null {
  const s = input.trim();
  if (!s) return null;

  const virtual = s.match(/^github:\/\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/?$/);
  if (virtual) {
    return { owner: virtual[1], repo: virtual[2].replace(/\.git$/, '') };
  }

  const httpsMatch = s.match(
    /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/.*)?$/i
  );
  if (httpsMatch) {
    return { owner: httpsMatch[1], repo: httpsMatch[2] };
  }

  const sshMatch = s.match(/^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/i);
  if (sshMatch) {
    return { owner: sshMatch[1], repo: sshMatch[2] };
  }

  if (!s.startsWith('/') && !s.startsWith('.')) {
    const slug = s.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
    if (slug) {
      return { owner: slug[1], repo: slug[2].replace(/\.git$/, '') };
    }
  }

  return null;
}

function findGhBin(): string {
  if (process.env.GH_BIN && fs.existsSync(process.env.GH_BIN)) {
    return process.env.GH_BIN;
  }
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(os.homedir(), '.gemini', 'config', 'plugins', 'github', 'skills', 'github', 'scripts', 'gh.cmd'),
          'C:\\Program Files\\GitHub CLI\\gh.exe',
          path.join(os.homedir(), 'scoop', 'shims', 'gh.exe'),
        ]
      : [
          path.join(os.homedir(), '.gemini', 'config', 'plugins', 'github', 'skills', 'github', 'scripts', 'gh'),
          '/opt/homebrew/bin/gh',
          '/usr/local/bin/gh',
          '/usr/bin/gh',
        ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return process.platform === 'win32' ? 'gh.exe' : 'gh';
}

function ghApiText(args: string[]): string {
  const ghBin = findGhBin();
  return execFileSync(ghBin, args, {
    encoding: 'utf8',
    timeout: 15000,
    maxBuffer: 8 * 1024 * 1024,
    shell: process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(ghBin),
  });
}

export function fetchGitHubHeadInfo(owner: string, repo: string): GitHeadInfo {
  const repoJson = JSON.parse(ghApiText(['api', `repos/${owner}/${repo}`])) as {
    default_branch?: string;
  };
  const branch = repoJson.default_branch || 'main';
  const commitJson = JSON.parse(
    ghApiText(['api', `repos/${owner}/${repo}/commits/${encodeURIComponent(branch)}`])
  ) as { sha?: string };
  const commit = commitJson.sha ? commitJson.sha.slice(0, 7) : null;
  const remoteUrl = `https://github.com/${owner}/${repo}`;
  return {
    commit,
    branch,
    dirty: false,
    remoteUrl,
    upstreamRef: `origin/${branch}`,
    upstreamCommit: commit,
    headPublished: true,
  };
}

export function fetchGitHubTreeFiles(owner: string, repo: string, commit: string): string[] {
  const raw = ghApiText([
    'api',
    `repos/${owner}/${repo}/git/trees/${encodeURIComponent(commit)}?recursive=1`,
  ]);
  const parsed = JSON.parse(raw) as {
    tree?: Array<{ path?: string; type?: string }>;
  };
  return (parsed.tree ?? [])
    .filter((item) => item.type === 'blob' && typeof item.path === 'string')
    .map((item) => item.path!)
    .slice(0, 25000);
}

export function fetchGitHubRawFile(
  owner: string,
  repo: string,
  commit: string,
  relPath: string
): string {
  const cleanRel = relPath.replace(/^\/+/, '');
  const encodedPath = cleanRel
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return ghApiText([
    'api',
    '-H',
    'Accept: application/vnd.github.raw+json',
    `repos/${owner}/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(commit)}`,
  ]);
}

/** Files changed between two commits via the GitHub compare API. */
export function fetchGitHubCompareFiles(
  owner: string,
  repo: string,
  base: string,
  head: string
): string[] {
  const raw = ghApiText([
    'api',
    `repos/${owner}/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
  ]);
  const parsed = JSON.parse(raw) as {
    files?: Array<{ filename?: string; previous_filename?: string }>;
  };
  // The compare API caps the file list at 300 entries; a truncated list can't prove "unchanged"
  if ((parsed.files?.length ?? 0) >= 300) {
    throw new Error('GitHub compare file list truncated');
  }
  const out = new Set<string>();
  for (const f of parsed.files ?? []) {
    if (f.filename) out.add(f.filename);
    if (f.previous_filename) out.add(f.previous_filename);
  }
  return [...out];
}

export function buildTreeEntriesFromPaths(allPaths: string[], dir = ''): TreeEntry[] {
  const prefix = dir.replace(/^\/+|\/+$/g, '');
  const prefixSlash = prefix ? `${prefix}/` : '';
  const dirs = new Set<string>();
  const files: string[] = [];

  for (const p of allPaths) {
    if (prefixSlash && !p.startsWith(prefixSlash)) continue;
    const rest = prefixSlash ? p.slice(prefixSlash.length) : p;
    if (!rest) continue;
    const slash = rest.indexOf('/');
    if (slash >= 0) {
      dirs.add(rest.slice(0, slash));
    } else {
      files.push(rest);
    }
  }

  const out: TreeEntry[] = [];
  for (const d of [...dirs].sort((a, b) => a.localeCompare(b))) {
    out.push({
      name: d,
      path: prefix ? `${prefix}/${d}` : d,
      type: 'dir',
    });
  }
  for (const f of files.sort((a, b) => a.localeCompare(b))) {
    out.push({
      name: f,
      path: prefix ? `${prefix}/${f}` : f,
      type: 'file',
    });
  }
  return out;
}
