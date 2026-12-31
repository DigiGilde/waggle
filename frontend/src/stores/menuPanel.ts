import { computed, ref } from 'vue';

import { isPanelHidden } from './hiddenPanels';

const sideBySide = ref(false);

/** Whether the menu stands beside the page. Without room for both, one of them shows. */
export const menuBesidePage = computed(() => sideBySide.value);

/** Whether the reader hid the menu. It can only be hidden where it stands beside the page. */
export const menuHidden = computed(() => sideBySide.value && isPanelHidden('menu'));

export function setSideBySide(fits: boolean): void {
  sideBySide.value = fits;
}
