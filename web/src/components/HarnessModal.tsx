import { Check, Copy, Cpu, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import type {
  HarnessConfig,
  HarnessOutputMode,
  HarnessPromptMode,
  HarnessStatus,
  McpBridgeInfo,
  Project,
} from '../types';

interface HarnessModalProps {
  open: boolean;
  onClose: () => void;
  activeProject: Project | null;
  defaultHarnessId: string;
  harnesses: HarnessStatus[];
  mcpBridge: McpBridgeInfo | null;
  onRefresh: () => Promise<void> | void;
  onSetProjectHarness: (harnessId: string | null) => Promise<void>;
  onSetDefaultHarness: (harnessId: string) => Promise<void>;
  onSaveCustomHarnesses: (customs: HarnessConfig[]) => Promise<void>;
  onNotify?: (msg: string) => void;
}

function splitCommandArgs(input: string): string[] {
  const result: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        result.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) result.push(current);
  return result;
}

export function HarnessModal({
  open,
  onClose,
  activeProject,
  defaultHarnessId,
  harnesses,
  mcpBridge,
  onRefresh,
  onSetProjectHarness,
  onSetDefaultHarness,
  onSaveCustomHarnesses,
  onNotify,
}: HarnessModalProps) {
  const { tx } = useI18n();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [copiedMcp, setCopiedMcp] = useState(false);

  const [customName, setCustomName] = useState('');
  const [customCommand, setCustomCommand] = useState('');
  const [customArgs, setCustomArgs] = useState('{prompt}');
  const [customResumeArgs, setCustomResumeArgs] = useState('');
  const [customPromptMode, setCustomPromptMode] = useState<HarnessPromptMode>('arg');
  const [customOutputMode, setCustomOutputMode] = useState<HarnessOutputMode>('auto');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const projectEffectiveId = activeProject?.harnessId || defaultHarnessId;
  const defaultHarness = harnesses.find((h) => h.id === defaultHarnessId);
  const customOnly = harnesses
    .filter((h) => !h.builtin)
    .map<HarnessConfig>(({ installed: _i, resolvedPath: _r, ...cfg }) => cfg);

  const mcpSnippet = mcpBridge
    ? JSON.stringify(
        {
          mcpServers: {
            gloss: {
              command: mcpBridge.command,
              args: mcpBridge.args,
            },
          },
        },
        null,
        2
      )
    : '';

  const handleAddCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = customName.trim();
    const command = customCommand.trim();
    if (!name || !command) return;

    const slug =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || `custom-${Date.now()}`;
    const id = harnesses.some((h) => h.id === slug) ? `${slug}-${Date.now().toString(36)}` : slug;

    const next: HarnessConfig = {
      id,
      name,
      builtin: false,
      command,
      argsTemplate: splitCommandArgs(customArgs),
      resumeArgsTemplate: customResumeArgs.trim()
        ? splitCommandArgs(customResumeArgs)
        : undefined,
      promptMode: customPromptMode,
      outputMode: customOutputMode,
      description: tx(`自定义 CLI (${command})`, `Custom CLI (${command})`),
    };

    setBusyId('__add__');
    try {
      await onSaveCustomHarnesses([...customOnly, next]);
      setCustomName('');
      setCustomCommand('');
      setCustomArgs('{prompt}');
      setCustomResumeArgs('');
      setShowCustomForm(false);
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteCustom = async (id: string) => {
    setBusyId(id);
    try {
      await onSaveCustomHarnesses(customOnly.filter((h) => h.id !== id));
      if (activeProject?.harnessId === id) {
        await onSetProjectHarness(null);
      }
      if (defaultHarnessId === id) {
        await onSetDefaultHarness('agy');
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="diagram-modal-backdrop"
      style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}
      onMouseDown={onClose}
    >
      <div
        className="shortcuts-modal"
        style={{ width: 'min(680px, 94vw)', maxHeight: '86vh', display: 'flex', flexDirection: 'column' }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="diagram-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
            <Cpu size={15} color="var(--accent)" />
            {tx('AI Harness 接手配置', 'AI Harness Configuration')}
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="btn"
              style={{ fontSize: 11.5, padding: '3px 8px' }}
              onClick={() => void onRefresh()}
              title={tx('重新检测本机 CLI 可用状态', 'Re-detect local CLI binaries')}
            >
              <RefreshCw size={12} />
              {tx('刷新检测', 'Refresh')}
            </button>
            <button type="button" className="btn-ghost" onClick={onClose} title={tx('关闭 (Esc)', 'Close (Esc)')}>
              <X size={15} />
            </button>
          </div>
        </div>

        <div style={{ padding: 14, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {activeProject && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: 'var(--bg-elevated)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text)' }}>
                  {tx(`当前项目：${activeProject.name}`, `Active Project: ${activeProject.name}`)}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
                  {tx(
                    '切换 Harness 时各自保留独立会话 ID，并自动注入已有路线/注释摘要交接。',
                    'Each harness keeps its own isolated session ID and receives existing plan/annotation context on handoff.'
                  )}
                </div>
              </div>
              <select
                className="select"
                style={{ minWidth: 200, fontSize: 12 }}
                value={activeProject.harnessId ?? '__inherit__'}
                disabled={busyId === '__proj__'}
                onChange={async (e) => {
                  const val = e.target.value === '__inherit__' ? null : e.target.value;
                  setBusyId('__proj__');
                  try {
                    await onSetProjectHarness(val);
                  } finally {
                    setBusyId(null);
                  }
                }}
              >
                <option value="__inherit__">
                  {tx(
                    `继承全局默认 (${defaultHarness?.name ?? defaultHarnessId})`,
                    `Inherit global (${defaultHarness?.name ?? defaultHarnessId})`
                  )}
                </option>
                {harnesses.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name} {h.installed ? '✓' : tx('(未检测到 CLI)', '(CLI not found)')}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
                {tx('可用 Harness 列表（预设 & 自定义）', 'Available Harnesses (Presets & Custom)')}
              </span>
              <button
                type="button"
                className="btn"
                style={{ fontSize: 11.5, padding: '3px 9px' }}
                onClick={() => setShowCustomForm((v) => !v)}
              >
                <Plus size={12} />
                {showCustomForm ? tx('收起表单', 'Hide form') : tx('添加任意 CLI', 'Add custom CLI')}
              </button>
            </div>

            {showCustomForm && (
              <form
                onSubmit={handleAddCustom}
                style={{
                  padding: 10,
                  borderRadius: 8,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--bg-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <input
                    className="input"
                    placeholder={tx('显示名称（如 OpenCode / 自研脚本）', 'Display name (e.g. OpenCode)')}
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    required
                  />
                  <input
                    className="input"
                    style={{ fontFamily: 'var(--font-mono)' }}
                    placeholder={tx('命令或路径（如 opencode 或 /path/to/cli）', 'Command or path (e.g. opencode)')}
                    value={customCommand}
                    onChange={(e) => setCustomCommand(e.target.value)}
                    required
                  />
                </div>
                <input
                  className="input"
                  style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
                  placeholder={tx(
                    '参数模板：支持 {prompt} {model} {rootPath} {sessionId}',
                    'Args template: supports {prompt} {model} {rootPath} {sessionId}'
                  )}
                  value={customArgs}
                  onChange={(e) => setCustomArgs(e.target.value)}
                />
                <input
                  className="input"
                  style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
                  placeholder={tx(
                    '续聊参数模板（可选，如 run --resume {sessionId} {prompt}）',
                    'Resume args template (optional, e.g. run --resume {sessionId} {prompt})'
                  )}
                  value={customResumeArgs}
                  onChange={(e) => setCustomResumeArgs(e.target.value)}
                />
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <label style={{ fontSize: 11.5, color: 'var(--text-secondary)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    {tx('传参方式:', 'Prompt mode:')}
                    <select
                      className="select"
                      value={customPromptMode}
                      onChange={(e) => setCustomPromptMode(e.target.value as HarnessPromptMode)}
                    >
                      <option value="arg">{tx("命令行参数 '{prompt}'", "CLI argument '{prompt}'")}</option>
                      <option value="stdin">{tx('标准输入 stdin', 'Standard input (stdin)')}</option>
                    </select>
                  </label>
                  <label style={{ fontSize: 11.5, color: 'var(--text-secondary)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    {tx('输出格式:', 'Output format:')}
                    <select
                      className="select"
                      value={customOutputMode}
                      onChange={(e) => setCustomOutputMode(e.target.value as HarnessOutputMode)}
                    >
                      <option value="auto">{tx('智能识别 (JSON / 纯文本)', 'Auto (JSON / plain text)')}</option>
                      <option value="ndjson">{tx('NDJSON 事件流', 'NDJSON event stream')}</option>
                      <option value="plain-text">{tx('纯文本逐行流式', 'Plain text stream')}</option>
                    </select>
                  </label>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    style={{ marginLeft: 'auto', fontSize: 12 }}
                    disabled={busyId === '__add__'}
                  >
                    {tx('保存自定义 Harness', 'Save Custom Harness')}
                  </button>
                </div>
              </form>
            )}

            {harnesses.map((h) => {
              const isDefault = h.id === defaultHarnessId;
              const isProjectSelected = activeProject ? projectEffectiveId === h.id : false;
              const isExplicitProject = activeProject?.harnessId === h.id;

              return (
                <div
                  key={h.id}
                  style={{
                    padding: '9px 11px',
                    borderRadius: 8,
                    border: `1px solid ${isProjectSelected ? 'var(--accent)' : 'var(--border)'}`,
                    background: isProjectSelected ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 600, fontSize: 12.5, color: 'var(--text)' }}>
                        {h.name}
                      </span>
                      <code
                        style={{
                          fontFamily: 'var(--font-mono)',
                          fontSize: 11,
                          padding: '1px 5px',
                          borderRadius: 4,
                          background: 'var(--bg-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {h.command}
                      </code>
                      <span
                        className={`badge ${h.installed ? 'badge-ok' : ''}`}
                        style={{ fontSize: 10.5, padding: '1px 6px' }}
                        title={h.resolvedPath ?? tx('未在 PATH 中找到', 'Not found in PATH')}
                      >
                        {h.installed ? tx('已安装', 'Installed') : tx('未检测到', 'Not detected')}
                      </span>
                      {isDefault && (
                        <span className="badge badge-purple" style={{ fontSize: 10.5, padding: '1px 6px' }}>
                          {tx('全局默认', 'Global Default')}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 3 }}>
                      {h.description || `${h.command} ${h.argsTemplate.join(' ')}`}
                      {h.resolvedPath && (
                        <span style={{ fontFamily: 'var(--font-mono)', marginLeft: 6 }}>
                          ({h.resolvedPath})
                        </span>
                      )}
                    </div>
                  </div>

                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                    {activeProject && (
                      <button
                        type="button"
                        className={`btn ${isExplicitProject ? 'btn-primary' : ''}`}
                        style={{ fontSize: 11, padding: '3px 8px' }}
                        disabled={busyId === h.id}
                        onClick={async () => {
                          setBusyId(h.id);
                          try {
                            await onSetProjectHarness(isExplicitProject ? null : h.id);
                          } finally {
                            setBusyId(null);
                          }
                        }}
                      >
                        {isExplicitProject ? tx('项目已指定 ✓', 'Assigned ✓') : tx('当前项目用它', 'Use for project')}
                      </button>
                    )}
                    {!isDefault && (
                      <button
                        type="button"
                        className="btn"
                        style={{ fontSize: 11, padding: '3px 8px' }}
                        disabled={busyId === h.id}
                        onClick={async () => {
                          setBusyId(h.id);
                          try {
                            await onSetDefaultHarness(h.id);
                          } finally {
                            setBusyId(null);
                          }
                        }}
                      >
                        {tx('设为全局默认', 'Set default')}
                      </button>
                    )}
                    {!h.builtin && (
                      <button
                        type="button"
                        className="btn-ghost"
                        style={{ color: 'var(--red)' }}
                        title={tx('删除此自定义 Harness', 'Delete custom harness')}
                        disabled={busyId === h.id}
                        onClick={() => void handleDeleteCustom(h.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {mcpBridge && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: 'var(--bg-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>
                  {tx('外部 Harness 实时联动 MCP 配置（stdio 桥接动态端口）', 'External Harness MCP Bridge Config (stdio -> live port)')}
                </span>
                <button
                  type="button"
                  className="btn"
                  style={{ fontSize: 11, padding: '2px 8px' }}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(mcpSnippet);
                      setCopiedMcp(true);
                      onNotify?.(tx('已复制 Gloss MCP 配置片段', 'Copied Gloss MCP config snippet'));
                      window.setTimeout(() => setCopiedMcp(false), 1800);
                    } catch {
                      onNotify?.(tx('复制失败，请手动选中下方配置', 'Copy failed — select snippet manually'));
                    }
                  }}
                >
                  {copiedMcp ? <Check size={12} /> : <Copy size={12} />}
                  {copiedMcp ? tx('已复制', 'Copied') : tx('复制配置', 'Copy JSON')}
                </button>
              </div>
              <pre
                style={{
                  margin: 0,
                  padding: '8px 10px',
                  borderRadius: 6,
                  border: '1px solid var(--border)',
                  background: 'var(--bg-elevated)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11,
                  color: 'var(--text-secondary)',
                  overflowX: 'auto',
                }}
              >
                {mcpSnippet}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
