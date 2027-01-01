import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initDesktopBridge } from './desktop';
import { LocaleProvider, loadSavedLocale } from './i18n';
import './styles.css';

try {
  const savedTheme = localStorage.getItem('gloss.theme');
  if (savedTheme === 'light' || savedTheme === 'dark') {
    document.documentElement.dataset.theme = savedTheme;
  }
  document.documentElement.lang = loadSavedLocale() === 'en' ? 'en' : 'zh-CN';
} catch {
  // ignore storage errors
}

void initDesktopBridge().finally(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <LocaleProvider>
        <App />
      </LocaleProvider>
    </StrictMode>
  );
});
