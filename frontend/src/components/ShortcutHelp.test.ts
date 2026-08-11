import { flushPromises, mount, type DOMWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import ShortcutHelp from './ShortcutHelp.vue';
import { altKey, modifierKey } from '../lib/platform';
import { isLetterGated, setShortcutsEnabled, SHORTCUTS } from '../lib/shortcuts';
import { useShortcutHelp } from '../stores/shortcutHelp';

beforeEach(() => {
  useShortcutHelp().close();
  setShortcutsEnabled(true);
});
afterEach(() => {
  useShortcutHelp().close();
  setShortcutsEnabled(true);
  document.body.replaceChildren();
});

// A row's keys live as the `keys` attribute of one or more nldd-keyboard-shortcut
// elements (the component keeps them in its shadow DOM, so wrapper.text() cannot
// see them - see the CSS-module class caveat in the "marks inactive" test).
function keysSpanFor(wrapper: ReturnType<typeof mount>, expectedLabelText: string): HTMLElement {
  const labelSpan = wrapper.findAll('span').find((s) => s.text() === expectedLabelText);
  expect(labelSpan, `no row found for label text: ${expectedLabelText}`).toBeTruthy();
  return labelSpan!.element.previousElementSibling as HTMLElement;
}

function keysAttrs(keysSpan: HTMLElement): (string | null)[] {
  return Array.from(keysSpan.querySelectorAll('nldd-keyboard-shortcut')).map((el) => el.getAttribute('keys'));
}

function seps(keysSpan: HTMLElement): (string | null)[] {
  return Array.from(keysSpan.querySelectorAll(':scope > span')).map((el) => el.textContent);
}

describe('ShortcutHelp', () => {
  it('renders nothing while closed', () => {
    const w = mount(ShortcutHelp, { attachTo: document.body });
    expect(w.find('nldd-window').exists()).toBe(false);
  });

  it('lists the shortcuts when open', () => {
    useShortcutHelp().open();
    const w = mount(ShortcutHelp, { attachTo: document.body });
    expect(w.find('nldd-window').exists()).toBe(true);
    expect(w.text()).toContain('Sneltoetsen');
    expect(w.text()).toContain('Nieuw bericht opstellen');
    expect(w.text()).toContain('Zoeken');
    w.unmount();
  });

  it('documents moving a card with Alt and the arrows, not the old Spatie grab-mode', () => {
    useShortcutHelp().open();
    const w = mount(ShortcutHelp, { attachTo: document.body });
    expect(w.text()).toContain('Kaart omhoog verplaatsen');
    expect(w.text()).toContain('Kaart omlaag verplaatsen');
    expect(w.text()).not.toContain('Spatie');
    w.unmount();
  });

  // keyGroups is the "several full combos, either does it" case: each group
  // (Alt+arrow, Alt+letter) is one nldd-keyboard-shortcut ('+' joins inside its
  // own `keys` attribute); the groups themselves join with 'of' - the same word
  // a plain alias uses. The modifier name itself must not be hardcoded here: it
  // resolves to '⌥' on macOS and 'Alt' elsewhere, per altKey().
  it('renders a keyGroups row as combos joined by "of"', () => {
    useShortcutHelp().open();
    const wrapper = mount(ShortcutHelp, { attachTo: document.body });

    const keysSpan = keysSpanFor(wrapper, 'Kaart omhoog verplaatsen');
    expect(keysAttrs(keysSpan)).toEqual([`${altKey()}+↑`, `${altKey()}+k`]);
    expect(seps(keysSpan)).toEqual(['of']);

    wrapper.unmount();
  });

  it('no longer lists a Tab row - Tab is global browser behaviour', () => {
    useShortcutHelp().open();
    const wrapper = mount(ShortcutHelp, { attachTo: document.body });

    const allKeys = wrapper
      .findAll('nldd-keyboard-shortcut')
      .flatMap((el) => (el.attributes('keys') ?? '').split('+'));
    expect(allKeys).not.toContain('Tab');

    wrapper.unmount();
  });

  // Escape and the backdrop click are nldd-window's; both reach Modal as the
  // window's `close` event, which is what this asserts on.
  it('closes when the window closes', async () => {
    useShortcutHelp().open();
    const w = mount(ShortcutHelp, { attachTo: document.body });
    // Modal opens the window one microtask after mount (it awaits Lit's
    // updateComplete), and hide() no-ops on a window that is not open yet.
    await flushPromises();
    (w.get('nldd-window').element as HTMLElement & { hide: () => void }).hide();
    await w.vm.$nextTick();
    expect(useShortcutHelp().isOpen.value).toBe(false);
    w.unmount();
  });

  it('lists every registry entry, so a new shortcut cannot be forgotten here', () => {
    useShortcutHelp().open();
    const wrapper = mount(ShortcutHelp, { attachTo: document.body });

    for (const s of SHORTCUTS) {
      expect(wrapper.text(), `missing label: ${s.label}`).toContain(s.label);
    }
    // A chord renders its prefix.
    expect(wrapper.text()).toContain('Naar Leeslijst');
    expect(wrapper.findAll('nldd-keyboard-shortcut').some((el) => el.attributes('keys') === 'g')).toBe(true);

    wrapper.unmount();
  });

  // A row's keys can relate three different ways: either key does it (alias,
  // e.g. j/arrow-down), press together (combo, e.g. Cmd+Enter), or press in
  // sequence (chord, e.g. g then i). Each gets its own separator, or - for a
  // combo - no separator at all because it collapses into one element.
  it('distinguishes alias, combo and chord relations in the rendered keys', () => {
    useShortcutHelp().open();
    const wrapper = mount(ShortcutHelp, { attachTo: document.body });

    // Alias: down-arrow/j ("either key").
    const aliasKeys = keysSpanFor(wrapper, 'Volgende kaart');
    expect(keysAttrs(aliasKeys)).toEqual(['↓', 'j']);
    expect(seps(aliasKeys)).toEqual(['of']);

    // Combo: Cmd/Ctrl+Enter ("press together") - one element, no separator.
    const comboKeys = keysSpanFor(wrapper, 'Bericht verzenden');
    expect(keysAttrs(comboKeys)).toEqual([`${modifierKey()}+Enter`]);
    expect(seps(comboKeys)).toEqual([]);

    // Chord: g then i ("press in sequence").
    const chordKeys = keysSpanFor(wrapper, 'Naar Inbox');
    expect(keysAttrs(chordKeys)).toEqual(['g', 'i']);
    expect(seps(chordKeys)).toEqual(['daarna']);

    wrapper.unmount();
  });

  it('shows no notice and no inactive marking when letter shortcuts are on', () => {
    useShortcutHelp().open();
    const wrapper = mount(ShortcutHelp, { attachTo: document.body });

    expect(wrapper.find('nldd-banner').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('(uit)');

    wrapper.unmount();
  });

  it('shows a notice naming Instellingen when letter shortcuts are off', () => {
    setShortcutsEnabled(false);
    useShortcutHelp().open();
    const wrapper = mount(ShortcutHelp, { attachTo: document.body });

    const banner = wrapper.find('nldd-banner');
    expect(banner.exists()).toBe(true);
    expect(banner.attributes('text')).toContain('Instellingen');

    wrapper.unmount();
  });

  // Whole-registry sweep: every letter/chord row gets the "(uit)" tag, every
  // structural or modifier row stays as-is. isLetterGated is the same function
  // the component uses, so this checks the component follows its own rule
  // rather than re-encoding a second list of "which keys" here.
  it('tags every letter-gated row with "(uit)" when off, and no other row', () => {
    setShortcutsEnabled(false);
    useShortcutHelp().open();
    const wrapper = mount(ShortcutHelp, { attachTo: document.body });

    for (const s of SHORTCUTS) {
      const expectedText = isLetterGated(s) ? `${s.label} (uit)` : s.label;
      const labelSpan = wrapper.findAll('span').find((sp) => sp.text() === expectedText);
      expect(labelSpan, `row for "${s.label}" (expected text: "${expectedText}")`).toBeTruthy();
    }

    wrapper.unmount();
  });

  // The tag text is the WCAG 1.4.1 signal (screen readers get it too); this
  // checks a visual cue rides along rather than color doing all the work.
  it('marks a dead row with a css class beyond the (uit) text, not colour alone', () => {
    setShortcutsEnabled(false);
    useShortcutHelp().open();
    const wrapper = mount(ShortcutHelp, { attachTo: document.body });

    const deadLabel = wrapper.findAll('span').find((s) => s.text() === 'Voltooien / als gelezen markeren (uit)');
    const aliveLabel = wrapper.findAll('span').find((s) => s.text() === 'Kaart openen');
    expect(deadLabel).toBeTruthy();
    expect(aliveLabel).toBeTruthy();
    const extra = deadLabel!.classes().filter((c) => !aliveLabel!.classes().includes(c));
    expect(extra.length).toBeGreaterThan(0);

    wrapper.unmount();
  });

  it('does not mark a structural or modifier-combo row inactive when off', () => {
    setShortcutsEnabled(false);
    useShortcutHelp().open();
    const wrapper = mount(ShortcutHelp, { attachTo: document.body });

    for (const label of ['Kaart openen', 'Kaart omhoog verplaatsen', 'Bericht verzenden']) {
      const labelSpan = wrapper.findAll('span').find((s) => s.text() === label) as DOMWrapper<Element>;
      expect(labelSpan, `row for "${label}"`).toBeTruthy();
    }

    wrapper.unmount();
  });
});
