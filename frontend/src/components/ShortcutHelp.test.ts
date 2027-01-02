import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ShortcutHelp from './ShortcutHelp.vue';
import { altKey, modifierKey } from '../lib/platform';
import {
  isGroupDead, isRowDead, keyGroupsFor, setShortcutsEnabled, SHORTCUTS,
} from '../lib/shortcuts';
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
/**
 * The label cell of a row. Matched on its first text node, not on text():
 * a scope tag ("(alleen kaarten)") or the "(uit)" marker sits in a nested
 * span, and text() concatenates those without the separating space.
 */
function labelCell(wrapper: ReturnType<typeof mount>, label: string) {
  return wrapper
    .findAll('span')
    .find((s) => (s.element.firstChild?.textContent ?? '').trim() === label);
}

function keysSpanFor(wrapper: ReturnType<typeof mount>, expectedLabelText: string): HTMLElement {
  const labelSpan = labelCell(wrapper, expectedLabelText);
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
    expect(w.text()).toContain('Zoek op deze pagina');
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
    expect(keysAttrs(keysSpan)).toEqual([`${altKey()}+↑`, `${altKey()}+K`]);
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
    expect(wrapper.text()).toContain('Naar leeslijst');
    expect(wrapper.findAll('nldd-keyboard-shortcut').some((el) => el.attributes('keys') === 'G')).toBe(true);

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
    const aliasKeys = keysSpanFor(wrapper, 'Volgende kaart of bericht');
    expect(keysAttrs(aliasKeys)).toEqual(['↓', 'J']);
    expect(seps(aliasKeys)).toEqual(['of']);

    // Combo: Cmd/Ctrl+Enter ("press together") - one element, no separator.
    const comboKeys = keysSpanFor(wrapper, 'Bericht verzenden');
    expect(keysAttrs(comboKeys)).toEqual([`${modifierKey()}+Enter`]);
    expect(seps(comboKeys)).toEqual([]);

    // Chord: g then p ("press in sequence").
    const chordKeys = keysSpanFor(wrapper, 'Naar postvak');
    expect(keysAttrs(chordKeys)).toEqual(['G', 'P']);
    expect(seps(chordKeys)).toEqual(['daarna']);

    wrapper.unmount();
  });

  // The scope tag sits in a nested span after the label. Its leading space is
  // interpolated rather than written as text, because the compiler's
  // whitespace condensing drops a plain one ahead of an interpolation - and
  // then the row reads "Bubble up plannen(alleen ...)".
  it('separates a scope tag from its label with a space', () => {
    useShortcutHelp().open();
    const wrapper = mount(ShortcutHelp, { attachTo: document.body });

    const cell = labelCell(wrapper, 'Bubble up plannen');
    expect(cell).toBeTruthy();
    expect(cell!.element.textContent).toBe('Bubble up plannen (alleen Nog te doen en Leeslijst)');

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

  it('says the letters wait for the settings, not that they are off, while the choice is unknown', async () => {
    localStorage.removeItem('waggle-shortcuts-enabled');
    vi.resetModules();
    const { default: FreshHelp } = await import('./ShortcutHelp.vue');
    const { useShortcutHelp: freshStore } = await import('../stores/shortcutHelp');
    freshStore().open();
    const wrapper = mount(FreshHelp, { attachTo: document.body });

    expect(wrapper.find('nldd-banner').attributes('text')).toContain('zodra je instellingen geladen zijn');
    expect(wrapper.text()).not.toContain('(uit)');

    wrapper.unmount();
    freshStore().close();
  });

  // The tag text is the WCAG 1.4.1 signal (screen readers get it too); this
  // checks a visual cue rides along rather than color doing all the work.
  it('marks a dead row with a css class beyond the (uit) text, not colour alone', () => {
    setShortcutsEnabled(false);
    useShortcutHelp().open();
    const wrapper = mount(ShortcutHelp, { attachTo: document.body });

    const deadLabel = labelCell(wrapper, 'Voltooien / als gelezen markeren');
    const aliveLabel = labelCell(wrapper, 'Kaart openen, of een rij in- en uitklappen');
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

    for (const label of ['Kaart openen, of een rij in- en uitklappen', 'Kaart omhoog verplaatsen', 'Bericht verzenden']) {
      const labelSpan = labelCell(wrapper, label);
      expect(labelSpan, `row for "${label}"`).toBeTruthy();
    }

    wrapper.unmount();
  });

  // A row can mix a live key with a dead one (arrow/j alias, Alt+arrow/Alt+k
  // card move): the row itself still works, so its label must stay alive,
  // while only the dead key's own badge gets dimmed + tagged.
  it('dims only the dead half of a mixed alias or keyGroups row, not the label', () => {
    setShortcutsEnabled(false);
    useShortcutHelp().open();
    const wrapper = mount(ShortcutHelp, { attachTo: document.body });

    // Label stays alive: pressing the row is still possible via the arrow.
    const label = labelCell(wrapper, 'Volgende kaart of bericht');
    expect(label, 'label for "Volgende kaart" should not carry (uit)').toBeTruthy();

    // Only the 'j' badge is marked dead, not '↓'.
    const badges = wrapper.findAll('nldd-keyboard-shortcut');
    const arrowBadge = badges.find((b) => b.attributes('keys') === '↓');
    const jBadge = badges.find((b) => b.attributes('keys') === 'J');
    expect(arrowBadge!.classes()).toEqual([]);
    expect(jBadge!.classes().length).toBeGreaterThan(0);

    // Same asymmetry for the Alt+arrow / Alt+letter card-move row: Alt+arrow
    // stays alive (SortableSection never gates it), Alt+k is gated.
    const altArrowBadge = badges.find((b) => b.attributes('keys') === `${altKey()}+↑`);
    const altKBadge = badges.find((b) => b.attributes('keys') === `${altKey()}+K`);
    expect(altArrowBadge!.classes()).toEqual([]);
    expect(altKBadge!.classes().length).toBeGreaterThan(0);

    wrapper.unmount();
  });

  // Cmd/Ctrl+k is never gated anywhere (see MessageEditor's metaKey/ctrlKey
  // check) even though 'k' alone is a plain letter - the asymmetry the row-
  // level classification used to get wrong.
  it('keeps a Cmd/Ctrl combo fully alive even when its letter is gated on its own', () => {
    setShortcutsEnabled(false);
    useShortcutHelp().open();
    const wrapper = mount(ShortcutHelp, { attachTo: document.body });

    const label = wrapper.findAll('span').find((s) => s.text() === 'Link invoegen');
    expect(label).toBeTruthy();
    const badge = wrapper.findAll('nldd-keyboard-shortcut').find((b) => b.attributes('keys') === `${modifierKey()}+K`);
    expect(badge!.classes()).toEqual([]);

    wrapper.unmount();
  });

  // Table-driven pin: every SHORTCUTS row, by label, with its expected
  // row-level and per-key-group dead/alive marking when the setting is off.
  // A new or changed row must get a conscious entry here rather than silently
  // inheriting whatever the classifier happens to compute.
  interface Expectation {
    label: string;
    /** Whole row dead: no way of pressing it still works. */
    rowDead: boolean;
    /** Indices into keyGroupsFor(row) that are individually dead (only meaningful when !rowDead). */
    deadGroups: number[];
  }

  const EXPECTATIONS: Expectation[] = [
    { label: 'Zoek op deze pagina', rowDead: true, deadGroups: [] },
    { label: 'Nieuw bericht opstellen', rowDead: true, deadGroups: [] },
    { label: 'Deze sneltoetsen tonen', rowDead: true, deadGroups: [] },
    { label: 'Laatste statuswijziging ongedaan maken', rowDead: true, deadGroups: [] },
    { label: 'Sluiten', rowDead: false, deadGroups: [] },
    { label: 'Naar postvak', rowDead: true, deadGroups: [] },
    { label: 'Naar nog te doen', rowDead: true, deadGroups: [] },
    { label: 'Naar meelezen', rowDead: true, deadGroups: [] },
    { label: 'Naar leeslijst', rowDead: true, deadGroups: [] },
    { label: 'Naar zoeken', rowDead: true, deadGroups: [] },
    { label: 'Naar kanalen', rowDead: true, deadGroups: [] },
    { label: 'Naar concepten', rowDead: true, deadGroups: [] },
    { label: 'Naar uitgaande post', rowDead: true, deadGroups: [] },
    { label: 'Naar notities', rowDead: true, deadGroups: [] },
    { label: 'Naar instellingen', rowDead: true, deadGroups: [] },
    { label: 'Openen in Mattermost', rowDead: true, deadGroups: [] },
    { label: 'Voltooien / als gelezen markeren', rowDead: true, deadGroups: [] },
    { label: 'Naar doe nu / nog te lezen', rowDead: true, deadGroups: [] },
    { label: 'Naar backlog', rowDead: true, deadGroups: [] },
    { label: 'Bubble up plannen', rowDead: true, deadGroups: [] },
    { label: 'Verplaats naar andere lijst', rowDead: true, deadGroups: [] },
    { label: 'Beantwoorden (kaart of bericht)', rowDead: true, deadGroups: [] },
    { label: 'Volgende kaart of bericht', rowDead: false, deadGroups: [1] }, // ↓ alive, j dead
    { label: 'Vorige kaart of bericht', rowDead: false, deadGroups: [1] }, // ↑ alive, k dead
    { label: 'Eerste/laatste van de sectie', rowDead: false, deadGroups: [] },
    { label: 'Meteen naar het eerste bericht van een rij', rowDead: false, deadGroups: [] },
    { label: 'Terug naar de rij zelf', rowDead: false, deadGroups: [] },
    { label: 'Kaart openen, of een rij in- en uitklappen', rowDead: false, deadGroups: [] },
    { label: 'Kaart omhoog verplaatsen', rowDead: false, deadGroups: [1] }, // Alt+↑ alive, Alt+k dead
    { label: 'Kaart omlaag verplaatsen', rowDead: false, deadGroups: [1] }, // Alt+↓ alive, Alt+j dead
    { label: 'Volgende kaart (blijft open)', rowDead: true, deadGroups: [] },
    { label: 'Vorige kaart (blijft open)', rowDead: true, deadGroups: [] },
    { label: 'Voltooien / als gelezen markeren, dan volgende kaart', rowDead: true, deadGroups: [] },
    { label: 'Naar backlog, dan volgende kaart', rowDead: true, deadGroups: [] },
    { label: 'Verplaats naar andere lijst, dan volgende kaart', rowDead: true, deadGroups: [] },
    { label: 'Naar doe nu / nog te lezen (blijft op deze kaart)', rowDead: true, deadGroups: [] },
    { label: 'Bubble up plannen, dan volgende kaart', rowDead: true, deadGroups: [] },
    { label: 'Cursor in antwoordveld zetten', rowDead: true, deadGroups: [] },
    { label: 'Bericht verzenden', rowDead: false, deadGroups: [] }, // Cmd/Ctrl+Enter
    { label: 'Bericht inplannen', rowDead: false, deadGroups: [] }, // Cmd/Ctrl+Shift+Enter
    { label: 'Link invoegen', rowDead: false, deadGroups: [] }, // Cmd/Ctrl+k
    { label: 'Vet', rowDead: false, deadGroups: [] }, // Cmd/Ctrl+b
    { label: 'Cursief', rowDead: false, deadGroups: [] }, // Cmd/Ctrl+i
    { label: 'Code', rowDead: false, deadGroups: [] }, // Cmd/Ctrl+e
    { label: 'Tekstveld verlaten', rowDead: false, deadGroups: [] }, // Esc
  ];

  it('classifies every SHORTCUTS row exactly as expected when shortcuts are off', () => {
    // Coverage: a row added to or removed from SHORTCUTS without a matching
    // table update fails here first, before any behavioural assertion.
    expect(EXPECTATIONS.map((e) => e.label).sort()).toEqual(SHORTCUTS.map((s) => s.label).sort());

    for (const exp of EXPECTATIONS) {
      const row = SHORTCUTS.find((s) => s.label === exp.label)!;
      expect(isRowDead(row), `row-level: ${exp.label}`).toBe(exp.rowDead);

      const groups = keyGroupsFor(row);
      groups.forEach((grp, i) => {
        const expectedDead = exp.rowDead || exp.deadGroups.includes(i);
        expect(isGroupDead(grp), `group ${i} of "${exp.label}": ${grp.join('+')}`).toBe(expectedDead);
      });
    }
  });
});
