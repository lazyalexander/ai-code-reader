import type { Locale } from './i18n';

export interface ModelOption {
  id: string;
  label: string;
  labelEn?: string;
}

export const MODEL_OPTIONS: ModelOption[] = [
  { id: 'gemini-4-hydrogen-low', label: 'Gemini Hydrogen (Low · 快)', labelEn: 'Gemini Hydrogen (Low · Fast)' },
  { id: 'gemini-4-hydrogen-medium', label: 'Gemini Hydrogen (Medium)' },
  { id: 'gemini-4-hydrogen-high', label: 'Gemini Hydrogen (High)' },
  { id: 'gemini-4-neon-high', label: 'Gemini Neon (High · 强推理)', labelEn: 'Gemini Neon (High · Deep)' },
  { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' },
];

export const DEFAULT_FAST_MODEL = 'gemini-4-hydrogen-low';
export const DEFAULT_DEEP_MODEL = 'gemini-4-hydrogen-medium';

const FAST_KEY = 'codereader.fastModel';
const DEEP_KEY = 'codereader.deepModel';
const CUSTOM_KEY = 'codereader.customModels';

export function loadFastModel(): string {
  try {
    return localStorage.getItem(FAST_KEY) || DEFAULT_FAST_MODEL;
  } catch {
    return DEFAULT_FAST_MODEL;
  }
}

export function saveFastModel(model: string): void {
  try {
    localStorage.setItem(FAST_KEY, model);
  } catch {
    // ignore storage errors
  }
}

export function loadDeepModel(): string {
  try {
    return localStorage.getItem(DEEP_KEY) || DEFAULT_DEEP_MODEL;
  } catch {
    return DEFAULT_DEEP_MODEL;
  }
}

export function saveDeepModel(model: string): void {
  try {
    localStorage.setItem(DEEP_KEY, model);
  } catch {
    // ignore storage errors
  }
}

export function loadCustomModels(): string[] {
  try {
    const raw = localStorage.getItem(CUSTOM_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

export function addCustomModel(modelId: string): string[] {
  const trimmed = modelId.trim();
  const current = loadCustomModels();
  if (!trimmed || current.includes(trimmed) || MODEL_OPTIONS.some((m) => m.id === trimmed)) {
    return current;
  }
  const next = [...current, trimmed];
  try {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}

export function mergeModelOptions(customIds: string[], locale: Locale = 'zh'): ModelOption[] {
  const base = MODEL_OPTIONS.map((m) => ({
    ...m,
    label: locale === 'en' ? m.labelEn ?? m.label : m.label,
  }));
  const seen = new Set(base.map((m) => m.id));
  const extras: ModelOption[] = [];
  for (const id of customIds) {
    if (!seen.has(id)) {
      seen.add(id);
      extras.push({ id, label: locale === 'en' ? `${id} (custom)` : `${id} (自定义)` });
    }
  }
  return [...base, ...extras];
}
