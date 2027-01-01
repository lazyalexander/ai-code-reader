import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

export type Locale = 'zh' | 'en';

export const LOCALE_STORAGE_KEY = 'gloss.locale';

export function tr(locale: Locale, zh: string, en: string): string {
  return locale === 'en' ? en : zh;
}

export function loadSavedLocale(storage?: Pick<Storage, 'getItem'> | null): Locale {
  try {
    const raw = storage ? storage.getItem(LOCALE_STORAGE_KEY) : window.localStorage.getItem(LOCALE_STORAGE_KEY);
    return raw === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

export function saveLocale(locale: Locale, storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    if (storage) storage.setItem(LOCALE_STORAGE_KEY, locale);
    else window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // ignore storage errors
  }
}

interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  tx: (zh: string, en: string) => string;
}

const I18nContext = createContext<I18nContextValue>({
  locale: 'zh',
  setLocale: () => {},
  toggleLocale: () => {},
  tx: (zh) => zh,
});

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => loadSavedLocale());

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    saveLocale(next);
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((prev) => {
      const next: Locale = prev === 'zh' ? 'en' : 'zh';
      saveLocale(next);
      return next;
    });
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN';
  }, [locale]);

  const tx = useCallback((zh: string, en: string) => (locale === 'en' ? en : zh), [locale]);

  return (
    <I18nContext.Provider value={{ locale, setLocale, toggleLocale, tx }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
