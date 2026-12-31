import { computed, ref } from 'vue';

const STORAGE_KEY = 'waggle:menu-panel-hidden-v1';

function load(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

const keptHidden = ref(load());
const sideBySide = ref(false);

/** Whether the menu stands beside the page. Without room for both, one of them shows. */
export const menuBesidePage = computed(() => sideBySide.value);

/** Whether the reader hid the menu. It can only be hidden where it stands beside the page. */
export const menuHidden = computed(() => sideBySide.value && keptHidden.value);

export function setSideBySide(fits: boolean): void {
  sideBySide.value = fits;
}

export function hideMenu(hide: boolean): void {
  keptHidden.value = hide;
  try {
    localStorage.setItem(STORAGE_KEY, hide ? '1' : '0');
  } catch {
    /* storage unavailable - the choice lasts until the page is closed */
  }
}
