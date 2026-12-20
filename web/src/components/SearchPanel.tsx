import { Search } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api';
import type { SearchMatch } from '../types';

interface SearchPanelProps {
  projectId: string;
  onSelectMatch: (filePath: string, line: number) => void;
}

export function SearchPanel({ projectId, onSelectMatch }: SearchPanelProps) {
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<SearchMatch[]>([]);
  const [loading, setLoading] = useState(false);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    setLoading(true);
    try {
      const res = await api.search(projectId, query.trim());
      setMatches(res.matches);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <form onSubmit={handleSearch} style={{ display: 'flex', gap: 6 }}>
        <input
          className="input"
          style={{ flex: 1, minWidth: 0 }}
          placeholder="ripgrep 搜索符号或关键字..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button className="btn" type="submit" disabled={loading}>
          <Search size={14} />
        </button>
      </form>

      {loading && <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>搜索中...</div>}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {matches.map((m, idx) => (
          <div
            key={`${m.filePath}:${m.line}:${idx}`}
            className="step-card"
            style={{ marginBottom: 4, padding: '6px 8px' }}
            onClick={() => onSelectMatch(m.filePath, m.line)}
          >
            <div
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: 11,
                color: 'var(--accent)',
                marginBottom: 2,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={`${m.filePath}:${m.line}`}
            >
              {m.filePath}:{m.line}
            </div>
            <div
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: 11,
                color: 'var(--text-muted)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {m.text.trim()}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
