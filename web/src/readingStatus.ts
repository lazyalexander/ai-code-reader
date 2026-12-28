import type {
  Annotation,
  FileGuide,
  ReadingPlan,
  ReadingTrailEntry,
  StepStatus,
} from './types';

export type FileReadState = 'done' | 'reading' | 'question' | 'visited' | 'unread';

export interface FileBadge {
  state: FileReadState;
  inCurriculum: boolean;
  annotationCount: number;
  staleCount: number;
}

export interface DirRollup {
  done: number;
  total: number;
  annotationCount: number;
  staleCount: number;
}

function mergeCurriculumStatuses(statuses: StepStatus[], visited: boolean): FileReadState {
  if (statuses.some((s) => s === 'question')) return 'question';
  if (statuses.some((s) => s === 'reading')) return 'reading';
  const doneCount = statuses.filter((s) => s === 'done').length;
  if (doneCount > 0 && doneCount === statuses.length) return 'done';
  if (doneCount > 0) return 'reading';
  return visited ? 'visited' : 'unread';
}

export function buildFileBadges(input: {
  plans: ReadingPlan[];
  fileGuides: FileGuide[];
  annotations: Annotation[];
  trail: ReadingTrailEntry[];
}): Map<string, FileBadge> {
  const statusMap = new Map<string, StepStatus[]>();
  const addStatus = (filePath: string, status: StepStatus) => {
    const arr = statusMap.get(filePath);
    if (arr) arr.push(status);
    else statusMap.set(filePath, [status]);
  };

  for (const plan of input.plans) {
    for (const step of plan.steps) {
      addStatus(step.filePath, step.status);
    }
  }
  for (const guide of input.fileGuides) {
    for (const item of guide.items) {
      addStatus(item.filePath, item.status);
    }
  }

  const visitedSet = new Set<string>();
  for (const entry of input.trail) {
    visitedSet.add(entry.filePath);
  }

  const annCountMap = new Map<string, { total: number; stale: number }>();
  for (const ann of input.annotations) {
    const cur = annCountMap.get(ann.filePath) ?? { total: 0, stale: 0 };
    cur.total += 1;
    if (ann.anchorStatus === 'stale') cur.stale += 1;
    annCountMap.set(ann.filePath, cur);
  }

  const allPaths = new Set<string>([
    ...statusMap.keys(),
    ...visitedSet.keys(),
    ...annCountMap.keys(),
  ]);

  const result = new Map<string, FileBadge>();
  for (const fp of allPaths) {
    const statuses = statusMap.get(fp);
    const inCurriculum = !!statuses && statuses.length > 0;
    const visited = visitedSet.has(fp);
    const state: FileReadState = inCurriculum
      ? mergeCurriculumStatuses(statuses, visited)
      : visited
      ? 'visited'
      : 'unread';
    const ann = annCountMap.get(fp);
    result.set(fp, {
      state,
      inCurriculum,
      annotationCount: ann?.total ?? 0,
      staleCount: ann?.stale ?? 0,
    });
  }

  return result;
}

export function rollupDir(badges: Map<string, FileBadge>, dirPath: string): DirRollup {
  const prefix = dirPath.endsWith('/') ? dirPath : `${dirPath}/`;
  let done = 0;
  let total = 0;
  let annotationCount = 0;
  let staleCount = 0;

  for (const [fp, badge] of badges.entries()) {
    if (!fp.startsWith(prefix)) continue;
    annotationCount += badge.annotationCount;
    staleCount += badge.staleCount;
    if (badge.inCurriculum) {
      total += 1;
      if (badge.state === 'done') done += 1;
    }
  }

  return { done, total, annotationCount, staleCount };
}
