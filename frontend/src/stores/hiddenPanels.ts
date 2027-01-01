import { ref } from 'vue';

import { SIDE_PANEL_ICON } from '../lib/cardIcons';

const STORAGE_KEY = 'waggle:hidden-panels-v1';

/** As the buttons that hide and show them say it, in the order they stand in. */
export const PANEL_NAME = {
  menu: 'Menu',
  teams: 'Teams',
  channels: 'Kanalen',
  categories: 'Categorieën',
  messages: 'Berichten',
} as const;

export type PanelId = keyof typeof PANEL_NAME;

export function panelIcon(id: PanelId) {
  return id === 'menu' ? SIDE_PANEL_ICON.menu : SIDE_PANEL_ICON.panel;
}

function load(): PanelId[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return (Object.keys(PANEL_NAME) as PanelId[]).filter((id) => Array.isArray(kept) && kept.includes(id));
  } catch {
    return [];
  }
}

const hidden = ref(load());

/** What the reader chose. Whether that applies depends on the room there is. */
export function isPanelHidden(id: PanelId): boolean {
  return hidden.value.includes(id);
}

export function hidePanel(id: PanelId, hide: boolean): void {
  hidden.value = hidden.value.filter((other) => other !== id).concat(hide ? id : []);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(hidden.value));
  } catch {
    /* storage unavailable - the choice lasts until the page is closed */
  }
}
