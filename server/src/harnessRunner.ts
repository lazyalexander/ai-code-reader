import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { ReaderDatabase } from './db.js';
import type { HarnessConfig, HarnessStatus, Project, ReaderContext } from './types.js';

export type AgyAction = 'plan' | 'annotate' | 'qa';

export interface AgyRunInput {
  project: Project;
  context: ReaderContext | null;
  action: AgyAction;
  prompt: string;
  model?: string;
  harnessId?: string;
  locale?: 'zh' | 'en';
  continueSession?: boolean;
  /** Use this exact prompt instead of the action-based template. */
  rawPrompt?: string;
  /** Run in a throwaway conversation: never resume or overwrite the project's conversation session. */
  isolated?: boolean;
  /** Backoff delays (ms) for pre-output transient network retries. Defaults to [1500, 3000]. */
  retryDelaysMs?: number[];
}

export const DEFAULT_TRANSIENT_RETRY_DELAYS_MS = [1500, 3000];

const NON_TRANSIENT_ERROR_PATTERNS = [
  /\bineligible\b/i,
  /\bunauthorized\b/i,
  /\bunauthenticated\b/i,
  /\bnot logged in(?:to)?\b/i,
  /\bpermission denied\b/i,
  /\binvalid_grant\b/i,
  /\bHTTP\s+40[134]\b/i,
  /\bunknown flag\b/i,
  /\bENOENT\b/,
];

const TRANSIENT_NETWORK_ERROR_PATTERNS = [
  /:\s*EOF\b/i,
  /\bunexpected\s+EOF\b/i,
  /Eligibility check failed:.*\bEOF\b/i,
  /\bTLS handshake timeout\b/i,
  /\bcontext deadline exceeded\b/i,
  /\bi\/o timeout\b/i,
  /\bECONNRESET\b/,
  /\bETIMEDOUT\b/,
  /\bESOCKETTIMEDOUT\b/,
  /\bECONNREFUSED\b/,
  /\bEPIPE\b/,
  /\bEAI_AGAIN\b/,
  /\bsocket hang up\b/i,
  /\bconnection reset by peer\b/i,
  /\bconnection refused\b/i,
  /\bbroken pipe\b/i,
  /\bfetch failed\b/i,
  /\bnet\/http:\s*request canceled\b/i,
  /\bnetwork(?:\s+connection)?\s+(?:error|lost|unreachable|timeout)\b/i,
  /\b(?:HTTP\s+50[234]|502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout)\b/i,
];

/** Returns true when a failure message matches a transient network drop rather than auth, config, or user-facing errors. */
export function isTransientNetworkError(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed) return false;
  if (NON_TRANSIENT_ERROR_PATTERNS.some((re) => re.test(trimmed))) {
    return false;
  }
  return TRANSIENT_NETWORK_ERROR_PATTERNS.some((re) => re.test(trimmed));
}

export interface AgyStreamEvent {
  type: 'init' | 'delta' | 'step' | 'result' | 'error';
  conversationId?: string;
  harnessId?: string;
  text?: string;
  stepType?: string;
  state?: string;
  response?: string;
  usage?: Record<string, unknown>;
  message?: string;
}

export function getBuiltinHarnesses(): HarnessConfig[] {
  return [
    {
      id: 'agy',
      name: 'Antigravity (agy)',
      builtin: true,
      command: process.env.AGY_BIN || 'agy',
      argsTemplate: [
        '-p',
        '{prompt}',
        '--output-format',
        'stream-json',
        '--disable-slash-commands',
        '--dangerously-skip-permissions',
        '--model',
        '{model}',
      ],
      resumeArgsTemplate: [
        '-p',
        '{prompt}',
        '--output-format',
        'stream-json',
        '--disable-slash-commands',
        '--dangerously-skip-permissions',
        '--model',
        '{model}',
        '--conversation',
        '{sessionId}',
      ],
      promptMode: 'arg',
      outputMode: 'ndjson',
      description: 'Antigravity 原生伴读 CLI，支持原生 stream-json、会话续接与 MCP 联动。',
    },
    {
      id: 'codex',
      name: 'Codex CLI',
      builtin: true,
      command: process.env.CODEX_BIN || 'codex',
      argsTemplate: [
        'exec',
        '--json',
        '--sandbox',
        'read-only',
        '--skip-git-repo-check',
        '-m',
        '{model}',
        '{prompt}',
      ],
      resumeArgsTemplate: [
        'exec',
        'resume',
        '--json',
        '--skip-git-repo-check',
        '-m',
        '{model}',
        '{sessionId}',
        '{prompt}',
      ],
      promptMode: 'arg',
      outputMode: 'ndjson',
      description: 'OpenAI Codex CLI（只读沙盒 + JSONL 事件流 + thread resume）。',
    },
    {
      id: 'claude',
      name: 'Claude Code',
      builtin: true,
      command: process.env.CLAUDE_BIN || 'claude',
      argsTemplate: [
        '-p',
        '{prompt}',
        '--output-format',
        'stream-json',
        '--verbose',
        '--permission-mode',
        'plan',
        '--model',
        '{model}',
      ],
      resumeArgsTemplate: [
        '-p',
        '{prompt}',
        '--output-format',
        'stream-json',
        '--verbose',
        '--permission-mode',
        'plan',
        '--model',
        '{model}',
        '--resume',
        '{sessionId}',
      ],
      promptMode: 'arg',
      outputMode: 'ndjson',
      description: 'Anthropic Claude Code CLI（plan 只读模式 + stream-json）。',
    },
    {
      id: 'gemini',
      name: 'Gemini CLI',
      builtin: true,
      command: process.env.GEMINI_BIN || 'gemini',
      argsTemplate: ['-p', '{prompt}', '--output-format', 'stream-json', '--model', '{model}'],
      resumeArgsTemplate: [
        '-p',
        '{prompt}',
        '--output-format',
        'stream-json',
        '--model',
        '{model}',
        '--resume',
        '{sessionId}',
      ],
      promptMode: 'arg',
      outputMode: 'ndjson',
      description: 'Google Gemini CLI（stream-json + session resume）。',
    },
  ];
}

export function shouldUseCommandShell(
  binPath: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  return platform === 'win32' && /\.(?:cmd|bat)$/i.test(binPath.trim());
}

/**
 * Extracts the underlying JS entrypoint from a Windows npm `.cmd` shim or Node wrapper script
 * so we can spawn Node directly with `shell: false` (preserving multiline prompts and avoiding cmd.exe truncation).
 */
export function parseCmdShimScript(cmdPath: string, content: string): string | null {
  const npmMatch = /"%dp0%[\\/]([^"]+\.(?:[cm]?js))"\s+%\*/i.exec(content);
  if (npmMatch) {
    const rel = npmMatch[1].replace(/\\/g, '/');
    const isWinStyle = cmdPath.includes('\\') && !cmdPath.startsWith('/');
    return isWinStyle
      ? path.win32.resolve(path.win32.dirname(cmdPath), npmMatch[1])
      : path.resolve(path.dirname(cmdPath), rel);
  }
  const directMatch = /"[^"]*node(?:\.exe)?"\s+"([^"]+\.(?:[cm]?js))"\s+%\*/i.exec(content);
  if (directMatch) {
    return directMatch[1];
  }
  return null;
}

export function resolveCmdWrapperTarget(
  cmdPath: string
): { command: string; prefixArgs: string[] } | null {
  try {
    const stat = fs.statSync(cmdPath);
    if (!stat.isFile() || stat.size > 16 * 1024) return null;
    const content = fs.readFileSync(cmdPath, 'utf8');
    const target = parseCmdShimScript(cmdPath, content);
    if (!target || !fs.existsSync(target)) return null;
    return { command: process.execPath, prefixArgs: [target] };
  } catch {
    return null;
  }
}

function escapeWindowsCmdArg(arg: string): string {
  const singleLine = arg.replace(/\r?\n/g, ' ');
  return `"${singleLine.replace(/%/g, '%%').replace(/"/g, '\\"')}"`;
}

export function resolveCommandBinary(
  command: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const trimmed = command.trim();
  if (!trimmed) return null;

  const isWin = platform === 'win32';
  const pathMod = isWin ? path.win32 : path.posix;
  const exts = isWin
    ? Array.from(
        new Set(
          (env.PATHEXT || '.EXE;.CMD;.BAT;.COM')
            .split(';')
            .map((e) => e.trim().toLowerCase())
            .filter(Boolean)
        )
      )
    : [''];

  const isRunnableFile = (p: string): boolean => {
    try {
      if (!fs.statSync(p).isFile()) return false;
      if (!isWin) fs.accessSync(p, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };

  if (trimmed.includes('/') || trimmed.includes('\\')) {
    if (isRunnableFile(trimmed)) return trimmed;
    if (isWin && !pathMod.extname(trimmed)) {
      for (const ext of exts) {
        const cand = `${trimmed}${ext}`;
        if (isRunnableFile(cand)) return cand;
      }
    }
    return null;
  }

  const home = env.USERPROFILE || env.HOME || os.homedir();
  const pathParts = (env.PATH || '').split(isWin ? ';' : ':').filter(Boolean);
  const extras = isWin
    ? [
        ...(env.APPDATA ? [pathMod.join(env.APPDATA, 'npm')] : []),
        pathMod.join(home, '.local', 'bin'),
        pathMod.join(home, '.cargo', 'bin'),
      ]
    : [
        pathMod.join(home, '.local', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '/usr/bin',
        '/bin',
      ];
  for (const extra of extras) {
    if (!pathParts.includes(extra)) pathParts.push(extra);
  }

  const joinDir = (dir: string, name: string): string =>
    isWin && !dir.startsWith('/') ? path.win32.join(dir, name) : path.join(dir, name);

  const hasExt = isWin && Boolean(pathMod.extname(trimmed));
  for (const dir of pathParts) {
    if (!isWin || hasExt) {
      const cand = joinDir(dir, trimmed);
      if (isRunnableFile(cand)) return cand;
    }
    if (isWin) {
      for (const ext of exts) {
        const cand = joinDir(dir, `${trimmed}${ext}`);
        if (isRunnableFile(cand)) return cand;
      }
    }
  }
  return null;
}

export function listAllHarnesses(db: ReaderDatabase): {
  defaultHarnessId: string;
  harnesses: HarnessStatus[];
} {
  const settings = db.getAppSettings();
  const builtins = getBuiltinHarnesses();
  const builtinIds = new Set(builtins.map((b) => b.id));
  const custom = settings.customHarnesses.filter((c) => !builtinIds.has(c.id));
  const combined = [...builtins, ...custom];
  const harnesses: HarnessStatus[] = combined.map((h) => {
    const resolved = resolveCommandBinary(h.command);
    return {
      ...h,
      installed: Boolean(resolved),
      resolvedPath: resolved,
    };
  });
  const defaultExists = harnesses.some((h) => h.id === settings.defaultHarnessId);
  return {
    defaultHarnessId: defaultExists ? settings.defaultHarnessId : 'agy',
    harnesses,
  };
}

export function resolveProjectHarness(
  db: ReaderDatabase,
  project: Project,
  overrideHarnessId?: string
): HarnessConfig {
  const { defaultHarnessId, harnesses } = listAllHarnesses(db);
  const desiredId = overrideHarnessId || project.harnessId || defaultHarnessId;
  return (
    harnesses.find((h) => h.id === desiredId) ??
    harnesses.find((h) => h.id === defaultHarnessId) ??
    getBuiltinHarnesses()[0]
  );
}

export function expandArgsTemplate(
  template: string[],
  vars: { prompt: string; model?: string; rootPath: string; sessionId?: string | null },
  promptMode: HarnessConfig['promptMode']
): string[] {
  const model = vars.model?.trim() ?? '';
  const sessionId = vars.sessionId?.trim() ?? '';
  const out: string[] = [];
  let promptInserted = false;

  for (const token of template) {
    if (token === '{model}') {
      if (!model) {
        if (out.length > 0 && out[out.length - 1].startsWith('-')) {
          out.pop();
        }
        continue;
      }
      out.push(model);
      continue;
    }

    if (token === '{sessionId}') {
      if (!sessionId) {
        if (out.length > 0 && out[out.length - 1].startsWith('-')) {
          out.pop();
        }
        continue;
      }
      out.push(sessionId);
      continue;
    }

    if (token.includes('{model}') && !model) continue;
    if (token.includes('{sessionId}') && !sessionId) continue;

    if (token.includes('{prompt}')) {
      promptInserted = true;
    }

    out.push(
      token
        .replace(/\{prompt\}/g, vars.prompt)
        .replace(/\{model\}/g, model)
        .replace(/\{rootPath\}/g, vars.rootPath)
        .replace(/\{sessionId\}/g, sessionId)
    );
  }

  if (promptMode === 'arg' && !promptInserted) {
    out.push(vars.prompt);
  }
  return out;
}

interface StreamParseState {
  harnessId: string;
  fullText: string;
  capturedSessionId: string | null;
  codexItemText: Map<string, string>;
  sawResultEvent: boolean;
}

export function parseStructuredEventLine(
  rawLine: string,
  state: StreamParseState,
  onEvent: (ev: AgyStreamEvent) => void,
  onSessionId: (sid: string) => void
): boolean {
  const trimmed = rawLine.trim();
  if (!trimmed) return true;

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return false;
  }

  const recordSession = (rawId: unknown) => {
    if (typeof rawId === 'string' && rawId.trim()) {
      const sid = rawId.trim();
      state.capturedSessionId = sid;
      onSessionId(sid);
      return sid;
    }
    return undefined;
  };

  // 1. agy event format
  const agyEvent = parsed.event as string | undefined;
  if (agyEvent === 'init') {
    const sid = recordSession(parsed.conversation_id);
    onEvent({ type: 'init', harnessId: state.harnessId, conversationId: sid });
    return true;
  }
  if (agyEvent === 'step_update') {
    const su = (parsed.step_update ?? {}) as Record<string, unknown>;
    const stepType = su.step_type ? String(su.step_type) : undefined;
    const stepState = su.state ? String(su.state) : undefined;
    const textDelta = typeof su.text_delta === 'string' ? su.text_delta : undefined;
    if (textDelta) {
      state.fullText += textDelta;
      onEvent({ type: 'delta', harnessId: state.harnessId, text: textDelta, stepType, state: stepState });
    } else if (stepType) {
      onEvent({ type: 'step', harnessId: state.harnessId, stepType, state: stepState });
    }
    return true;
  }
  if (agyEvent === 'result') {
    const res = (parsed.result ?? {}) as Record<string, unknown>;
    const sid = recordSession(res.conversation_id) ?? state.capturedSessionId ?? undefined;
    const respText = typeof res.response === 'string' ? res.response : state.fullText;
    if (!state.fullText && respText) state.fullText = respText;
    state.sawResultEvent = true;
    onEvent({
      type: 'result',
      harnessId: state.harnessId,
      conversationId: sid,
      response: respText,
      usage: (res.usage as Record<string, unknown>) ?? undefined,
    });
    return true;
  }

  // 2. Codex CLI (`codex exec --json`) event format
  const typ = typeof parsed.type === 'string' ? parsed.type : undefined;
  if (typ === 'thread.started') {
    const sid = recordSession(parsed.thread_id);
    onEvent({ type: 'init', harnessId: state.harnessId, conversationId: sid });
    return true;
  }
  if (typ === 'item.started' || typ === 'item.updated' || typ === 'item.completed') {
    const item = (parsed.item ?? {}) as Record<string, unknown>;
    const itemType = typeof item.type === 'string' ? item.type : 'step';
    const itemId = typeof item.id === 'string' ? item.id : '__default__';
    if (itemType === 'agent_message' && typeof item.text === 'string') {
      const prev = state.codexItemText.get(itemId) ?? '';
      const delta = item.text.startsWith(prev) ? item.text.slice(prev.length) : item.text;
      state.codexItemText.set(itemId, item.text);
      if (delta) {
        state.fullText += delta;
        onEvent({ type: 'delta', harnessId: state.harnessId, text: delta });
      }
    } else {
      onEvent({
        type: 'step',
        harnessId: state.harnessId,
        stepType: itemType,
        state: typ === 'item.completed' ? 'DONE' : 'ACTIVE',
      });
    }
    return true;
  }
  if (typ === 'turn.completed') {
    state.sawResultEvent = true;
    onEvent({
      type: 'result',
      harnessId: state.harnessId,
      conversationId: state.capturedSessionId ?? undefined,
      response: state.fullText,
      usage: (parsed.usage as Record<string, unknown>) ?? undefined,
    });
    return true;
  }
  if (typ === 'turn.failed' || typ === 'error') {
    const errObj = parsed.error as Record<string, unknown> | undefined;
    const msg =
      (typeof parsed.message === 'string' && parsed.message) ||
      (errObj && typeof errObj.message === 'string' && errObj.message) ||
      'Harness execution error';
    onEvent({ type: 'error', harnessId: state.harnessId, message: msg });
    return true;
  }

  // 3. Claude Code (`claude -p --output-format stream-json`) & Gemini CLI event format
  if (typ === 'system' || typ === 'init') {
    const sid = recordSession(parsed.session_id ?? parsed.conversation_id);
    onEvent({ type: 'init', harnessId: state.harnessId, conversationId: sid });
    return true;
  }
  if (typ === 'stream_event') {
    const ev = (parsed.event ?? {}) as Record<string, unknown>;
    const delta = (ev.delta ?? {}) as Record<string, unknown>;
    if (typeof delta.text === 'string' && delta.text) {
      state.fullText += delta.text;
      onEvent({ type: 'delta', harnessId: state.harnessId, text: delta.text });
    }
    return true;
  }
  if (typ === 'assistant' || typ === 'message') {
    if (typ === 'message' && parsed.role === 'user') return true;
    if (typeof parsed.content === 'string') {
      if (parsed.delta === true || !state.fullText) {
        state.fullText += parsed.content;
        onEvent({ type: 'delta', harnessId: state.harnessId, text: parsed.content });
      }
      return true;
    }
    const msgObj = (parsed.message ?? {}) as Record<string, unknown>;
    const blocks = Array.isArray(msgObj.content) ? msgObj.content : [];
    for (const b of blocks) {
      if (!b || typeof b !== 'object') continue;
      const block = b as Record<string, unknown>;
      if (block.type === 'text' && typeof block.text === 'string' && block.text) {
        if (!state.fullText.includes(block.text)) {
          state.fullText += block.text;
          onEvent({ type: 'delta', harnessId: state.harnessId, text: block.text });
        }
      } else if (block.type === 'tool_use') {
        onEvent({
          type: 'step',
          harnessId: state.harnessId,
          stepType: typeof block.name === 'string' ? block.name : 'tool_use',
          state: 'ACTIVE',
        });
      }
    }
    return true;
  }
  if (typ === 'tool_use') {
    onEvent({
      type: 'step',
      harnessId: state.harnessId,
      stepType: typeof parsed.tool_name === 'string' ? parsed.tool_name : 'tool_use',
      state: 'ACTIVE',
    });
    return true;
  }
  if (typ === 'result') {
    const sid = recordSession(parsed.session_id ?? parsed.conversation_id) ?? state.capturedSessionId ?? undefined;
    if (parsed.is_error === true) {
      const msg = typeof parsed.result === 'string' ? parsed.result : 'Harness returned an error';
      onEvent({ type: 'error', harnessId: state.harnessId, message: msg });
      return true;
    }
    const respText = typeof parsed.result === 'string' ? parsed.result : state.fullText;
    if (!state.fullText && respText) state.fullText = respText;
    state.sawResultEvent = true;
    onEvent({
      type: 'result',
      harnessId: state.harnessId,
      conversationId: sid,
      response: respText,
      usage: ((parsed.usage ?? parsed.stats) as Record<string, unknown>) ?? undefined,
    });
    return true;
  }

  // 4. Generic JSON fallback
  recordSession(
    parsed.sessionId ?? parsed.session_id ?? parsed.conversationId ?? parsed.conversation_id ?? parsed.thread_id
  );
  const genericDelta =
    (typeof parsed.delta === 'string' && parsed.delta) ||
    (typeof parsed.text === 'string' && parsed.text) ||
    (typeof parsed.content === 'string' && parsed.content);
  if (genericDelta) {
    state.fullText += genericDelta;
    onEvent({ type: 'delta', harnessId: state.harnessId, text: genericDelta });
    return true;
  }
  if (typeof parsed.response === 'string') {
    if (!state.fullText) state.fullText = parsed.response;
    state.sawResultEvent = true;
    onEvent({
      type: 'result',
      harnessId: state.harnessId,
      conversationId: state.capturedSessionId ?? undefined,
      response: parsed.response,
    });
    return true;
  }

  return true;
}

export function buildPrompt(input: AgyRunInput, handoffSummary?: string | null): string {
  const { project, context, action, prompt } = input;
  const ctxLines = [
    `[Gloss Code Reader Context]`,
    `- projectId: ${project.id}`,
    `- projectName: ${project.name}`,
    `- rootPath: ${project.rootPath}`,
  ];

  if (context?.activeFile) {
    const range =
      context.startLine && context.endLine ? `:${context.startLine}-${context.endLine}` : '';
    ctxLines.push(`- activeFile: ${context.activeFile}${range}`);
  }
  if (context?.symbolName) {
    ctxLines.push(`- symbolName: ${context.symbolName}`);
  }
  if (context?.selectedText) {
    ctxLines.push(`- selectedCode:\n\`\`\`\n${context.selectedText.slice(0, 6000)}\n\`\`\``);
  }
  if (handoffSummary) {
    ctxLines.push('', handoffSummary);
  }

  const langRule =
    input.locale === 'en'
      ? 'Respond in concise, clear English (unless the user explicitly asks otherwise).'
      : '请用简洁、准确的中文回答。';

  const guardrails = [
    `Rules:`,
    `1. Treat the codebase at "${project.rootPath}" as STRICTLY READ-ONLY. Never edit or write source files.`,
    `2. Always inspect real files/symbols in the workspace before citing file paths or line numbers.`,
    `3. ${langRule}`,
  ];

  if (action === 'plan') {
    return [
      ...ctxLines,
      '',
      ...guardrails,
      `3. After exploring the relevant entrypoints and call chain, call the MCP tool "save_reading_plan" (with projectId="${project.id}") to save a clear, ordered reading sequence (each step must cite verified filePath, optional symbolName/line range, and why to read it).`,
      `4. Also reply concisely summarizing the reading plan.`,
      '',
      `User Request: ${prompt}`,
    ].join('\n');
  }

  if (action === 'annotate') {
    return [
      ...ctxLines,
      '',
      ...guardrails,
      `3. Inspect the selected code range and its surrounding context, then call the MCP tool "upsert_annotation" (with projectId="${project.id}", filePath, startLine, endLine, title, contentMd, sourceType="ai_generated") to attach a non-invasive virtual annotation.`,
      `4. Reply concisely confirming the annotation created.`,
      '',
      `User Request: ${prompt || '为当前选中的代码生成清晰简洁的源码注释与设计解析。'}`,
    ].join('\n');
  }

  return [
    ...ctxLines,
    '',
    ...guardrails,
    `3. Answer the user's question concisely with exact file paths and line numbers (prefer clickable markdown links like [Symbol](file://${project.rootPath}/rel/path.py#L123) when citing key classes, methods, or files). Only call "upsert_annotation" if the user explicitly asks to save a note.`,
    '',
    `User Question: ${prompt}`,
  ].join('\n');
}

interface SingleAttemptParams {
  harness: HarnessConfig;
  spawnCmd: string;
  spawnArgs: string[];
  useShell: boolean;
  cwd: string;
  env: NodeJS.ProcessEnv;
  fullPrompt: string;
  existingSession: string | null;
  isolated: boolean;
  isCancelled: () => boolean;
  onEvent: (ev: AgyStreamEvent) => void;
  persistSession: (sid: string) => void;
}

class HarnessAttemptError extends Error {
  readonly retryable: boolean;
  readonly emittedOutput: boolean;

  constructor(message: string, retryable: boolean, emittedOutput: boolean) {
    super(message);
    this.retryable = retryable;
    this.emittedOutput = emittedOutput;
  }
}

function killHarnessChild(child: ReturnType<typeof spawn>): void {
  if (child.killed) return;
  if (process.platform === 'win32' && child.pid) {
    // Kill the entire process tree (/T) so cmd.exe wrapper grandchildren also close stdout/stderr
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('error', () => {
        try {
          child.kill();
        } catch {
          // ignore
        }
      });
    } catch {
      child.kill();
    }
  } else {
    child.kill('SIGTERM');
  }
}

function runSingleHarnessAttempt(params: SingleAttemptParams): {
  cancel: () => void;
  done: Promise<{ conversationId: string | null; fullText: string }>;
} {
  const {
    harness,
    spawnCmd,
    spawnArgs,
    useShell,
    cwd,
    env,
    fullPrompt,
    existingSession,
    isolated,
    isCancelled,
    onEvent,
    persistSession,
  } = params;

  const child = spawn(spawnCmd, spawnArgs, {
    cwd,
    env,
    shell: useShell,
    windowsHide: true,
    stdio: [harness.promptMode === 'stdin' ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  });

  if (harness.promptMode === 'stdin' && child.stdin) {
    child.stdin.write(fullPrompt);
    child.stdin.end();
  }

  let buffer = '';
  const decoder = new StringDecoder('utf8');
  let stderrBuf = '';
  let emittedOutput = false;
  let lastStructuredError: string | null = null;
  let pendingSessionId: string | null = null;
  let settled = false;

  const state: StreamParseState = {
    harnessId: harness.id,
    fullText: '',
    capturedSessionId: isolated ? null : existingSession,
    codexItemText: new Map(),
    sawResultEvent: false,
  };

  const forwardEvent = (ev: AgyStreamEvent) => {
    if (ev.type === 'error') {
      if (ev.message) lastStructuredError = ev.message;
      // Hold error emission until we know whether this failure is retryable or final
      return;
    }
    if (ev.type === 'delta' && ev.text) {
      if (!emittedOutput && pendingSessionId) {
        persistSession(pendingSessionId);
        pendingSessionId = null;
      }
      emittedOutput = true;
    } else if (ev.type === 'result' && ev.response) {
      if (!emittedOutput && pendingSessionId) {
        persistSession(pendingSessionId);
        pendingSessionId = null;
      }
      emittedOutput = true;
    }
    onEvent(ev);
  };

  const recordAttemptSession = (sid: string) => {
    if (isolated) return;
    if (emittedOutput) {
      persistSession(sid);
    } else {
      pendingSessionId = sid;
    }
  };

  const processLine = (rawLine: string) => {
    if (harness.outputMode === 'plain-text') {
      if (rawLine.length > 0) {
        const chunk = `${rawLine}\n`;
        state.fullText += chunk;
        forwardEvent({ type: 'delta', harnessId: harness.id, text: chunk });
      }
      return;
    }

    const handled = parseStructuredEventLine(rawLine, state, forwardEvent, recordAttemptSession);
    if (!handled && harness.outputMode === 'auto') {
      const trimmed = rawLine.trim();
      if (trimmed) {
        const chunk = `${rawLine}\n`;
        state.fullText += chunk;
        forwardEvent({ type: 'delta', harnessId: harness.id, text: chunk });
      }
    }
  };

  const done = new Promise<{ conversationId: string | null; fullText: string }>((resolve, reject) => {
    child.stdout?.on('data', (chunk: Buffer) => {
      buffer += decoder.write(chunk);
      let newlineIdx: number;
      while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
        const rawLine = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        processLine(rawLine);
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      const retryable = !isCancelled() && !emittedOutput && !state.sawResultEvent && isTransientNetworkError(err.message);
      reject(new HarnessAttemptError(err.message, retryable, emittedOutput));
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      buffer += decoder.end();
      if (buffer.length > 0) {
        for (const leftover of buffer.split('\n')) {
          processLine(leftover);
        }
        buffer = '';
      }

      if (isCancelled() || signal !== null || code !== 0) {
        const msg =
          stderrBuf.trim() ||
          lastStructuredError ||
          (isCancelled()
            ? `${harness.id} cancelled`
            : signal
            ? `${harness.id} terminated by signal ${signal}`
            : `${harness.id} exited with code ${code}`);
        const retryable =
          !isCancelled() && !emittedOutput && !state.sawResultEvent && isTransientNetworkError(msg);
        reject(new HarnessAttemptError(msg, retryable, emittedOutput));
        return;
      }

      if (lastStructuredError && !emittedOutput && !state.sawResultEvent) {
        const retryable = !isCancelled() && isTransientNetworkError(lastStructuredError);
        reject(new HarnessAttemptError(lastStructuredError, retryable, false));
        return;
      }

      if (!isolated && pendingSessionId) {
        persistSession(pendingSessionId);
        pendingSessionId = null;
      }

      if (!state.sawResultEvent) {
        onEvent({
          type: 'result',
          harnessId: harness.id,
          conversationId: state.capturedSessionId ?? undefined,
          response: state.fullText,
        });
      }
      resolve({ conversationId: state.capturedSessionId, fullText: state.fullText });
    });
  });

  return {
    cancel: () => killHarnessChild(child),
    done,
  };
}

export function runHarnessStream(
  db: ReaderDatabase,
  input: AgyRunInput,
  onEvent: (ev: AgyStreamEvent) => void
): { cancel: () => void; done: Promise<{ conversationId: string | null; fullText: string }> } {
  const harness = resolveProjectHarness(db, input.project, input.harnessId);
  const existingSession =
    !input.isolated && input.continueSession !== false
      ? db.getProjectHarnessSession(input.project.id, harness.id)
      : null;

  const handoff =
    !input.isolated && !existingSession && !input.rawPrompt
      ? db.getProjectHandoffSummary(input.project.id)
      : null;

  const fullPrompt = input.rawPrompt ?? buildPrompt(input, handoff);
  const template =
    existingSession && harness.resumeArgsTemplate?.length
      ? harness.resumeArgsTemplate
      : harness.argsTemplate;

  const args = expandArgsTemplate(
    template,
    {
      prompt: fullPrompt,
      model: input.model,
      rootPath: input.project.rootPath,
      sessionId: existingSession,
    },
    harness.promptMode
  );

  const rawBinPath = resolveCommandBinary(harness.command) ?? harness.command;
  const unwrapped =
    process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(rawBinPath)
      ? resolveCmdWrapperTarget(rawBinPath)
      : null;
  const useShell = unwrapped ? false : shouldUseCommandShell(rawBinPath);
  const spawnCmd = unwrapped ? unwrapped.command : rawBinPath;
  const spawnArgs = unwrapped
    ? [...unwrapped.prefixArgs, ...args]
    : useShell
    ? args.map(escapeWindowsCmdArg)
    : args;

  const env = harness.env ? { ...process.env, ...harness.env } : process.env;
  const retryDelays = input.retryDelaysMs ?? DEFAULT_TRANSIENT_RETRY_DELAYS_MS;
  const persistSession = (sid: string) => {
    if (!input.isolated) {
      db.setProjectHarnessSession(input.project.id, harness.id, sid);
    }
  };

  let cancelled = false;
  let activeAttemptCancel: (() => void) | null = null;
  let backoffTimer: ReturnType<typeof setTimeout> | null = null;
  let backoffReject: ((err: Error) => void) | null = null;

  const sleepBackoff = (ms: number): Promise<void> =>
    new Promise((resolve, reject) => {
      if (cancelled) {
        reject(new Error(`${harness.id} cancelled`));
        return;
      }
      backoffReject = reject;
      backoffTimer = setTimeout(() => {
        backoffTimer = null;
        backoffReject = null;
        resolve();
      }, ms);
    });

  const done = (async (): Promise<{ conversationId: string | null; fullText: string }> => {
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      if (cancelled) {
        const msg = `${harness.id} cancelled`;
        onEvent({ type: 'error', harnessId: harness.id, message: msg });
        throw new Error(msg);
      }

      const runner = runSingleHarnessAttempt({
        harness,
        spawnCmd,
        spawnArgs,
        useShell,
        cwd: input.project.rootPath,
        env,
        fullPrompt,
        existingSession,
        isolated: Boolean(input.isolated),
        isCancelled: () => cancelled,
        onEvent,
        persistSession,
      });
      activeAttemptCancel = runner.cancel;

      try {
        const result = await runner.done;
        activeAttemptCancel = null;
        return result;
      } catch (err) {
        activeAttemptCancel = null;
        const attemptErr =
          err instanceof HarnessAttemptError
            ? err
            : new HarnessAttemptError(
                err instanceof Error ? err.message : String(err),
                false,
                false
              );

        const hasRetryLeft = !cancelled && attemptErr.retryable && attempt < retryDelays.length;
        if (hasRetryLeft) {
          onEvent({
            type: 'step',
            harnessId: harness.id,
            stepType: 'network_retry',
            state: `${attempt + 1}/${retryDelays.length}`,
            text: attemptErr.message,
          });
          try {
            await sleepBackoff(retryDelays[attempt]);
            continue;
          } catch (cancelErr) {
            const msg = cancelErr instanceof Error ? cancelErr.message : `${harness.id} cancelled`;
            onEvent({ type: 'error', harnessId: harness.id, message: msg });
            throw cancelErr;
          }
        }

        onEvent({ type: 'error', harnessId: harness.id, message: attemptErr.message });
        throw attemptErr;
      }
    }

    throw new Error(`${harness.id} exhausted retry attempts`);
  })();

  return {
    cancel: () => {
      cancelled = true;
      activeAttemptCancel?.();
      if (backoffTimer) {
        clearTimeout(backoffTimer);
        backoffTimer = null;
      }
      const rejectSleep = backoffReject;
      backoffReject = null;
      if (rejectSleep) {
        rejectSleep(new Error(`${harness.id} cancelled`));
      }
    },
    done,
  };
}
