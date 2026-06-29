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

import type { ResolvedMention } from '../../lib/mentions';
import MentionProfilePopover from './MentionProfilePopover.vue';

const mk = (o: Partial<ResolvedMention> = {}): ResolvedMention => ({
  username: 'robbert.bos-rijksoverheid',
  userId: 'u-rb',
  displayName: 'Robbert Bos',
  position: 'Hoofd Digi Gilde',
  avatarVersion: 3,
  url: 'https://mm.example/team/messages/@robbert',
  ...o,
});

function mountPop(user: ResolvedMention, accountId: string | null = 'acc-1') {
  const anchor = document.createElement('button');
  document.body.appendChild(anchor);
  // nldd-popover renders in-place (no Teleport), so attach to body for the
  // document.querySelector lookups below.
  return mount(MentionProfilePopover, {
    props: { user, accountId, anchor },
    attachTo: document.body,
  });
}

afterEach(() => {
  document.querySelectorAll('[role="dialog"]').forEach((n) => n.remove());
});

describe('MentionProfilePopover', () => {
  it('builds the avatar URL with the account_id query param', () => {
    mountPop(mk({ userId: 'u-rb', avatarVersion: 3 }), 'acc-1');
    const img = document.querySelector('[role="dialog"] img');
    expect(img?.getAttribute('src')).toBe('/api/mm/avatar/u-rb?v=3&account_id=acc-1');
  });

  it('falls back to initials when no account is available', () => {
    mountPop(mk(), null);
    expect(document.querySelector('[role="dialog"] img')).toBeNull();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('RB');
  });

  it('close button emits close without bubbling to an ancestor backdrop', () => {
    const backdrop = document.createElement('div');
    const onBackdrop = vi.fn();
    backdrop.addEventListener('click', onBackdrop);
    document.body.appendChild(backdrop);

    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    const w = mount(MentionProfilePopover, {
      props: { user: mk(), accountId: 'acc-1', anchor },
      attachTo: backdrop,
    });

    const close = backdrop.querySelector('[aria-label="Sluiten"]') as HTMLElement;
    close.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(w.emitted('close')).toBeTruthy();
    // The mention popover is a self-contained dialog; clicking inside it must
    // not reach the modal backdrop (which would close the surrounding modal).
    expect(onBackdrop).not.toHaveBeenCalled();
  });
});
