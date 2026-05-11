import { ref, watch } from 'vue';

type Theme = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'waggle-theme';

function loadInitial(): Theme {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored === 'system' || stored === 'light' || stored === 'dark') return stored;
  return 'system';
}

function applyTheme(theme: Theme) {
  const root = document.documentElement;
  if (theme === 'system') {
    // Let CSS + prefers-color-scheme handle it.
    root.removeAttribute('data-theme');
    root.style.removeProperty('color-scheme');
  } else {
    root.setAttribute('data-theme', theme);
    root.style.colorScheme = theme;
  }
}

// Module-level reactive state - shared across all composable instances.
const theme = ref<Theme>(loadInitial());

// Persist and apply whenever theme changes.
watch(theme, (v) => {
  localStorage.setItem(STORAGE_KEY, v);
  applyTheme(v);
}, { immediate: true });

// Listen for OS-level dark-mode changes when in system mode.
if (typeof window !== 'undefined') {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (theme.value === 'system') applyTheme('system');
  });
}

export function useTheme() {
  return {
    theme,
    setTheme(t: Theme) {
      theme.value = t;
    },
    initialize() {
      // Re-apply the current theme (e.g. on app boot after SSR hydration or test setup).
      applyTheme(theme.value);
    },
  };
}
