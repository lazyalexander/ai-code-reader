import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { findRgBin, listAllFiles, normalizeRelPath, parseRgLineMatch, resolveSafePath } from './fsReader.js';
import type { LspLocation, LspManager } from './lspManager.js';

export interface SymbolAnchor {
  filePath: string;
  line?: number;
}

export interface ParsedSymbolQuery {
  raw: string;
  expr: string;
  parts: string[];
  leaf: string;
  receiver: string | null;
}

export interface SymbolResolveResult {
  locations: LspLocation[];
  resolvedBy: 'pyright' | 'rg' | 'none';
  query: string;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function parseSymbolQuery(raw: string): ParsedSymbolQuery | null {
  let expr = raw.trim();
  if (!expr) return null;
  // Strip trailing call parens like foo.bar(a, b) or foo()
  const parenIdx = expr.indexOf('(');
  if (parenIdx > 0) {
    expr = expr.slice(0, parenIdx).trim();
  }
  // Strip leading await / return / *
  expr = expr.replace(/^(?:await|return)\s+/, '').replace(/^[*&]+/, '').trim();
  if (!expr || !/^[A-Za-z_][A-Za-z0-9_.]*$/.test(expr)) return null;

  const parts = expr.split('.').filter(Boolean);
  if (parts.length === 0) return null;
  const leaf = parts[parts.length - 1];
  const receiver = parts.length >= 2 ? parts[parts.length - 2] : null;
  return { raw, expr, parts, leaf, receiver };
}

/**
 * Find the best 1-based (line, column) of `parsed.leaf` inside `content`,
 * preferring occurrences near `preferLine`.
 */
export function findSymbolUsageInText(
  content: string,
  parsed: ParsedSymbolQuery,
  preferLine?: number
): { line: number; column: number } | null {
  const lines = content.split(/\r?\n/);
  const fullRe = new RegExp(`\\b${escapeRegExp(parsed.expr)}\\b`);
  const leafRe = new RegExp(`\\b${escapeRegExp(parsed.leaf)}\\b`);

  const scoreLine = (idx: number, exactExpr: boolean): number => {
    const line1 = idx + 1;
    const dist = preferLine ? Math.abs(line1 - preferLine) : 0;
    return (exactExpr ? 100000 : 0) - dist;
  };

  let best: { line: number; column: number; score: number } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    if (!text.includes(parsed.leaf)) continue;

    const fullMatch = parsed.parts.length >= 2 ? fullRe.exec(text) : null;
    if (fullMatch) {
      const leafOffset = fullMatch[0].lastIndexOf(parsed.leaf);
      const col = fullMatch.index + (leafOffset >= 0 ? leafOffset : 0) + 1;
      const sc = scoreLine(i, true);
      if (!best || sc > best.score) {
        best = { line: i + 1, column: col, score: sc };
      }
      continue;
    }

    const leafMatch = leafRe.exec(text);
    if (leafMatch) {
      const sc = scoreLine(i, false);
      if (!best || sc > best.score) {
        best = { line: i + 1, column: leafMatch.index + 1, score: sc };
      }
    }
  }

  return best ? { line: best.line, column: best.column } : null;
}

function searchDefinitionsWithRg(
  rootPath: string,
  parsed: ParsedSymbolQuery,
  anchors: SymbolAnchor[],
  limit = 20
): LspLocation[] {
  const root = path.resolve(rootPath);
  const leafEsc = escapeRegExp(parsed.leaf);

  const isAttrSelf = parsed.parts.length >= 2 && parsed.parts[0] === 'self';
  const defPattern = isAttrSelf
    ? `^\\s*(?:async\\s+def|def)\\s+${leafEsc}\\b|self\\.${leafEsc}\\s*(?::|=)`
    : `^\\s*(?:async\\s+def|def|class|fn|pub\\s+fn|struct|enum|trait|interface|type|export\\s+(?:async\\s+)?function|export\\s+class)\\s+${leafEsc}\\b`;

  const rgBin = findRgBin();
  const rg = spawnSync(
    rgBin,
    [
      '--line-number',
      '--no-heading',
      '--color',
      'never',
      '-g',
      '!.git',
      '-g',
      '!node_modules',
      '-g',
      '!.venv',
      '-g',
      '!venv',
      '-g',
      '!__pycache__',
      defPattern,
      '.',
    ],
    { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }
  );

  const anchorDirs = anchors.map((a) => {
    const idx = a.filePath.lastIndexOf('/');
    return idx >= 0 ? a.filePath.slice(0, idx) : '';
  });

  // If receiver looks like a ClassName (e.g. Scheduler.schedule), check which files define `class Scheduler`
  const classFiles = new Set<string>();
  if (!rg.error && parsed.receiver && /^[A-Z]/.test(parsed.receiver)) {
    const clsRg = spawnSync(
      rgBin,
      ['-l', '--color', 'never', `^\\s*class\\s+${escapeRegExp(parsed.receiver)}\\b`, '.'],
      { cwd: root, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 }
    );
    if (!clsRg.error && clsRg.stdout) {
      for (const line of clsRg.stdout.split(/\r?\n/)) {
        if (line.trim()) {
          classFiles.add(line.trim().replace(/^\.[\\/]+/, '').replace(/\\/g, '/'));
        }
      }
    }
  }

  const matchedLines: Array<{ rel: string; lineNum: number; preview: string }> = [];
  if (!rg.error && (rg.status === 0 || rg.status === 1)) {
    for (const rawLine of rg.stdout.split(/\r?\n/)) {
      if (!rawLine) continue;
      const parsedMatch = parseRgLineMatch(rawLine, root);
      if (!parsedMatch) continue;
      matchedLines.push({
        rel: parsedMatch.filePath,
        lineNum: parsedMatch.line,
        preview: parsedMatch.text.trim().slice(0, 200),
      });
    }
  } else {
    // Pure Node fallback when ripgrep binary is unavailable
    const defRe = new RegExp(defPattern);
    const clsRe =
      parsed.receiver && /^[A-Z]/.test(parsed.receiver)
        ? new RegExp(`^\\s*class\\s+${escapeRegExp(parsed.receiver)}\\b`)
        : null;
    for (const rel of listAllFiles(root, 4000)) {
      try {
        const abs = path.join(root, rel);
        const st = fs.statSync(abs);
        if (!st.isFile() || st.size > 512 * 1024) continue;
        const text = fs.readFileSync(abs, 'utf8');
        if (clsRe && clsRe.test(text)) classFiles.add(rel);
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (defRe.test(lines[i])) {
            matchedLines.push({ rel, lineNum: i + 1, preview: lines[i].trim().slice(0, 200) });
          }
        }
      } catch {
        // skip unreadable
      }
    }
  }

  const candidates: Array<{ loc: LspLocation; score: number }> = [];
  const seen = new Set<string>();

  for (const { rel, lineNum, preview } of matchedLines) {
    const key = `${rel}:${lineNum}`;
    if (seen.has(key)) continue;
    seen.add(key);

    let score = 0;
    if (classFiles.has(rel)) score += 500;
    if (anchors.some((a) => a.filePath === rel)) score += 200;
    for (let i = 0; i < anchorDirs.length; i++) {
      const dir = anchorDirs[i];
      if (dir && rel.startsWith(dir + '/')) {
        score += 120 - i * 10;
        break;
      }
    }
    if (parsed.receiver && parsed.receiver !== 'self') {
      const tokens = parsed.receiver.toLowerCase().split('_').filter((t) => t.length >= 3);
      const lowerRel = rel.toLowerCase();
      for (const t of tokens) {
        if (lowerRel.includes(t)) score += 45;
      }
    }
    if (/^(?:tests?|benchmarks?|examples?|docs)\//.test(rel)) {
      score -= 150;
    }
    if (/^\s*(?:async\s+def|def|class)\b/.test(preview)) {
      score += 30;
    }

    candidates.push({
      loc: {
        filePath: rel,
        isExternal: false,
        startLine: lineNum,
        startColumn: 1,
        endLine: lineNum,
        endColumn: 1,
        preview,
      },
      score,
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, limit).map((c) => c.loc);
}

export async function resolveSymbolWithContext(
  rootPath: string,
  lspManager: LspManager,
  rawSymbol: string,
  rawAnchors: SymbolAnchor[]
): Promise<SymbolResolveResult> {
  const parsed = parseSymbolQuery(rawSymbol);
  if (!parsed) {
    return { locations: [], resolvedBy: 'none', query: rawSymbol };
  }

  const anchors: SymbolAnchor[] = [];
  const seenAnchors = new Set<string>();
  for (const a of rawAnchors) {
    if (!a.filePath) continue;
    const rel = normalizeRelPath(rootPath, a.filePath);
    if (!rel || seenAnchors.has(rel)) continue;
    seenAnchors.add(rel);
    anchors.push({ filePath: rel, line: a.line });
  }

  // Stage 1: Contextual anchor lookup + Pyright LSP definition
  for (const anchor of anchors.slice(0, 4)) {
    if (!anchor.filePath.endsWith('.py') && !anchor.filePath.endsWith('.pyi')) continue;
    let absPath: string;
    try {
      absPath = resolveSafePath(rootPath, anchor.filePath);
      const stat = fs.statSync(absPath);
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
    } catch {
      continue;
    }

    const content = fs.readFileSync(absPath, 'utf8');
    const usage = findSymbolUsageInText(content, parsed, anchor.line);
    if (!usage) continue;

    try {
      const locs = await lspManager.definition(
        rootPath,
        anchor.filePath,
        usage.line,
        usage.column
      );
      const internal = locs.filter((l) => !l.isExternal);
      if (internal.length > 0) {
        return { locations: internal, resolvedBy: 'pyright', query: parsed.leaf };
      }
      if (locs.length > 0) {
        return { locations: locs, resolvedBy: 'pyright', query: parsed.leaf };
      }
    } catch {
      // Fall through to next anchor / rg fallback
    }
  }

  // Stage 2: Fast rg definition search across the repository
  const rgLocs = searchDefinitionsWithRg(rootPath, parsed, anchors);
  if (rgLocs.length > 0) {
    return { locations: rgLocs, resolvedBy: 'rg', query: parsed.leaf };
  }

  return { locations: [], resolvedBy: 'none', query: parsed.leaf };
}
