import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { ReaderDatabase } from './db.js';
import { currentCommit, hashSnippet } from './db.js';
import { eventBus } from './events.js';
import { getGitHeadInfo, normalizeRelPath, readFileSlice, validateRange } from './fsReader.js';
import { isGitHubVirtualPath } from './githubReader.js';
import { hydrateFileMetadata, type PyDepGraph } from './pyAnalyzer.js';

function jsonText(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errorText(message: string) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
  };
}

export function createReaderMcpServer(db: ReaderDatabase): McpServer {
  const server = new McpServer({
    name: 'codereader',
    version: '0.1.0',
  });

  const resolveProject = (projectId?: string, rootPath?: string) => {
    if (projectId) {
      return db.getProject(projectId);
    }
    if (rootPath) {
      return db.getProjectByRootPath(rootPath);
    }
    return db.getLatestActiveContext()?.project ?? null;
  };

  const resolveBaseCommit = (project: NonNullable<ReturnType<typeof db.getProject>>) => {
    if (isGitHubVirtualPath(project.rootPath)) {
      return project.pinnedCommit;
    }
    return currentCommit(project, getGitHeadInfo(project.rootPath).commit);
  };

  server.registerTool(
    'get_reader_context',
    {
      description:
        'Get the active project, currently opened file, selected code lines, and active reading step from the AI Code Reader UI.',
      inputSchema: {
        projectId: z.string().optional().describe('Optional project ID; defaults to active project'),
      },
    },
    async ({ projectId }) => {
      const project = resolveProject(projectId);
      if (!project) {
        return errorText('No project is currently open in AI Code Reader.');
      }
      const context = db.getReaderContext(project.id);
      const plans = db.listReadingPlans(project.id);
      return jsonText({ project, context, plans });
    }
  );

  server.registerTool(
    'save_reading_plan',
    {
      description:
        'Save a structured reading sequence (plan + ordered steps) for a codebase into the AI Code Reader UI.',
      inputSchema: {
        projectId: z.string().optional().describe('Optional project ID; defaults to active project'),
        rootPath: z.string().optional().describe('Optional project root path to match project'),
        planId: z.string().optional().describe('Optional existing plan ID to replace/update'),
        title: z.string().describe('Short title of the reading plan'),
        topic: z.string().describe('Topic or subsystem being studied'),
        goal: z.string().describe('What the reader will understand after completing this plan'),
        steps: z
          .array(
            z.object({
              filePath: z.string().describe('Relative path from repository root'),
              symbolName: z.string().optional().describe('Key class or function name'),
              startLine: z.number().int().positive().optional(),
              endLine: z.number().int().positive().optional(),
              reason: z.string().describe('Why this step matters and what to focus on'),
              status: z.enum(['unread', 'reading', 'done', 'question']).optional(),
            })
          )
          .min(1),
      },
    },
    async ({ projectId, rootPath, planId, title, topic, goal, steps }) => {
      const project = resolveProject(projectId, rootPath);
      if (!project) {
        return errorText('No matching project found. Open a project in AI Code Reader first.');
      }
      const problems: string[] = [];
      const checkedSteps = steps.map((s, i) => {
        const check = validateRange(project.rootPath, s.filePath, s.startLine, s.endLine);
        if (!check.ok) {
          problems.push(`Step ${i + 1}: ${check.error}`);
          return s;
        }
        return { ...s, filePath: check.path };
      });
      if (problems.length > 0) {
        return errorText(
          `阅读序列未保存：以下步骤的路径/行号校验失败。请先用工具核实真实存在的路径和行号，然后重新调用 save_reading_plan。\n${problems.join('\n')}`
        );
      }

      const plan = db.saveReadingPlan({
        projectId: project.id,
        planId,
        title,
        topic,
        goal,
        baseCommit: resolveBaseCommit(project),
        steps: checkedSteps,
      });
      eventBus.emit({ type: 'plan_saved', projectId: project.id, plan });
      return jsonText({ ok: true, plan });
    }
  );

  server.registerTool(
    'list_reading_plans',
    {
      description: 'List reading plans and their step statuses for the project.',
      inputSchema: {
        projectId: z.string().optional(),
      },
    },
    async ({ projectId }) => {
      const project = resolveProject(projectId);
      if (!project) return errorText('No active project found.');
      return jsonText({ projectId: project.id, plans: db.listReadingPlans(project.id) });
    }
  );

  server.registerTool(
    'update_step_status',
    {
      description: 'Update the reading status of a specific step in a reading plan.',
      inputSchema: {
        stepId: z.string(),
        status: z.enum(['unread', 'reading', 'done', 'question']),
      },
    },
    async ({ stepId, status }) => {
      const updated = db.updateStepStatus(stepId, status);
      if (!updated) return errorText(`Step not found: ${stepId}`);
      eventBus.emit({ type: 'step_updated', projectId: updated.projectId, step: updated });
      return jsonText({ ok: true, step: updated });
    }
  );

  server.registerTool(
    'upsert_annotation',
    {
      description:
        'Create or update a non-invasive virtual code annotation anchored to a file, symbol, and line range.',
      inputSchema: {
        id: z.string().optional().describe('Optional annotation ID to update'),
        projectId: z.string().optional().describe('Optional project ID; defaults to active project'),
        rootPath: z.string().optional(),
        filePath: z.string().describe('Relative file path inside the project'),
        symbolName: z.string().optional().describe('Containing function/class/method name'),
        startLine: z.number().int().positive(),
        endLine: z.number().int().positive(),
        codeSnippet: z.string().optional().describe('Optional code snippet; auto-read from disk if omitted'),
        title: z.string().describe('Short summary title for the annotation card'),
        contentMd: z.string().describe('Detailed Markdown explanation'),
        sourceType: z.enum(['ai_generated', 'from_qa', 'user_note']).optional(),
      },
    },
    async (rawArgs) => {
      const project = resolveProject(rawArgs.projectId, rawArgs.rootPath);
      if (!project) {
        return errorText('No matching project found.');
      }

      const check = validateRange(project.rootPath, rawArgs.filePath, rawArgs.startLine, rawArgs.endLine);
      if (!check.ok) {
        return errorText(`注释未保存：${check.error}。请核实真实路径和行号后重新调用。`);
      }
      const args = { ...rawArgs, filePath: check.path };

      let snippet = args.codeSnippet ?? '';
      if (!snippet) {
        try {
          snippet = readFileSlice(
            project.rootPath,
            args.filePath,
            args.startLine,
            args.endLine
          ).content;
        } catch {
          snippet = '';
        }
      }

      const annotation = db.upsertAnnotation({
        id: args.id,
        projectId: project.id,
        filePath: args.filePath,
        symbolName: args.symbolName,
        startLine: args.startLine,
        endLine: Math.max(args.startLine, args.endLine),
        codeSnippet: snippet,
        codeHash: hashSnippet(snippet || `${args.filePath}:${args.startLine}-${args.endLine}`),
        title: args.title,
        contentMd: args.contentMd,
        sourceType: args.sourceType ?? 'ai_generated',
      });

      eventBus.emit({
        type: 'annotation_upserted',
        projectId: project.id,
        annotation,
      });

      return jsonText({ ok: true, annotation });
    }
  );

  server.registerTool(
    'list_annotations',
    {
      description: 'List existing virtual annotations for a project or specific file.',
      inputSchema: {
        projectId: z.string().optional(),
        filePath: z.string().optional(),
      },
    },
    async ({ projectId, filePath }) => {
      const project = resolveProject(projectId);
      if (!project) return errorText('No active project found.');
      const normalizedFile = filePath ? normalizeRelPath(project.rootPath, filePath) : undefined;
      return jsonText({
        projectId: project.id,
        annotations: db.listAnnotations(project.id, normalizedFile),
      });
    }
  );

  server.registerTool(
    'delete_annotation',
    {
      description: 'Delete a virtual annotation by ID.',
      inputSchema: {
        id: z.string(),
      },
    },
    async ({ id }) => {
      const res = db.deleteAnnotation(id);
      if (!res.deleted) return errorText(`Annotation not found: ${id}`);
      if (res.projectId) {
        eventBus.emit({ type: 'annotation_deleted', projectId: res.projectId, annotationId: id });
      }
      return jsonText({ ok: true, deletedId: id });
    }
  );

  server.registerTool(
    'export_markdown',
    {
      description: 'Export a reading plan and its associated annotations as Markdown.',
      inputSchema: {
        planId: z.string(),
      },
    },
    async ({ planId }) => {
      const md = db.exportPlanMarkdown(planId);
      if (!md) return errorText(`Plan not found: ${planId}`);
      return { content: [{ type: 'text' as const, text: md }] };
    }
  );

  server.registerTool(
    'enrich_file_guide',
    {
      description:
        'Attach concise per-file reading explanations (why to read it and what to focus on) to an existing computed File Guide.',
      inputSchema: {
        guideId: z.string().describe('Target FileGuide ID'),
        notes: z
          .array(
            z.object({
              filePath: z.string().describe('Exact relative path in the guide'),
              aiReason: z.string().describe('Concise explanation: role of this file and what to learn from it'),
            })
          )
          .min(1),
      },
    },
    async ({ guideId, notes }) => {
      const guide = db.getFileGuide(guideId);
      if (!guide) return errorText(`FileGuide not found: ${guideId}`);
      const project = db.getProject(guide.projectId);
      if (!project) return errorText(`Project not found for guide: ${guideId}`);

      const problems: string[] = [];
      const validated: Array<{ filePath: string; aiReason: string }> = [];
      for (const n of notes) {
        const check = validateRange(project.rootPath, n.filePath);
        if (!check.ok) {
          problems.push(check.error);
        } else {
          validated.push({ filePath: check.path, aiReason: n.aiReason });
        }
      }
      if (problems.length > 0) {
        return errorText(`文件导读未保存：以下路径校验失败：\n${problems.join('\n')}`);
      }

      const updated = db.updateGuideAiReasons(guideId, validated);
      if (!updated) return errorText(`Failed to update FileGuide: ${guideId}`);
      eventBus.emit({ type: 'guide_saved', projectId: updated.projectId, guide: updated });
      return jsonText({ ok: true, updatedCount: validated.length, guideId: updated.id });
    }
  );

  server.registerTool(
    'save_topic_file_guide',
    {
      description:
        'Save an AI-curated file-level reading guide focused on a specific cross-cutting topic/mechanism, validated against real repository files.',
      inputSchema: {
        projectId: z.string().optional(),
        rootPath: z.string().optional(),
        title: z.string().describe('Guide title, e.g. "Topic · Core Request Lifecycle & Caching"'),
        mode: z.enum(['top_down', 'bottom_up']).default('top_down'),
        scopePrefix: z.string().optional(),
        files: z
          .array(
            z.object({
              filePath: z.string().describe('Exact relative path in repository'),
              layer: z.number().int().min(0).optional(),
              aiReason: z
                .string()
                .describe('Role of this file in the topic and key classes/functions to read'),
            })
          )
          .min(1),
      },
    },
    async ({ projectId, rootPath, title, mode, scopePrefix, files }) => {
      const project = resolveProject(projectId, rootPath);
      if (!project) return errorText('No matching project found.');

      const problems: string[] = [];
      const validated: Array<{
        filePath: string;
        layer: number;
        aiReason: string;
        totalLines: number | null;
      }> = [];

      files.forEach((f, idx) => {
        const check = validateRange(project.rootPath, f.filePath);
        if (!check.ok) {
          problems.push(`#${idx + 1}: ${check.error}`);
        } else {
          validated.push({
            filePath: check.path,
            layer: f.layer ?? idx,
            aiReason: f.aiReason,
            totalLines: check.totalLines,
          });
        }
      });

      if (problems.length > 0) {
        return errorText(
          `专题文件路线未保存：以下路径校验失败，请用工具核实真实路径后重调 save_topic_file_guide：\n${problems.join('\n')}`
        );
      }

      let graph: PyDepGraph | null = null;
      const cached = db.getDepGraphCache(project.id, project.pinnedCommit);
      if (cached) {
        try {
          graph = JSON.parse(cached.graphJson) as PyDepGraph;
        } catch {
          graph = null;
        }
      }

      const items = validated.map((v, idx) => {
        const meta = hydrateFileMetadata(graph, v.filePath);
        const lineCount = meta.lineCount || v.totalLines || 0;
        const modeText = mode === 'bottom_up' ? '自底向上' : '自顶向下';
        return {
          orderIndex: idx + 1,
          filePath: v.filePath,
          layer: v.layer,
          inDegree: meta.inDegree,
          outDegree: meta.outDegree,
          lineCount,
          symbols: meta.symbols,
          importedBySample: meta.importedBySample,
          importsSample: meta.importsSample,
          reason: `${modeText}专题第 ${idx + 1} 站 · 被 ${meta.inDegree} 个模块引用`,
          aiReason: v.aiReason,
        };
      });

      const guide = db.saveFileGuide({
        projectId: project.id,
        title: title.startsWith('专题') ? title : `专题 · ${title}`,
        mode,
        entryFile: validated[0]?.filePath ?? null,
        scopePrefix: scopePrefix?.trim() || null,
        baseCommit: resolveBaseCommit(project),
        matchByTitle: true,
        stats: {
          totalPyFiles: graph?.totalPyFiles ?? items.length,
          scopedFiles: items.length,
          edgeCount: graph
            ? Object.values(graph.files).reduce((acc, n) => acc + n.imports.length, 0)
            : 0,
        },
        items,
      });

      eventBus.emit({ type: 'guide_saved', projectId: project.id, guide });
      return jsonText({ ok: true, guideId: guide.id, fileCount: guide.items.length });
    }
  );

  server.registerTool(
    'save_diagram',
    {
      description:
        'Save a Mermaid architecture/sequence/state/flowchart diagram with validated source file links into AI Code Reader.',
      inputSchema: {
        projectId: z.string().optional(),
        rootPath: z.string().optional(),
        title: z.string().describe('Short descriptive title of the diagram'),
        kind: z.enum(['dep_graph', 'sequence', 'flowchart', 'state', 'class']).default('sequence'),
        mermaidCode: z
          .string()
          .min(10)
          .describe('Pure Mermaid diagram code without markdown ``` fences'),
        description: z.string().optional().describe('Short 1-2 sentence explanation of what the diagram shows'),
        nodeLinks: z
          .record(
            z.object({
              filePath: z.string().describe('Exact relative file path in repository'),
              line: z.number().int().positive().optional(),
              label: z.string().optional().describe('Human-readable label for quick jump'),
            })
          )
          .default({})
          .describe('Map of Mermaid node ID or participant name -> real source file and line'),
      },
    },
    async ({ projectId, rootPath, title, kind, mermaidCode, description, nodeLinks }) => {
      const project = resolveProject(projectId, rootPath);
      if (!project) return errorText('No matching project found.');

      const cleanedCode = mermaidCode
        .trim()
        .replace(/^```(?:mermaid)?\s*/i, '')
        .replace(/\s*```$/, '')
        .trim();

      const problems: string[] = [];
      const validatedLinks: Record<string, { filePath: string; line?: number; label?: string }> = {};
      for (const [nodeKey, link] of Object.entries(nodeLinks ?? {})) {
        const check = validateRange(project.rootPath, link.filePath, link.line);
        if (!check.ok) {
          problems.push(`nodeLinks["${nodeKey}"]: ${check.error}`);
        } else {
          validatedLinks[nodeKey] = {
            filePath: check.path,
            line: link.line,
            label: link.label,
          };
        }
      }

      if (problems.length > 0) {
        return errorText(
          `图表未保存：以下 nodeLinks 路径/行号校验失败，请先核实真实路径和行号后重调 save_diagram：\n${problems.join('\n')}`
        );
      }

      const diagram = db.saveDiagram({
        projectId: project.id,
        title,
        kind,
        sourceType: 'ai_generated',
        mermaidCode: cleanedCode,
        nodeLinks: validatedLinks,
        description: description ?? '',
        baseCommit: resolveBaseCommit(project),
      });

      eventBus.emit({ type: 'diagram_saved', projectId: project.id, diagram });
      return jsonText({ ok: true, diagramId: diagram.id, linkCount: Object.keys(validatedLinks).length });
    }
  );

  return server;
}

export class McpHttpRouter {
  private sessions = new Map<
    string,
    { server: McpServer; transport: StreamableHTTPServerTransport; lastActiveAt: number }
  >();
  private gcTimer: NodeJS.Timeout;

  constructor(private db: ReaderDatabase, private idleTtlMs = 10 * 60 * 1000) {
    this.gcTimer = setInterval(() => {
      const cutoff = Date.now() - this.idleTtlMs;
      for (const [sid, session] of this.sessions.entries()) {
        if (session.lastActiveAt < cutoff) {
          this.sessions.delete(sid);
          void session.transport.close().catch(() => {});
          void session.server.close().catch(() => {});
        }
      }
    }, 2 * 60 * 1000);
    this.gcTimer.unref();
  }

  async handleRequest(req: Request, res: Response): Promise<void> {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;

    if (req.method === 'POST') {
      if (sessionId && this.sessions.has(sessionId)) {
        const session = this.sessions.get(sessionId)!;
        session.lastActiveAt = Date.now();
        await session.transport.handleRequest(req, res, req.body);
        return;
      }

      if (!sessionId && isInitializeRequest(req.body)) {
        const server = createReaderMcpServer(this.db);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (sid) => {
            this.sessions.set(sid, { server, transport, lastActiveAt: Date.now() });
          },
          onsessionclosed: (sid) => {
            this.sessions.delete(sid);
          },
        });

        transport.onclose = () => {
          if (transport.sessionId) {
            this.sessions.delete(transport.sessionId);
          }
        };

        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
        return;
      }

      res.status(400).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Bad Request: Invalid or missing MCP session ID' },
        id: null,
      });
      return;
    }

    if (req.method === 'GET' || req.method === 'DELETE') {
      if (!sessionId || !this.sessions.has(sessionId)) {
        res.status(400).send('Invalid or missing MCP session ID');
        return;
      }
      const session = this.sessions.get(sessionId)!;
      session.lastActiveAt = Date.now();
      await session.transport.handleRequest(req, res);
      return;
    }

    res.status(405).send('Method Not Allowed');
  }

  async closeAll(): Promise<void> {
    clearInterval(this.gcTimer);
    for (const { transport, server } of this.sessions.values()) {
      await transport.close().catch(() => {});
      await server.close().catch(() => {});
    }
    this.sessions.clear();
  }
}
