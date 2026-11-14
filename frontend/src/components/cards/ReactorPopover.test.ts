import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

vi.mock('@floating-ui/dom', () => ({
  computePosition: vi.fn().mockResolvedValue({
    x: 0, y: 0, placement: 'top', strategy: 'absolute', middlewareData: {},
  }),
  autoUpdate: vi.fn(() => () => {}),
  offset: vi.fn(() => ({})),
  flip: vi.fn(() => ({})),
  shift: vi.fn(() => ({})),
}));

import type { ReactionGroup, Reactor } from '../../types/api';
import ReactorPopover from './ReactorPopover.vue';

const mk = (o: Partial<Reactor>): Reactor => ({
  user_id: 'u', display_name: '', username: '', avatar_version: 0, mine: false, ...o,
});

function mountPop(
  reactors: Reactor[],
  accountId: string | null = 'acc-1',
  tabs: { groups: ReactionGroup[]; selected: string } | null = null,
) {
  const anchor = document.createElement('button');
  document.body.appendChild(anchor);
  // nldd-popover renders in-place (no Teleport), so attach to body for the
  // document.querySelector lookups below.
  return mount(ReactorPopover, {
    props: { id: 'pop-1', reactors, accountId, anchor, tabs },
    attachTo: document.body,
  });
}

afterEach(() => {
  document.querySelectorAll('nldd-popover').forEach((n) => n.remove());
});

describe('ReactorPopover', () => {
  it('renders reactor names with "Jij" first', () => {
    mountPop([
      mk({ user_id: 'a', display_name: 'Sam Jansen' }),
      mk({ user_id: 'me', display_name: 'Ik Zelf', mine: true }),
    ]);
    const rows = Array.from(document.querySelectorAll('[role="tooltip"] li')).map(
      (li) => li.textContent?.trim() ?? '',
    );
    expect(rows[0]).toContain('Jij');
    expect(rows[1]).toContain('Sam Jansen');
  });

  // The image -> initials -> icon chain lives in nldd-avatar now. What stays
  // ours is which props we hand it. These read attributes, which works because
  // nldd-avatar is a bare HTMLElement stub here; in a browser Vue writes them
  // as properties (see CLAUDE.md).

  it('builds the message-style avatar URL for a reactor with id + account', () => {
    mountPop([mk({ user_id: 'u-sam', display_name: 'Sam', avatar_version: 7 })], 'acc-9');
    const avatar = document.querySelector('[role="tooltip"] nldd-avatar');
    expect(avatar?.getAttribute('src')).toBe('/api/mm/avatar/u-sam?v=7&account_id=acc-9');
  });

  it('omits src when the reactor has no user_id', () => {
    mountPop([mk({ user_id: '', mine: true })]);
    const avatar = document.querySelector('[role="tooltip"] nldd-avatar');
    expect(avatar?.getAttribute('src')).toBeNull();
    // The initials used to render as light-DOM text; they are a prop now.
    expect(avatar?.getAttribute('initials')).toBe('JI');
  });

  it('emits enter/leave for the hover bridge', () => {
    const w = mountPop([mk({ user_id: 'a', display_name: 'Sam' })]);
    const tip = document.querySelector('[role="tooltip"]') as HTMLElement;
    tip.dispatchEvent(new MouseEvent('mouseenter'));
    tip.dispatchEvent(new MouseEvent('mouseleave'));
    expect(w.emitted('enter')).toBeTruthy();
    expect(w.emitted('leave')).toBeTruthy();
  });

  describe('focus', () => {
    // What NLDD does on open, which the stub does not: focus the popover, then emit `open`.
    function nlddOpens() {
      const pop = document.querySelector('nldd-popover') as HTMLElement;
      pop.tabIndex = -1;
      pop.focus();
      pop.dispatchEvent(new CustomEvent('open', { bubbles: true, composed: true }));
      return pop;
    }
    const sam = mk({ user_id: 'a', display_name: 'Sam' });

    it('leaves focus where it was when the list opens on hover or focus', () => {
      const field = document.createElement('input');
      document.body.appendChild(field);
      field.focus();
      mountPop([sam]);
      nlddOpens();
      expect(document.activeElement).toBe(field);
      field.remove();
    });

    it('takes focus off the list when nothing had it', () => {
      (document.activeElement as HTMLElement | null)?.blur();
      mountPop([sam]);
      nlddOpens();
      expect(document.activeElement).toBe(document.body);
    });

    it('lets the long-press sheet keep focus: it is a dialog', () => {
      const field = document.createElement('input');
      document.body.appendChild(field);
      field.focus();
      mountPop([sam], 'acc-1', { groups: [{ emoji: 'tada', count: 1, mine: false, reactors: [sam] }], selected: 'tada' });
      const pop = nlddOpens();
      expect(document.activeElement).toBe(pop);
      field.remove();
    });
  });

  describe('with tabs', () => {
    const sam = mk({ user_id: 'a', display_name: 'Sam' });
    const groups: ReactionGroup[] = [
      { emoji: 'tada', count: 1, mine: false, reactors: [sam] },
      { emoji: 'partyparrot', count: 3, mine: false, reactors: [sam] },
    ];

    const item = (emoji: string) => document.querySelector(`nldd-tab-bar-item[data-emoji="${emoji}"]`);

    it('labels a tab with the glyph and the count', () => {
      mountPop([sam], 'acc-1', { groups, selected: 'tada' });
      expect(item('tada')?.getAttribute('text')).toBe('🎉 1');
      expect(item('tada')?.getAttribute('current')).toBe('true');
      expect(item('tada')?.querySelector('img')).toBeNull();
    });

    it('shows a custom emoji as its image beside its name and count', () => {
      mountPop([sam], 'acc-1', { groups, selected: 'partyparrot' });
      expect(item('partyparrot')?.getAttribute('text')).toBe('partyparrot 3');
      expect(item('partyparrot')?.getAttribute('variant')).toBe('icon-and-text');
      expect(item('partyparrot')?.querySelector('img[slot="icon"]')?.getAttribute('src')).toBe(
        '/api/mm/emoji/name/partyparrot?account_id=acc-1',
      );
    });

    it('falls back to :name: text when the custom emoji image fails', async () => {
      mountPop([sam], 'acc-1', { groups, selected: 'tada' });
      item('partyparrot')!.querySelector('img')!.dispatchEvent(new Event('error'));
      await nextTick();
      expect(item('partyparrot')?.getAttribute('text')).toBe(':partyparrot: 3');
      expect(item('partyparrot')?.hasAttribute('variant')).toBe(false);
      expect(item('partyparrot')?.querySelector('img')).toBeNull();
    });

    it('has no image without an account', () => {
      mountPop([sam], null, { groups, selected: 'tada' });
      expect(item('partyparrot')?.getAttribute('text')).toBe(':partyparrot: 3');
    });

    it('emits the chosen emoji on tab-change', () => {
      const w = mountPop([sam], 'acc-1', { groups, selected: 'tada' });
      const item = document.querySelector('nldd-tab-bar-item[data-emoji="partyparrot"]');
      // Dispatched on the bar itself: events from a light-DOM child of an nldd-*
      // element do not reliably bubble in happy-dom (see CLAUDE.md).
      document.querySelector('nldd-tab-bar')!.dispatchEvent(new CustomEvent('tab-change', { detail: { item } }));
      expect(w.emitted('select')).toEqual([['partyparrot']]);
    });

    it('moves to a new anchor', async () => {
      const w = mountPop([sam], 'acc-1', { groups, selected: 'tada' });
      const next = document.createElement('button');
      await w.setProps({ anchor: next });
      expect((document.querySelector('nldd-popover') as unknown as { anchorElement: Element }).anchorElement).toBe(next);
    });
  });
});
