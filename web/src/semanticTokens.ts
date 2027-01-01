import type { LspSymbolNode } from './types';

export const SEMANTIC_TOKEN_TYPES = [
  'namespace',
  'type',
  'class',
  'enumMember',
  'function',
  'method',
  'parameter',
  'property',
  'variable',
  'macro',
] as const;

export const SEMANTIC_TOKEN_MODIFIERS = ['declaration', 'readonly', 'defaultLibrary'] as const;

export type SemanticTokenType = (typeof SEMANTIC_TOKEN_TYPES)[number];
export type SemanticTokenModifier = (typeof SEMANTIC_TOKEN_MODIFIERS)[number];

export interface RawSemanticToken {
  line: number; // 0-based
  startChar: number; // 0-based
  length: number;
  tokenType: SemanticTokenType;
  modifiers?: SemanticTokenModifier[];
}

const TOKEN_TYPE_INDEX = new Map<string, number>(SEMANTIC_TOKEN_TYPES.map((t, i) => [t, i]));
const TOKEN_MOD_INDEX = new Map<string, number>(SEMANTIC_TOKEN_MODIFIERS.map((m, i) => [m, i]));

const KEYWORDS = new Set([
  // Common / Rust / Python / C++ / Go / TS / JS
  'if', 'else', 'elif', 'match', 'switch', 'case', 'default', 'for', 'while', 'loop', 'do',
  'break', 'continue', 'return', 'yield', 'try', 'catch', 'except', 'finally', 'throw', 'raise',
  'fn', 'def', 'func', 'function', 'class', 'struct', 'enum', 'trait', 'impl', 'interface',
  'type', 'mod', 'module', 'package', 'namespace', 'use', 'from', 'import', 'export', 'as',
  'pub', 'public', 'private', 'protected', 'static', 'const', 'let', 'var', 'mut', 'ref',
  'move', 'dyn', 'async', 'await', 'where', 'in', 'is', 'not', 'and', 'or', 'with', 'pass',
  'del', 'global', 'nonlocal', 'lambda', 'assert', 'unsafe', 'extern', 'new', 'delete',
  'typeof', 'instanceof', 'void', 'extends', 'implements', 'defer', 'go', 'select', 'chan',
  'map', 'range', 'true', 'false', 'True', 'False', 'None', 'null', 'undefined', 'Self',
  'sizeof', 'alignof', 'virtual', 'override', 'final', 'template', 'typename', 'using',
]);

const SPECIAL_SELF_NAMES = new Set(['self', 'cls', 'this', 'crate', 'super']);

const HASH_COMMENT_LANGS = new Set(['python', 'yaml', 'toml', 'bash', 'shell', 'shellscript', 'cmake', 'dockerfile', 'makefile', 'ruby', 'perl', 'r']);
const SLASH_COMMENT_LANGS = new Set(['rust', 'typescript', 'tsx', 'javascript', 'jsx', 'cpp', 'c', 'go', 'java', 'swift', 'zig', 'proto', 'css', 'solidity']);

/**
 * Marks characters inside comments or string literals (1 = masked, 0 = executable code)
 * so semantic classification never overrides string or comment colors.
 */
export function buildCodeMask(text: string, languageId: string): Uint8Array {
  const len = text.length;
  const mask = new Uint8Array(len);
  const allowHash = HASH_COMMENT_LANGS.has(languageId);
  const allowSlash = SLASH_COMMENT_LANGS.has(languageId) || !allowHash;
  const isRust = languageId === 'rust';
  const isPython = languageId === 'python';

  let i = 0;
  while (i < len) {
    const ch = text[i];
    const next = i + 1 < len ? text[i + 1] : '';

    // Line comments: // or #
    if ((allowSlash && ch === '/' && next === '/') || (allowHash && ch === '#')) {
      while (i < len && text[i] !== '\n') {
        mask[i++] = 1;
      }
      continue;
    }

    // Block comments: /* ... */
    if (allowSlash && ch === '/' && next === '*') {
      mask[i++] = 1;
      mask[i++] = 1;
      while (i < len) {
        if (text[i] === '*' && i + 1 < len && text[i + 1] === '/') {
          mask[i++] = 1;
          mask[i++] = 1;
          break;
        }
        mask[i++] = 1;
      }
      continue;
    }

    // Python triple-quoted strings (""" / ''')
    if (isPython && (ch === '"' || ch === "'") && text[i + 1] === ch && text[i + 2] === ch) {
      const q = ch;
      mask[i++] = 1;
      mask[i++] = 1;
      mask[i++] = 1;
      while (i < len) {
        if (text[i] === '\\' && i + 1 < len) {
          mask[i++] = 1;
          mask[i++] = 1;
          continue;
        }
        if (text[i] === q && text[i + 1] === q && text[i + 2] === q) {
          mask[i++] = 1;
          mask[i++] = 1;
          mask[i++] = 1;
          break;
        }
        mask[i++] = 1;
      }
      continue;
    }

    // Rust raw strings: r#"..."# or r"..."
    if (isRust && ch === 'r' && (next === '"' || next === '#')) {
      let hashes = 0;
      let j = i + 1;
      while (j < len && text[j] === '#') {
        hashes++;
        j++;
      }
      if (j < len && text[j] === '"') {
        while (i <= j) mask[i++] = 1;
        while (i < len) {
          if (text[i] === '"') {
            let k = 0;
            while (k < hashes && i + 1 + k < len && text[i + 1 + k] === '#') k++;
            mask[i++] = 1;
            if (k === hashes) {
              for (let h = 0; h < hashes; h++) mask[i++] = 1;
              break;
            }
            continue;
          }
          mask[i++] = 1;
        }
        continue;
      }
    }

    // Double-quoted or backtick strings
    if (ch === '"' || ch === '`') {
      const quote = ch;
      mask[i++] = 1;
      while (i < len) {
        if (text[i] === '\\' && i + 1 < len) {
          mask[i++] = 1;
          mask[i++] = 1;
          continue;
        }
        const cur = text[i];
        mask[i++] = 1;
        if (cur === quote || (quote === '"' && cur === '\n')) break;
      }
      continue;
    }

    // Single-quoted strings (skip Rust lifetimes like 'a / 'static, only mask 'x' char literals)
    if (ch === "'") {
      if (isRust) {
        // Char literal like 'a' or '\n'
        if (next === '\\' && i + 3 < len && text[i + 3] === "'") {
          for (let k = 0; k < 4; k++) mask[i++] = 1;
          continue;
        }
        if (next && next !== "'" && i + 2 < len && text[i + 2] === "'") {
          for (let k = 0; k < 3; k++) mask[i++] = 1;
          continue;
        }
        i++;
        continue;
      }
      mask[i++] = 1;
      while (i < len) {
        if (text[i] === '\\' && i + 1 < len) {
          mask[i++] = 1;
          mask[i++] = 1;
          continue;
        }
        const cur = text[i];
        mask[i++] = 1;
        if (cur === "'" || cur === '\n') break;
      }
      continue;
    }

    i++;
  }

  return mask;
}

function isPascalCase(word: string): boolean {
  return /^[A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*$/.test(word);
}

function isScreamingConstant(word: string): boolean {
  return word.length >= 2 && /^[A-Z][A-Z0-9_]+$/.test(word) && /[A-Z]{2}|_/.test(word);
}

function collectLspLookup(
  symbols: LspSymbolNode[] | undefined,
  types: Set<string>,
  functions: Set<string>,
  methods: Set<string>
) {
  if (!symbols) return;
  for (const sym of symbols) {
    if (sym.kind === 'class' || sym.kind === 'interface' || sym.kind === 'enum') {
      types.add(sym.name);
    } else if (sym.kind === 'function') {
      functions.add(sym.name);
    } else if (sym.kind === 'method' || sym.kind === 'constructor') {
      methods.add(sym.name);
    }
    if (sym.children?.length) {
      collectLspLookup(sym.children, types, functions, methods);
    }
  }
}

export function collectSemanticTokens(
  text: string,
  languageId: string,
  lspSymbols?: LspSymbolNode[]
): RawSemanticToken[] {
  if (!text || languageId === 'markdown' || languageId === 'json' || languageId === 'yaml' || languageId === 'toml' || languageId === 'plaintext') {
    return [];
  }

  const mask = buildCodeMask(text, languageId);
  const lines = text.split('\n');
  const lineOffsets: number[] = new Array(lines.length);
  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    lineOffsets[i] = offset;
    offset += lines[i].length + 1;
  }

  const declaredTypes = new Set<string>();
  const declaredFunctions = new Set<string>();
  const declaredMethods = new Set<string>();
  collectLspLookup(lspSymbols, declaredTypes, declaredFunctions, declaredMethods);

  // Track function parameter scopes by line ranges
  const paramScopes: Array<{ startLine: number; endLine: number; params: Set<string> }> = [];
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const lineBase = lineOffsets[lineIdx];

    const typeDecl = line.match(/\b(?:class|struct|enum|trait|interface)\s+([A-Za-z_][A-Za-z0-9_]*)/);
    if (typeDecl && mask[lineBase + (typeDecl.index ?? 0)] === 0) {
      declaredTypes.add(typeDecl[1]);
    }

    const fnDecl = line.match(/\b(?:def|fn|func|function)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/);
    if (fnDecl && mask[lineBase + (fnDecl.index ?? 0)] === 0) {
      declaredFunctions.add(fnDecl[1]);
      const rawParams = fnDecl[2];
      const params = new Set<string>();
      for (const seg of rawParams.split(',')) {
        const cleaned = seg.trim().replace(/^[*&]+/, '').replace(/^(?:mut|ref)\s+/, '');
        const pMatch = cleaned.match(/^([a-z_][A-Za-z0-9_]*)/);
        if (pMatch && !SPECIAL_SELF_NAMES.has(pMatch[1]) && !KEYWORDS.has(pMatch[1])) {
          params.add(pMatch[1]);
        }
      }
      if (params.size > 0) {
        // Approximate function scope up to ~80 lines (safe & bounded)
        paramScopes.push({
          startLine: lineIdx,
          endLine: Math.min(lines.length - 1, lineIdx + 80),
          params,
        });
      }
    }
  }

  const tokens: RawSemanticToken[] = [];
  const identRe = /[A-Za-z_][A-Za-z0-9_]*!?/g;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    if (!line) continue;
    const lineBase = lineOffsets[lineIdx];
    const isPyImportLine =
      languageId === 'python' && /^\s*(?:from\s+[A-Za-z0-9_.]+\s+import|import\s+[A-Za-z0-9_.]+)/.test(line);
    const isPyFromPrefixEnd = isPyImportLine ? line.indexOf(' import ') : -1;
    const isPyPlainImport = languageId === 'python' && /^\s*import\s+/.test(line);
    const isDecoratorLine = /^\s*@/.test(line) || /^\s*#\[/.test(line);

    const activeParams = new Set<string>();
    for (const sc of paramScopes) {
      if (lineIdx >= sc.startLine && lineIdx <= sc.endLine) {
        for (const p of sc.params) activeParams.add(p);
      }
    }

    identRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = identRe.exec(line)) !== null) {
      const word = m[0];
      const start = m.index;
      const absStart = lineBase + start;
      if (mask[absStart] === 1) continue;

      if (SPECIAL_SELF_NAMES.has(word)) {
        tokens.push({
          line: lineIdx,
          startChar: start,
          length: word.length,
          tokenType: 'parameter',
          modifiers: ['readonly'],
        });
        continue;
      }

      if (KEYWORDS.has(word)) continue;

      const after = line.slice(start + word.length);
      const before = line.slice(0, start);

      // 1. Rust macro! or decorator/attribute line
      if (word.endsWith('!')) {
        tokens.push({ line: lineIdx, startChar: start, length: word.length, tokenType: 'macro' });
        continue;
      }
      if (isDecoratorLine && before.trimEnd().endsWith('@')) {
        tokens.push({ line: lineIdx, startChar: start, length: word.length, tokenType: 'macro' });
        continue;
      }

      // 2. Namespace / module path (`foo::bar` or Python `from a.b.c import ...` / `import a.b.c`)
      if (
        /^\s*::/.test(after) ||
        (isPyFromPrefixEnd > 0 && start < isPyFromPrefixEnd) ||
        (isPyPlainImport && !/\bas\s*$/.test(before))
      ) {
        tokens.push({ line: lineIdx, startChar: start, length: word.length, tokenType: 'namespace' });
        continue;
      }

      // 3. Method or function calls (`ident(` or `ident::<...>(`)
      if (/^\s*(?:::<[^>]+>\s*)?\(/.test(after)) {
        const isMethodCall = /\.\s*$/.test(before) || declaredMethods.has(word);
        tokens.push({
          line: lineIdx,
          startChar: start,
          length: word.length,
          tokenType: isMethodCall ? 'method' : 'function',
        });
        continue;
      }

      // 4. Constants (`SCREAMING_SNAKE_CASE`)
      if (isScreamingConstant(word)) {
        tokens.push({
          line: lineIdx,
          startChar: start,
          length: word.length,
          tokenType: 'enumMember',
          modifiers: ['readonly'],
        });
        continue;
      }

      // 5. Types / Classes / Structs / Traits
      if (isPascalCase(word) || declaredTypes.has(word)) {
        tokens.push({ line: lineIdx, startChar: start, length: word.length, tokenType: 'type' });
        continue;
      }

      // 6. Member property access (`obj.field`)
      if (/\.\s*$/.test(before) && !isPyImportLine) {
        tokens.push({ line: lineIdx, startChar: start, length: word.length, tokenType: 'property' });
        continue;
      }

      // 7. Declared function references / parameters
      if (declaredFunctions.has(word)) {
        tokens.push({ line: lineIdx, startChar: start, length: word.length, tokenType: 'function' });
        continue;
      }
      if (activeParams.has(word)) {
        tokens.push({ line: lineIdx, startChar: start, length: word.length, tokenType: 'parameter' });
      }
    }
  }

  return tokens;
}

export function encodeSemanticTokens(tokens: RawSemanticToken[]): Uint32Array {
  const sorted = [...tokens].sort((a, b) => a.line - b.line || a.startChar - b.startChar);
  const data: number[] = [];
  let prevLine = 0;
  let prevChar = 0;
  let lastEndChar = 0;

  for (const tok of sorted) {
    if (tok.length <= 0) continue;
    // Skip overlapping tokens on the same line
    if (data.length > 0 && tok.line === prevLine && tok.startChar < lastEndChar) {
      continue;
    }
    const deltaLine = tok.line - prevLine;
    const deltaStart = deltaLine === 0 ? tok.startChar - prevChar : tok.startChar;
    if (deltaLine < 0 || deltaStart < 0) continue;

    const typeIdx = TOKEN_TYPE_INDEX.get(tok.tokenType) ?? 8;
    let modBits = 0;
    if (tok.modifiers) {
      for (const m of tok.modifiers) {
        const bit = TOKEN_MOD_INDEX.get(m);
        if (bit !== undefined) modBits |= 1 << bit;
      }
    }

    data.push(deltaLine, deltaStart, tok.length, typeIdx, modBits);
    prevLine = tok.line;
    prevChar = tok.startChar;
    lastEndChar = tok.startChar + tok.length;
  }

  return new Uint32Array(data);
}
