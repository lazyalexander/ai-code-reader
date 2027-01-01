import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  Annotation,
  AnnotationSource,
  AppSettings,
  AttachmentMode,
  Diagram,
  DiagramKind,
  DiagramNodeLink,
  DiagramSource,
  FileGuide,
  FileGuideItem,
  GuideMode,
  HarnessConfig,
  OverlayAnnotationEntry,
  OverlayLayer,
  PlanStep,
  Project,
  PySymbolInfo,
  QaMessage,
  ReaderContext,
  ReadingPlan,
  ReadingTrailEntry,
  StepStatus,
  TrailSource,
  VersionInfo,
  VersionStatus,
} from './types.js';

export function hashSnippet(snippet: string): string {
  const normalized = snippet.replace(/\r\n/g, '\n').trim();
  return createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

export type { VersionInfo, VersionStatus };

/** Current live commit of a local repo (live git HEAD first, falling back to pinned baseline). */
export function currentCommit(
  project: Pick<Project, 'pinnedCommit'>,
  gitCommit?: string | null
): string | null {
  return gitCommit || project.pinnedCommit || null;
}

/** Commits may be stored short or full; treat prefix matches as equal. */
export function sameCommit(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x.startsWith(y) || y.startsWith(x);
}

/** Explain cache key scoped by commit: commit:file:range:hash (+ prompt params). */
export function explainCacheKey(input: {
  projectId: string;
  commit: string | null;
  filePath: string;
  startLine: number;
  endLine: number;
  snippet: string;
  extra?: unknown[];
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        input.projectId,
        input.commit ?? '',
        input.filePath,
        input.startLine,
        input.endLine,
        createHash('sha256').update(input.snippet).digest('hex'),
        ...(input.extra ?? []),
      ])
    )
    .digest('hex');
}

/**
 * Fine-grained staleness: content is only stale when the commit differs AND one of its
 * related files changed between base..current. `getChangedFiles` returns null when the
 * diff is unavailable, in which case a differing commit is conservatively treated as stale.
 */
export function computeVersionInfo(
  baseCommit: string | null,
  current: string | null,
  relatedFiles: string[],
  getChangedFiles: (base: string, current: string) => string[] | null
): VersionInfo {
  const info = (status: VersionStatus, changedFiles: string[] = []): VersionInfo => ({
    baseCommit,
    currentCommit: current,
    status,
    stale: status === 'stale',
    changedFiles,
  });
  if (!baseCommit) return info('unknown');
  if (!current || sameCommit(baseCommit, current)) return info('current');
  const changed = getChangedFiles(baseCommit, current);
  if (changed === null) return info('stale');
  const related = new Set(relatedFiles.filter(Boolean));
  if (related.size === 0) {
    return changed.length ? info('stale', changed.slice(0, 50)) : info('unchanged');
  }
  const hit = changed.filter((f) => related.has(f));
  return hit.length ? info('stale', hit.slice(0, 50)) : info('unchanged');
}

function nowIso(): string {
  return new Date().toISOString();
}

function defaultDbPath(): string {
  const baseDir = path.join(os.homedir(), '.codereader');
  fs.mkdirSync(baseDir, { recursive: true });
  return path.join(baseDir, 'study.db');
}

export class ReaderDatabase {
  private db: DatabaseSync;
  readonly dbPath: string;

  constructor(dbPath = process.env.CODEREADER_DB_PATH || defaultDbPath()) {
    this.dbPath = dbPath;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
    `);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL UNIQUE,
        harness_id TEXT,
        agy_conversation_id TEXT,
        pinned_commit TEXT,
        attachment_mode TEXT NOT NULL DEFAULT 'external',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS harness_sessions (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        harness_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, harness_id)
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS reader_state (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        active_file TEXT,
        start_line INTEGER,
        end_line INTEGER,
        selected_text TEXT,
        symbol_name TEXT,
        active_step_id TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS reading_plans (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        topic TEXT NOT NULL,
        goal TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS plan_steps (
        id TEXT PRIMARY KEY,
        plan_id TEXT NOT NULL REFERENCES reading_plans(id) ON DELETE CASCADE,
        step_order INTEGER NOT NULL,
        file_path TEXT NOT NULL,
        symbol_name TEXT,
        start_line INTEGER,
        end_line INTEGER,
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'unread',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS annotations (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        file_path TEXT NOT NULL,
        symbol_name TEXT,
        start_line INTEGER NOT NULL,
        end_line INTEGER NOT NULL,
        code_snippet TEXT NOT NULL DEFAULT '',
        code_hash TEXT NOT NULL,
        title TEXT NOT NULL,
        content_md TEXT NOT NULL,
        source_type TEXT NOT NULL DEFAULT 'ai_generated',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_annotations_project_file
        ON annotations(project_id, file_path);

      CREATE TABLE IF NOT EXISTS explain_cache (
        key TEXT PRIMARY KEY,
        answer_md TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS dep_graph_cache (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        commit_sha TEXT NOT NULL DEFAULT '',
        graph_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, commit_sha)
      );

      CREATE TABLE IF NOT EXISTS file_guides (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        mode TEXT NOT NULL,
        entry_file TEXT,
        scope_prefix TEXT,
        stats_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS file_guide_items (
        id TEXT PRIMARY KEY,
        guide_id TEXT NOT NULL REFERENCES file_guides(id) ON DELETE CASCADE,
        order_index INTEGER NOT NULL,
        file_path TEXT NOT NULL,
        layer INTEGER NOT NULL,
        in_degree INTEGER NOT NULL,
        out_degree INTEGER NOT NULL,
        line_count INTEGER NOT NULL,
        symbols_json TEXT NOT NULL,
        imported_by_json TEXT NOT NULL,
        imports_json TEXT NOT NULL,
        reason TEXT NOT NULL,
        ai_reason TEXT,
        status TEXT NOT NULL DEFAULT 'unread',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS qa_messages (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        file_path TEXT,
        start_line INTEGER,
        end_line INTEGER,
        question TEXT NOT NULL,
        answer_md TEXT NOT NULL,
        promoted_annotation_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS diagrams (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        kind TEXT NOT NULL,
        source_type TEXT NOT NULL,
        mermaid_code TEXT NOT NULL,
        node_links_json TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS overlay_layers (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        remote_url TEXT,
        base_commit TEXT,
        base_branch TEXT,
        source_path TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        annotations_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS reading_trail (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        file_path TEXT NOT NULL,
        line INTEGER NOT NULL,
        symbol_name TEXT,
        source TEXT NOT NULL,
        visited_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS github_file_cache (
        cache_key TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS github_tree_cache (
        cache_key TEXT PRIMARY KEY,
        files_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_trail_project_time
        ON reading_trail(project_id, visited_at DESC);
    `);

    // Safe migration for existing databases created before pinned_commit existed
    const cols = this.db.prepare('PRAGMA table_info(projects)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'pinned_commit')) {
      this.db.exec('ALTER TABLE projects ADD COLUMN pinned_commit TEXT');
    }
    if (!cols.some((c) => c.name === 'attachment_mode')) {
      this.db.exec("ALTER TABLE projects ADD COLUMN attachment_mode TEXT NOT NULL DEFAULT 'external'");
    }
    if (!cols.some((c) => c.name === 'harness_id')) {
      this.db.exec('ALTER TABLE projects ADD COLUMN harness_id TEXT');
    }
    // Backfill legacy agy_conversation_id into per-harness sessions table
    this.db.exec(`
      INSERT OR IGNORE INTO harness_sessions (project_id, harness_id, session_id, updated_at)
        SELECT id, 'agy', agy_conversation_id, updated_at
        FROM projects
        WHERE agy_conversation_id IS NOT NULL AND agy_conversation_id != '';
    `);
    const ovCols = this.db.prepare('PRAGMA table_info(overlay_layers)').all() as Array<{ name: string }>;
    if (!ovCols.some((c) => c.name === 'remote_url')) {
      this.db.exec('ALTER TABLE overlay_layers ADD COLUMN remote_url TEXT');
    }
    // Commit scoping: every generated user asset records the commit it was based on
    for (const table of ['reading_plans', 'qa_messages', 'file_guides', 'diagrams']) {
      const tCols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      if (!tCols.some((c) => c.name === 'base_commit')) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN base_commit TEXT`);
      }
    }
    // dep_graph_cache: migrate legacy single-row-per-project table to (project_id, commit_sha)
    const dgCols = this.db.prepare('PRAGMA table_info(dep_graph_cache)').all() as Array<{ name: string }>;
    if (!dgCols.some((c) => c.name === 'commit_sha')) {
      this.db.exec('BEGIN');
      try {
        this.db.exec(`
          CREATE TABLE dep_graph_cache_v2 (
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            commit_sha TEXT NOT NULL DEFAULT '',
            graph_json TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (project_id, commit_sha)
          );
          INSERT INTO dep_graph_cache_v2 (project_id, commit_sha, graph_json, updated_at)
            SELECT d.project_id, COALESCE(p.pinned_commit, ''), d.graph_json, d.updated_at
            FROM dep_graph_cache d INNER JOIN projects p ON p.id = d.project_id;
          DROP TABLE dep_graph_cache;
          ALTER TABLE dep_graph_cache_v2 RENAME TO dep_graph_cache;
        `);
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  close(): void {
    this.db.close();
  }

  // --- Projects ---

  listProjects(): Project[] {
    const rows = this.db
      .prepare('SELECT * FROM projects ORDER BY updated_at DESC')
      .all() as Record<string, unknown>[];
    return rows.map(mapProject);
  }

  getProject(id: string): Project | null {
    const row = this.db
      .prepare('SELECT * FROM projects WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapProject(row) : null;
  }

  getProjectByRootPath(rootPath: string): Project | null {
    const resolved = rootPath.startsWith('github://') ? rootPath : path.resolve(rootPath);
    const row = this.db
      .prepare('SELECT * FROM projects WHERE root_path = ?')
      .get(resolved) as Record<string, unknown> | undefined;
    return row ? mapProject(row) : null;
  }

  upsertProject(rootPath: string, name?: string): Project {
    const resolved = rootPath.startsWith('github://') ? rootPath : path.resolve(rootPath);
    const existing = this.getProjectByRootPath(resolved);
    const now = nowIso();
    if (existing) {
      this.db
        .prepare('UPDATE projects SET name = ?, updated_at = ? WHERE id = ?')
        .run(name || existing.name, now, existing.id);
      return this.getProject(existing.id)!;
    }

    const id = randomUUID();
    const projectName =
      name ||
      (resolved.startsWith('github://')
        ? resolved.replace(/^github:\/\//, '')
        : path.basename(resolved));
    this.db
      .prepare(
        'INSERT INTO projects (id, name, root_path, agy_conversation_id, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)'
      )
      .run(id, projectName, resolved, now, now);

    this.db
      .prepare(
        'INSERT OR IGNORE INTO reader_state (project_id, updated_at) VALUES (?, ?)'
      )
      .run(id, now);

    return this.getProject(id)!;
  }

  setProjectConversationId(projectId: string, conversationId: string): void {
    this.setProjectHarnessSession(projectId, 'agy', conversationId);
  }

  getProjectHarnessSession(projectId: string, harnessId: string): string | null {
    const row = this.db
      .prepare('SELECT session_id FROM harness_sessions WHERE project_id = ? AND harness_id = ?')
      .get(projectId, harnessId) as { session_id: string } | undefined;
    if (row?.session_id) return row.session_id;
    if (harnessId === 'agy') {
      return this.getProject(projectId)?.agyConversationId ?? null;
    }
    return null;
  }

  setProjectHarnessSession(projectId: string, harnessId: string, sessionId: string): void {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO harness_sessions (project_id, harness_id, session_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(project_id, harness_id) DO UPDATE SET
           session_id = excluded.session_id,
           updated_at = excluded.updated_at`
      )
      .run(projectId, harnessId, sessionId, now);
    if (harnessId === 'agy') {
      this.db
        .prepare('UPDATE projects SET agy_conversation_id = ?, updated_at = ? WHERE id = ?')
        .run(sessionId, now, projectId);
    }
  }

  setProjectHarnessId(projectId: string, harnessId: string | null): Project | null {
    const normalized = harnessId && harnessId.trim() ? harnessId.trim() : null;
    this.db
      .prepare('UPDATE projects SET harness_id = ?, updated_at = ? WHERE id = ?')
      .run(normalized, nowIso(), projectId);
    return this.getProject(projectId);
  }

  getProjectHandoffSummary(projectId: string): string | null {
    const plans = this.listReadingPlans(projectId);
    const annotations = this.listAnnotations(projectId);
    const qa = this.listQaMessages(projectId, 4);
    if (plans.length === 0 && annotations.length === 0 && qa.length === 0) {
      return null;
    }
    const lines: string[] = ['[Prior Study Context from Previous Sessions]'];
    if (plans.length > 0) {
      const latest = plans[0];
      const done = latest.steps.filter((s) => s.status === 'done').length;
      lines.push(
        `- Active Reading Plan: "${latest.title}" (${done}/${latest.steps.length} steps done)`
      );
    }
    if (annotations.length > 0) {
      const files = Array.from(new Set(annotations.map((a) => a.filePath))).slice(0, 6);
      lines.push(
        `- Existing Virtual Annotations (${annotations.length}): ${files.join(', ')}`
      );
    }
    if (qa.length > 0) {
      lines.push('- Recent Q&A Topics:');
      for (const msg of qa.slice(-2)) {
        const snippet = msg.answerMd.replace(/\s+/g, ' ').slice(0, 180);
        lines.push(`  * Q: ${msg.question.slice(0, 120)} -> ${snippet}`);
      }
    }
    return lines.join('\n');
  }

  setProjectPinnedCommit(projectId: string, commit: string | null): Project | null {
    this.db
      .prepare('UPDATE projects SET pinned_commit = ?, updated_at = ? WHERE id = ?')
      .run(commit, nowIso(), projectId);
    return this.getProject(projectId);
  }

  setProjectAttachmentMode(projectId: string, mode: AttachmentMode): Project | null {
    this.db
      .prepare('UPDATE projects SET attachment_mode = ?, updated_at = ? WHERE id = ?')
      .run(mode, nowIso(), projectId);
    return this.getProject(projectId);
  }

  // --- App Settings ---

  getAppSettings(): AppSettings {
    const defaultProjectsDir = path.join(os.homedir(), 'Projects');
    const defaultAttachmentsRoot = path.join(os.homedir(), '.codereader', 'projects');

    const rootsRow = this.db
      .prepare("SELECT value_json FROM app_settings WHERE key = 'workspaceRoots'")
      .get() as { value_json: string } | undefined;
    const attachRow = this.db
      .prepare("SELECT value_json FROM app_settings WHERE key = 'attachmentsRoot'")
      .get() as { value_json: string } | undefined;
    const harnessRow = this.db
      .prepare("SELECT value_json FROM app_settings WHERE key = 'defaultHarnessId'")
      .get() as { value_json: string } | undefined;
    const customHarnessesRow = this.db
      .prepare("SELECT value_json FROM app_settings WHERE key = 'customHarnesses'")
      .get() as { value_json: string } | undefined;

    let workspaceRoots: string[];
    if (rootsRow) {
      try {
        const parsed = JSON.parse(rootsRow.value_json);
        workspaceRoots = Array.isArray(parsed)
          ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          : [];
      } catch {
        workspaceRoots = [];
      }
    } else {
      workspaceRoots = fs.existsSync(defaultProjectsDir) ? [defaultProjectsDir] : [];
    }

    let attachmentsRoot = defaultAttachmentsRoot;
    if (attachRow) {
      try {
        const parsed = JSON.parse(attachRow.value_json);
        if (typeof parsed === 'string' && parsed.trim()) attachmentsRoot = parsed.trim();
      } catch {
        // keep default
      }
    }

    let defaultHarnessId = 'agy';
    if (harnessRow) {
      try {
        const parsed = JSON.parse(harnessRow.value_json);
        if (typeof parsed === 'string' && parsed.trim()) defaultHarnessId = parsed.trim();
      } catch {
        // keep default
      }
    }

    let customHarnesses: HarnessConfig[] = [];
    if (customHarnessesRow) {
      try {
        const parsed = JSON.parse(customHarnessesRow.value_json);
        if (Array.isArray(parsed)) {
          customHarnesses = parsed.filter(isValidCustomHarness);
        }
      } catch {
        customHarnesses = [];
      }
    }

    return { workspaceRoots, attachmentsRoot, defaultHarnessId, customHarnesses };
  }

  updateAppSettings(patch: Partial<AppSettings>): AppSettings {
    const current = this.getAppSettings();
    const now = nowIso();
    const nextRoots =
      patch.workspaceRoots !== undefined
        ? Array.from(
            new Set(
              patch.workspaceRoots
                .map((p) => p.trim())
                .filter(Boolean)
                .map((p) => path.resolve(p))
            )
          )
        : current.workspaceRoots;
    const nextAttachmentsRoot =
      patch.attachmentsRoot !== undefined && patch.attachmentsRoot.trim()
        ? path.resolve(patch.attachmentsRoot.trim())
        : current.attachmentsRoot;
    const nextDefaultHarnessId =
      patch.defaultHarnessId !== undefined && patch.defaultHarnessId.trim()
        ? patch.defaultHarnessId.trim()
        : current.defaultHarnessId;
    const nextCustomHarnesses =
      patch.customHarnesses !== undefined
        ? patch.customHarnesses.filter(isValidCustomHarness).map((h) => ({
            ...h,
            id: h.id.trim(),
            name: h.name.trim(),
            command: h.command.trim(),
            builtin: false,
          }))
        : current.customHarnesses;

    const upsert = this.db.prepare(
      `INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    );
    upsert.run('workspaceRoots', JSON.stringify(nextRoots), now);
    upsert.run('attachmentsRoot', JSON.stringify(nextAttachmentsRoot), now);
    upsert.run('defaultHarnessId', JSON.stringify(nextDefaultHarnessId), now);
    upsert.run('customHarnesses', JSON.stringify(nextCustomHarnesses), now);

    return {
      workspaceRoots: nextRoots,
      attachmentsRoot: nextAttachmentsRoot,
      defaultHarnessId: nextDefaultHarnessId,
      customHarnesses: nextCustomHarnesses,
    };
  }

  updateAnnotationLines(id: string, startLine: number, endLine: number): Annotation | null {
    this.db
      .prepare('UPDATE annotations SET start_line = ?, end_line = ?, updated_at = ? WHERE id = ?')
      .run(startLine, endLine, nowIso(), id);
    return this.getAnnotation(id);
  }

  updateAnnotationContent(
    id: string,
    patch: { title?: string; contentMd?: string }
  ): Annotation | null {
    const existing = this.getAnnotation(id);
    if (!existing) return null;
    const nextTitle = patch.title !== undefined ? patch.title : existing.title;
    const nextContent = patch.contentMd !== undefined ? patch.contentMd : existing.contentMd;
    this.db
      .prepare('UPDATE annotations SET title = ?, content_md = ?, updated_at = ? WHERE id = ?')
      .run(nextTitle, nextContent, nowIso(), id);
    return this.getAnnotation(id);
  }

  // --- Reading Trail ---

  addTrailEntry(input: {
    projectId: string;
    filePath: string;
    line: number;
    symbolName?: string | null;
    source: TrailSource;
  }): ReadingTrailEntry {
    const latest = this.db
      .prepare('SELECT * FROM reading_trail WHERE project_id = ? ORDER BY visited_at DESC LIMIT 1')
      .get(input.projectId) as Record<string, unknown> | undefined;

    const now = nowIso();
    if (
      latest &&
      String(latest.file_path) === input.filePath &&
      Math.abs(Number(latest.line) - input.line) <= 10
    ) {
      this.db
        .prepare('UPDATE reading_trail SET line = ?, symbol_name = ?, source = ?, visited_at = ? WHERE id = ?')
        .run(input.line, input.symbolName ?? null, input.source, now, String(latest.id));
      const updated = this.db
        .prepare('SELECT * FROM reading_trail WHERE id = ?')
        .get(String(latest.id)) as Record<string, unknown>;
      return mapTrailEntry(updated);
    }

    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO reading_trail (id, project_id, file_path, line, symbol_name, source, visited_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.projectId, input.filePath, input.line, input.symbolName ?? null, input.source, now);

    // Keep last 120 entries per project
    this.db
      .prepare(
        `DELETE FROM reading_trail
         WHERE project_id = ? AND id NOT IN (
           SELECT id FROM reading_trail WHERE project_id = ? ORDER BY visited_at DESC LIMIT 120
         )`
      )
      .run(input.projectId, input.projectId);

    const row = this.db
      .prepare('SELECT * FROM reading_trail WHERE id = ?')
      .get(id) as Record<string, unknown>;
    return mapTrailEntry(row);
  }

  listTrailEntries(projectId: string, limit = 60): ReadingTrailEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM reading_trail WHERE project_id = ? ORDER BY visited_at DESC LIMIT ?')
      .all(projectId, limit) as Record<string, unknown>[];
    return rows.map(mapTrailEntry);
  }

  clearTrail(projectId: string): void {
    this.db.prepare('DELETE FROM reading_trail WHERE project_id = ?').run(projectId);
  }

  // --- Reader Context ---

  getReaderContext(projectId: string): ReaderContext | null {
    const row = this.db
      .prepare('SELECT * FROM reader_state WHERE project_id = ?')
      .get(projectId) as Record<string, unknown> | undefined;
    return row ? mapReaderContext(row) : null;
  }

  updateReaderContext(
    projectId: string,
    patch: Partial<Omit<ReaderContext, 'projectId' | 'updatedAt'>>
  ): ReaderContext {
    const now = nowIso();
    const current = this.getReaderContext(projectId);
    const merged = {
      activeFile: patch.activeFile !== undefined ? patch.activeFile : current?.activeFile ?? null,
      startLine: patch.startLine !== undefined ? patch.startLine : current?.startLine ?? null,
      endLine: patch.endLine !== undefined ? patch.endLine : current?.endLine ?? null,
      selectedText: patch.selectedText !== undefined ? patch.selectedText : current?.selectedText ?? null,
      symbolName: patch.symbolName !== undefined ? patch.symbolName : current?.symbolName ?? null,
      activeStepId: patch.activeStepId !== undefined ? patch.activeStepId : current?.activeStepId ?? null,
    };

    this.db
      .prepare(
        `INSERT INTO reader_state (project_id, active_file, start_line, end_line, selected_text, symbol_name, active_step_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           active_file = excluded.active_file,
           start_line = excluded.start_line,
           end_line = excluded.end_line,
           selected_text = excluded.selected_text,
           symbol_name = excluded.symbol_name,
           active_step_id = excluded.active_step_id,
           updated_at = excluded.updated_at`
      )
      .run(
        projectId,
        merged.activeFile,
        merged.startLine,
        merged.endLine,
        merged.selectedText,
        merged.symbolName,
        merged.activeStepId,
        now
      );

    return this.getReaderContext(projectId)!;
  }

  getLatestActiveContext(): { project: Project; context: ReaderContext | null } | null {
    const row = this.db
      .prepare(
        `SELECT p.* FROM projects p
         LEFT JOIN reader_state r ON p.id = r.project_id
         ORDER BY COALESCE(r.updated_at, p.updated_at) DESC
         LIMIT 1`
      )
      .get() as Record<string, unknown> | undefined;
    if (!row) return null;
    const project = mapProject(row);
    return { project, context: this.getReaderContext(project.id) };
  }

  /** Resolves the base commit for a write: explicit value wins, else the project's pinned commit. */
  private resolveBaseCommit(projectId: string, baseCommit: string | null | undefined): string | null {
    if (baseCommit !== undefined) return baseCommit;
    return this.getProject(projectId)?.pinnedCommit ?? null;
  }

  // --- Reading Plans & Steps ---

  listReadingPlans(projectId: string): ReadingPlan[] {
    const planRows = this.db
      .prepare('SELECT * FROM reading_plans WHERE project_id = ? ORDER BY updated_at DESC')
      .all(projectId) as Record<string, unknown>[];
    return planRows.map((row) => this.hydratePlan(row));
  }

  getReadingPlan(planId: string): ReadingPlan | null {
    const row = this.db
      .prepare('SELECT * FROM reading_plans WHERE id = ?')
      .get(planId) as Record<string, unknown> | undefined;
    return row ? this.hydratePlan(row) : null;
  }

  private hydratePlan(row: Record<string, unknown>): ReadingPlan {
    const planId = String(row.id);
    const stepRows = this.db
      .prepare('SELECT * FROM plan_steps WHERE plan_id = ? ORDER BY step_order ASC')
      .all(planId) as Record<string, unknown>[];
    return {
      id: planId,
      projectId: String(row.project_id),
      title: String(row.title),
      topic: String(row.topic),
      goal: String(row.goal),
      baseCommit: row.base_commit ? String(row.base_commit) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      steps: stepRows.map(mapPlanStep),
    };
  }

  saveReadingPlan(input: {
    projectId: string;
    planId?: string;
    title: string;
    topic: string;
    goal: string;
    baseCommit?: string | null;
    steps: Array<{
      filePath: string;
      symbolName?: string | null;
      startLine?: number | null;
      endLine?: number | null;
      reason: string;
      status?: StepStatus;
    }>;
  }): ReadingPlan {
    const now = nowIso();
    const planId = input.planId || randomUUID();
    const baseCommit = this.resolveBaseCommit(input.projectId, input.baseCommit);

    this.db.exec('BEGIN');
    try {
      const existing = this.db
        .prepare('SELECT id, project_id FROM reading_plans WHERE id = ?')
        .get(planId) as { id: string; project_id: string } | undefined;
      if (existing) {
        if (existing.project_id !== input.projectId) {
          throw new Error(`Reading plan ${planId} belongs to another project`);
        }
        this.db
          .prepare(
            `UPDATE reader_state SET active_step_id = NULL
             WHERE project_id = ? AND active_step_id IN (SELECT id FROM plan_steps WHERE plan_id = ?)`
          )
          .run(input.projectId, planId);
        this.db
          .prepare(
            'UPDATE reading_plans SET title = ?, topic = ?, goal = ?, base_commit = ?, updated_at = ? WHERE id = ? AND project_id = ?'
          )
          .run(input.title, input.topic, input.goal, baseCommit, now, planId, input.projectId);
        this.db.prepare('DELETE FROM plan_steps WHERE plan_id = ?').run(planId);
      } else {
        this.db
          .prepare(
            'INSERT INTO reading_plans (id, project_id, title, topic, goal, base_commit, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .run(planId, input.projectId, input.title, input.topic, input.goal, baseCommit, now, now);
      }

      const insertStep = this.db.prepare(
        `INSERT INTO plan_steps (id, plan_id, step_order, file_path, symbol_name, start_line, end_line, reason, status, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      input.steps.forEach((s, idx) => {
        insertStep.run(
          randomUUID(),
          planId,
          idx + 1,
          s.filePath,
          s.symbolName ?? null,
          s.startLine ?? null,
          s.endLine ?? null,
          s.reason,
          s.status ?? 'unread',
          now
        );
      });

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return this.getReadingPlan(planId)!;
  }

  getPlanStep(stepId: string): (PlanStep & { projectId: string }) | null {
    const row = this.db
      .prepare(
        `SELECT ps.*, rp.project_id
         FROM plan_steps ps
         JOIN reading_plans rp ON ps.plan_id = rp.id
         WHERE ps.id = ?`
      )
      .get(stepId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return { ...mapPlanStep(row), projectId: String(row.project_id) };
  }

  updateStepStatus(stepId: string, status: StepStatus): (PlanStep & { projectId: string }) | null {
    const now = nowIso();
    const res = this.db
      .prepare('UPDATE plan_steps SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, now, stepId);
    if (res.changes === 0) return null;
    return this.getPlanStep(stepId);
  }

  // --- Annotations ---

  listAnnotations(projectId: string, filePath?: string): Annotation[] {
    if (filePath) {
      const rows = this.db
        .prepare(
          'SELECT * FROM annotations WHERE project_id = ? AND file_path = ? ORDER BY start_line ASC'
        )
        .all(projectId, filePath) as Record<string, unknown>[];
      return rows.map(mapAnnotation);
    }
    const rows = this.db
      .prepare('SELECT * FROM annotations WHERE project_id = ? ORDER BY file_path ASC, start_line ASC')
      .all(projectId) as Record<string, unknown>[];
    return rows.map(mapAnnotation);
  }

  getAnnotation(id: string): Annotation | null {
    const row = this.db
      .prepare('SELECT * FROM annotations WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapAnnotation(row) : null;
  }

  upsertAnnotation(input: {
    id?: string;
    projectId: string;
    filePath: string;
    symbolName?: string | null;
    startLine: number;
    endLine: number;
    codeSnippet?: string;
    codeHash?: string;
    title: string;
    contentMd: string;
    sourceType?: AnnotationSource;
  }): Annotation {
    const now = nowIso();
    const snippet = input.codeSnippet ?? '';
    const codeHash = input.codeHash || hashSnippet(snippet || `${input.filePath}:${input.startLine}-${input.endLine}`);

    if (input.id) {
      const existing = this.getAnnotation(input.id);
      if (existing) {
        if (existing.projectId !== input.projectId) {
          throw new Error(`Annotation ${input.id} belongs to another project`);
        }
        this.db
          .prepare(
            `UPDATE annotations
             SET file_path = ?, symbol_name = ?, start_line = ?, end_line = ?,
                 code_snippet = ?, code_hash = ?, title = ?, content_md = ?,
                 source_type = ?, updated_at = ?
             WHERE id = ? AND project_id = ?`
          )
          .run(
            input.filePath,
            input.symbolName ?? null,
            input.startLine,
            input.endLine,
            snippet,
            codeHash,
            input.title,
            input.contentMd,
            input.sourceType ?? existing.sourceType,
            now,
            input.id,
            input.projectId
          );
        return this.getAnnotation(input.id)!;
      }
    }

    const id = input.id || randomUUID();
    this.db
      .prepare(
        `INSERT INTO annotations (
           id, project_id, file_path, symbol_name, start_line, end_line,
           code_snippet, code_hash, title, content_md, source_type, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.projectId,
        input.filePath,
        input.symbolName ?? null,
        input.startLine,
        input.endLine,
        snippet,
        codeHash,
        input.title,
        input.contentMd,
        input.sourceType ?? 'ai_generated',
        now,
        now
      );

    return this.getAnnotation(id)!;
  }

  deleteAnnotation(id: string): { deleted: boolean; projectId?: string } {
    const existing = this.getAnnotation(id);
    if (!existing) return { deleted: false };
    this.db.prepare('DELETE FROM annotations WHERE id = ?').run(id);
    return { deleted: true, projectId: existing.projectId };
  }

  // --- QA Messages ---

  addQaMessage(input: {
    projectId: string;
    filePath?: string | null;
    startLine?: number | null;
    endLine?: number | null;
    question: string;
    answerMd: string;
    promotedAnnotationId?: string | null;
    baseCommit?: string | null;
  }): QaMessage {
    const id = randomUUID();
    const now = nowIso();
    const baseCommit = this.resolveBaseCommit(input.projectId, input.baseCommit);
    this.db
      .prepare(
        `INSERT INTO qa_messages (
           id, project_id, file_path, start_line, end_line, question, answer_md, promoted_annotation_id, base_commit, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.projectId,
        input.filePath ?? null,
        input.startLine ?? null,
        input.endLine ?? null,
        input.question,
        input.answerMd,
        input.promotedAnnotationId ?? null,
        baseCommit,
        now
      );
    const row = this.db
      .prepare('SELECT * FROM qa_messages WHERE id = ?')
      .get(id) as Record<string, unknown>;
    return mapQaMessage(row);
  }

  listQaMessages(projectId: string, limit = 50): QaMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM qa_messages WHERE project_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(projectId, limit) as Record<string, unknown>[];
    return rows.map(mapQaMessage);
  }

  // --- Dep Graph Cache & File Guides ---

  getDepGraphCache(
    projectId: string,
    commit: string | null
  ): { graphJson: string; updatedAt: string } | null {
    const row = this.db
      .prepare('SELECT graph_json, updated_at FROM dep_graph_cache WHERE project_id = ? AND commit_sha = ?')
      .get(projectId, commit ?? '') as Record<string, unknown> | undefined;
    if (!row) return null;
    return { graphJson: String(row.graph_json), updatedAt: String(row.updated_at) };
  }

  putDepGraphCache(projectId: string, commit: string | null, graphJson: string): void {
    this.db
      .prepare(
        `INSERT INTO dep_graph_cache (project_id, commit_sha, graph_json, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(project_id, commit_sha) DO UPDATE SET graph_json = excluded.graph_json, updated_at = excluded.updated_at`
      )
      .run(projectId, commit ?? '', graphJson, nowIso());
  }

  listFileGuides(projectId: string): FileGuide[] {
    const rows = this.db
      .prepare('SELECT * FROM file_guides WHERE project_id = ? ORDER BY updated_at DESC')
      .all(projectId) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateGuide(r));
  }

  getFileGuide(guideId: string): FileGuide | null {
    const row = this.db
      .prepare('SELECT * FROM file_guides WHERE id = ?')
      .get(guideId) as Record<string, unknown> | undefined;
    return row ? this.hydrateGuide(row) : null;
  }

  private hydrateGuide(row: Record<string, unknown>): FileGuide {
    const guideId = String(row.id);
    const items = (
      this.db
        .prepare('SELECT * FROM file_guide_items WHERE guide_id = ? ORDER BY order_index ASC')
        .all(guideId) as Record<string, unknown>[]
    ).map(mapGuideItem);

    return {
      id: guideId,
      projectId: String(row.project_id),
      title: String(row.title),
      mode: String(row.mode) as GuideMode,
      entryFile: row.entry_file ? String(row.entry_file) : null,
      scopePrefix: row.scope_prefix ? String(row.scope_prefix) : null,
      stats: JSON.parse(String(row.stats_json)) as FileGuide['stats'],
      baseCommit: row.base_commit ? String(row.base_commit) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      items,
    };
  }

  saveFileGuide(input: {
    projectId: string;
    title: string;
    mode: GuideMode;
    entryFile?: string | null;
    scopePrefix?: string | null;
    matchByTitle?: boolean;
    baseCommit?: string | null;
    stats: FileGuide['stats'];
    items: Array<{
      orderIndex: number;
      filePath: string;
      layer: number;
      inDegree: number;
      outDegree: number;
      lineCount: number;
      symbols: PySymbolInfo[];
      importedBySample: string[];
      importsSample: string[];
      reason: string;
      aiReason?: string | null;
      status?: StepStatus;
    }>;
  }): FileGuide {
    const now = nowIso();
    const existing = (
      input.matchByTitle
        ? this.db
            .prepare('SELECT id FROM file_guides WHERE project_id = ? AND title = ?')
            .get(input.projectId, input.title)
        : this.db
            .prepare(
              `SELECT id FROM file_guides
               WHERE project_id = ? AND mode = ?
                 AND COALESCE(entry_file, '') = ?
                 AND COALESCE(scope_prefix, '') = ?
                 AND title NOT LIKE '专题%'`
            )
            .get(
              input.projectId,
              input.mode,
              input.entryFile ?? '',
              input.scopePrefix ?? ''
            )
    ) as Record<string, unknown> | undefined;

    const prevStatusByFile = new Map<string, { status: StepStatus; aiReason: string | null }>();
    if (existing) {
      const oldItems = this.db
        .prepare('SELECT file_path, status, ai_reason FROM file_guide_items WHERE guide_id = ?')
        .all(String(existing.id)) as Record<string, unknown>[];
      for (const oi of oldItems) {
        prevStatusByFile.set(String(oi.file_path), {
          status: String(oi.status) as StepStatus,
          aiReason: oi.ai_reason ? String(oi.ai_reason) : null,
        });
      }
    }

    const guideId = existing ? String(existing.id) : randomUUID();
    const baseCommit = this.resolveBaseCommit(input.projectId, input.baseCommit);

    this.db.exec('BEGIN');
    try {
      if (existing) {
        this.db
          .prepare(
            'UPDATE file_guides SET title = ?, stats_json = ?, base_commit = ?, updated_at = ? WHERE id = ?'
          )
          .run(input.title, JSON.stringify(input.stats), baseCommit, now, guideId);
        this.db.prepare('DELETE FROM file_guide_items WHERE guide_id = ?').run(guideId);
      } else {
        this.db
          .prepare(
            `INSERT INTO file_guides (id, project_id, title, mode, entry_file, scope_prefix, stats_json, base_commit, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            guideId,
            input.projectId,
            input.title,
            input.mode,
            input.entryFile ?? null,
            input.scopePrefix ?? null,
            JSON.stringify(input.stats),
            baseCommit,
            now,
            now
          );
      }

      const insertItem = this.db.prepare(
        `INSERT INTO file_guide_items (
           id, guide_id, order_index, file_path, layer, in_degree, out_degree, line_count,
           symbols_json, imported_by_json, imports_json, reason, ai_reason, status, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const item of input.items) {
        const prev = prevStatusByFile.get(item.filePath);
        insertItem.run(
          randomUUID(),
          guideId,
          item.orderIndex,
          item.filePath,
          item.layer,
          item.inDegree,
          item.outDegree,
          item.lineCount,
          JSON.stringify(item.symbols),
          JSON.stringify(item.importedBySample),
          JSON.stringify(item.importsSample),
          item.reason,
          item.aiReason ?? prev?.aiReason ?? null,
          item.status ?? prev?.status ?? 'unread',
          now
        );
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return this.getFileGuide(guideId)!;
  }

  getGuideItem(itemId: string): (FileGuideItem & { projectId: string }) | null {
    const row = this.db
      .prepare(
        `SELECT gi.*, fg.project_id
         FROM file_guide_items gi
         JOIN file_guides fg ON gi.guide_id = fg.id
         WHERE gi.id = ?`
      )
      .get(itemId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return { ...mapGuideItem(row), projectId: String(row.project_id) };
  }

  updateGuideItemStatus(
    itemId: string,
    status: StepStatus
  ): (FileGuideItem & { projectId: string }) | null {
    const now = nowIso();
    const res = this.db
      .prepare('UPDATE file_guide_items SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, now, itemId);
    if (res.changes === 0) return null;
    return this.getGuideItem(itemId);
  }

  updateGuideAiReasons(
    guideId: string,
    notes: Array<{ filePath: string; aiReason: string }>
  ): FileGuide | null {
    const guide = this.getFileGuide(guideId);
    if (!guide) return null;
    const now = nowIso();
    const stmt = this.db.prepare(
      'UPDATE file_guide_items SET ai_reason = ?, updated_at = ? WHERE guide_id = ? AND file_path = ?'
    );
    this.db.exec('BEGIN');
    try {
      for (const n of notes) {
        stmt.run(n.aiReason, now, guideId, n.filePath);
      }
      this.db.prepare('UPDATE file_guides SET updated_at = ? WHERE id = ?').run(now, guideId);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return this.getFileGuide(guideId);
  }

  // --- Diagrams ---

  listDiagrams(projectId: string): Diagram[] {
    const rows = this.db
      .prepare('SELECT * FROM diagrams WHERE project_id = ? ORDER BY updated_at DESC')
      .all(projectId) as Record<string, unknown>[];
    return rows.map(mapDiagram);
  }

  getDiagram(id: string): Diagram | null {
    const row = this.db
      .prepare('SELECT * FROM diagrams WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapDiagram(row) : null;
  }

  saveDiagram(input: {
    id?: string;
    projectId: string;
    title: string;
    kind: DiagramKind;
    sourceType: DiagramSource;
    mermaidCode: string;
    nodeLinks: Record<string, DiagramNodeLink>;
    description?: string;
    baseCommit?: string | null;
  }): Diagram {
    const now = nowIso();
    const existing = input.id
      ? this.getDiagram(input.id)
      : (this.db
          .prepare('SELECT * FROM diagrams WHERE project_id = ? AND title = ?')
          .get(input.projectId, input.title) as Record<string, unknown> | undefined);

    const id = input.id || (existing ? String((existing as Record<string, unknown>).id) : randomUUID());
    const linksJson = JSON.stringify(input.nodeLinks ?? {});
    const desc = input.description ?? '';
    const baseCommit = this.resolveBaseCommit(input.projectId, input.baseCommit);

    if (existing) {
      this.db
        .prepare(
          `UPDATE diagrams
           SET title = ?, kind = ?, source_type = ?, mermaid_code = ?, node_links_json = ?, description = ?, base_commit = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(input.title, input.kind, input.sourceType, input.mermaidCode, linksJson, desc, baseCommit, now, id);
    } else {
      this.db
        .prepare(
          `INSERT INTO diagrams (id, project_id, title, kind, source_type, mermaid_code, node_links_json, description, base_commit, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.projectId,
          input.title,
          input.kind,
          input.sourceType,
          input.mermaidCode,
          linksJson,
          desc,
          baseCommit,
          now,
          now
        );
    }
    return this.getDiagram(id)!;
  }

  deleteDiagram(id: string): { deleted: boolean; projectId?: string } {
    const existing = this.getDiagram(id);
    if (!existing) return { deleted: false };
    this.db.prepare('DELETE FROM diagrams WHERE id = ?').run(id);
    return { deleted: true, projectId: existing.projectId };
  }

  // --- Explain Cache ---

  getExplainCache(key: string): string | null {
    const row = this.db
      .prepare('SELECT answer_md FROM explain_cache WHERE key = ?')
      .get(key) as Record<string, unknown> | undefined;
    return row ? String(row.answer_md) : null;
  }

  putExplainCache(key: string, answerMd: string): void {
    this.db
      .prepare(
        `INSERT INTO explain_cache (key, answer_md, created_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET answer_md = excluded.answer_md, created_at = excluded.created_at`
      )
      .run(key, answerMd, nowIso());
  }

  // --- Markdown Export ---

  exportPlanMarkdown(planId: string): string | null {
    const plan = this.getReadingPlan(planId);
    if (!plan) return null;
    const project = this.getProject(plan.projectId);
    const annotations = this.listAnnotations(plan.projectId);

    const lines: string[] = [
      `# ${plan.title}`,
      '',
      `- **Project**: \`${project?.name ?? ''}\` (\`${project?.rootPath ?? ''}\`)`,
      `- **Topic**: ${plan.topic}`,
      `- **Goal**: ${plan.goal}`,
      `- **Updated**: ${plan.updatedAt}`,
      '',
      '## Reading Sequence',
      '',
    ];

    for (const step of plan.steps) {
      const checked = step.status === 'done' ? 'x' : ' ';
      const loc =
        step.startLine && step.endLine
          ? `${step.filePath}:${step.startLine}-${step.endLine}`
          : step.filePath;
      const sym = step.symbolName ? ` (\`${step.symbolName}\`)` : '';
      lines.push(`- [${checked}] **Step ${step.stepOrder}**: \`${loc}\`${sym} — _${step.status}_`);
      lines.push(`  - ${step.reason}`);

      const stepNotes = annotations.filter((a) => a.filePath === step.filePath);
      for (const note of stepNotes) {
        lines.push(`  - **Note (${note.startLine}-${note.endLine}): ${note.title}**`);
        for (const nl of note.contentMd.split('\n')) {
          lines.push(`    ${nl}`);
        }
      }
    }

    if (annotations.length > 0) {
      lines.push('', '## All Annotations', '');
      for (const note of annotations) {
        lines.push(`### \`${note.filePath}:${note.startLine}-${note.endLine}\` — ${note.title}`);
        if (note.symbolName) lines.push(`- **Symbol**: \`${note.symbolName}\``);
        if (note.codeSnippet) {
          lines.push('', '```', note.codeSnippet, '```');
        }
        lines.push('', note.contentMd, '');
      }
    }

    return lines.join('\n');
  }

  // --- Read-only Overlay Layers ---

  listOverlayLayers(projectId: string): OverlayLayer[] {
    const rows = this.db
      .prepare('SELECT * FROM overlay_layers WHERE project_id = ? ORDER BY updated_at DESC')
      .all(projectId) as Record<string, unknown>[];
    return rows.map(mapOverlayLayer);
  }

  getOverlayLayer(id: string): OverlayLayer | null {
    const row = this.db
      .prepare('SELECT * FROM overlay_layers WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapOverlayLayer(row) : null;
  }

  upsertOverlayLayer(input: {
    id?: string;
    projectId: string;
    name: string;
    remoteUrl?: string | null;
    baseCommit: string | null;
    baseBranch: string | null;
    sourcePath?: string | null;
    enabled?: boolean;
    annotations: OverlayAnnotationEntry[];
  }): OverlayLayer {
    const now = nowIso();
    let existing: OverlayLayer | null = input.id ? this.getOverlayLayer(input.id) : null;
    if (existing && existing.projectId !== input.projectId) {
      throw new Error(`Overlay layer ${input.id} belongs to another project`);
    }
    if (!existing && !input.id) {
      const matched = this.db
        .prepare(
          `SELECT * FROM overlay_layers
           WHERE project_id = ? AND name = ? AND COALESCE(base_commit, '') = COALESCE(?, '')
           LIMIT 1`
        )
        .get(input.projectId, input.name, input.baseCommit) as Record<string, unknown> | undefined;
      if (matched) existing = mapOverlayLayer(matched);
    }
    const id = existing?.id || input.id || randomUUID();
    const json = JSON.stringify(input.annotations);
    if (existing) {
      this.db
        .prepare(
          `UPDATE overlay_layers
           SET name = ?, remote_url = ?, base_commit = ?, base_branch = ?, source_path = ?,
               enabled = ?, annotations_json = ?, updated_at = ?
           WHERE id = ? AND project_id = ?`
        )
        .run(
          input.name,
          input.remoteUrl ?? null,
          input.baseCommit,
          input.baseBranch,
          input.sourcePath ?? null,
          (input.enabled ?? existing.enabled) ? 1 : 0,
          json,
          now,
          id,
          input.projectId
        );
      return this.getOverlayLayer(id)!;
    }

    this.db
      .prepare(
        `INSERT INTO overlay_layers (
           id, project_id, name, remote_url, base_commit, base_branch, source_path, enabled, annotations_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.projectId,
        input.name,
        input.remoteUrl ?? null,
        input.baseCommit,
        input.baseBranch,
        input.sourcePath ?? null,
        (input.enabled ?? true) ? 1 : 0,
        json,
        now,
        now
      );
    return this.getOverlayLayer(id)!;
  }

  updateOverlayLayer(
    id: string,
    patch: { name?: string; enabled?: boolean }
  ): OverlayLayer | null {
    const existing = this.getOverlayLayer(id);
    if (!existing) return null;
    this.db
      .prepare('UPDATE overlay_layers SET name = ?, enabled = ?, updated_at = ? WHERE id = ?')
      .run(
        patch.name !== undefined ? patch.name : existing.name,
        (patch.enabled !== undefined ? patch.enabled : existing.enabled) ? 1 : 0,
        nowIso(),
        id
      );
    return this.getOverlayLayer(id);
  }

  deleteOverlayLayer(id: string): { deleted: boolean; projectId?: string } {
    const existing = this.getOverlayLayer(id);
    if (!existing) return { deleted: false };
    this.db.prepare('DELETE FROM overlay_layers WHERE id = ?').run(id);
    return { deleted: true, projectId: existing.projectId };
  }

  // --- GitHub Cache ---

  getCachedGitHubFile(cacheKey: string): string | null {
    const row = this.db
      .prepare('SELECT content FROM github_file_cache WHERE cache_key = ?')
      .get(cacheKey) as { content: string } | undefined;
    return row ? row.content : null;
  }

  setCachedGitHubFile(cacheKey: string, content: string): void {
    this.db
      .prepare(
        `INSERT INTO github_file_cache (cache_key, content, created_at) VALUES (?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET content = excluded.content, created_at = excluded.created_at`
      )
      .run(cacheKey, content, nowIso());
  }

  getCachedGitHubTree(cacheKey: string): string[] | null {
    const row = this.db
      .prepare('SELECT files_json FROM github_tree_cache WHERE cache_key = ?')
      .get(cacheKey) as { files_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.files_json) as string[];
    } catch {
      return null;
    }
  }

  setCachedGitHubTree(cacheKey: string, files: string[]): void {
    this.db
      .prepare(
        `INSERT INTO github_tree_cache (cache_key, files_json, created_at) VALUES (?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET files_json = excluded.files_json, created_at = excluded.created_at`
      )
      .run(cacheKey, JSON.stringify(files), nowIso());
  }
}

function isValidCustomHarness(h: unknown): h is HarnessConfig {
  if (!h || typeof h !== 'object') return false;
  const obj = h as Record<string, unknown>;
  return (
    typeof obj.id === 'string' &&
    obj.id.trim().length > 0 &&
    typeof obj.name === 'string' &&
    obj.name.trim().length > 0 &&
    typeof obj.command === 'string' &&
    obj.command.trim().length > 0 &&
    Array.isArray(obj.argsTemplate) &&
    obj.argsTemplate.every((a) => typeof a === 'string')
  );
}

function mapProject(row: Record<string, unknown>): Project {
  return {
    id: String(row.id),
    name: String(row.name),
    rootPath: String(row.root_path),
    harnessId: row.harness_id ? String(row.harness_id) : null,
    agyConversationId: row.agy_conversation_id ? String(row.agy_conversation_id) : null,
    pinnedCommit: row.pinned_commit ? String(row.pinned_commit) : null,
    attachmentMode: row.attachment_mode === 'repo_local' ? 'repo_local' : 'external',
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapTrailEntry(row: Record<string, unknown>): ReadingTrailEntry {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    filePath: String(row.file_path),
    line: Number(row.line),
    symbolName: row.symbol_name ? String(row.symbol_name) : null,
    source: String(row.source) as TrailSource,
    visitedAt: String(row.visited_at),
  };
}

function mapReaderContext(row: Record<string, unknown>): ReaderContext {
  return {
    projectId: String(row.project_id),
    activeFile: row.active_file ? String(row.active_file) : null,
    startLine: row.start_line !== null && row.start_line !== undefined ? Number(row.start_line) : null,
    endLine: row.end_line !== null && row.end_line !== undefined ? Number(row.end_line) : null,
    selectedText: row.selected_text ? String(row.selected_text) : null,
    symbolName: row.symbol_name ? String(row.symbol_name) : null,
    activeStepId: row.active_step_id ? String(row.active_step_id) : null,
    updatedAt: String(row.updated_at),
  };
}

function mapPlanStep(row: Record<string, unknown>): PlanStep {
  return {
    id: String(row.id),
    planId: String(row.plan_id),
    stepOrder: Number(row.step_order),
    filePath: String(row.file_path),
    symbolName: row.symbol_name ? String(row.symbol_name) : null,
    startLine: row.start_line !== null && row.start_line !== undefined ? Number(row.start_line) : null,
    endLine: row.end_line !== null && row.end_line !== undefined ? Number(row.end_line) : null,
    reason: String(row.reason),
    status: String(row.status) as StepStatus,
    updatedAt: String(row.updated_at),
  };
}

function mapAnnotation(row: Record<string, unknown>): Annotation {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    filePath: String(row.file_path),
    symbolName: row.symbol_name ? String(row.symbol_name) : null,
    startLine: Number(row.start_line),
    endLine: Number(row.end_line),
    codeSnippet: String(row.code_snippet),
    codeHash: String(row.code_hash),
    title: String(row.title),
    contentMd: String(row.content_md),
    sourceType: String(row.source_type) as AnnotationSource,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapQaMessage(row: Record<string, unknown>): QaMessage {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    filePath: row.file_path ? String(row.file_path) : null,
    startLine: row.start_line !== null && row.start_line !== undefined ? Number(row.start_line) : null,
    endLine: row.end_line !== null && row.end_line !== undefined ? Number(row.end_line) : null,
    question: String(row.question),
    answerMd: String(row.answer_md),
    promotedAnnotationId: row.promoted_annotation_id ? String(row.promoted_annotation_id) : null,
    baseCommit: row.base_commit ? String(row.base_commit) : null,
    createdAt: String(row.created_at),
  };
}

function mapGuideItem(row: Record<string, unknown>): FileGuideItem {
  return {
    id: String(row.id),
    guideId: String(row.guide_id),
    orderIndex: Number(row.order_index),
    filePath: String(row.file_path),
    layer: Number(row.layer),
    inDegree: Number(row.in_degree),
    outDegree: Number(row.out_degree),
    lineCount: Number(row.line_count),
    symbols: JSON.parse(String(row.symbols_json)) as PySymbolInfo[],
    importedBySample: JSON.parse(String(row.imported_by_json)) as string[],
    importsSample: JSON.parse(String(row.imports_json)) as string[],
    reason: String(row.reason),
    aiReason: row.ai_reason ? String(row.ai_reason) : null,
    status: String(row.status) as StepStatus,
    updatedAt: String(row.updated_at),
  };
}

function mapDiagram(row: Record<string, unknown>): Diagram {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    title: String(row.title),
    kind: String(row.kind) as DiagramKind,
    sourceType: String(row.source_type) as DiagramSource,
    mermaidCode: String(row.mermaid_code),
    nodeLinks: JSON.parse(String(row.node_links_json)) as Record<string, DiagramNodeLink>,
    description: String(row.description ?? ''),
    baseCommit: row.base_commit ? String(row.base_commit) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapOverlayLayer(row: Record<string, unknown>): OverlayLayer {
  let annotations: OverlayAnnotationEntry[] = [];
  try {
    annotations = JSON.parse(String(row.annotations_json || '[]')) as OverlayAnnotationEntry[];
  } catch {
    annotations = [];
  }
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    name: String(row.name),
    remoteUrl: row.remote_url ? String(row.remote_url) : null,
    baseCommit: row.base_commit ? String(row.base_commit) : null,
    baseBranch: row.base_branch ? String(row.base_branch) : null,
    sourcePath: row.source_path ? String(row.source_path) : null,
    enabled: Number(row.enabled) !== 0,
    annotationCount: annotations.length,
    annotations,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}
