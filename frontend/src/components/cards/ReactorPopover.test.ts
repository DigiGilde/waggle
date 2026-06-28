import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@floating-ui/dom', () => ({
  computePosition: vi.fn().mockResolvedValue({
    x: 0, y: 0, placement: 'top', strategy: 'absolute', middlewareData: {},
  }),
  autoUpdate: vi.fn(() => () => {}),
  offset: vi.fn(() => ({})),
  flip: vi.fn(() => ({})),
  shift: vi.fn(() => ({})),
}));

import type { Reactor } from '../../types/api';
import ReactorPopover from './ReactorPopover.vue';

const mk = (o: Partial<Reactor>): Reactor => ({
  user_id: 'u', display_name: '', username: '', avatar_version: 0, mine: false, ...o,
});

function mountPop(reactors: Reactor[], accountId: string | null = 'acc-1') {
  const anchor = document.createElement('button');
  document.body.appendChild(anchor);
  // nldd-popover renders in-place (no Teleport), so attach to body for the
  // document.querySelector lookups below.
  return mount(ReactorPopover, {
    props: { id: 'pop-1', reactors, accountId, anchor },
    attachTo: document.body,
  });
}

afterEach(() => {
  document.querySelectorAll('[role="tooltip"]').forEach((n) => n.remove());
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

  it('builds the message-style avatar URL for a reactor with id + account', () => {
    mountPop([mk({ user_id: 'u-sam', display_name: 'Sam', avatar_version: 7 })], 'acc-9');
    const img = document.querySelector('[role="tooltip"] img');
    expect(img?.getAttribute('src')).toBe('/api/mm/avatar/u-sam?v=7&account_id=acc-9');
  });

  it('shows initials (no img) when the reactor has no user_id', () => {
    mountPop([mk({ user_id: '', mine: true })]);
    expect(document.querySelector('[role="tooltip"] img')).toBeNull();
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('JI');
  });

  it('emits enter/leave for the hover bridge', () => {
    const w = mountPop([mk({ user_id: 'a', display_name: 'Sam' })]);
    const tip = document.querySelector('[role="tooltip"]') as HTMLElement;
    tip.dispatchEvent(new MouseEvent('mouseenter'));
    tip.dispatchEvent(new MouseEvent('mouseleave'));
    expect(w.emitted('enter')).toBeTruthy();
    expect(w.emitted('leave')).toBeTruthy();
  });
});
