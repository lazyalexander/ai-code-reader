import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import { z } from 'zod';
import {
  buildDiagramPrompt,
  buildExplainPrompt,
  buildGuideEnrichPrompt,
  buildTopicGuidePrompt,
  runAgyStream,
} from './agyRunner.js';
import { ReaderDatabase, hashSnippet } from './db.js';
import { eventBus } from './events.js';
import {
  describeContext,
  getGitHeadInfo,
  listAllFiles,
  listTree,
  readFileAtCommit,
  readFileSlice,
  reanchorSnippet,
  searchRepo,
  validateRange,
} from './fsReader.js';
import { LspManager } from './lspManager.js';
import { McpHttpRouter } from './mcpServer.js';
import {
  buildDeterministicDepDiagram,
  buildTopicMapSummary,
  computeFileReadingOrder,
  extractPyDepGraph,
  type PyDepGraph,
} from './pyAnalyzer.js';
import { resolveSymbolWithContext } from './symbolResolver.js';

const PORT = Number(process.env.PORT || 3456);
const HOST = process.env.HOST || '127.0.0.1';

const db = new ReaderDatabase();
const mcpRouter = new McpHttpRouter(db);
const lspManager = new LspManager();

const ALLOWED_ORIGINS = new Set(
  (
    process.env.ALLOWED_ORIGINS ||
    `http://localhost:5173,http://127.0.0.1:5173,http://localhost:${PORT},http://127.0.0.1:${PORT}`
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
);

const app = express();
app.use(
  cors({
    origin(origin, cb) {
      if (!origin || ALLOWED_ORIGINS.has(origin)) {
        cb(null, true);
      } else {
        cb(new Error(`Origin not allowed by CORS: ${origin}`));
      }
    },
  })
);
app.use(express.json({ limit: '4mb' }));

// --- Health ---
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    dbPath: db.dbPath,
    port: PORT,
  });
});

// --- Live Sync SSE (pushes MCP & REST mutations to Web UI) ---
app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const projectFilter = typeof req.query.projectId === 'string' ? req.query.projectId : null;
  res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);

  const unsubscribe = eventBus.subscribe((event) => {
    if (projectFilter && event.projectId !== projectFilter) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  });

  const keepAlive = setInterval(() => {
    res.write(': ping\n\n');
  }, 20000);

  req.on('close', () => {
    clearInterval(keepAlive);
    unsubscribe();
  });
});

// --- Projects & Repository Browsing ---
app.get('/api/projects', (_req, res) => {
  res.json({ projects: db.listProjects() });
});

function buildProjectBundle(projectInput: NonNullable<ReturnType<typeof db.getProject>>) {
  const gitInfo = getGitHeadInfo(projectInput.rootPath);
  let project = projectInput;
  if (!project.pinnedCommit && gitInfo.commit) {
    project = db.setProjectPinnedCommit(project.id, gitInfo.commit) ?? project;
  }
  const commitChanged = Boolean(
    project.pinnedCommit && gitInfo.commit && project.pinnedCommit !== gitInfo.commit
  );
  return {
    project,
    gitInfo,
    commitChanged,
    context: db.getReaderContext(project.id),
    plans: db.listReadingPlans(project.id),
    fileGuides: db.listFileGuides(project.id),
    diagrams: db.listDiagrams(project.id),
    annotations: db.listAnnotations(project.id),
    overlays: db.listOverlayLayers(project.id),
    qaMessages: db.listQaMessages(project.id),
    trail: db.listTrailEntries(project.id),
  };
}

app.post('/api/projects', (req, res) => {
  const schema = z.object({
    rootPath: z.string().min(1),
    name: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  try {
    // Verify directory exists and is readable
    listTree(parsed.data.rootPath, '', 1);
    const project = db.upsertProject(parsed.data.rootPath, parsed.data.name);
    res.json(buildProjectBundle(project));
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.get('/api/projects/:id', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  res.json(buildProjectBundle(project));
});

app.post('/api/projects/:id/pin-commit', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const gitInfo = getGitHeadInfo(project.rootPath);
  const updatedProject = db.setProjectPinnedCommit(project.id, gitInfo.commit) ?? project;
  lspManager.resetProject(project.rootPath);

  // Batch re-anchor all annotations in the project against current files
  const allAnns = db.listAnnotations(project.id);
  const byFile = new Map<string, typeof allAnns>();
  for (const a of allAnns) {
    const list = byFile.get(a.filePath) ?? [];
    list.push(a);
    byFile.set(a.filePath, list);
  }

  let exact = 0;
  let relocated = 0;
  let stale = 0;
  for (const [fp, anns] of byFile.entries()) {
    let content: string | null = null;
    try {
      content = readFileSlice(project.rootPath, fp).content;
    } catch {
      stale += anns.length;
      continue;
    }
    for (const a of anns) {
      const check = reanchorSnippet(
        content,
        a.startLine,
        a.endLine,
        a.codeSnippet,
        a.codeHash,
        hashSnippet
      );
      if (check.status === 'exact') {
        exact++;
      } else if (check.status === 'relocated') {
        relocated++;
        const saved = db.updateAnnotationLines(a.id, check.startLine, check.endLine);
        if (saved) {
          eventBus.emit({
            type: 'annotation_upserted',
            projectId: project.id,
            annotation: { ...saved, anchorStatus: 'relocated' },
          });
        }
      } else {
        stale++;
      }
    }
  }

  res.json({
    project: updatedProject,
    gitInfo,
    commitChanged: false,
    reanchorSummary: { exact, relocated, stale },
  });
});

// --- Reading Trail ---
app.get('/api/projects/:id/trail', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  res.json({ trail: db.listTrailEntries(project.id) });
});

app.post('/api/projects/:id/trail', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const schema = z.object({
    filePath: z.string().min(1),
    line: z.number().int().positive().default(1),
    symbolName: z.string().nullable().optional(),
    source: z
      .enum(['file_tree', 'definition', 'reference', 'guide', 'plan', 'outline', 'diagram', 'search'])
      .default('file_tree'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const entry = db.addTrailEntry({ projectId: project.id, ...parsed.data });
  res.json({ entry });
});

app.delete('/api/projects/:id/trail', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  db.clearTrail(project.id);
  res.json({ cleared: true });
});

app.post('/api/projects/:id/context', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const schema = z.object({
    activeFile: z.string().nullable().optional(),
    startLine: z.number().int().positive().nullable().optional(),
    endLine: z.number().int().positive().nullable().optional(),
    selectedText: z.string().nullable().optional(),
    symbolName: z.string().nullable().optional(),
    activeStepId: z.string().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const context = db.updateReaderContext(project.id, parsed.data);
  eventBus.emit({ type: 'context_updated', projectId: project.id, context });
  res.json({ context });
});

app.get('/api/projects/:id/tree', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const dir = typeof req.query.dir === 'string' ? req.query.dir : '';
  const depth = Math.min(4, Math.max(1, Number(req.query.depth || 2)));
  try {
    const entries = listTree(project.rootPath, dir, depth);
    res.json({ entries });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.get('/api/projects/:id/files', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    const files = listAllFiles(project.rootPath);
    res.json({ files, total: files.length });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.get('/api/projects/:id/file', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const relPath = typeof req.query.path === 'string' ? req.query.path : '';
  if (!relPath) {
    res.status(400).json({ error: 'Missing query parameter: path' });
    return;
  }
  const commit = typeof req.query.commit === 'string' && req.query.commit.trim()
    ? req.query.commit.trim()
    : undefined;
  const startLine = req.query.startLine ? Number(req.query.startLine) : undefined;
  const endLine = req.query.endLine ? Number(req.query.endLine) : undefined;
  try {
    const file = commit
      ? readFileAtCommit(project.rootPath, commit, relPath)
      : readFileSlice(project.rootPath, relPath, startLine, endLine);
    const rawAnnotations = db.listAnnotations(project.id, file.path);
    const fullView = commit !== undefined || (startLine === undefined && endLine === undefined);

    const localAnnotations = fullView
      ? rawAnnotations.map((ann) => {
          const check = reanchorSnippet(
            file.content,
            ann.startLine,
            ann.endLine,
            ann.codeSnippet,
            ann.codeHash,
            hashSnippet
          );
          if (!commit && check.status === 'relocated') {
            const updated = db.updateAnnotationLines(ann.id, check.startLine, check.endLine);
            const finalAnn = { ...(updated ?? ann), anchorStatus: 'relocated' as const };
            eventBus.emit({
              type: 'annotation_upserted',
              projectId: project.id,
              annotation: finalAnn,
            });
            return finalAnn;
          }
          return {
            ...ann,
            startLine: check.startLine,
            endLine: check.endLine,
            anchorStatus: check.status,
          };
        })
      : rawAnnotations;

    // Merge enabled read-only overlay layers for this file
    const overlayLayers = db.listOverlayLayers(project.id).filter((l) => l.enabled);
    const overlayAnnotations = fullView
      ? overlayLayers.flatMap((layer) =>
          layer.annotations
            .filter((entry) => entry.filePath === file.path)
            .map((entry) => {
              const check = reanchorSnippet(
                file.content,
                entry.startLine,
                entry.endLine,
                entry.codeSnippet,
                entry.codeHash,
                hashSnippet
              );
              return {
                id: `overlay:${layer.id}:${entry.id}`,
                projectId: project.id,
                filePath: entry.filePath,
                symbolName: entry.symbolName,
                startLine: check.startLine,
                endLine: check.endLine,
                codeSnippet: entry.codeSnippet,
                codeHash: entry.codeHash,
                title: entry.title,
                contentMd: entry.contentMd,
                sourceType: entry.sourceType,
                anchorStatus: check.status,
                layerId: layer.id,
                layerName: layer.name,
                layerCommit: layer.baseCommit,
                readonly: true,
                createdAt: entry.createdAt,
                updatedAt: entry.updatedAt,
              };
            })
        )
      : [];

    res.json({
      file,
      annotations: [...localAnnotations, ...overlayAnnotations],
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.get('/api/projects/:id/search', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const matches = searchRepo(project.rootPath, q);
  res.json({ matches });
});

app.post('/api/projects/:id/resolve-symbol', async (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const schema = z.object({
    symbol: z.string().min(1).max(240),
    anchors: z
      .array(
        z.object({
          filePath: z.string().min(1),
          line: z.number().int().positive().optional(),
        })
      )
      .optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    const result = await resolveSymbolWithContext(
      project.rootPath,
      lspManager,
      parsed.data.symbol,
      parsed.data.anchors ?? []
    );
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// --- Plans & Steps ---
app.get('/api/projects/:id/plans', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  res.json({ plans: db.listReadingPlans(project.id) });
});

app.patch('/api/steps/:stepId', (req, res) => {
  const schema = z.object({
    status: z.enum(['unread', 'reading', 'done', 'question']),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const updated = db.updateStepStatus(req.params.stepId, parsed.data.status);
  if (!updated) {
    res.status(404).json({ error: 'Step not found' });
    return;
  }
  eventBus.emit({ type: 'step_updated', projectId: updated.projectId, step: updated });
  res.json({ step: updated });
});

app.get('/api/plans/:planId/export', (req, res) => {
  const md = db.exportPlanMarkdown(req.params.planId);
  if (!md) {
    res.status(404).json({ error: 'Plan not found' });
    return;
  }
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.send(md);
});

// --- Annotations ---
app.get('/api/projects/:id/annotations', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const filePath = typeof req.query.filePath === 'string' ? req.query.filePath : undefined;
  res.json({ annotations: db.listAnnotations(project.id, filePath) });
});

app.post('/api/projects/:id/annotations', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const schema = z.object({
    id: z.string().optional(),
    filePath: z.string().min(1),
    symbolName: z.string().nullable().optional(),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    codeSnippet: z.string().optional(),
    title: z.string().min(1),
    contentMd: z.string().min(1),
    sourceType: z.enum(['ai_generated', 'from_qa', 'user_note']).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const check = validateRange(
    project.rootPath,
    parsed.data.filePath,
    parsed.data.startLine,
    parsed.data.endLine
  );
  if (!check.ok) {
    res.status(400).json({ error: check.error });
    return;
  }
  parsed.data.filePath = check.path;

  let snippet = parsed.data.codeSnippet ?? '';
  if (!snippet) {
    try {
      snippet = readFileSlice(
        project.rootPath,
        parsed.data.filePath,
        parsed.data.startLine,
        parsed.data.endLine
      ).content;
    } catch {
      snippet = '';
    }
  }

  const annotation = db.upsertAnnotation({
    ...parsed.data,
    projectId: project.id,
    codeSnippet: snippet,
    codeHash: hashSnippet(
      snippet || `${parsed.data.filePath}:${parsed.data.startLine}-${parsed.data.endLine}`
    ),
  });
  eventBus.emit({ type: 'annotation_upserted', projectId: project.id, annotation });
  res.json({ annotation });
});

app.patch('/api/annotations/:id', (req, res) => {
  const schema = z
    .object({
      title: z.string().trim().min(1).optional(),
      contentMd: z.string().trim().min(1).optional(),
    })
    .refine((d) => d.title !== undefined || d.contentMd !== undefined, {
      message: 'title or contentMd is required',
    });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const annotation = db.updateAnnotationContent(req.params.id, parsed.data);
  if (!annotation) {
    res.status(404).json({ error: 'Annotation not found' });
    return;
  }
  eventBus.emit({ type: 'annotation_upserted', projectId: annotation.projectId, annotation });
  res.json({ annotation });
});

app.delete('/api/annotations/:id', (req, res) => {
  const result = db.deleteAnnotation(req.params.id);
  if (!result.deleted) {
    res.status(404).json({ error: 'Annotation not found' });
    return;
  }
  if (result.projectId) {
    eventBus.emit({
      type: 'annotation_deleted',
      projectId: result.projectId,
      annotationId: req.params.id,
    });
  }
  res.json({ deleted: true });
});

// --- Read-only Git-Pinned Overlay Layers ---
app.get('/api/projects/:id/overlays', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  res.json({ overlays: db.listOverlayLayers(project.id) });
});

app.post('/api/projects/:id/overlays/export', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const schema = z.object({
    name: z.string().trim().min(1).max(80).optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const gitInfo = getGitHeadInfo(project.rootPath);
  const baseCommit = gitInfo.commit ?? project.pinnedCommit;
  const packName = parsed.data.name || `${project.name}${baseCommit ? `@${baseCommit}` : ''}`;
  const anns = db.listAnnotations(project.id);
  const overlay = {
    version: 1 as const,
    name: packName,
    projectName: project.name,
    baseCommit,
    baseBranch: gitInfo.branch,
    exportedAt: new Date().toISOString(),
    annotations: anns.map((a) => ({
      id: a.id,
      filePath: a.filePath,
      symbolName: a.symbolName,
      startLine: a.startLine,
      endLine: a.endLine,
      codeSnippet: a.codeSnippet,
      codeHash: a.codeHash,
      title: a.title,
      contentMd: a.contentMd,
      sourceType: a.sourceType,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
    })),
  };

  // Write sidecar file strictly outside target repository (~/.codereader/overlays/<project>/)
  const slug = project.name.replace(/[^\w.-]+/g, '_') || project.id;
  const overlayDir = path.join(os.homedir(), '.codereader', 'overlays', slug);
  fs.mkdirSync(overlayDir, { recursive: true });
  const fileSlug = packName.replace(/[^\w\u4e00-\u9fa5@.-]+/g, '_');
  const sidecarPath = path.join(overlayDir, `${fileSlug}.overlay.json`);
  fs.writeFileSync(sidecarPath, JSON.stringify(overlay, null, 2), 'utf8');

  res.json({ overlay, sidecarPath });
});

app.post('/api/projects/:id/overlays/import', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const entrySchema = z.object({
    id: z.string().min(1),
    filePath: z.string().min(1),
    symbolName: z.string().nullable().optional().default(null),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    codeSnippet: z.string().optional().default(''),
    codeHash: z.string().optional().default(''),
    title: z.string().min(1),
    contentMd: z.string().min(1),
    sourceType: z.enum(['ai_generated', 'from_qa', 'user_note']).optional().default('user_note'),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
  });
  const overlaySchema = z.object({
    version: z.number().optional(),
    name: z.string().trim().min(1),
    baseCommit: z.string().nullable().optional().default(null),
    baseBranch: z.string().nullable().optional().default(null),
    annotations: z.array(entrySchema),
  });
  const bodySchema = z.object({
    overlay: overlaySchema.optional(),
    filePath: z.string().trim().min(1).optional(),
    name: z.string().trim().min(1).optional(),
  });
  const parsedBody = bodySchema.safeParse(req.body);
  if (!parsedBody.success) {
    res.status(400).json({ error: parsedBody.error.flatten() });
    return;
  }

  let rawOverlay: unknown = parsedBody.data.overlay;
  let sourcePath: string | null = null;
  if (!rawOverlay && parsedBody.data.filePath) {
    try {
      const absOverlay = path.resolve(parsedBody.data.filePath);
      rawOverlay = JSON.parse(fs.readFileSync(absOverlay, 'utf8'));
      sourcePath = absOverlay;
    } catch (err) {
      res.status(400).json({ error: `读取伴读包失败: ${(err as Error).message}` });
      return;
    }
  }
  const parsedOverlay = overlaySchema.safeParse(rawOverlay);
  if (!parsedOverlay.success) {
    res.status(400).json({ error: '伴读包 JSON 格式无效' });
    return;
  }

  const now = new Date().toISOString();
  const normalizedEntries = parsedOverlay.data.annotations.map((a) => ({
    ...a,
    symbolName: a.symbolName ?? null,
    codeHash: a.codeHash || hashSnippet(a.codeSnippet || `${a.filePath}:${a.startLine}-${a.endLine}`),
    createdAt: a.createdAt || now,
    updatedAt: a.updatedAt || now,
  }));

  const layer = db.upsertOverlayLayer({
    projectId: project.id,
    name: parsedBody.data.name || parsedOverlay.data.name,
    baseCommit: parsedOverlay.data.baseCommit ?? null,
    baseBranch: parsedOverlay.data.baseBranch ?? null,
    sourcePath,
    enabled: true,
    annotations: normalizedEntries,
  });
  const overlays = db.listOverlayLayers(project.id);
  eventBus.emit({ type: 'overlays_changed', projectId: project.id, overlays });
  res.json({ layer, overlays });
});

app.patch('/api/overlays/:layerId', (req, res) => {
  const schema = z.object({
    enabled: z.boolean().optional(),
    name: z.string().trim().min(1).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const layer = db.updateOverlayLayer(req.params.layerId, parsed.data);
  if (!layer) {
    res.status(404).json({ error: 'Overlay layer not found' });
    return;
  }
  const overlays = db.listOverlayLayers(layer.projectId);
  eventBus.emit({ type: 'overlays_changed', projectId: layer.projectId, overlays });
  res.json({ layer, overlays });
});

app.delete('/api/overlays/:layerId', (req, res) => {
  const result = db.deleteOverlayLayer(req.params.layerId);
  if (!result.deleted || !result.projectId) {
    res.status(404).json({ error: 'Overlay layer not found' });
    return;
  }
  const overlays = db.listOverlayLayers(result.projectId);
  eventBus.emit({ type: 'overlays_changed', projectId: result.projectId, overlays });
  res.json({ deleted: true, overlays });
});

// --- agy CLI Streaming Endpoint (Plan / Annotate / Q&A) ---
app.post('/api/projects/:id/ask', async (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const schema = z.object({
    action: z.enum(['plan', 'annotate', 'qa']).default('qa'),
    prompt: z.string().default(''),
    model: z.string().optional(),
    continueSession: z.boolean().optional(),
    contextOverride: z
      .object({
        activeFile: z.string().nullable().optional(),
        startLine: z.number().int().positive().nullable().optional(),
        endLine: z.number().int().positive().nullable().optional(),
        selectedText: z.string().nullable().optional(),
        symbolName: z.string().nullable().optional(),
      })
      .optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  if (parsed.data.contextOverride) {
    const updatedCtx = db.updateReaderContext(project.id, parsed.data.contextOverride);
    eventBus.emit({ type: 'context_updated', projectId: project.id, context: updatedCtx });
  }

  const context = db.getReaderContext(project.id);

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const sendSse = (payload: unknown) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  const runner = runAgyStream(
    db,
    {
      project,
      context,
      action: parsed.data.action,
      prompt: parsed.data.prompt,
      model: parsed.data.model,
      continueSession: parsed.data.continueSession,
    },
    (ev) => sendSse(ev)
  );

  res.on('close', () => {
    if (!res.writableEnded) {
      runner.cancel();
    }
  });

  try {
    const { fullText } = await runner.done;
    if (parsed.data.action === 'qa' && parsed.data.prompt.trim()) {
      const qa = db.addQaMessage({
        projectId: project.id,
        filePath: context?.activeFile ?? null,
        startLine: context?.startLine ?? null,
        endLine: context?.endLine ?? null,
        question: parsed.data.prompt,
        answerMd: fullText,
      });
      eventBus.emit({ type: 'qa_added', projectId: project.id, qa });
    }
  } catch (err) {
    sendSse({ type: 'error', message: (err as Error).message });
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});

// --- Selection Explain (isolated agy conversation + cache) ---
const EXPLAIN_PRESETS: Record<string, { label: string; instruction: string }> = {
  explain: {
    label: '解释这段代码',
    instruction:
      '逐步解释这段代码做了什么：控制流、关键变量与数据结构、边界情况。先用一两句话概括，再展开。',
  },
  why: {
    label: '为什么这样写',
    instruction: '说明这段代码为什么这样设计：要解决的问题、可能的替代方案与取舍、容易踩的坑。',
  },
  callers: {
    label: '谁调用它',
    instruction:
      '用搜索工具在仓库中核实：谁调用了这段代码（或其所在函数）、在什么时机/条件下被调用，并列出 文件:行号。',
  },
  dataflow: {
    label: '数据怎么流动',
    instruction:
      '说明这段代码的输入来自哪里、输出流向哪里，以及关键数据结构在其中如何变化。必要时查看相关文件核实。',
  },
  custom: { label: '', instruction: '' },
};

app.post('/api/projects/:id/explain', async (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const schema = z.object({
    filePath: z.string().min(1),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    preset: z.enum(['explain', 'why', 'callers', 'dataflow', 'custom']).default('explain'),
    question: z.string().optional(),
    model: z.string().optional(),
    noCache: z.boolean().optional(),
    history: z.array(z.object({ q: z.string(), a: z.string() })).max(3).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const body = parsed.data;

  if (body.preset === 'custom' && !body.question?.trim()) {
    res.status(400).json({ error: 'custom preset requires a question' });
    return;
  }

  const check = validateRange(project.rootPath, body.filePath, body.startLine, body.endLine);
  if (!check.ok) {
    res.status(400).json({ error: check.error });
    return;
  }
  if (body.endLine - body.startLine + 1 > 400) {
    res.status(400).json({ error: '选区过大（超过 400 行），请缩小范围后再解释' });
    return;
  }

  let slice;
  let fullFile;
  try {
    slice = readFileSlice(project.rootPath, check.path, body.startLine, body.endLine);
    fullFile = readFileSlice(project.rootPath, check.path);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
    return;
  }

  const preset = EXPLAIN_PRESETS[body.preset];
  const questionText = body.question?.trim() || undefined;
  const label = body.preset === 'custom' ? questionText! : preset.label;
  const history = body.history && body.history.length ? body.history : undefined;
  const model = body.model || 'gemini-4-hydrogen-low';

  const cacheKey = createHash('sha256')
    .update(
      JSON.stringify([
        project.id,
        check.path,
        body.startLine,
        body.endLine,
        createHash('sha256').update(slice.content).digest('hex'),
        body.preset,
        questionText ?? '',
        model,
      ])
    )
    .digest('hex');

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  const sendSse = (payload: unknown) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  if (!history && !body.noCache) {
    const cached = db.getExplainCache(cacheKey);
    if (cached) {
      sendSse({ type: 'result', response: cached, cached: true });
      res.end();
      return;
    }
  }

  const startPad = String(body.endLine).length;
  const numberedCode = slice.content
    .split('\n')
    .map((l, i) => `${String(body.startLine + i).padStart(startPad, ' ')} | ${l}`)
    .join('\n');
  const ctx = describeContext(fullFile.content, body.startLine, body.endLine, check.path);

  const rawPrompt = buildExplainPrompt({
    project,
    filePath: check.path,
    startLine: body.startLine,
    endLine: body.endLine,
    numberedCode,
    scope: ctx.scope,
    imports: ctx.imports,
    instruction: preset.instruction,
    question: questionText,
    history,
  });

  const runner = runAgyStream(
    db,
    {
      project,
      context: null,
      action: 'qa',
      prompt: label,
      rawPrompt,
      isolated: true,
      model,
    },
    (ev) => sendSse(ev)
  );

  res.on('close', () => {
    if (!res.writableEnded) runner.cancel();
  });

  try {
    const { fullText } = await runner.done;
    if (fullText.trim()) {
      if (!history) db.putExplainCache(cacheKey, fullText);
      const qa = db.addQaMessage({
        projectId: project.id,
        filePath: check.path,
        startLine: body.startLine,
        endLine: body.endLine,
        question: label,
        answerMd: fullText,
      });
      eventBus.emit({ type: 'qa_added', projectId: project.id, qa });
    }
  } catch (err) {
    sendSse({ type: 'error', message: (err as Error).message });
  } finally {
    if (!res.writableEnded) res.end();
  }
});

// --- File-Level Reading Guides (Python AST Dependency Graph) ---
app.get('/api/projects/:id/file-guides', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const guides = db.listFileGuides(project.id);
  const cached = db.getDepGraphCache(project.id);
  let suggestedEntries: string[] = [];
  if (cached) {
    try {
      const graph = JSON.parse(cached.graphJson) as PyDepGraph;
      suggestedEntries = computeFileReadingOrder(graph, { limit: 5 }).suggestedEntries;
    } catch {
      // ignore corrupt cache
    }
  }
  res.json({
    fileGuides: guides,
    suggestedEntries,
    graphCachedAt: cached?.updatedAt ?? null,
  });
});

app.post('/api/projects/:id/file-guides/compute', async (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const schema = z.object({
    mode: z.enum(['top_down', 'bottom_up']).default('top_down'),
    entryFile: z.string().optional(),
    scopePrefix: z.string().optional(),
    limit: z.number().int().min(5).max(80).default(30),
    refresh: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const { mode, entryFile, scopePrefix, limit, refresh } = parsed.data;

  try {
    let graph: PyDepGraph | null = null;
    if (!refresh) {
      const cached = db.getDepGraphCache(project.id);
      if (cached) {
        graph = JSON.parse(cached.graphJson) as PyDepGraph;
      }
    }
    if (!graph) {
      graph = await extractPyDepGraph(project.rootPath, false);
      db.putDepGraphCache(project.id, JSON.stringify(graph));
    }

    const computed = computeFileReadingOrder(graph, {
      mode,
      entryFile,
      scopePrefix,
      limit,
    });

    const modeName = mode === 'bottom_up' ? '自底向上' : '自顶向下';
    const scopeLabel = entryFile?.trim() || scopePrefix?.trim() || project.name;
    const title = `${modeName} · ${scopeLabel}`;

    const guide = db.saveFileGuide({
      projectId: project.id,
      title,
      mode,
      entryFile: entryFile?.trim() || null,
      scopePrefix: scopePrefix?.trim() || null,
      stats: computed.stats,
      items: computed.items,
    });

    eventBus.emit({ type: 'guide_saved', projectId: project.id, guide });
    res.json({
      guide,
      suggestedEntries: computed.suggestedEntries,
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.patch('/api/guide-items/:itemId', (req, res) => {
  const schema = z.object({
    status: z.enum(['unread', 'reading', 'done', 'question']),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const updated = db.updateGuideItemStatus(req.params.itemId, parsed.data.status);
  if (!updated) {
    res.status(404).json({ error: 'Guide item not found' });
    return;
  }
  eventBus.emit({ type: 'guide_item_updated', projectId: updated.projectId, item: updated });
  res.json({ item: updated });
});

app.post('/api/file-guides/:guideId/enrich', async (req, res) => {
  const guide = db.getFileGuide(req.params.guideId);
  if (!guide) {
    res.status(404).json({ error: 'FileGuide not found' });
    return;
  }
  const project = db.getProject(guide.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const schema = z.object({
    model: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  const model = parsed.success && parsed.data.model ? parsed.data.model : 'gemini-4-hydrogen-medium';

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  const sendSse = (payload: unknown) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  const rawPrompt = buildGuideEnrichPrompt({
    project,
    guideId: guide.id,
    mode: guide.mode,
    entryFile: guide.entryFile,
    items: guide.items.slice(0, 25),
  });

  const runner = runAgyStream(
    db,
    {
      project,
      context: null,
      action: 'plan',
      prompt: 'enrich_file_guide',
      rawPrompt,
      isolated: true,
      model,
    },
    (ev) => sendSse(ev)
  );

  res.on('close', () => {
    if (!res.writableEnded) runner.cancel();
  });

  try {
    await runner.done;
  } catch (err) {
    sendSse({ type: 'error', message: (err as Error).message });
  } finally {
    if (!res.writableEnded) res.end();
  }
});

app.post('/api/projects/:id/file-guides/topic', async (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const schema = z.object({
    topic: z.string().min(1),
    mode: z.enum(['top_down', 'bottom_up']).default('top_down'),
    scopePrefix: z.string().optional(),
    model: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const { topic, mode, scopePrefix } = parsed.data;
  const model = parsed.data.model || 'gemini-4-hydrogen-medium';

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  const sendSse = (payload: unknown) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  let closed = false;
  let cancelRunner: (() => void) | null = null;
  res.on('close', () => {
    closed = true;
    if (!res.writableEnded) cancelRunner?.();
  });

  try {
    let graph: PyDepGraph;
    const cached = db.getDepGraphCache(project.id);
    if (cached) {
      graph = JSON.parse(cached.graphJson) as PyDepGraph;
    } else {
      sendSse({ type: 'step', stepType: 'ast_scan', state: 'ACTIVE' });
      graph = await extractPyDepGraph(project.rootPath, false);
      db.putDepGraphCache(project.id, JSON.stringify(graph));
    }
    if (closed) return;

    const { summaryText } = buildTopicMapSummary(graph, topic, scopePrefix);
    const rawPrompt = buildTopicGuidePrompt({
      project,
      topic,
      mode,
      scopePrefix,
      mapSummary: summaryText,
    });

    const runner = runAgyStream(
      db,
      {
        project,
        context: null,
        action: 'plan',
        prompt: `topic_file_guide: ${topic}`,
        rawPrompt,
        isolated: true,
        model,
      },
      (ev) => sendSse(ev)
    );
    cancelRunner = runner.cancel;

    await runner.done;
  } catch (err) {
    sendSse({ type: 'error', message: (err as Error).message });
  } finally {
    if (!res.writableEnded) res.end();
  }
});

// --- Python LSP (Pyright: definition, references, hover, outline) ---
function parseLspQuery(
  rootPath: string,
  query: Record<string, unknown>,
  requirePosition: boolean
):
  | { ok: true; filePath: string; line: number; column: number }
  | { ok: false; error: string } {
  const rel = typeof query.path === 'string' ? query.path : '';
  if (!rel) return { ok: false, error: 'Missing query parameter: path' };
  const line = Number(query.line || 1);
  const column = Number(query.column || 1);
  if (requirePosition && (!Number.isFinite(line) || line < 1 || !Number.isFinite(column) || column < 1)) {
    return { ok: false, error: 'Invalid line or column' };
  }
  const check = validateRange(rootPath, rel, requirePosition ? line : undefined);
  if (!check.ok) return { ok: false, error: check.error };
  return { ok: true, filePath: check.path, line, column };
}

app.get('/api/projects/:id/lsp/definition', async (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = parseLspQuery(project.rootPath, req.query as Record<string, unknown>, true);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  try {
    const locations = await lspManager.definition(
      project.rootPath,
      parsed.filePath,
      parsed.line,
      parsed.column
    );
    res.json({ locations });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.get('/api/projects/:id/lsp/references', async (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = parseLspQuery(project.rootPath, req.query as Record<string, unknown>, true);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  try {
    const locations = await lspManager.references(
      project.rootPath,
      parsed.filePath,
      parsed.line,
      parsed.column
    );
    res.json({ locations });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.get('/api/projects/:id/lsp/hover', async (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = parseLspQuery(project.rootPath, req.query as Record<string, unknown>, true);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  try {
    const contents = await lspManager.hover(
      project.rootPath,
      parsed.filePath,
      parsed.line,
      parsed.column
    );
    res.json({ contents });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.get('/api/projects/:id/lsp/outline', async (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = parseLspQuery(project.rootPath, req.query as Record<string, unknown>, false);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  try {
    const symbols = await lspManager.documentSymbols(project.rootPath, parsed.filePath);
    res.json({ symbols });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// --- Diagrams (Deterministic Dep Graph + AI Semantic Mermaid) ---
app.get('/api/projects/:id/diagrams', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  res.json({ diagrams: db.listDiagrams(project.id) });
});

app.post('/api/projects/:id/diagrams/dep-graph', async (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const schema = z.object({
    guideId: z.string().optional(),
    entryFile: z.string().optional(),
    scopePrefix: z.string().optional(),
    maxNodes: z.number().int().min(3).max(24).default(15),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  try {
    let graph: PyDepGraph | null = null;
    const cached = db.getDepGraphCache(project.id);
    if (cached) {
      graph = JSON.parse(cached.graphJson) as PyDepGraph;
    } else {
      graph = await extractPyDepGraph(project.rootPath, false);
      db.putDepGraphCache(project.id, JSON.stringify(graph));
    }

    let items: Array<{ filePath: string; layer: number; symbols?: Array<{ name: string; kind: 'class' | 'def'; line: number }> }>;
    let title: string;
    let description: string;

    if (parsed.data.guideId) {
      const guide = db.getFileGuide(parsed.data.guideId);
      if (!guide) {
        res.status(404).json({ error: 'FileGuide not found' });
        return;
      }
      items = guide.items.map((it) => ({
        filePath: it.filePath,
        layer: it.layer,
        symbols: it.symbols,
      }));
      title = `依赖图 · ${guide.title}`;
      description = `基于「${guide.title}」的真实 Python import 依赖关系生成（前 ${Math.min(items.length, parsed.data.maxNodes)} 个核心模块）。`;
    } else {
      const computed = computeFileReadingOrder(graph, {
        mode: 'top_down',
        entryFile: parsed.data.entryFile,
        scopePrefix: parsed.data.scopePrefix,
        limit: parsed.data.maxNodes,
      });
      items = computed.items;
      const scopeLabel = parsed.data.entryFile?.trim() || parsed.data.scopePrefix?.trim() || project.name;
      title = `依赖图 · ${scopeLabel}`;
      description = `基于 ${scopeLabel} 的静态 AST import 依赖关系生成。`;
    }

    const built = buildDeterministicDepDiagram(graph, items, parsed.data.maxNodes);
    const diagram = db.saveDiagram({
      projectId: project.id,
      title,
      kind: 'dep_graph',
      sourceType: 'deterministic',
      mermaidCode: built.mermaidCode,
      nodeLinks: built.nodeLinks,
      description,
    });

    eventBus.emit({ type: 'diagram_saved', projectId: project.id, diagram });
    res.json({ diagram });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/projects/:id/diagrams/generate', async (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const schema = z.object({
    topic: z.string().min(1),
    kind: z.enum(['sequence', 'flowchart', 'state', 'class']).default('sequence'),
    scopePrefix: z.string().optional(),
    model: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const { topic, kind, scopePrefix } = parsed.data;
  const model = parsed.data.model || 'gemini-4-hydrogen-medium';

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  const sendSse = (payload: unknown) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  let closed = false;
  let cancelRunner: (() => void) | null = null;
  res.on('close', () => {
    closed = true;
    if (!res.writableEnded) cancelRunner?.();
  });

  try {
    let graph: PyDepGraph;
    const cached = db.getDepGraphCache(project.id);
    if (cached) {
      graph = JSON.parse(cached.graphJson) as PyDepGraph;
    } else {
      sendSse({ type: 'step', stepType: 'ast_scan', state: 'ACTIVE' });
      graph = await extractPyDepGraph(project.rootPath, false);
      db.putDepGraphCache(project.id, JSON.stringify(graph));
    }
    if (closed) return;

    const { summaryText } = buildTopicMapSummary(graph, topic, scopePrefix);
    const rawPrompt = buildDiagramPrompt({
      project,
      topic,
      kind,
      mapSummary: summaryText,
    });

    const runner = runAgyStream(
      db,
      {
        project,
        context: null,
        action: 'plan',
        prompt: `diagram(${kind}): ${topic}`,
        rawPrompt,
        isolated: true,
        model,
      },
      (ev) => sendSse(ev)
    );
    cancelRunner = runner.cancel;

    await runner.done;
  } catch (err) {
    sendSse({ type: 'error', message: (err as Error).message });
  } finally {
    if (!res.writableEnded) res.end();
  }
});

app.delete('/api/diagrams/:id', (req, res) => {
  const result = db.deleteDiagram(req.params.id);
  if (!result.deleted) {
    res.status(404).json({ error: 'Diagram not found' });
    return;
  }
  if (result.projectId) {
    eventBus.emit({
      type: 'diagram_deleted',
      projectId: result.projectId,
      diagramId: req.params.id,
    });
  }
  res.json({ deleted: true });
});

// --- Read-only Git-Pinned Overlay Layers ---
app.get('/api/projects/:id/overlays', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  res.json({ overlays: db.listOverlayLayers(project.id) });
});

app.post('/api/projects/:id/overlays/export', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const schema = z.object({
    name: z.string().trim().min(1).max(80).optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const gitInfo = getGitHeadInfo(project.rootPath);
  const baseCommit = gitInfo.commit ?? project.pinnedCommit;
  const packName = parsed.data.name || `${project.name}${baseCommit ? `@${baseCommit}` : ''}`;
  const anns = db.listAnnotations(project.id);
  const overlay = {
    version: 1 as const,
    name: packName,
    projectName: project.name,
    baseCommit,
    baseBranch: gitInfo.branch,
    exportedAt: new Date().toISOString(),
    annotations: anns.map((a) => ({
      id: a.id,
      filePath: a.filePath,
      symbolName: a.symbolName,
      startLine: a.startLine,
      endLine: a.endLine,
      codeSnippet: a.codeSnippet,
      codeHash: a.codeHash,
      title: a.title,
      contentMd: a.contentMd,
      sourceType: a.sourceType,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
    })),
  };

  // Write sidecar file strictly outside target repository (~/.codereader/overlays/<project>/)
  const slug = project.name.replace(/[^\w.-]+/g, '_') || project.id;
  const overlayDir = path.join(os.homedir(), '.codereader', 'overlays', slug);
  fs.mkdirSync(overlayDir, { recursive: true });
  const fileSlug = packName.replace(/[^\w\u4e00-\u9fa5@.-]+/g, '_');
  const sidecarPath = path.join(overlayDir, `${fileSlug}.overlay.json`);
  fs.writeFileSync(sidecarPath, JSON.stringify(overlay, null, 2), 'utf8');

  res.json({ overlay, sidecarPath });
});

app.post('/api/projects/:id/overlays/import', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const entrySchema = z.object({
    id: z.string().min(1),
    filePath: z.string().min(1),
    symbolName: z.string().nullable().optional().default(null),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    codeSnippet: z.string().optional().default(''),
    codeHash: z.string().optional().default(''),
    title: z.string().min(1),
    contentMd: z.string().min(1),
    sourceType: z.enum(['ai_generated', 'from_qa', 'user_note']).optional().default('user_note'),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
  });
  const overlaySchema = z.object({
    version: z.number().optional(),
    name: z.string().trim().min(1),
    baseCommit: z.string().nullable().optional().default(null),
    baseBranch: z.string().nullable().optional().default(null),
    annotations: z.array(entrySchema),
  });
  const bodySchema = z.object({
    overlay: overlaySchema.optional(),
    filePath: z.string().trim().min(1).optional(),
    name: z.string().trim().min(1).optional(),
  });
  const parsedBody = bodySchema.safeParse(req.body);
  if (!parsedBody.success) {
    res.status(400).json({ error: parsedBody.error.flatten() });
    return;
  }

  let rawOverlay: unknown = parsedBody.data.overlay;
  let sourcePath: string | null = null;
  if (!rawOverlay && parsedBody.data.filePath) {
    try {
      const absOverlay = path.resolve(parsedBody.data.filePath);
      rawOverlay = JSON.parse(fs.readFileSync(absOverlay, 'utf8'));
      sourcePath = absOverlay;
    } catch (err) {
      res.status(400).json({ error: `读取伴读包失败: ${(err as Error).message}` });
      return;
    }
  }
  const parsedOverlay = overlaySchema.safeParse(rawOverlay);
  if (!parsedOverlay.success) {
    res.status(400).json({ error: '伴读包 JSON 格式无效' });
    return;
  }

  const now = new Date().toISOString();
  const normalizedEntries = parsedOverlay.data.annotations.map((a) => ({
    ...a,
    symbolName: a.symbolName ?? null,
    codeHash: a.codeHash || hashSnippet(a.codeSnippet || `${a.filePath}:${a.startLine}-${a.endLine}`),
    createdAt: a.createdAt || now,
    updatedAt: a.updatedAt || now,
  }));

  const layer = db.upsertOverlayLayer({
    projectId: project.id,
    name: parsedBody.data.name || parsedOverlay.data.name,
    baseCommit: parsedOverlay.data.baseCommit ?? null,
    baseBranch: parsedOverlay.data.baseBranch ?? null,
    sourcePath,
    enabled: true,
    annotations: normalizedEntries,
  });
  const overlays = db.listOverlayLayers(project.id);
  eventBus.emit({ type: 'overlays_changed', projectId: project.id, overlays });
  res.json({ layer, overlays });
});

app.patch('/api/overlays/:layerId', (req, res) => {
  const schema = z.object({
    enabled: z.boolean().optional(),
    name: z.string().trim().min(1).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const layer = db.updateOverlayLayer(req.params.layerId, parsed.data);
  if (!layer) {
    res.status(404).json({ error: 'Overlay layer not found' });
    return;
  }
  const overlays = db.listOverlayLayers(layer.projectId);
  eventBus.emit({ type: 'overlays_changed', projectId: layer.projectId, overlays });
  res.json({ layer, overlays });
});

app.delete('/api/overlays/:layerId', (req, res) => {
  const result = db.deleteOverlayLayer(req.params.layerId);
  if (!result.deleted || !result.projectId) {
    res.status(404).json({ error: 'Overlay layer not found' });
    return;
  }
  const overlays = db.listOverlayLayers(result.projectId);
  eventBus.emit({ type: 'overlays_changed', projectId: result.projectId, overlays });
  res.json({ deleted: true, overlays });
});

// --- Streamable HTTP MCP Endpoint ---
app.all('/mcp', async (req, res) => {
  try {
    await mcpRouter.handleRequest(req, res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: (err as Error).message },
        id: null,
      });
    }
  }
});

const server = app.listen(PORT, HOST, () => {
  console.log(`[ai-code-reader] Server listening at http://${HOST}:${PORT}`);
  console.log(`[ai-code-reader] MCP endpoint: http://${HOST}:${PORT}/mcp`);
  console.log(`[ai-code-reader] SQLite DB: ${db.dbPath}`);
});

async function shutdown() {
  lspManager.closeAll();
  await mcpRouter.closeAll();
  db.close();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
