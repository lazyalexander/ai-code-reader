import { Keyboard, X } from 'lucide-react';
import { useEffect } from 'react';
import { useI18n } from '../i18n';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  const { tx } = useI18n();
  const shortcuts: Array<{ keys: string[]; label: string }> = [
    { keys: ['⌘', 'P'], label: tx('快速打开仓库文件', 'Quick open repository file') },
    { keys: ['⌘', 'K'], label: tx('选区解释 / 右侧提问', 'Explain selection / Ask AI') },
    { keys: ['⌘', '⇧', 'M'], label: tx('为选区写行内笔记', 'Write inline note for selection') },
    { keys: ['⌥', 'A'], label: tx('显示 / 隐藏全部行内注释', 'Show / hide inline annotations') },
    { keys: ['⌥', '['], label: tx('当前阅读路线：上一步', 'Active route: previous step') },
    { keys: ['⌥', ']'], label: tx('当前阅读路线：下一步', 'Active route: next step') },
    { keys: ['F12'], label: tx('转到符号定义 (Pyright)', 'Go to definition (Pyright)') },
    { keys: ['⇧', 'F12'], label: tx('查找所有引用 (Pyright)', 'Find all references (Pyright)') },
    { keys: ['⌥', '← / →'], label: tx('跳转历史后退 / 前进', 'Navigation history back / forward') },
    { keys: ['⌘', 'B'], label: tx('显示 / 隐藏左侧栏', 'Toggle left sidebar') },
    { keys: ['⌘', 'J'], label: tx('显示 / 隐藏右侧栏', 'Toggle right sidebar') },
    { keys: ['?', '⌘ /'], label: tx('打开快捷键速查', 'Open keyboard shortcuts') },
  ];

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
            {tx('快捷键速查', 'Keyboard Shortcuts')}
          </div>
          <button type="button" className="btn-ghost" onClick={onClose} title={tx('关闭 (Esc)', 'Close (Esc)')}>
            <X size={15} />
          </button>
        </div>
        <div className="shortcuts-grid">
          {shortcuts.map((item) => (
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
