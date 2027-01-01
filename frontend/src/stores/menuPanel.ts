import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';

import { isPanelHidden } from './hiddenPanels';

const sideBySide = ref(false);

/** Whether the menu stands beside the page. Without room for both, one of them shows. */
export const menuBesidePage = computed(() => sideBySide.value);

/** Whether the reader hid the menu. It can only be hidden where it stands beside the page. */
export const menuHidden = computed(() => sideBySide.value && isPanelHidden('menu'));

/** Whether the menu is over the page, where it does not fit beside it. */
export const isMenuSheetOpen = ref(false);

/** Up to here NLDD counts a screen as sm, which is where its bar at the bottom shows. */
const phone = window.matchMedia('(max-width: 640px)');

/** Whether the menu and the main pages are in a bar at the bottom (BottomBar). */
export const hasBottomBar = ref(phone.matches);
phone.addEventListener('change', () => {
  hasBottomBar.value = phone.matches;
});

/** Opens the panel of the page on screen, over that page. */
export const openPagePanel = shallowRef<() => void>();

/** For a page, to say what opens its panel, for as long as it is there. */
export function offerPagePanel(opener: () => (() => void) | undefined): void {
  let own: (() => void) | undefined;
  watch(opener, (open) => {
    own = open;
    openPagePanel.value = open;
  }, { immediate: true });
  // The next page is there before this one goes.
  onScopeDispose(() => {
    if (openPagePanel.value === own) openPagePanel.value = undefined;
  });
}

/** The width of the menu and the line beside it. */
const MENU_PX = 249;

/** What the menu leaves of the window, for a page that has not been drawn yet. */
export function widthBesideMenu(): number {
  return document.documentElement.clientWidth - (sideBySide.value && !menuHidden.value ? MENU_PX : 0);
}

export function setSideBySide(fits: boolean): void {
  sideBySide.value = fits;
}
