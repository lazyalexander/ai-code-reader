export type StepStatus = 'unread' | 'reading' | 'done' | 'question';

export type AnnotationSource = 'ai_generated' | 'from_qa' | 'user_note';

export type AttachmentMode = 'external' | 'repo_local';

export type HarnessPromptMode = 'arg' | 'stdin';
export type HarnessOutputMode = 'auto' | 'ndjson' | 'plain-text';

export interface HarnessConfig {
  id: string;
  name: string;
  builtin?: boolean;
  command: string;
  argsTemplate: string[];
  resumeArgsTemplate?: string[];
  promptMode: HarnessPromptMode;
  outputMode: HarnessOutputMode;
  description?: string;
  env?: Record<string, string>;
}

export interface HarnessStatus extends HarnessConfig {
  installed: boolean;
  resolvedPath: string | null;
}

export interface McpBridgeInfo {
  command: string;
  args: string[];
  runtimeFile: string;
}

export interface AppSettings {
  workspaceRoots: string[];
  attachmentsRoot: string;
  defaultHarnessId: string;
  customHarnesses: HarnessConfig[];
}

export interface WorkspaceRepo {
  name: string;
  rootPath: string;
  workspaceRoot: string;
  branch: string | null;
  commit: string | null;
  openedProjectId: string | null;
}

export interface ProjectAttachmentFile {
  category: 'overlays' | 'plans' | 'diagrams';
  name: string;
  filePath: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface Project {
  id: string;
  name: string;
  rootPath: string;
  harnessId?: string | null;
  agyConversationId: string | null;
  pinnedCommit: string | null;
  attachmentMode?: AttachmentMode;
  createdAt: string;
  updatedAt: string;
}

export interface GitHeadInfo {
  commit: string | null;
  branch: string | null;
  dirty: boolean;
  remoteUrl?: string | null;
  upstreamRef?: string | null;
  upstreamCommit?: string | null;
  headPublished?: boolean;
}

export type TrailSource =
  | 'file_tree'
  | 'definition'
  | 'reference'
  | 'guide'
  | 'plan'
  | 'outline'
  | 'diagram'
  | 'search';

export interface ReadingTrailEntry {
  id: string;
  projectId: string;
  filePath: string;
  line: number;
  symbolName: string | null;
  source: TrailSource;
  visitedAt: string;
}

export interface ReaderContext {
  projectId: string;
  activeFile: string | null;
  startLine: number | null;
  endLine: number | null;
  selectedText: string | null;
  symbolName: string | null;
  activeStepId: string | null;
  updatedAt: string;
}

export interface PlanStep {
  id: string;
  planId: string;
  stepOrder: number;
  filePath: string;
  symbolName: string | null;
  startLine: number | null;
  endLine: number | null;
  reason: string;
  status: StepStatus;
  updatedAt: string;
}

export type VersionStatus = 'current' | 'unchanged' | 'stale' | 'unknown';

export interface VersionInfo {
  baseCommit: string | null;
  currentCommit: string | null;
  status: VersionStatus;
  stale: boolean;
  changedFiles: string[];
}

export interface StalenessCounts {
  total: number;
  current: number;
  unchanged: number;
  stale: number;
  unknown: number;
}

export interface StalenessSummary {
  currentCommit: string | null;
  plans: StalenessCounts;
  qaMessages: StalenessCounts;
  fileGuides: StalenessCounts;
  diagrams: StalenessCounts;
}

export interface ReadingPlan {
  id: string;
  projectId: string;
  title: string;
  topic: string;
  goal: string;
  baseCommit: string | null;
  version?: VersionInfo;
  createdAt: string;
  updatedAt: string;
  steps: PlanStep[];
}

export interface Annotation {
  id: string;
  projectId: string;
  filePath: string;
  symbolName: string | null;
  startLine: number;
  endLine: number;
  codeSnippet: string;
  codeHash: string;
  title: string;
  contentMd: string;
  sourceType: AnnotationSource;
  anchorStatus?: 'exact' | 'relocated' | 'stale';
  layerId?: string;
  layerName?: string;
  layerCommit?: string | null;
  readonly?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface OverlayAnnotationEntry {
  id: string;
  filePath: string;
  symbolName: string | null;
  startLine: number;
  endLine: number;
  codeSnippet: string;
  codeHash: string;
  title: string;
  contentMd: string;
  sourceType: AnnotationSource;
  createdAt: string;
  updatedAt: string;
}

export interface AnnotationOverlayFile {
  version: 1;
  name: string;
  projectName: string;
  remoteUrl?: string | null;
  baseCommit: string | null;
  baseBranch: string | null;
  exportedAt: string;
  annotations: OverlayAnnotationEntry[];
}

export interface OverlayLayer {
  id: string;
  projectId: string;
  name: string;
  remoteUrl?: string | null;
  baseCommit: string | null;
  baseBranch: string | null;
  sourcePath: string | null;
  enabled: boolean;
  annotationCount: number;
  annotations: OverlayAnnotationEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface QaMessage {
  id: string;
  projectId: string;
  filePath: string | null;
  startLine: number | null;
  endLine: number | null;
  question: string;
  answerMd: string;
  promotedAnnotationId: string | null;
  baseCommit: string | null;
  version?: VersionInfo;
  createdAt: string;
}

export interface TreeEntry {
  name: string;
  path: string;
  type: 'file' | 'dir';
  children?: TreeEntry[];
}

export interface SearchMatch {
  filePath: string;
  line: number;
  text: string;
}

export interface PySymbolInfo {
  name: string;
  kind: 'class' | 'def';
  line: number;
}

export interface LspLocation {
  filePath: string;
  isExternal: boolean;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  preview?: string;
}

export interface LspSymbolNode {
  name: string;
  detail?: string;
  kind: string;
  line: number;
  endLine: number;
  column: number;
  children: LspSymbolNode[];
}

export type GuideMode = 'top_down' | 'bottom_up';

export interface FileGuideItem {
  id: string;
  guideId: string;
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
  aiReason: string | null;
  status: StepStatus;
  updatedAt: string;
}

export interface FileGuide {
  id: string;
  projectId: string;
  title: string;
  mode: GuideMode;
  entryFile: string | null;
  scopePrefix: string | null;
  stats: {
    totalPyFiles: number;
    scopedFiles: number;
    edgeCount: number;
  };
  baseCommit: string | null;
  version?: VersionInfo;
  createdAt: string;
  updatedAt: string;
  items: FileGuideItem[];
}

export type DiagramKind = 'dep_graph' | 'sequence' | 'flowchart' | 'state' | 'class';

export type DiagramSource = 'deterministic' | 'ai_generated';

export interface DiagramNodeLink {
  filePath: string;
  line?: number;
  label?: string;
}

export interface Diagram {
  id: string;
  projectId: string;
  title: string;
  kind: DiagramKind;
  sourceType: DiagramSource;
  mermaidCode: string;
  nodeLinks: Record<string, DiagramNodeLink>;
  description: string;
  baseCommit: string | null;
  version?: VersionInfo;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectBundle {
  project: Project;
  gitInfo: GitHeadInfo;
  commitChanged: boolean;
  context: ReaderContext | null;
  plans: ReadingPlan[];
  fileGuides: FileGuide[];
  diagrams: Diagram[];
  annotations: Annotation[];
  overlays?: OverlayLayer[];
  qaMessages: QaMessage[];
  trail: ReadingTrailEntry[];
}

export interface AgyStreamEvent {
  type: 'init' | 'delta' | 'step' | 'result' | 'error';
  conversationId?: string;
  text?: string;
  stepType?: string;
  state?: string;
  response?: string;
  message?: string;
}

export type ServerLiveEvent =
  | { type: 'connected' }
  | { type: 'context_updated'; projectId: string; context: ReaderContext }
  | { type: 'plan_saved'; projectId: string; plan: ReadingPlan }
  | { type: 'step_updated'; projectId: string; step: PlanStep }
  | { type: 'annotation_upserted'; projectId: string; annotation: Annotation }
  | { type: 'annotation_deleted'; projectId: string; annotationId: string }
  | { type: 'qa_added'; projectId: string; qa: QaMessage }
  | { type: 'guide_saved'; projectId: string; guide: FileGuide }
  | { type: 'guide_item_updated'; projectId: string; item: FileGuideItem }
  | { type: 'diagram_saved'; projectId: string; diagram: Diagram }
  | { type: 'diagram_deleted'; projectId: string; diagramId: string }
  | { type: 'overlays_changed'; projectId: string; overlays: OverlayLayer[] };
