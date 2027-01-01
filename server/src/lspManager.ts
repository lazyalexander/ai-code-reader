import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveSafePath } from './fsReader.js';
import { isJsEntrypoint, resolveBundledResource } from './runtime.js';

export interface LspLocation {
  filePath: string;
  isExternal: boolean;
  startLine: number; // 1-based
  startColumn: number; // 1-based
  endLine: number; // 1-based
  endColumn: number; // 1-based
  preview?: string;
}

export interface LspSymbolNode {
  name: string;
  detail?: string;
  kind: string;
  line: number; // 1-based
  endLine: number; // 1-based
  column: number; // 1-based
  children: LspSymbolNode[];
}

interface PendingReq {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const LSP_SYMBOL_KIND: Record<number, string> = {
  1: 'file',
  2: 'module',
  3: 'namespace',
  4: 'package',
  5: 'class',
  6: 'method',
  7: 'property',
  8: 'field',
  9: 'constructor',
  10: 'enum',
  11: 'interface',
  12: 'function',
  13: 'variable',
  14: 'constant',
};

function findPyrightBin(): string {
  if (process.env.PYRIGHT_BIN) return process.env.PYRIGHT_BIN;
  const baseDir = path.dirname(fileURLToPath(import.meta.url));
  const resolved = resolveBundledResource(
    [
      'pyright/langserver.index.js',
      'node_modules/pyright/langserver.index.js',
      'node_modules/.bin/pyright-langserver',
    ],
    baseDir
  );
  return resolved ?? 'pyright-langserver';
}

function detectPythonPath(rootPath: string): string | undefined {
  const candidates = [
    path.join(rootPath, '.venv', 'Scripts', 'python.exe'),
    path.join(rootPath, 'venv', 'Scripts', 'python.exe'),
    path.join(rootPath, '.venv', 'bin', 'python'),
    path.join(rootPath, 'venv', 'bin', 'python'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return undefined;
}

class PyrightSession {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingReq>();
  private recvBuf = Buffer.alloc(0);
  private openedDocs = new Map<string, { mtimeMs: number; version: number }>();
  private initPromise: Promise<void> | null = null;
  private pythonPath: string | undefined;

  constructor(private readonly rootPath: string) {
    this.pythonPath = detectPythonPath(rootPath);
  }

  async ensureStarted(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.startInternal().catch((err) => {
      this.initPromise = null;
      throw err;
    });
    return this.initPromise;
  }

  private async startInternal(): Promise<void> {
    const bin = findPyrightBin();
    // Run JS entrypoints via the bundled runtime instead of relying on #!/usr/bin/env node in PATH
    const proc = isJsEntrypoint(bin)
      ? spawn(process.execPath, [bin, '--stdio'], {
          cwd: this.rootPath,
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      : spawn(bin, ['--stdio'], {
          cwd: this.rootPath,
          shell: process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(bin),
          stdio: ['pipe', 'pipe', 'pipe'],
        });
    this.proc = proc;

    proc.stdout.on('data', (chunk: Buffer) => this.handleStdout(chunk));
    proc.stderr.resume();
    proc.stdin.on('error', () => {
      // Ignore EPIPE when pyright exits while writing
    });
    const cleanupProcess = (reason: string) => {
      if (this.proc !== proc) return;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error(reason));
      }
      this.pending.clear();
      this.openedDocs.clear();
      this.recvBuf = Buffer.alloc(0);
      this.proc = null;
      this.initPromise = null;
    };
    proc.on('error', (err) => {
      cleanupProcess(`pyright-langserver error: ${err.message}`);
    });
    proc.on('exit', () => {
      cleanupProcess('pyright-langserver exited unexpectedly');
    });

    const rootUri = pathToFileURL(this.rootPath).href;
    try {
      await this.request(
        'initialize',
        {
          processId: process.pid,
          rootPath: this.rootPath,
          rootUri,
          workspaceFolders: [{ uri: rootUri, name: path.basename(this.rootPath) }],
          capabilities: {
            textDocument: {
              definition: { linkSupport: true },
              references: {},
              hover: { contentFormat: ['markdown', 'plaintext'] },
              documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            },
            workspace: {
              configuration: true,
              workspaceFolders: true,
            },
          },
          initializationOptions: {
            diagnosticMode: 'openFilesOnly',
          },
        },
        20000
      );
    } catch (err) {
      if (!proc.killed) proc.kill('SIGTERM');
      cleanupProcess((err as Error).message);
      throw err;
    }

    this.notify('initialized', {});
  }

  private sendRaw(msg: Record<string, unknown>): void {
    if (!this.proc || !this.proc.stdin.writable) {
      throw new Error('pyright-langserver is not running');
    }
    const json = JSON.stringify(msg);
    const payload = Buffer.from(json, 'utf8');
    const header = Buffer.from(`Content-Length: ${payload.length}\r\n\r\n`, 'ascii');
    this.proc.stdin.write(Buffer.concat([header, payload]));
  }

  private request(method: string, params: unknown, timeoutMs = 15000): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`LSP request timeout (${method})`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.sendRaw({ jsonrpc: '2.0', id, method, params });
    });
  }

  private notify(method: string, params: unknown): void {
    this.sendRaw({ jsonrpc: '2.0', method, params });
  }

  private handleStdout(chunk: Buffer): void {
    this.recvBuf = Buffer.concat([this.recvBuf, chunk]);

    while (true) {
      const sepIdx = this.recvBuf.indexOf('\r\n\r\n');
      if (sepIdx === -1) break;

      const headerStr = this.recvBuf.subarray(0, sepIdx).toString('ascii');
      const match = /Content-Length:\s*(\d+)/i.exec(headerStr);
      if (!match) {
        this.recvBuf = this.recvBuf.subarray(sepIdx + 4);
        continue;
      }

      const contentLen = Number(match[1]);
      const bodyStart = sepIdx + 4;
      if (this.recvBuf.length < bodyStart + contentLen) break;

      const bodyBuf = this.recvBuf.subarray(bodyStart, bodyStart + contentLen);
      this.recvBuf = this.recvBuf.subarray(bodyStart + contentLen);

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(bodyBuf.toString('utf8')) as Record<string, unknown>;
      } catch {
        continue;
      }

      // Server -> Client Request (must reply so pyright doesn't block)
      if (msg.id !== undefined && typeof msg.method === 'string') {
        this.handleServerRequest(msg.id as number | string, msg.method, msg.params);
        continue;
      }

      // Response to our request
      if (msg.id !== undefined && this.pending.has(Number(msg.id))) {
        const pending = this.pending.get(Number(msg.id))!;
        this.pending.delete(Number(msg.id));
        clearTimeout(pending.timer);
        if (msg.error) {
          const errObj = msg.error as { message?: string };
          pending.reject(new Error(errObj.message || 'LSP error'));
        } else {
          pending.resolve(msg.result);
        }
      }
    }
  }

  private handleServerRequest(
    id: number | string,
    method: string,
    params: unknown
  ): void {
    if (method === 'workspace/configuration') {
      const items = ((params as { items?: Array<{ section?: string }> })?.items ?? []);
      const result = items.map((item) => {
        if (item.section === 'python') {
          return {
            ...(this.pythonPath ? { pythonPath: this.pythonPath } : {}),
            analysis: {
              diagnosticMode: 'openFilesOnly',
              autoSearchPaths: true,
              useLibraryCodeForTypes: true,
            },
          };
        }
        if (item.section === 'python.analysis') {
          return {
            diagnosticMode: 'openFilesOnly',
            autoSearchPaths: true,
            useLibraryCodeForTypes: true,
          };
        }
        return {};
      });
      this.sendRaw({ jsonrpc: '2.0', id, result });
      return;
    }

    // Acknowledge client/registerCapability, window/workDoneProgress/create, etc.
    this.sendRaw({ jsonrpc: '2.0', id, result: null });
  }

  private async ensureDocumentOpen(relPath: string): Promise<string> {
    await this.ensureStarted();
    const absPath = resolveSafePath(this.rootPath, relPath);
    const uri = pathToFileURL(absPath).href;
    const mtimeMs = fs.statSync(absPath).mtimeMs;
    const existing = this.openedDocs.get(uri);

    if (!existing) {
      const text = fs.readFileSync(absPath, 'utf8');
      this.openedDocs.set(uri, { mtimeMs, version: 1 });
      this.notify('textDocument/didOpen', {
        textDocument: {
          uri,
          languageId: 'python',
          version: 1,
          text,
        },
      });
    } else if (existing.mtimeMs !== mtimeMs) {
      const text = fs.readFileSync(absPath, 'utf8');
      const nextVersion = existing.version + 1;
      this.openedDocs.set(uri, { mtimeMs, version: nextVersion });
      this.notify('textDocument/didChange', {
        textDocument: { uri, version: nextVersion },
        contentChanges: [{ text }],
      });
    }
    return uri;
  }

  private readLinePreview(absPath: string, zeroBasedLine: number): string | undefined {
    try {
      const stat = fs.statSync(absPath);
      if (stat.size > 2 * 1024 * 1024) return undefined;
      const lines = fs.readFileSync(absPath, 'utf8').split(/\r?\n/);
      return lines[zeroBasedLine]?.trim().slice(0, 200);
    } catch {
      return undefined;
    }
  }

  private toLspLocation(rawUri: string, range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  }): LspLocation {
    const absPath = fileURLToPath(rawUri);
    const rootResolved = fs.existsSync(this.rootPath)
      ? fs.realpathSync(this.rootPath)
      : path.resolve(this.rootPath);
    const absReal = fs.existsSync(absPath) ? fs.realpathSync(absPath) : absPath;
    const inside =
      absReal === rootResolved || absReal.startsWith(rootResolved + path.sep);
    const filePath = inside
      ? path.relative(rootResolved, absReal).split(path.sep).join('/')
      : absPath;

    return {
      filePath,
      isExternal: !inside,
      startLine: range.start.line + 1,
      startColumn: range.start.character + 1,
      endLine: range.end.line + 1,
      endColumn: range.end.character + 1,
      preview: this.readLinePreview(absPath, range.start.line),
    };
  }

  private normalizeLocations(raw: unknown): LspLocation[] {
    if (!raw) return [];
    const arr = Array.isArray(raw) ? raw : [raw];
    const results: LspLocation[] = [];
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      if (typeof obj.uri === 'string' && obj.range) {
        results.push(
          this.toLspLocation(
            obj.uri,
            obj.range as { start: { line: number; character: number }; end: { line: number; character: number } }
          )
        );
      } else if (typeof obj.targetUri === 'string' && (obj.targetSelectionRange || obj.targetRange)) {
        const range = (obj.targetSelectionRange ?? obj.targetRange) as {
          start: { line: number; character: number };
          end: { line: number; character: number };
        };
        results.push(this.toLspLocation(obj.targetUri, range));
      }
    }
    return results;
  }

  async definition(relPath: string, line1: number, column1: number): Promise<LspLocation[]> {
    const uri = await this.ensureDocumentOpen(relPath);
    const raw = await this.request('textDocument/definition', {
      textDocument: { uri },
      position: { line: Math.max(0, line1 - 1), character: Math.max(0, column1 - 1) },
    });
    return this.normalizeLocations(raw);
  }

  async references(
    relPath: string,
    line1: number,
    column1: number,
    includeDeclaration = false
  ): Promise<LspLocation[]> {
    const uri = await this.ensureDocumentOpen(relPath);
    const raw = await this.request(
      'textDocument/references',
      {
        textDocument: { uri },
        position: { line: Math.max(0, line1 - 1), character: Math.max(0, column1 - 1) },
        context: { includeDeclaration },
      },
      25000
    );
    return this.normalizeLocations(raw).slice(0, 120);
  }

  async hover(relPath: string, line1: number, column1: number): Promise<string | null> {
    const uri = await this.ensureDocumentOpen(relPath);
    const raw = (await this.request('textDocument/hover', {
      textDocument: { uri },
      position: { line: Math.max(0, line1 - 1), character: Math.max(0, column1 - 1) },
    })) as { contents?: unknown } | null;

    if (!raw || !raw.contents) return null;
    const c = raw.contents;
    if (typeof c === 'string') return c;
    if (Array.isArray(c)) {
      return c
        .map((x) => (typeof x === 'string' ? x : (x as { value?: string }).value ?? ''))
        .filter(Boolean)
        .join('\n\n');
    }
    if (typeof c === 'object' && 'value' in (c as Record<string, unknown>)) {
      return String((c as { value: unknown }).value);
    }
    return null;
  }

  async documentSymbols(relPath: string): Promise<LspSymbolNode[]> {
    const uri = await this.ensureDocumentOpen(relPath);
    const raw = await this.request('textDocument/documentSymbol', {
      textDocument: { uri },
    });
    if (!Array.isArray(raw)) return [];

    const mapNode = (node: Record<string, unknown>): LspSymbolNode | null => {
      if (typeof node.name !== 'string') return null;
      const range = (node.selectionRange ?? node.range) as
        | { start: { line: number; character: number }; end: { line: number; character: number } }
        | undefined;
      const fullRange = (node.range ?? range) as
        | { start: { line: number; character: number }; end: { line: number; character: number } }
        | undefined;
      if (!range || !fullRange) return null;

      const kindNum = Number(node.kind ?? 13);
      const childrenRaw = Array.isArray(node.children) ? node.children : [];
      const children = childrenRaw
        .map((c) => mapNode(c as Record<string, unknown>))
        .filter((x): x is LspSymbolNode => x !== null);

      return {
        name: node.name,
        detail: typeof node.detail === 'string' && node.detail ? node.detail : undefined,
        kind: LSP_SYMBOL_KIND[kindNum] ?? 'symbol',
        line: range.start.line + 1,
        endLine: fullRange.end.line + 1,
        column: range.start.character + 1,
        children,
      };
    };

    return raw
      .map((item) => mapNode(item as Record<string, unknown>))
      .filter((x): x is LspSymbolNode => x !== null);
  }

  close(): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('LSP session closed'));
    }
    this.pending.clear();
    if (this.proc && !this.proc.killed) {
      this.proc.kill('SIGTERM');
    }
    this.proc = null;
    this.initPromise = null;
  }
}

export class LspManager {
  private sessions = new Map<string, PyrightSession>();

  private getSession(rootPath: string): PyrightSession {
    const resolved = path.resolve(rootPath);
    let session = this.sessions.get(resolved);
    if (!session) {
      session = new PyrightSession(resolved);
      this.sessions.set(resolved, session);
    }
    return session;
  }

  definition(rootPath: string, relPath: string, line: number, column: number) {
    return this.getSession(rootPath).definition(relPath, line, column);
  }

  references(rootPath: string, relPath: string, line: number, column: number) {
    return this.getSession(rootPath).references(relPath, line, column);
  }

  hover(rootPath: string, relPath: string, line: number, column: number) {
    return this.getSession(rootPath).hover(relPath, line, column);
  }

  documentSymbols(rootPath: string, relPath: string) {
    return this.getSession(rootPath).documentSymbols(relPath);
  }

  resetProject(rootPath: string): void {
    const resolved = path.resolve(rootPath);
    const existing = this.sessions.get(resolved);
    if (existing) {
      existing.close();
      this.sessions.delete(resolved);
    }
  }

  closeAll(): void {
    for (const s of this.sessions.values()) {
      s.close();
    }
    this.sessions.clear();
  }
}
