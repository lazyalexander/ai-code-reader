import { ChevronDown, ChevronRight, FileCode2, Folder, FolderOpen } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api';
import type { TreeEntry } from '../types';

interface FileTreeProps {
  projectId: string;
  activeFile: string | null;
  onSelectFile: (filePath: string) => void;
}

export function FileTree({ projectId, activeFile, onSelectFile }: FileTreeProps) {
  const [rootEntries, setRootEntries] = useState<TreeEntry[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [childrenMap, setChildrenMap] = useState<Record<string, TreeEntry[]>>({});
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setExpanded({});
    setChildrenMap({});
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
    const nextOpen = !expanded[dirPath];
    setExpanded((prev) => ({ ...prev, [dirPath]: nextOpen }));

    if (nextOpen && !childrenMap[dirPath] && !loadingDirs[dirPath]) {
      setLoadingDirs((prev) => ({ ...prev, [dirPath]: true }));
      try {
        const res = await api.getTree(projectId, dirPath, 1);
        setChildrenMap((prev) => ({ ...prev, [dirPath]: res.entries }));
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setLoadingDirs((prev) => ({ ...prev, [dirPath]: false }));
      }
    }
  };

  const renderNodes = (entries: TreeEntry[], depth: number) =>
    entries.map((entry) => {
      const isDir = entry.type === 'dir';
      const isOpen = !!expanded[entry.path];
      const isActive = !isDir && activeFile === entry.path;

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
                {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                {isOpen ? (
                  <FolderOpen size={14} color="#58a6ff" />
                ) : (
                  <Folder size={14} color="#8b949e" />
                )}
              </>
            ) : (
              <>
                <span style={{ width: 14 }} />
                <FileCode2 size={14} color={isActive ? '#58a6ff' : '#8b949e'} />
              </>
            )}
            <span
              style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {entry.name}
            </span>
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
