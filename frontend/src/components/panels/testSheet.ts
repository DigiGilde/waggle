/** The sheet as MenuLayout has it, for the tests of the panels that go in it. */
import { flushPromises } from '@vue/test-utils';
import { defineComponent } from 'vue';

import { isSheetOpen } from '../../stores/panelSheet';
import PanelSheet from './PanelSheet.vue';

export const TestSheet = defineComponent({
  components: { PanelSheet },
  setup: () => ({ isSheetOpen }),
  template: '<PanelSheet v-model:open="isSheetOpen" label="Panelen"><slot /></PanelSheet>',
});

export const sheet = () => document.querySelector('body > nldd-sheet')!;

/** The panel in it that shows. */
export const step = () => sheet().querySelector('nldd-page:not([hidden])')!;

export async function stepBack(): Promise<void> {
  step().querySelector('nldd-top-title-bar')!.dispatchEvent(new CustomEvent('back'));
  await flushPromises();
}

export async function click(row: Element): Promise<void> {
  row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  await flushPromises();
}
