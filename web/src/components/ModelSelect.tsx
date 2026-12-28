import { useState, type CSSProperties } from 'react';
import { mergeModelOptions } from '../models';

interface ModelSelectProps {
  value: string;
  onChange: (model: string) => void;
  customModels: string[];
  onAddCustomModel: (model: string) => void;
  disabled?: boolean;
  style?: CSSProperties;
}

export function ModelSelect({
  value,
  onChange,
  customModels,
  onAddCustomModel,
  disabled,
  style,
}: ModelSelectProps) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');

  const options = mergeModelOptions(
    customModels.includes(value) ? customModels : [...customModels, value]
  );

  const commitCustom = () => {
    const trimmed = draft.trim();
    setAdding(false);
    setDraft('');
    if (!trimmed) return;
    onAddCustomModel(trimmed);
    onChange(trimmed);
  };

  if (adding) {
    return (
      <input
        autoFocus
        className="input"
        style={{ fontSize: 11, padding: '2px 6px', minWidth: 140, fontFamily: 'var(--font-mono)', ...style }}
        placeholder="输入模型 ID 回车"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commitCustom}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commitCustom();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setAdding(false);
            setDraft('');
          }
        }}
      />
    );
  }

  return (
    <select
      className="select"
      style={{ fontSize: 11, padding: '3px 6px', ...style }}
      value={value}
      disabled={disabled}
      onChange={(e) => {
        if (e.target.value === '__custom__') {
          setAdding(true);
          return;
        }
        onChange(e.target.value);
      }}
    >
      {options.map((m) => (
        <option key={m.id} value={m.id}>
          {m.label}
        </option>
      ))}
      <option value="__custom__">+ 自定义模型 ID...</option>
    </select>
  );
}
