import { effectScope, reactive, watch } from 'vue';

/**
 * Single shared collapse-state store for all section-headers across the
 * app. NogTeDoen-route, ReadingList-route and the Uitgaande-post overview all
 * register their own keys with defaults via useSectionCollapseState() and
 * read/write through the same reactive map.
 *
 * Storage is one flat localStorage object so a single load/save covers
 * every page; the migration block below imports state from the legacy
 * focus-sections-v1 + leeslijst-section-open keys so existing users keep
 * their preferences.
 */

const STORAGE_KEY = 'waggle:section-collapse-v1';

const open = reactive<Record<string, boolean>>({});

let initialized = false;

function loadFromStorage(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as Record<string, boolean>;
  } catch {
    /* corrupt storage - fall through to empty defaults */
  }
  return {};
}

function saveToStorage(snapshot: Record<string, boolean>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    /* swallow write errors */
  }
}

let stopPersist: (() => void) | null = null;

function ensureInitialized() {
  if (initialized) return;
  Object.assign(open, loadFromStorage());
  // Detached: a watcher made in a component's setup stops when that component unmounts.
  const scope = effectScope(true);
  scope.run(() =>
    watch(
      () => ({ ...open }),
      (v) => saveToStorage(v),
      { deep: true },
    ),
  );
  stopPersist = () => scope.stop();
  initialized = true;
}

/**
 * Reset state to empty (for tests - call in beforeEach). Clears state and
 * stops the persist watcher; without the explicit stop, the watcher kept
 * running between tests and clobbered storage when the next reset cleared
 * `open`, which broke legacy-migration tests.
 */
export function resetSectionCollapseState() {
  if (stopPersist) {
    stopPersist();
    stopPersist = null;
  }
  for (const key of Object.keys(open)) delete open[key];
  initialized = false;
}

interface SectionCollapseState {
  open: Record<string, boolean>;
  toggle: (key: string) => void;
  set: (key: string, value: boolean) => void;
  setAll: (values: Record<string, boolean>) => void;
}

/**
 * Register a page's section-keys with their default-open state. Keys not
 * yet present in the store get seeded with the default; keys already in
 * the store (loaded from storage) keep their persisted value.
 */
export function useSectionCollapseState(
  defaults: Record<string, boolean>,
): SectionCollapseState {
  ensureInitialized();
  for (const [key, def] of Object.entries(defaults)) {
    if (!(key in open)) open[key] = def;
  }
  return {
    open,
    toggle(key: string) {
      open[key] = !open[key];
    },
    set(key: string, value: boolean) {
      open[key] = value;
    },
    setAll(values: Record<string, boolean>) {
      Object.assign(open, values);
    },
  };
}
