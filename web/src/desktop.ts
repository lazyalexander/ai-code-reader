import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { open as openDialog } from '@tauri-apps/plugin-dialog';

let backendBaseUrl = '';

export function isTauriDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function initDesktopBridge(): Promise<void> {
  if (!isTauriDesktop()) return;
  try {
    const url = await invoke<string>('get_backend_url');
    if (url && typeof url === 'string') {
      backendBaseUrl = url.replace(/\/+$/, '');
    }
  } catch {
    // Fallback to relative /api path in dev if command unavailable
  }
}

export function apiUrl(path: string): string {
  if (!backendBaseUrl) return path;
  return path.startsWith('/') ? `${backendBaseUrl}${path}` : `${backendBaseUrl}/${path}`;
}

export async function pickDesktopDirectory(title = '选择目录'): Promise<string | null> {
  if (!isTauriDesktop()) return null;
  const selected = await openDialog({
    directory: true,
    multiple: false,
    title,
  });
  return typeof selected === 'string' ? selected : null;
}

export async function setDesktopMenuLocale(locale: 'zh' | 'en'): Promise<void> {
  if (!isTauriDesktop()) return;
  try {
    await invoke('set_app_locale', { locale });
  } catch {
    // ignore if command unsupported
  }
}

export async function revealInFinder(targetPath: string): Promise<void> {
  if (!isTauriDesktop()) return;
  await invoke('reveal_in_finder', { path: targetPath });
}

export async function openDesktopWindow(search: string): Promise<void> {
  if (isTauriDesktop()) {
    await invoke('open_new_window', { search });
    return;
  }
  window.open(`${window.location.pathname}${search}`, '_blank');
}

export async function listenDesktopMenuEvents(handlers: {
  onNewWindow: () => void;
  onOpenRepo: () => void;
}): Promise<() => void> {
  if (!isTauriDesktop()) return () => {};
  const unlisteners: UnlistenFn[] = [];
  unlisteners.push(await listen('menu:new-window', () => handlers.onNewWindow()));
  unlisteners.push(await listen('menu:open-repo', () => handlers.onOpenRepo()));
  return () => {
    for (const u of unlisteners) u();
  };
}
