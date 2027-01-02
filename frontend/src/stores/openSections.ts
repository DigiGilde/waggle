import { ref } from 'vue';

const STORAGE_KEY = 'waggle:open-sections-v1';

function load(): Record<string, boolean> {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    return Object.fromEntries(
      Object.entries(kept ?? {}).filter(([, isOpen]) => typeof isOpen === 'boolean'),
    );
  } catch {
    return {};
  }
}

/** By the key of a section, and only what the reader opened or folded here. */
export const openSections = ref(load());

export function setSectionOpen(key: string, isOpen: boolean): void {
  openSections.value = { ...openSections.value, [key]: isOpen };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(openSections.value));
  } catch {
    /* storage unavailable - the choice lasts until the page is closed */
  }
}
