import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import SendButton from './SendButton.vue';
import { SCHEDULE_ONLY } from './replyTarget';

const CARD_OPTIONS = {
  destination: true,
  abortOnThreadChange: true,
  completion: 'voltooid',
} as const;

function mountButton(props: Record<string, unknown> = {}) {
  return mount(SendButton, {
    props: { onSend: vi.fn(), onSchedule: vi.fn(), options: CARD_OPTIONS, ...props },
    attachTo: document.body,
  });
}

// The panel teleports out of the wrapper, and its label says whether it carries
// the destination choice on top of the scheduling options.
function dialogLabels(): string[] {
  return Array.from(document.querySelectorAll('[role="dialog"]')).map(
    (el) => el.getAttribute('aria-label') ?? '',
  );
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('SendButton', () => {
  it('opens one panel from the chevron on a card reply', async () => {
    const w = mountButton();
    await w.find('button[aria-haspopup="dialog"]').trigger('click');
    expect(dialogLabels()).toContain('Bestemming en planning');
  });

  it('closes an open panel when the message is sent', async () => {
    const onSend = vi.fn();
    const w = mountButton({ onSend });
    await w.find('button[aria-haspopup="dialog"]').trigger('click');
    expect(dialogLabels()).toContain('Bestemming en planning');

    await w.find('button:not([aria-haspopup])').trigger('click');
    expect(onSend).toHaveBeenCalledOnce();
    expect(dialogLabels()).toEqual([]);
  });

  it('relabels the primary button for a channel destination', () => {
    const w = mountButton({ destination: 'channel' });
    expect(w.text()).toContain('Verzend in kanaal');
  });

  it('takes focus into the panel and hands it back to the chevron on Escape', async () => {
    const w = mountButton();
    const chevron = w.find('button[aria-haspopup="dialog"]');
    (chevron.element as HTMLElement).focus();
    await chevron.trigger('click');

    const popover = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(document.activeElement).toBe(popover);

    popover.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await w.vm.$nextTick();
    expect(dialogLabels()).toEqual([]);
    expect(document.activeElement).toBe(chevron.element);
  });

  // Ctrl/Cmd+Shift+Enter routes through here, so the same panel has to open
  // without the chevron being clicked.
  it('opens the panel from openSchedule()', async () => {
    const w = mountButton();
    (w.vm as unknown as { openSchedule: () => void }).openSchedule();
    await w.vm.$nextTick();
    expect(dialogLabels()).toEqual(['Bestemming en planning']);
  });

  it('opens the panel without a destination block for a new message', async () => {
    const w = mountButton({ options: SCHEDULE_ONLY });
    await w.find('button[aria-haspopup="dialog"]').trigger('click');
    expect(dialogLabels()).toEqual(['Plannen']);
  });

  it('keeps the primary label unchanged for a new message', () => {
    const w = mountButton({ options: SCHEDULE_ONLY, destination: 'channel' });
    expect(w.text()).toContain('Verzend');
    expect(w.text()).not.toContain('Verzend in kanaal');
  });

  // SchedulePopover.test.ts proves the radio click emits `update:destination`;
  // this proves SendButton forwards it on rather than swallowing it - the one
  // link in the chain neither that test nor ReplyComposer.test.ts (which starts
  // from `update:destination`) covers. A real click on the native radio, so the
  // seam is exercised end to end.
  it('forwards a radio pick in the panel as update:destination', async () => {
    const w = mountButton({ channelTarget: { kind: 'channel', name: 'algemeen' } });
    await w.find('button[aria-haspopup="dialog"]').trigger('click');

    const channelRadio = document.querySelector<HTMLInputElement>('input[type="radio"][value="channel"]')!;
    channelRadio.click();
    await w.vm.$nextTick();

    expect(w.emitted('update:destination')?.[0]).toEqual(['channel']);
  });

  // Same seam for the completion box, which now feeds the primary button too:
  // the panel reports the tick, this component has to pass it on.
  it('forwards the completion tick in the panel as update:markDoneOnSend', async () => {
    const w = mountButton();
    await w.find('button[aria-haspopup="dialog"]').trigger('click');

    const box = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    ).find((c) => /Markeer kaart/i.test(c.closest('label')?.textContent ?? ''))!;
    box.click();
    await w.vm.$nextTick();

    expect(w.emitted('update:markDoneOnSend')?.[0]).toEqual([true]);
  });

  it('renders the completion box from its own prop', async () => {
    const w = mountButton({ markDoneOnSend: true });
    await w.find('button[aria-haspopup="dialog"]').trigger('click');

    const box = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    ).find((c) => /Markeer kaart/i.test(c.closest('label')?.textContent ?? ''))!;
    expect(box.checked).toBe(true);
  });
});
