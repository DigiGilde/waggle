import { computed, ref } from 'vue';

import { isPanelHidden } from './hiddenPanels';

const sideBySide = ref(false);

/** Whether the menu stands beside the page. Without room for both, one of them shows. */
export const menuBesidePage = computed(() => sideBySide.value);

/** Whether the reader hid the menu. It can only be hidden where it stands beside the page. */
export const menuHidden = computed(() => sideBySide.value && isPanelHidden('menu'));

/** Up to here NLDD counts a screen as sm, where its sheet comes up from the bottom. */
const phone = window.matchMedia('(max-width: 640px)');
export const isPhone = ref(phone.matches);
phone.addEventListener('change', () => {
  isPhone.value = phone.matches;
});

/** The width of the menu and the line beside it. */
const MENU_PX = 249;

/** What the menu leaves of the window, for a page that has not been drawn yet. */
export function widthBesideMenu(): number {
  return document.documentElement.clientWidth - (sideBySide.value && !menuHidden.value ? MENU_PX : 0);
}

export function setSideBySide(fits: boolean): void {
  sideBySide.value = fits;
}
