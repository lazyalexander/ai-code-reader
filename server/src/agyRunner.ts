import type { ReaderDatabase } from './db.js';
import type { Project } from './types.js';
import {
  buildPrompt,
  runHarnessStream,
  type AgyAction,
  type AgyRunInput,
  type AgyStreamEvent,
} from './harnessRunner.js';

export { buildPrompt, type AgyAction, type AgyRunInput, type AgyStreamEvent };

export function runAgyStream(
  db: ReaderDatabase,
  input: AgyRunInput,
  onEvent: (ev: AgyStreamEvent) => void
): { cancel: () => void; done: Promise<{ conversationId: string | null; fullText: string }> } {
  return runHarnessStream(db, input, onEvent);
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
  locale?: 'zh' | 'en';
  history?: Array<{ q: string; a: string }>;
}): string {
  const isEn = p.locale === 'en';
  const lines: string[] = [
    isEn
      ? 'You are a source code reading assistant helping the user read a repository. Answer concisely and accurately in English.'
      : '你是源码伴读助手，正在帮用户阅读一个代码仓库。请用中文，简洁、准确地回答。',
    '',
    isEn
      ? `Project: ${p.project.name} (root: ${p.project.rootPath})`
      : `项目: ${p.project.name}（根目录 ${p.project.rootPath}）`,
    isEn
      ? `File: ${p.filePath}    Lines: ${p.startLine}-${p.endLine}`
      : `文件: ${p.filePath}    选中行: ${p.startLine}-${p.endLine}`,
  ];
  if (p.scope.length) {
    lines.push(isEn ? `Scope: ${p.scope.join(' > ')}` : `所在作用域: ${p.scope.join(' > ')}`);
  }
  if (p.imports.length) {
    lines.push(
      '',
      isEn ? 'Imports at top of file (for symbol resolution):' : '文件头部的 import（用于判断符号来源）:',
      '```',
      ...p.imports,
      '```'
    );
  }
  lines.push(
    '',
    isEn ? 'Selected code (with line numbers):' : '用户选中的代码（带行号）:',
    '```',
    p.numberedCode,
    '```',
    '',
    isEn ? 'Rules:' : '规则:',
    isEn
      ? '1. Repository is STRICTLY READ-ONLY: do not modify files or call write MCP tools (save_reading_plan / upsert_annotation, etc.).'
      : '1. 仓库严格只读：不要修改任何文件，也不要调用 codereader 的写入类 MCP 工具（save_reading_plan / upsert_annotation 等）。',
    isEn
      ? '2. The selected snippet is already provided above; only inspect other files when verifying referenced symbols or callers.'
      : '2. 选中的代码已在上面给出，不必重新读取；只有需要查证被引用的其他函数/类、或查找调用方时，才去读仓库里的相关文件或搜索。',
    isEn
      ? '3. Never guess contents of unvisited files. Cite other locations as `file_path:line` only after verifying.'
      : '3. 不要凭记忆猜测其他文件的内容。引用其他位置时写成 `文件路径:行号`，并且必须是你实际核实过的。',
    isEn
      ? '4. Lead with the key takeaway before details; avoid pasting long verbatim snippets.'
      : '4. 先给结论再展开，不要大段复述代码原文。'
  );

  if (p.history && p.history.length) {
    lines.push('', isEn ? 'Prior turns (for context):' : '此前的对话（仅供上下文）:');
    for (const h of p.history) {
      lines.push(`${isEn ? 'User' : '用户'}: ${h.q}`, `${isEn ? 'Assistant' : '助手'}: ${h.a.slice(0, 1500)}`);
    }
  }

  const task = [p.instruction, p.question ? `${isEn ? 'User question' : '用户的问题'}: ${p.question}` : '']
    .filter(Boolean)
    .join('\n');
  lines.push('', `${isEn ? 'Task' : '任务'}: ${task || (isEn ? 'Explain this snippet.' : '请解释这段代码。')}`);
  return lines.join('\n');
}

export function buildGuideEnrichPrompt(p: {
  project: Project;
  guideId: string;
  mode: 'top_down' | 'bottom_up';
  entryFile: string | null;
  locale?: 'zh' | 'en';
  items: Array<{
    orderIndex: number;
    filePath: string;
    layer: number;
    inDegree: number;
    lineCount: number;
    symbols: Array<{ name: string; kind: string; line: number }>;
  }>;
}): string {
  const isEn = p.locale === 'en';
  const modeLabel = isEn
    ? p.mode === 'bottom_up'
      ? 'Bottom-Up (dependencies to entrypoints)'
      : 'Top-Down (entrypoints to dependencies)'
    : p.mode === 'bottom_up'
    ? '自底向上（从基础依赖到上层）'
    : '自顶向下（从入口往下）';
  const fileList = p.items
    .map((it) => {
      const syms = it.symbols.slice(0, 5).map((s) => `${s.kind} ${s.name}@L${s.line}`).join(', ');
      return `${it.orderIndex}. ${it.filePath} (layer=${it.layer}, refs=${it.inDegree}, lines=${it.lineCount}${syms ? `, symbols=[${syms}]` : ''})`;
    })
    .join('\n');

  if (isEn) {
    return [
      `You are a source code reading assistant enriching file-level reading guide descriptions for ${p.project.name} (${p.project.rootPath}).`,
      `Mode: ${modeLabel}${p.entryFile ? `  Entry: ${p.entryFile}` : ''}`,
      `guideId: ${p.guideId}`,
      '',
      'Ordered files (computed from AST dependency graph):',
      fileList,
      '',
      'Instructions:',
      '1. Treat the repo as strictly read-only; never edit any source file.',
      '2. Spot-check the files above and write a concise English explanation (1-2 sentences) for each: its role, why it appears here, and which key classes/functions to inspect.',
      `3. Call MCP tool "enrich_file_guide" (guideId="${p.guideId}") to populate aiReason for as many files as possible.`,
      '4. Reply briefly with the count of enriched files.',
    ].join('\n');
  }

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
  locale?: 'zh' | 'en';
}): string {
  const isEn = p.locale === 'en';
  if (isEn) {
    const modeDesc =
      p.mode === 'bottom_up'
        ? 'Bottom-Up (from foundational data structures/utilities up to orchestration and entrypoints)'
        : 'Top-Down (from user entrypoints/orchestrators down through call & IPC chains to core implementations)';
    return [
      `You are a source architecture guide creating a cross-cutting topic reading path for ${p.project.name} (${p.project.rootPath}).`,
      '',
      `Topic: ${p.topic}`,
      `Order: ${modeDesc}`,
      p.scopePrefix ? `Scope prefix: ${p.scopePrefix}` : '',
      '',
      'AST candidate map (use search/read tools to verify cross-process or dynamic wiring):',
      p.mapSummary,
      '',
      'Instructions:',
      '1. Strictly read-only: never edit source files.',
      '2. Verify the real call chain across files in the repository.',
      '3. Curate 6-14 essential files ordered strictly as requested, omitting noise.',
      `4. Call MCP tool "save_topic_file_guide" with projectId="${p.project.id}", title="Topic · <short title>", mode="${p.mode}"${p.scopePrefix ? `, scopePrefix="${p.scopePrefix}"` : ''}, and files: [{ filePath, layer, aiReason }] in concise English.`,
      '5. Reply briefly summarizing the path.',
    ]
      .filter(Boolean)
      .join('\n');
  }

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
  locale?: 'zh' | 'en';
}): string {
  const isEn = p.locale === 'en';
  if (isEn) {
    const kindHints: Record<typeof p.kind, string> = {
      sequence: 'sequenceDiagram (component/process call & message flow)',
      flowchart: 'flowchart TD (data flow, branching & processing pipeline)',
      state: 'stateDiagram-v2 (object/request state transitions & triggers)',
      class: 'classDiagram (core class inheritance, composition & methods)',
    };
    return [
      `You are a source architecture visualizer generating a Mermaid diagram for ${p.project.name} (${p.project.rootPath}).`,
      '',
      `Topic: ${p.topic}`,
      `Diagram type: ${kindHints[p.kind]}`,
      '',
      'AST module & symbol map (verify real symbols/lines in source files):',
      p.mapSummary,
      '',
      'Instructions:',
      '1. Strictly read-only: never edit source files.',
      '2. Verify every participant, method, filePath, and line number in actual source files.',
      '3. Produce clean, valid Mermaid syntax (wrap labels containing parens/colons in double quotes, no HTML tags, no ```mermaid fence).',
      `4. Call MCP tool "save_diagram" with projectId="${p.project.id}", title="<short title>", kind="${p.kind}", mermaidCode, concise English description, and nodeLinks ({ nodeId: { filePath, line, label } }).`,
      '5. Reply briefly confirming the diagram is saved.',
    ].join('\n');
  }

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
    '3. 生成清晰、合法的 Mermaid 代码（节点文本含括号/冒号等特殊字符时务必用双引号包裹，如 A["EngineCore.step()"]；避免 HTML 标签；不要带 \`\`\`mermaid 外壳）。',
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
