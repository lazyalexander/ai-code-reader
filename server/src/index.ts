import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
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
} from './agyRunner.js';
import { listAllHarnesses, runHarnessStream } from './harnessRunner.js';
import {
  ReaderDatabase,
  computeVersionInfo,
  currentCommit,
  explainCacheKey,
  hashSnippet,
  sameCommit,
} from './db.js';
import { eventBus } from './events.js';
import {
  commitExists,
  describeContext,
  ensureGitInfoExclude,
  getGitHeadInfo,
  gitChangedFiles,
  listAllFiles,
  listAttachmentFiles,
  listTree,
  normalizeRelPath,
  readFileAtCommit,
  readFileSlice,
  reanchorSnippet,
  resolveProjectAttachmentDir,
  scanWorkspaceRepos,
  searchRepo,
  validateRange,
} from './fsReader.js';
import {
  buildTreeEntriesFromPaths,
  fetchGitHubCompareFiles,
  fetchGitHubHeadInfo,
  fetchGitHubRawFile,
  fetchGitHubTreeFiles,
  isGitHubVirtualPath,
  parseGitHubOwnerRepo,
} from './githubReader.js';
import { LspManager } from './lspManager.js';
import { McpHttpRouter } from './mcpServer.js';
import {
  buildDeterministicDepDiagram,
  buildTopicMapSummary,
  computeFileReadingOrder,
  extractPyDepGraph,
  type PyDepGraph,
} from './pyAnalyzer.js';
import {
  defaultRuntimeFilePath,
  parsePortEnv,
  removeRuntimeDescriptorIfOwned,
  type RuntimeDescriptor,
  writeRuntimeDescriptor,
} from './runtime.js';
import { resolveSymbolWithContext } from './symbolResolver.js';
import type { Diagram, FileGuide, QaMessage, ReadingPlan } from './types.js';

const PORT = parsePortEnv(process.env.PORT, 3456);
const HOST = process.env.HOST || '127.0.0.1';
const OWNED_BY = process.env.GLOSS_OWNED_BY || 'server';
const RUNTIME_FILE = defaultRuntimeFilePath();
let boundPort = PORT;

const db = new ReaderDatabase();
const mcpRouter = new McpHttpRouter(db);
const lspManager = new LspManager();

const ALLOWED_ORIGINS = new Set(
  (
    process.env.ALLOWED_ORIGINS ||
    `http://localhost:5173,http://127.0.0.1:5173,http://localhost:${PORT},http://127.0.0.1:${PORT},tauri://localhost,http://tauri.localhost,https://tauri.localhost`
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
);

const app = express();
app.use(
  cors({
    origin(origin, cb) {
      const dynamicAllowed =
        boundPort > 0 &&
        (origin === `http://localhost:${boundPort}` || origin === `http://127.0.0.1:${boundPort}`);
      if (!origin || ALLOWED_ORIGINS.has(origin) || dynamicAllowed) {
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
    app: 'gloss',
    ownedBy: OWNED_BY,
    pid: process.pid,
    dbPath: db.dbPath,
    port: boundPort,
  });
});

// --- Live Sync SSE (pushes MCP & REST mutations to Web UI) ---
app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const projectFilter = typeof req.query.projectId === 'string' ? req.query.projectId : null;
  if (!res.writableEnded && !res.destroyed) {
    res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);
  }

  const unsubscribe = eventBus.subscribe((event) => {
    if (projectFilter && event.projectId !== projectFilter) return;
    if (!res.writableEnded && !res.destroyed) {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    }
  });

  const keepAlive = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) {
      res.write(': ping\n\n');
    }
  }, 20000);

  req.on('close', () => {
    clearInterval(keepAlive);
    unsubscribe();
  });
});

// --- App Settings & Workspace Repo Discovery ---
app.get('/api/settings', (_req, res) => {
  res.json({ settings: db.getAppSettings() });
});

app.put('/api/settings', (req, res) => {
  const harnessSchema = z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    command: z.string().min(1),
    argsTemplate: z.array(z.string()),
    resumeArgsTemplate: z.array(z.string()).optional(),
    promptMode: z.enum(['arg', 'stdin']).default('arg'),
    outputMode: z.enum(['auto', 'ndjson', 'plain-text']).default('auto'),
    description: z.string().optional(),
    env: z.record(z.string()).optional(),
  });
  const schema = z.object({
    workspaceRoots: z.array(z.string().min(1)).optional(),
    attachmentsRoot: z.string().min(1).optional(),
    defaultHarnessId: z.string().min(1).optional(),
    customHarnesses: z.array(harnessSchema).optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const settings = db.updateAppSettings(parsed.data);
  res.json({ settings });
});

app.get('/api/harnesses', (_req, res) => {
  const { defaultHarnessId, harnesses } = listAllHarnesses(db);
  const resourceDir = process.env.GLOSS_RESOURCE_DIR || path.resolve(path.dirname(new URL(import.meta.url).pathname), '../bundle');
  const mcpScript = path.join(resourceDir, 'gloss-mcp.mjs');
  const isSidecar = path.basename(process.execPath).startsWith('gloss-node');
  res.json({
    defaultHarnessId,
    harnesses,
    mcpBridge: {
      command: isSidecar ? process.execPath : 'node',
      args: [mcpScript],
      runtimeFile: RUNTIME_FILE,
    },
  });
});

app.get('/api/workspace-repos', (_req, res) => {
  const settings = db.getAppSettings();
  const projectsByPath = new Map(
    db.listProjects().map((p) => [p.rootPath, p.id])
  );
  const repos = scanWorkspaceRepos(settings.workspaceRoots).map((r) => ({
    ...r,
    openedProjectId: projectsByPath.get(r.rootPath) ?? null,
  }));
  res.json({ workspaceRoots: settings.workspaceRoots, repos });
});

// --- Projects & Repository Browsing ---
app.get('/api/projects', (_req, res) => {
  res.json({ projects: db.listProjects() });
});

app.patch('/api/projects/:id/settings', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const schema = z.object({
    attachmentMode: z.enum(['external', 'repo_local']).optional(),
    addGitExclude: z.boolean().optional(),
    harnessId: z.string().min(1).nullable().optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  let updated = project;
  if (parsed.data.attachmentMode !== undefined) {
    if (parsed.data.attachmentMode === 'repo_local' && isGitHubVirtualPath(project.rootPath)) {
      res.status(400).json({ error: 'GitHub 只读虚拟项目不支持写入项目内 .codereader 目录' });
      return;
    }
    if (parsed.data.attachmentMode === 'repo_local' && parsed.data.addGitExclude !== false) {
      try {
        ensureGitInfoExclude(project.rootPath, '.codereader/');
      } catch {
        // non-fatal if .git/info/exclude is not writable
      }
    }
    updated = db.setProjectAttachmentMode(updated.id, parsed.data.attachmentMode) ?? updated;
  }
  if (parsed.data.harnessId !== undefined) {
    updated = db.setProjectHarnessId(updated.id, parsed.data.harnessId) ?? updated;
  }
  const attachmentDir = resolveProjectAttachmentDir(updated, db.getAppSettings().attachmentsRoot);
  res.json({ project: updated, attachmentMode: updated.attachmentMode, attachmentDir });
});

app.get('/api/projects/:id/attachments', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const attachmentDir = resolveProjectAttachmentDir(project, db.getAppSettings().attachmentsRoot);
  res.json({
    attachmentMode: project.attachmentMode,
    attachmentDir,
    files: listAttachmentFiles(attachmentDir),
  });
});

function getOrFetchGitHubTree(owner: string, repo: string, commit: string): string[] {
  const key = `${owner}/${repo}@${commit}`;
  const cached = db.getCachedGitHubTree(key);
  if (cached) return cached;
  const files = fetchGitHubTreeFiles(owner, repo, commit);
  db.setCachedGitHubTree(key, files);
  return files;
}

function getOrFetchGitHubFile(
  owner: string,
  repo: string,
  commit: string,
  relPath: string
): { path: string; totalLines: number; startLine: number; endLine: number; content: string; commit: string } {
  const cleanRel = relPath.replace(/^\/+/, '');
  const key = `${owner}/${repo}@${commit}:${cleanRel}`;
  let content = db.getCachedGitHubFile(key);
  if (content === null) {
    content = fetchGitHubRawFile(owner, repo, commit, cleanRel);
    db.setCachedGitHubFile(key, content);
  }
  const lines = content.split(/\r?\n/);
  return {
    path: cleanRel,
    totalLines: lines.length,
    startLine: 1,
    endLine: lines.length,
    content,
    commit,
  };
}

function getProjectGitInfo(project: NonNullable<ReturnType<typeof db.getProject>>) {
  if (isGitHubVirtualPath(project.rootPath)) {
    const ghRef = parseGitHubOwnerRepo(project.rootPath);
    if (ghRef) {
      try {
        return fetchGitHubHeadInfo(ghRef.owner, ghRef.repo);
      } catch {
        return {
          commit: project.pinnedCommit,
          branch: 'main',
          dirty: false,
          remoteUrl: `https://github.com/${ghRef.owner}/${ghRef.repo}`,
          upstreamRef: 'origin/main',
          upstreamCommit: project.pinnedCommit,
          headPublished: true,
        };
      }
    }
  }
  return getGitHeadInfo(project.rootPath);
}

type ProjectRow = NonNullable<ReturnType<typeof db.getProject>>;

// --- Commit scoping & staleness ---

/** Commit that new generated content is attributed to (live HEAD for local repos, pinned baseline for virtual repos). */
function resolveCurrentCommit(project: ProjectRow): string | null {
  if (isGitHubVirtualPath(project.rootPath)) {
    return project.pinnedCommit || getProjectGitInfo(project).commit || null;
  }
  return currentCommit(project, getProjectGitInfo(project).commit);
}

const changedFilesMemo = new Map<string, string[]>();

/** Files changed base..current: local git diff first, GitHub compare API (SQLite-cached) as fallback. */
function changedFilesBetween(project: ProjectRow, base: string, current: string): string[] | null {
  const memoKey = `${project.rootPath}|${base}..${current}`;
  const memo = changedFilesMemo.get(memoKey);
  if (memo) return memo;

  const virtualRef = isGitHubVirtualPath(project.rootPath) ? parseGitHubOwnerRepo(project.rootPath) : null;
  let result: string[] | null = virtualRef ? null : gitChangedFiles(project.rootPath, base, current);
  if (result === null) {
    const ghRef = virtualRef ?? parseGitHubOwnerRepo(getGitHeadInfo(project.rootPath).remoteUrl || '');
    if (ghRef) {
      const cacheKey = `compare:${ghRef.owner}/${ghRef.repo}@${base}...${current}`;
      result = db.getCachedGitHubTree(cacheKey);
      if (!result) {
        try {
          result = fetchGitHubCompareFiles(ghRef.owner, ghRef.repo, base, current);
          db.setCachedGitHubTree(cacheKey, result);
        } catch {
          result = null;
        }
      }
    }
  }
  if (result) changedFilesMemo.set(memoKey, result);
  return result;
}

function versionFor(project: ProjectRow, current: string | null, base: string | null, files: string[]) {
  return computeVersionInfo(base, current, files, (b, c) => changedFilesBetween(project, b, c));
}

function withPlanVersion(project: ProjectRow, current: string | null, plan: ReadingPlan): ReadingPlan {
  return { ...plan, version: versionFor(project, current, plan.baseCommit, plan.steps.map((s) => s.filePath)) };
}

function withQaVersion(project: ProjectRow, current: string | null, qa: QaMessage): QaMessage {
  return { ...qa, version: versionFor(project, current, qa.baseCommit, qa.filePath ? [qa.filePath] : []) };
}

function withGuideVersion(project: ProjectRow, current: string | null, guide: FileGuide): FileGuide {
  return { ...guide, version: versionFor(project, current, guide.baseCommit, guide.items.map((i) => i.filePath)) };
}

function withDiagramVersion(project: ProjectRow, current: string | null, diagram: Diagram): Diagram {
  const files = Object.values(diagram.nodeLinks ?? {}).map((l) => l.filePath);
  return { ...diagram, version: versionFor(project, current, diagram.baseCommit, files) };
}

function versionedAssets(project: ProjectRow, current: string | null) {
  return {
    plans: db.listReadingPlans(project.id).map((p) => withPlanVersion(project, current, p)),
    fileGuides: db.listFileGuides(project.id).map((g) => withGuideVersion(project, current, g)),
    diagrams: db.listDiagrams(project.id).map((d) => withDiagramVersion(project, current, d)),
    qaMessages: db.listQaMessages(project.id).map((q) => withQaVersion(project, current, q)),
  };
}

function buildProjectBundle(projectInput: ProjectRow) {
  const gitInfo = getProjectGitInfo(projectInput);
  let project = projectInput;
  if (!project.pinnedCommit && gitInfo.commit) {
    project = db.setProjectPinnedCommit(project.id, gitInfo.commit) ?? project;
  }
  const commitChanged = Boolean(
    project.pinnedCommit && gitInfo.commit && !sameCommit(project.pinnedCommit, gitInfo.commit)
  );
  const effectiveCommit = isGitHubVirtualPath(project.rootPath)
    ? gitInfo.commit || project.pinnedCommit
    : currentCommit(project, gitInfo.commit);
  const assets = versionedAssets(project, effectiveCommit);
  return {
    project,
    gitInfo,
    commitChanged,
    context: db.getReaderContext(project.id),
    plans: assets.plans,
    fileGuides: assets.fileGuides,
    diagrams: assets.diagrams,
    annotations: db.listAnnotations(project.id),
    overlays: db.listOverlayLayers(project.id),
    qaMessages: assets.qaMessages,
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
    const ghRef = parseGitHubOwnerRepo(parsed.data.rootPath);
    if (ghRef && !fs.existsSync(parsed.data.rootPath)) {
      const ghInfo = fetchGitHubHeadInfo(ghRef.owner, ghRef.repo);
      if (ghInfo.commit) {
        getOrFetchGitHubTree(ghRef.owner, ghRef.repo, ghInfo.commit);
      }
      const project = db.upsertProject(
        `github://${ghRef.owner}/${ghRef.repo}`,
        parsed.data.name || `${ghRef.owner}/${ghRef.repo}`
      );
      res.json(buildProjectBundle(project));
      return;
    }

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
  const gitInfo = getProjectGitInfo(project);
  const nextCommit = gitInfo.commit || project.pinnedCommit;
  const updatedProject = db.setProjectPinnedCommit(project.id, nextCommit) ?? project;
  const ghRef = isGitHubVirtualPath(project.rootPath) ? parseGitHubOwnerRepo(project.rootPath) : null;
  if (!ghRef) {
    lspManager.resetProject(project.rootPath);
  }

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
      content = ghRef
        ? getOrFetchGitHubFile(ghRef.owner, ghRef.repo, nextCommit || 'HEAD', fp).content
        : readFileSlice(project.rootPath, fp).content;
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
    if (isGitHubVirtualPath(project.rootPath)) {
      const ghRef = parseGitHubOwnerRepo(project.rootPath);
      const commit = project.pinnedCommit || 'HEAD';
      if (!ghRef) throw new Error('Invalid GitHub repository');
      const allPaths = getOrFetchGitHubTree(ghRef.owner, ghRef.repo, commit);
      res.json({ entries: buildTreeEntriesFromPaths(allPaths, dir) });
      return;
    }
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
    if (isGitHubVirtualPath(project.rootPath)) {
      const ghRef = parseGitHubOwnerRepo(project.rootPath);
      const commit = project.pinnedCommit || 'HEAD';
      if (!ghRef) throw new Error('Invalid GitHub repository');
      const files = getOrFetchGitHubTree(ghRef.owner, ghRef.repo, commit);
      res.json({ files, total: files.length });
      return;
    }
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
  const startLine = req.query.startLine !== undefined ? Number(req.query.startLine) : undefined;
  const endLine = req.query.endLine !== undefined ? Number(req.query.endLine) : undefined;
  if (startLine !== undefined && (!Number.isInteger(startLine) || startLine < 1)) {
    res.status(400).json({ error: 'Invalid query parameter: startLine' });
    return;
  }
  if (endLine !== undefined && (!Number.isInteger(endLine) || endLine < 1)) {
    res.status(400).json({ error: 'Invalid query parameter: endLine' });
    return;
  }
  try {
    let file: { path: string; totalLines: number; startLine: number; endLine: number; content: string; commit?: string };
    if (isGitHubVirtualPath(project.rootPath)) {
      const ghRef = parseGitHubOwnerRepo(project.rootPath);
      if (!ghRef) throw new Error('Invalid GitHub repository');
      file = getOrFetchGitHubFile(ghRef.owner, ghRef.repo, commit || project.pinnedCommit || 'HEAD', relPath);
    } else if (commit) {
      if (commitExists(project.rootPath, commit)) {
        file = readFileAtCommit(project.rootPath, commit, relPath);
      } else {
        // Fallback to GitHub API when commit is missing locally (e.g. un-fetched overlay commit)
        const gitInfo = getGitHeadInfo(project.rootPath);
        const overlayRemote = db
          .listOverlayLayers(project.id)
          .find((l) => l.baseCommit === commit && l.remoteUrl)?.remoteUrl;
        const ghRef = parseGitHubOwnerRepo(overlayRemote || gitInfo.remoteUrl || '');
        if (!ghRef) {
          throw new Error(`本地仓库缺少提交 @${commit}，且未检测到 GitHub 远端地址，请先 git fetch`);
        }
        file = getOrFetchGitHubFile(ghRef.owner, ghRef.repo, commit, relPath);
      }
    } else {
      file = readFileSlice(project.rootPath, relPath, startLine, endLine);
    }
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
            .filter(
              (entry) =>
                (isGitHubVirtualPath(project.rootPath)
                  ? path.posix.normalize(entry.filePath.replace(/\\/g, '/').replace(/^\/+/, ''))
                  : normalizeRelPath(project.rootPath, entry.filePath)) === file.path
            )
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
  const current = resolveCurrentCommit(project);
  res.json({ plans: db.listReadingPlans(project.id).map((p) => withPlanVersion(project, current, p)) });
});

app.get('/api/projects/:id/qa', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const current = resolveCurrentCommit(project);
  res.json({ qaMessages: db.listQaMessages(project.id).map((q) => withQaVersion(project, current, q)) });
});

app.get('/api/projects/:id/staleness', (req, res) => {
  const project = db.getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const current = resolveCurrentCommit(project);
  const assets = versionedAssets(project, current);
  const summarize = (items: Array<{ version?: { status: string } }>) => {
    const out = { total: items.length, current: 0, unchanged: 0, stale: 0, unknown: 0 };
    for (const it of items) {
      const st = (it.version?.status ?? 'unknown') as 'current' | 'unchanged' | 'stale' | 'unknown';
      out[st]++;
    }
    return out;
  };
  res.json({
    currentCommit: current,
    plans: summarize(assets.plans),
    qaMessages: summarize(assets.qaMessages),
    fileGuides: summarize(assets.fileGuides),
    diagrams: summarize(assets.diagrams),
  });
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

app.post('/api/plans/:planId/save-attachment', (req, res) => {
  const plan = db.getReadingPlan(req.params.planId);
  const md = db.exportPlanMarkdown(req.params.planId);
  if (!plan || !md) {
    res.status(404).json({ error: 'Plan not found' });
    return;
  }
  const project = db.getProject(plan.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const attachmentDir = resolveProjectAttachmentDir(project, db.getAppSettings().attachmentsRoot);
  const plansDir = path.resolve(attachmentDir, 'plans');
  if (project.attachmentMode === 'repo_local') {
    try {
      ensureGitInfoExclude(project.rootPath, '.codereader/');
    } catch {
      // ignore
    }
  }
  fs.mkdirSync(plansDir, { recursive: true });
  const slug = plan.title.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '_').replace(/^_+|_+$/g, '') || plan.id;
  const filePath = path.resolve(plansDir, `${slug}.md`);
  if (!filePath.startsWith(plansDir + path.sep)) {
    res.status(400).json({ error: 'Invalid plan title for filename' });
    return;
  }
  fs.writeFileSync(filePath, md, 'utf8');
  res.json({ filePath, attachmentDir });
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
  const rawFilePath = typeof req.query.filePath === 'string' ? req.query.filePath : undefined;
  const filePath = rawFilePath
    ? isGitHubVirtualPath(project.rootPath)
      ? path.posix.normalize(rawFilePath.replace(/\\/g, '/').replace(/^\/+/, ''))
      : normalizeRelPath(project.rootPath, rawFilePath)
    : undefined;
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
    commit: z.string().trim().optional(),
    force: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const gitInfo = getProjectGitInfo(project);
  const lockedToRemote =
    !!parsed.data.commit &&
    !!gitInfo.upstreamCommit &&
    sameCommit(parsed.data.commit, gitInfo.upstreamCommit);
  const hasUnpublishedLocal = gitInfo.dirty || gitInfo.headPublished === false;

  if (!lockedToRemote && hasUnpublishedLocal && !parsed.data.force) {
    res.status(409).json({
      code: 'UNPUBLISHED_LOCAL_CHANGES',
      error: gitInfo.dirty
        ? '当前本地工作区有未提交修改，直接导出可能导致他人无法对齐源码行号'
        : '当前本地 HEAD 尚未推送到 GitHub 远端分支',
      gitInfo,
    });
    return;
  }

  const baseCommit = parsed.data.commit || gitInfo.commit || project.pinnedCommit;
  const packName = parsed.data.name || `${project.name}${baseCommit ? `@${baseCommit}` : ''}`;
  const anns = db.listAnnotations(project.id);
  const overlay = {
    version: 1 as const,
    name: packName,
    projectName: project.name,
    remoteUrl: gitInfo.remoteUrl ?? null,
    baseCommit,
    baseBranch: lockedToRemote ? gitInfo.upstreamRef ?? gitInfo.branch : gitInfo.branch,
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

  // Write sidecar file into the project's active attachment directory (external bucket or <repo>/.codereader)
  const attachmentDir = resolveProjectAttachmentDir(project, db.getAppSettings().attachmentsRoot);
  if (project.attachmentMode === 'repo_local') {
    try {
      ensureGitInfoExclude(project.rootPath, '.codereader/');
    } catch {
      // ignore
    }
  }
  const overlayDir = path.resolve(attachmentDir, 'overlays');
  fs.mkdirSync(overlayDir, { recursive: true });
  const fileSlug = packName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5@_-]+/g, '_').replace(/^_+|_+$/g, '') || 'overlay';
  const sidecarPath = path.resolve(overlayDir, `${fileSlug}.overlay.json`);
  if (!sidecarPath.startsWith(overlayDir + path.sep)) {
    res.status(400).json({ error: 'Invalid overlay pack name' });
    return;
  }
  fs.writeFileSync(sidecarPath, JSON.stringify(overlay, null, 2), 'utf8');

  res.json({ overlay, sidecarPath, attachmentDir });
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
    remoteUrl: z.string().nullable().optional().default(null),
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
  const isVirtual = isGitHubVirtualPath(project.rootPath);
  const normalizedEntries = parsedOverlay.data.annotations.map((a) => {
    const cleanPath = isVirtual
      ? path.posix.normalize(a.filePath.trim().replace(/\\/g, '/').replace(/^\/+/, ''))
      : normalizeRelPath(project.rootPath, a.filePath);
    return {
      ...a,
      filePath: cleanPath,
      symbolName: a.symbolName ?? null,
      codeHash: a.codeHash || hashSnippet(a.codeSnippet || `${cleanPath}:${a.startLine}-${a.endLine}`),
      createdAt: a.createdAt || now,
      updatedAt: a.updatedAt || now,
    };
  });

  const layer = db.upsertOverlayLayer({
    projectId: project.id,
    name: parsedBody.data.name || parsedOverlay.data.name,
    remoteUrl: parsedOverlay.data.remoteUrl ?? null,
    baseCommit: parsedOverlay.data.baseCommit ?? null,
    baseBranch: parsedOverlay.data.baseBranch ?? null,
    sourcePath,
    enabled: true,
    annotations: normalizedEntries,
  });
  const overlays = db.listOverlayLayers(project.id);
  const commitAvailableLocally = layer.baseCommit
    ? isVirtual || commitExists(project.rootPath, layer.baseCommit)
    : true;
  eventBus.emit({ type: 'overlays_changed', projectId: project.id, overlays });
  res.json({ layer, overlays, commitAvailableLocally });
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

// --- Harness CLI Streaming Endpoint (Plan / Annotate / Q&A) ---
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
    harnessId: z.string().min(1).optional(),
    locale: z.enum(['zh', 'en']).optional(),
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

  const runner = runHarnessStream(
    db,
    {
      project,
      context,
      action: parsed.data.action,
      prompt: parsed.data.prompt,
      model: parsed.data.model,
      harnessId: parsed.data.harnessId,
      locale: parsed.data.locale,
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
        baseCommit: resolveCurrentCommit(project),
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

// --- Selection Explain (isolated conversation + cache) ---
const EXPLAIN_PRESETS: Record<
  string,
  { label: string; labelEn: string; instruction: string; instructionEn: string }
> = {
  explain: {
    label: '解释这段代码',
    labelEn: 'Explain this snippet',
    instruction:
      '逐步解释这段代码做了什么：控制流、关键变量与数据结构、边界情况。先用一两句话概括，再展开。',
    instructionEn:
      'Explain step by step what this code does: control flow, key variables and data structures, and edge cases. Start with a 1-2 sentence summary, then elaborate.',
  },
  why: {
    label: '为什么这样写',
    labelEn: 'Why is it written this way',
    instruction: '说明这段代码为什么这样设计：要解决的问题、可能的替代方案与取舍、容易踩的坑。',
    instructionEn:
      'Explain why this code is designed this way: the problem it solves, alternatives and trade-offs, and subtle pitfalls.',
  },
  callers: {
    label: '谁调用它',
    labelEn: 'Who calls this',
    instruction:
      '用搜索工具在仓库中核实：谁调用了这段代码（或其所在函数）、在什么时机/条件下被调用，并列出 文件:行号。',
    instructionEn:
      'Verify across the repository who calls this code (or its enclosing function), under what conditions it is invoked, and cite verified file:line locations.',
  },
  dataflow: {
    label: '数据怎么流动',
    labelEn: 'How data flows',
    instruction:
      '说明这段代码的输入来自哪里、输出流向哪里，以及关键数据结构在其中如何变化。必要时查看相关文件核实。',
    instructionEn:
      'Trace where inputs come from, where outputs go, and how key data structures mutate through this block. Check related files when needed.',
  },
  custom: { label: '', labelEn: '', instruction: '', instructionEn: '' },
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
    locale: z.enum(['zh', 'en']).optional(),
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
  const locale = body.locale === 'en' ? 'en' : 'zh';
  const questionText = body.question?.trim() || undefined;
  const label = body.preset === 'custom' ? questionText! : locale === 'en' ? preset.labelEn : preset.label;
  const history = body.history && body.history.length ? body.history : undefined;
  const model = body.model || 'gemini-4-hydrogen-low';

  const explainCommit = resolveCurrentCommit(project);
  const cacheKey = explainCacheKey({
    projectId: project.id,
    commit: explainCommit,
    filePath: check.path,
    startLine: body.startLine,
    endLine: body.endLine,
    snippet: slice.content,
    extra: [body.preset, questionText ?? '', model, locale],
  });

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
    instruction: locale === 'en' ? preset.instructionEn : preset.instruction,
    question: questionText,
    locale,
    history,
  });

  const runner = runHarnessStream(
    db,
    {
      project,
      context: null,
      action: 'qa',
      prompt: label,
      rawPrompt,
      isolated: true,
      locale,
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
        baseCommit: explainCommit,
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
  const current = resolveCurrentCommit(project);
  const guides = db.listFileGuides(project.id).map((g) => withGuideVersion(project, current, g));
  const cached = db.getDepGraphCache(project.id, current);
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
  const commit = resolveCurrentCommit(project);

  try {
    let graph: PyDepGraph | null = null;
    if (!refresh) {
      const cached = db.getDepGraphCache(project.id, commit);
      if (cached) {
        graph = JSON.parse(cached.graphJson) as PyDepGraph;
      }
    }
    if (!graph) {
      graph = await extractPyDepGraph(project.rootPath, false);
      db.putDepGraphCache(project.id, commit, JSON.stringify(graph));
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
      baseCommit: commit,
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
    locale: z.enum(['zh', 'en']).optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  const model = parsed.success && parsed.data.model ? parsed.data.model : 'gemini-4-hydrogen-medium';
  const locale = parsed.success && parsed.data.locale === 'en' ? 'en' : 'zh';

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
    locale,
    items: guide.items.slice(0, 25),
  });

  const runner = runHarnessStream(
    db,
    {
      project,
      context: null,
      action: 'plan',
      prompt: 'enrich_file_guide',
      rawPrompt,
      isolated: true,
      locale,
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
    locale: z.enum(['zh', 'en']).optional(),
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
    const commit = resolveCurrentCommit(project);
    const cached = db.getDepGraphCache(project.id, commit);
    if (cached) {
      graph = JSON.parse(cached.graphJson) as PyDepGraph;
    } else {
      sendSse({ type: 'step', stepType: 'ast_scan', state: 'ACTIVE' });
      graph = await extractPyDepGraph(project.rootPath, false);
      db.putDepGraphCache(project.id, commit, JSON.stringify(graph));
    }
    if (closed) return;

    const { summaryText } = buildTopicMapSummary(graph, topic, scopePrefix);
    const locale = parsed.data.locale === 'en' ? 'en' : 'zh';
    const rawPrompt = buildTopicGuidePrompt({
      project,
      topic,
      mode,
      scopePrefix,
      mapSummary: summaryText,
      locale,
    });

    const runner = runHarnessStream(
      db,
      {
        project,
        context: null,
        action: 'plan',
        prompt: `topic_file_guide: ${topic}`,
        rawPrompt,
        isolated: true,
        locale,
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
  const current = resolveCurrentCommit(project);
  res.json({ diagrams: db.listDiagrams(project.id).map((d) => withDiagramVersion(project, current, d)) });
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
    const commit = resolveCurrentCommit(project);
    const cached = db.getDepGraphCache(project.id, commit);
    if (cached) {
      graph = JSON.parse(cached.graphJson) as PyDepGraph;
    } else {
      graph = await extractPyDepGraph(project.rootPath, false);
      db.putDepGraphCache(project.id, commit, JSON.stringify(graph));
    }

    let items: Array<{ filePath: string; layer: number; symbols?: Array<{ name: string; kind: 'class' | 'def'; line: number }> }>;
    let title: string;
    let description: string;

    if (parsed.data.guideId) {
      const guide = db.getFileGuide(parsed.data.guideId);
      if (!guide || guide.projectId !== project.id) {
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
      baseCommit: commit,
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
    locale: z.enum(['zh', 'en']).optional(),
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
    const commit = resolveCurrentCommit(project);
    const cached = db.getDepGraphCache(project.id, commit);
    if (cached) {
      graph = JSON.parse(cached.graphJson) as PyDepGraph;
    } else {
      sendSse({ type: 'step', stepType: 'ast_scan', state: 'ACTIVE' });
      graph = await extractPyDepGraph(project.rootPath, false);
      db.putDepGraphCache(project.id, commit, JSON.stringify(graph));
    }
    if (closed) return;

    const { summaryText } = buildTopicMapSummary(graph, topic, scopePrefix);
    const locale = parsed.data.locale === 'en' ? 'en' : 'zh';
    const rawPrompt = buildDiagramPrompt({
      project,
      topic,
      kind,
      mapSummary: summaryText,
      locale,
    });

    const runner = runHarnessStream(
      db,
      {
        project,
        context: null,
        action: 'plan',
        prompt: `diagram(${kind}): ${topic}`,
        rawPrompt,
        isolated: true,
        locale,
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

app.post('/api/diagrams/:id/save-attachment', (req, res) => {
  const diagram = db.getDiagram(req.params.id);
  if (!diagram) {
    res.status(404).json({ error: 'Diagram not found' });
    return;
  }
  const project = db.getProject(diagram.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const attachmentDir = resolveProjectAttachmentDir(project, db.getAppSettings().attachmentsRoot);
  const diagramsDir = path.resolve(attachmentDir, 'diagrams');
  if (project.attachmentMode === 'repo_local') {
    try {
      ensureGitInfoExclude(project.rootPath, '.codereader/');
    } catch {
      // ignore
    }
  }
  fs.mkdirSync(diagramsDir, { recursive: true });
  const slug = diagram.title.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '_').replace(/^_+|_+$/g, '') || diagram.id;
  const linksMd = Object.entries(diagram.nodeLinks ?? {})
    .map(([k, v]) => `- \`${k}\`: \`${v.filePath}${v.line ? `:${v.line}` : ''}\`${v.label ? ` — ${v.label}` : ''}`)
    .join('\n');
  const md = [
    `# ${diagram.title}`,
    '',
    diagram.description,
    '',
    '```mermaid',
    diagram.mermaidCode,
    '```',
    ...(linksMd ? ['', '## 节点源码映射', '', linksMd] : []),
    '',
  ].join('\n');
  const filePath = path.resolve(diagramsDir, `${slug}.md`);
  if (!filePath.startsWith(diagramsDir + path.sep)) {
    res.status(400).json({ error: 'Invalid diagram title for filename' });
    return;
  }
  fs.writeFileSync(filePath, md, 'utf8');
  res.json({ filePath, attachmentDir });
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
  const addr = server.address() as AddressInfo | null;
  boundPort = addr?.port ?? PORT;
  const descriptor: RuntimeDescriptor = {
    app: 'gloss',
    pid: process.pid,
    port: boundPort,
    host: HOST,
    mcpUrl: `http://${HOST}:${boundPort}/mcp`,
    ownedBy: OWNED_BY,
    updatedAt: new Date().toISOString(),
  };
  try {
    writeRuntimeDescriptor(RUNTIME_FILE, descriptor);
  } catch (err) {
    console.warn('[gloss] failed to write runtime descriptor:', err);
  }
  console.log(`GLOSS_READY ${JSON.stringify(descriptor)}`);
  console.log(`[gloss] Server listening at http://${HOST}:${boundPort} (ownedBy=${OWNED_BY})`);
  console.log(`[gloss] MCP endpoint: http://${HOST}:${boundPort}/mcp`);
  console.log(`[gloss] SQLite DB: ${db.dbPath}`);
});

async function shutdown() {
  removeRuntimeDescriptorIfOwned(RUNTIME_FILE, process.pid);
  lspManager.closeAll();
  await mcpRouter.closeAll();
  db.close();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
