export type AppTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'sigurubk_theme_v1';

export function getStoredTheme(): AppTheme {
  if (typeof localStorage === 'undefined') return 'light';
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function applyAppTheme(theme: AppTheme): void {
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.style.colorScheme = theme;
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Abaikan apabila penyimpanan lokal dibatasi mode privat.
    }
  }
}
