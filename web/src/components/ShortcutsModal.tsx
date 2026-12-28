import { Keyboard, X } from 'lucide-react';
import { useEffect } from 'react';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS: Array<{ keys: string[]; label: string }> = [
  { keys: ['⌘', 'P'], label: '快速打开仓库文件' },
  { keys: ['⌘', 'K'], label: '选区解释 / 右侧提问' },
  { keys: ['⌘', '⇧', 'M'], label: '为选区写行内笔记' },
  { keys: ['⌥', 'A'], label: '显示 / 隐藏全部行内注释' },
  { keys: ['⌥', '['], label: '当前阅读路线：上一步' },
  { keys: ['⌥', ']'], label: '当前阅读路线：下一步' },
  { keys: ['F12'], label: '转到符号定义 (Pyright)' },
  { keys: ['⇧', 'F12'], label: '查找所有引用 (Pyright)' },
  { keys: ['⌥', '← / →'], label: '跳转历史后退 / 前进' },
  { keys: ['⌘', 'B'], label: '显示 / 隐藏左侧栏' },
  { keys: ['⌘', 'J'], label: '显示 / 隐藏右侧栏' },
  { keys: ['?', '⌘ /'], label: '打开快捷键速查' },
];

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="diagram-modal-backdrop" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }} onMouseDown={onClose}>
      <div className="shortcuts-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="diagram-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
            <Keyboard size={15} color="var(--accent)" />
            快捷键速查
          </div>
          <button type="button" className="btn-ghost" onClick={onClose} title="关闭 (Esc)">
            <X size={15} />
          </button>
        </div>
        <div className="shortcuts-grid">
          {SHORTCUTS.map((item) => (
            <div key={item.label} className="shortcut-row">
              <span style={{ color: 'var(--text-secondary)', fontSize: 12.5 }}>{item.label}</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                {item.keys.map((k) => (
                  <kbd key={k} className="kbd-key">
                    {k}
                  </kbd>
                ))}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
