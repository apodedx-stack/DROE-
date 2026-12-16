import { useCallback, useEffect, useState } from 'react';
import type { AppTheme } from '../config/appConfig';
import { syncAndroidSystemBars } from '../platform/androidBridge';
import { loadStoredTheme, saveStoredTheme } from '../storage/chatStorage';

export function useTheme() {
  const [theme, setThemeState] = useState<AppTheme>(() => loadStoredTheme());

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    saveStoredTheme(theme);
    void syncAndroidSystemBars(theme);
  }, [theme]);

  const setTheme = useCallback((next: AppTheme) => {
    setThemeState(next);
  }, []);

  return {
    theme,
    setTheme,
  };
}
