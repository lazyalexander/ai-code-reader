import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { ReaderDatabase } from './db.js';
import type { Project, ReaderContext } from './types.js';

export type AgyAction = 'plan' | 'annotate' | 'qa';

export interface AgyRunInput {
  project: Project;
  context: ReaderContext | null;
  action: AgyAction;
  prompt: string;
  model?: string;
  continueSession?: boolean;
  /** Use this exact prompt instead of the action-based template. */
  rawPrompt?: string;
  /** Run in a throwaway conversation: never resume or overwrite the project's agy conversation. */
  isolated?: boolean;
}

export interface AgyStreamEvent {
  type: 'init' | 'delta' | 'step' | 'result' | 'error';
  conversationId?: string;
  text?: string;
  stepType?: string;
  state?: string;
  response?: string;
  usage?: Record<string, unknown>;
  message?: string;
}

export function buildPrompt(input: AgyRunInput): string {
  const { project, context, action, prompt } = input;
  const ctxLines = [
    `[AI Code Reader Context]`,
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
    ctxLines.push(
      `- selectedCode:\n\`\`\`\n${context.selectedText.slice(0, 6000)}\n\`\`\``
    );
  }

  const guardrails = [
    `Rules:`,
    `1. Treat the codebase at "${project.rootPath}" as STRICTLY READ-ONLY. Never edit or write source files.`,
    `2. Always inspect real files/symbols in the workspace before citing file paths or line numbers.`,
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

export function runAgyStream(
  db: ReaderDatabase,
  input: AgyRunInput,
  onEvent: (ev: AgyStreamEvent) => void
): { cancel: () => void; done: Promise<{ conversationId: string | null; fullText: string }> } {
  const agyBin = process.env.AGY_BIN || 'agy';
  const fullPrompt = input.rawPrompt ?? buildPrompt(input);

  const args: string[] = [
    '-p',
    fullPrompt,
    '--output-format',
    'stream-json',
    '--disable-slash-commands',
    '--dangerously-skip-permissions',
  ];

  if (input.model) {
    args.push('--model', input.model);
  }
  if (!input.isolated && input.continueSession !== false && input.project.agyConversationId) {
    args.push('--conversation', input.project.agyConversationId);
  }

  const child = spawn(agyBin, args, {
    cwd: input.project.rootPath,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let buffer = '';
  const decoder = new StringDecoder('utf8');
  let stderrBuf = '';
  let capturedConvId: string | null = input.isolated ? null : input.project.agyConversationId;
  let fullText = '';

  const processLine = (rawLine: string) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return;
    }

    const eventName = parsed.event as string | undefined;
    if (eventName === 'init') {
      const convId = parsed.conversation_id ? String(parsed.conversation_id) : undefined;
      if (convId) {
        capturedConvId = convId;
        if (!input.isolated) db.setProjectConversationId(input.project.id, convId);
      }
      onEvent({ type: 'init', conversationId: convId });
    } else if (eventName === 'step_update') {
      const su = (parsed.step_update ?? {}) as Record<string, unknown>;
      const stepType = su.step_type ? String(su.step_type) : undefined;
      const state = su.state ? String(su.state) : undefined;
      const textDelta = typeof su.text_delta === 'string' ? su.text_delta : undefined;
      if (textDelta) {
        fullText += textDelta;
        onEvent({ type: 'delta', text: textDelta, stepType, state });
      } else if (stepType) {
        onEvent({ type: 'step', stepType, state });
      }
    } else if (eventName === 'result') {
      const res = (parsed.result ?? {}) as Record<string, unknown>;
      const convId = res.conversation_id ? String(res.conversation_id) : capturedConvId ?? undefined;
      if (convId) {
        capturedConvId = convId;
        if (!input.isolated) db.setProjectConversationId(input.project.id, convId);
      }
      const respText = typeof res.response === 'string' ? res.response : fullText;
      if (!fullText && respText) fullText = respText;
      onEvent({
        type: 'result',
        conversationId: convId,
        response: respText,
        usage: (res.usage as Record<string, unknown>) ?? undefined,
      });
    }
  };

  const done = new Promise<{ conversationId: string | null; fullText: string }>((resolve, reject) => {
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += decoder.write(chunk);
      let newlineIdx: number;
      while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
        const rawLine = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        processLine(rawLine);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      onEvent({ type: 'error', message: err.message });
      reject(err);
    });

    child.on('close', (code, signal) => {
      buffer += decoder.end();
      if (buffer.length > 0) {
        for (const leftover of buffer.split('\n')) {
          processLine(leftover);
        }
        buffer = '';
      }
      if (signal !== null || code !== 0) {
        const msg =
          stderrBuf.trim() ||
          (signal ? `agy terminated by signal ${signal}` : `agy exited with code ${code}`);
        onEvent({ type: 'error', message: msg });
        reject(new Error(msg));
        return;
      }
      resolve({ conversationId: capturedConvId, fullText });
    });
  });

  return {
    cancel: () => {
      if (!child.killed) {
        child.kill('SIGTERM');
      }
    },
    done,
  };
}

export function buildExplainPrompt(p: {
  project: Project;
  filePath: string;
  startLine: number;
  endLine: number;
  numberedCode: string;
  scope: string[];
  imports: string[];
  instruction: string;
  question?: string;
  history?: Array<{ q: string; a: string }>;
}): string {
  const lines: string[] = [
    '你是源码伴读助手，正在帮用户阅读一个代码仓库。请用中文，简洁、准确地回答。',
    '',
    `项目: ${p.project.name}（根目录 ${p.project.rootPath}）`,
    `文件: ${p.filePath}    选中行: ${p.startLine}-${p.endLine}`,
  ];
  if (p.scope.length) lines.push(`所在作用域: ${p.scope.join(' > ')}`);
  if (p.imports.length) {
    lines.push('', '文件头部的 import（用于判断符号来源）:', '```', ...p.imports, '```');
  }
  lines.push(
    '',
    '用户选中的代码（带行号）:',
    '```',
    p.numberedCode,
    '```',
    '',
    '规则:',
    '1. 仓库严格只读：不要修改任何文件，也不要调用 codereader 的写入类 MCP 工具（save_reading_plan / upsert_annotation 等）。',
    '2. 选中的代码已在上面给出，不必重新读取；只有需要查证被引用的其他函数/类、或查找调用方时，才去读仓库里的相关文件或搜索。',
    '3. 不要凭记忆猜测其他文件的内容。引用其他位置时写成 `文件路径:行号`，并且必须是你实际核实过的。',
    '4. 先给结论再展开，不要大段复述代码原文。'
  );

  if (p.history && p.history.length) {
    lines.push('', '此前的对话（仅供上下文）:');
    for (const h of p.history) {
      lines.push(`用户: ${h.q}`, `助手: ${h.a.slice(0, 1500)}`);
    }
  }

  const task = [p.instruction, p.question ? `用户的问题: ${p.question}` : '']
    .filter(Boolean)
    .join('\n');
  lines.push('', `任务: ${task || '请解释这段代码。'}`);
  return lines.join('\n');
}

export function buildGuideEnrichPrompt(p: {
  project: Project;
  guideId: string;
  mode: 'top_down' | 'bottom_up';
  entryFile: string | null;
  items: Array<{
    orderIndex: number;
    filePath: string;
    layer: number;
    inDegree: number;
    lineCount: number;
    symbols: Array<{ name: string; kind: string; line: number }>;
  }>;
}): string {
  const modeLabel = p.mode === 'bottom_up' ? '自底向上（从基础依赖到上层）' : '自顶向下（从入口往下）';
  const fileList = p.items
    .map((it) => {
      const syms = it.symbols.slice(0, 5).map((s) => `${s.kind} ${s.name}@L${s.line}`).join(', ');
      return `${it.orderIndex}. ${it.filePath} (layer=${it.layer}, refs=${it.inDegree}, lines=${it.lineCount}${syms ? `, symbols=[${syms}]` : ''})`;
    })
    .join('\n');

  return [
    `你是源码伴读助手，正在为项目 ${p.project.name}（根目录 ${p.project.rootPath}）的文件级推荐阅读顺序补充导读说明。`,
    `排序模式: ${modeLabel}${p.entryFile ? `  起点: ${p.entryFile}` : ''}`,
    `guideId: ${p.guideId}`,
    '',
    '文件顺序列表（由 AST 依赖图真实算出）:',
    fileList,
    '',
    '任务要求:',
    '1. 严格只读源码仓库，绝不修改任何源文件。',
    '2. 请抽查阅读上述文件（至少查看 docstring / 核心类定义），用简练中文说明每个文件「在系统里的职责、为什么排在这个位置读、读完重点搞清楚哪几个类/函数」。',
    `3. 完成后调用 codereader MCP 的 enrich_file_guide 工具（guideId="${p.guideId}"），为尽量多（最好全部）列表中的 filePath 填入 aiReason（每条 1-2 句话即可）。`,
    '4. 最后简短回复已补充的文件数量。',
  ].join('\n');
}

export function buildTopicGuidePrompt(p: {
  project: Project;
  topic: string;
  mode: 'top_down' | 'bottom_up';
  scopePrefix?: string;
  mapSummary: string;
}): string {
  const modeDesc =
    p.mode === 'bottom_up'
      ? '自底向上（从最基础的数据结构/底层池化/工具模块，逐步往上走到调度与入口）'
      : '自顶向下（从用户入口/高层调度出发，沿调用与跨进程消息链路层层深入到底层实现）';

  return [
    `你是源码伴读架构师，正在帮用户针对项目 ${p.project.name}（根目录 ${p.project.rootPath}）梳理一个横切专题的文件级阅读顺序。`,
    '',
    `专题方向: ${p.topic}`,
    `排序方式: ${modeDesc}`,
    p.scopePrefix ? `限定范围: ${p.scopePrefix}` : '',
    '',
    '仓库 AST 候选文件与符号地图（仅供参考，可用 grep_search / view_file 继续深挖未列出的跨进程/动态注册模块）:',
    p.mapSummary,
    '',
    '任务要求:',
    '1. 严格只读源码仓库，绝不修改任何源文件。',
    '2. 请用 grep_search / view_file 核实该专题真正涉及的核心代码链路（包括 import 之外的 ZMQ/RPC、回调或动态注册表）。',
    '3. 精选 6～14 个最核心、不可跳过的真实文件，严格按照上述排序方式排列，只保留和本专题强相关的文件，剔除日志/无关分支噪音。',
    `4. 调用 codereader MCP 的 save_topic_file_guide 工具保存结果：`,
    `   - projectId: "${p.project.id}"`,
    `   - title: "专题 · <简短专题名>"`,
    `   - mode: "${p.mode}"`,
    p.scopePrefix ? `   - scopePrefix: "${p.scopePrefix}"` : '',
    `   - files: 每项包含 filePath（仓库相对路径）、layer（层级整数 0,1,2...）、aiReason（1-2 句中文，讲清这个文件在该专题中的角色以及重点看哪几个类/函数）。`,
    '5. 完成后简短回复路线概要。',
  ]
    .filter(Boolean)
    .join('\n');
}

export function buildDiagramPrompt(p: {
  project: Project;
  topic: string;
  kind: 'sequence' | 'flowchart' | 'state' | 'class';
  mapSummary: string;
}): string {
  const kindHints: Record<typeof p.kind, string> = {
    sequence: 'sequenceDiagram（时序图：展示组件/进程间的调用与消息交互顺序）',
    flowchart: 'flowchart TD（流程图/数据流图：展示模块间数据流动、分支与处理步骤）',
    state: 'stateDiagram-v2（状态机图：展示对象/请求的状态迁移与触发条件）',
    class: 'classDiagram（类图：展示核心类继承、组合与关键方法）',
  };

  return [
    `你是源码架构可视化助手，正在为项目 ${p.project.name}（根目录 ${p.project.rootPath}）绘制 Mermaid 图表。`,
    '',
    `图表主题: ${p.topic}`,
    `目标图表类型: ${kindHints[p.kind]}`,
    '',
    '仓库 AST 候选模块与符号地图（仅供参考，请用 view_file / grep_search 核实真实调用与状态逻辑）:',
    p.mapSummary,
    '',
    '任务要求:',
    '1. 严格只读源码仓库，绝不修改任何源文件。',
    '2. 先查阅相关源码，确保每个参与者/节点、方法名、文件路径和行号均来自真实代码，禁止编造。',
    '3. 生成清晰、合法的 Mermaid 代码（节点文本含括号/冒号等特殊字符时务必用双引号包裹，如 A["EngineCore.step()"]；避免 HTML 标签；不要带 ```mermaid 外壳）。',
    `4. 调用 codereader MCP 的 save_diagram 工具保存结果：`,
    `   - projectId: "${p.project.id}"`,
    `   - title: "<简短图表标题>"`,
    `   - kind: "${p.kind}"`,
    `   - mermaidCode: "<纯 Mermaid 源码>"`,
    `   - description: "<1-2 句说明图表的核心链路>"`,
    `   - nodeLinks: 对象映射，键为 Mermaid 中的节点 ID 或 participant 名称，值为 { filePath, line, label }，所有 filePath 与 line 必须真实存在。`,
    '5. 完成后简短回复图表已保存。',
  ].join('\n');
}
