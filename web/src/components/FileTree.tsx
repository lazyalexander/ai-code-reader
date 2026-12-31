import { ChevronDown, ChevronRight, FileCode2, Folder, FolderOpen } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { rollupDir, type FileBadge, type FileReadState } from '../readingStatus';
import type { TreeEntry } from '../types';

interface FileTreeProps {
  projectId: string;
  activeFile: string | null;
  fileBadges?: Map<string, FileBadge>;
  onSelectFile: (filePath: string) => void;
}

const STATE_LABELS: Record<FileReadState, string> = {
  done: '已完成阅读',
  reading: '阅读中',
  question: '有疑问待解决',
  visited: '已浏览',
  unread: '未读',
};

export function FileTree({ projectId, activeFile, fileBadges, onSelectFile }: FileTreeProps) {
  const [rootEntries, setRootEntries] = useState<TreeEntry[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [childrenMap, setChildrenMap] = useState<Record<string, TreeEntry[]>>({});
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;

  useEffect(() => {
    let cancelled = false;
    setRootEntries([]);
    setExpanded({});
    setChildrenMap({});
    setLoadingDirs({});
    setError(null);
    api
      .getTree(projectId, '', 1)
      .then((res) => {
        if (!cancelled) setRootEntries(res.entries);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const toggleDir = async (dirPath: string) => {
    const targetProject = projectId;
    const nextOpen = !expanded[dirPath];
    setExpanded((prev) => ({ ...prev, [dirPath]: nextOpen }));

    if (nextOpen && !childrenMap[dirPath] && !loadingDirs[dirPath]) {
      setLoadingDirs((prev) => ({ ...prev, [dirPath]: true }));
      try {
        const res = await api.getTree(targetProject, dirPath, 1);
        if (projectIdRef.current !== targetProject) return;
        setChildrenMap((prev) => ({ ...prev, [dirPath]: res.entries }));
      } catch (err) {
        if (projectIdRef.current !== targetProject) return;
        setError((err as Error).message);
      } finally {
        if (projectIdRef.current === targetProject) {
          setLoadingDirs((prev) => ({ ...prev, [dirPath]: false }));
        }
      }
    }
  };

  const renderNodes = (entries: TreeEntry[], depth: number) =>
    entries.map((entry) => {
      const isDir = entry.type === 'dir';
      const isOpen = !!expanded[entry.path];
      const isActive = !isDir && activeFile === entry.path;
      const badge = !isDir && fileBadges ? fileBadges.get(entry.path) : undefined;
      const rollup = isDir && fileBadges ? rollupDir(fileBadges, entry.path) : null;

      return (
        <div key={entry.path}>
          <div
            className={`tree-row ${isActive ? 'active' : ''}`}
            style={{ paddingLeft: `${depth * 14 + 6}px` }}
            onClick={() => (isDir ? void toggleDir(entry.path) : onSelectFile(entry.path))}
            title={entry.path}
          >
            {isDir ? (
              <>
                {isOpen ? <ChevronDown size={14} style={{ flexShrink: 0 }} /> : <ChevronRight size={14} style={{ flexShrink: 0 }} />}
                {isOpen ? (
                  <FolderOpen size={14} color="var(--accent)" style={{ flexShrink: 0 }} />
                ) : (
                  <Folder size={14} color="var(--text-muted)" style={{ flexShrink: 0 }} />
                )}
              </>
            ) : (
              <>
                <span style={{ width: 14, flexShrink: 0 }} />
                <FileCode2 size={14} color={isActive ? 'var(--accent)' : 'var(--text-muted)'} style={{ flexShrink: 0 }} />
              </>
            )}
            {!isDir && badge && badge.state !== 'unread' && (
              <span
                className={`tree-dot ${badge.state}`}
                title={STATE_LABELS[badge.state]}
              />
            )}
            <span
              style={{
                flex: 1,
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {entry.name}
            </span>
            {!isDir && badge && badge.annotationCount > 0 && (
              <span
                className={`tree-badge ${badge.staleCount > 0 ? 'warn' : ''}`}
                title={
                  badge.staleCount > 0
                    ? `${badge.annotationCount} 条注释（${badge.staleCount} 条需核对）`
                    : `${badge.annotationCount} 条注释`
                }
              >
                {badge.annotationCount}
              </span>
            )}
            {isDir && !isOpen && rollup && rollup.annotationCount > 0 && (
              <span
                className={`tree-badge ${rollup.staleCount > 0 ? 'warn' : ''}`}
                title={
                  rollup.staleCount > 0
                    ? `目录下共 ${rollup.annotationCount} 条注释（${rollup.staleCount} 条需核对）`
                    : `目录下共 ${rollup.annotationCount} 条注释`
                }
              >
                {rollup.annotationCount}
              </span>
            )}
            {isDir && rollup && rollup.total > 0 && (
              <span
                className={`tree-rollup ${rollup.done === rollup.total ? 'done' : ''}`}
                title={`阅读进度：已完成 ${rollup.done} / ${rollup.total}`}
              >
                {rollup.done}/{rollup.total}
              </span>
            )}
          </div>
          {isDir && isOpen && (
            <div>
              {loadingDirs[entry.path] && (
                <div
                  style={{
                    paddingLeft: `${(depth + 1) * 14 + 24}px`,
                    color: 'var(--text-muted)',
                    fontSize: 12,
                    paddingTop: 3,
                    paddingBottom: 3,
                  }}
                >
                  加载中...
                </div>
              )}
              {childrenMap[entry.path] && renderNodes(childrenMap[entry.path], depth + 1)}
            </div>
          )}
        </div>
      );
    });

  if (error) {
    return <div style={{ color: 'var(--red)', padding: 8 }}>{error}</div>;
  }

  return <div>{renderNodes(rootEntries, 0)}</div>;
}
