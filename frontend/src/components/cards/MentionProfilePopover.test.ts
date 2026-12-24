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

vi.mock('../../stores/copyLink', () => ({ copyMmLink: vi.fn() }));

import type { ResolvedMention } from '../../lib/mentions';
import { useComposer } from '../../stores/composer';
import { copyMmLink } from '../../stores/copyLink';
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
  useComposer().close();
});

describe('MentionProfilePopover', () => {
  // The image -> initials -> icon chain lives in nldd-avatar now. What stays
  // ours is which props we hand it. These read attributes, which works because
  // nldd-avatar is a bare HTMLElement stub here; in a browser Vue writes them
  // as properties (see CLAUDE.md).

  it('builds the avatar URL with the account_id query param', () => {
    mountPop(mk({ userId: 'u-rb', avatarVersion: 3 }), 'acc-1');
    const avatar = document.querySelector('[role="dialog"] nldd-avatar');
    expect(avatar?.getAttribute('src')).toBe('/api/mm/avatar/u-rb?v=3&account_id=acc-1');
  });

  it('omits src and keeps the initials when no account is available', () => {
    mountPop(mk(), null);
    const avatar = document.querySelector('[role="dialog"] nldd-avatar');
    expect(avatar?.getAttribute('src')).toBeNull();
    expect(avatar?.getAttribute('initials')).toBe('RB');
  });

  // The handler sits on nldd-button itself, so the click is dispatched there
  // (see the happy-dom bubbling note below).
  it('opens a new message to the person and closes itself', () => {
    const w = mountPop(mk({ userId: 'u-rb', displayName: 'Robbert Bos', avatarVersion: 3 }), 'acc-1');
    const write = document.querySelector('[data-testid="mention-write-message"]') as HTMLElement;
    write.dispatchEvent(new MouseEvent('click'));

    const composer = useComposer();
    expect(composer.isOpen.value).toBe(true);
    expect(composer.draftId.value).toBeNull();
    expect(composer.recipient.value).toEqual({
      accountId: 'acc-1',
      userId: 'u-rb',
      displayName: 'Robbert Bos',
      username: 'robbert.bos-rijksoverheid',
      avatarVersion: 3,
    });
    expect(w.emitted('close')).toBeTruthy();
  });

  it('offers no message button without an account to send from', () => {
    mountPop(mk(), null);
    expect(document.querySelector('[data-testid="mention-write-message"]')).toBeNull();
  });

  it('copies the link to the conversation and closes itself', () => {
    const w = mountPop(mk());
    document.querySelector('[data-testid="mention-copy-link"]')!.dispatchEvent(new MouseEvent('click'));

    expect(copyMmLink).toHaveBeenCalledExactlyOnceWith('https://mm.example/team/messages/@robbert');
    expect(w.emitted('close')).toBeTruthy();
  });

  it('close button emits close', () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    const w = mount(MentionProfilePopover, {
      props: { user: mk(), accountId: 'acc-1', anchor },
      attachTo: document.body,
    });

    const close = document.querySelector('nldd-icon-button[accessible-label="Sluiten"]') as HTMLElement;
    close.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(w.emitted('close')).toBeTruthy();
  });

  // The mention popover is a self-contained dialog; a click inside it must not
  // reach the modal backdrop (which would close the surrounding modal). That
  // guarantee is @click.stop on the nldd-popover root, so the click is
  // dispatched there.
  //
  // It used to be dispatched on the close button and left to bubble. That is
  // the truer user action, but it fails intermittently: happy-dom 20.11.1
  // sometimes skips a custom element's own listeners while bubbling up from a
  // light-DOM descendant. Measured over 10 cold-cache runs, 2 failed with the
  // listener demonstrably attached (a click dispatched directly on the popover
  // still fired it) and nldd-popover demonstrably an ancestor of the button.
  it('a click on the popover does not reach an ancestor backdrop', () => {
    const backdrop = document.createElement('div');
    const onBackdrop = vi.fn();
    backdrop.addEventListener('click', onBackdrop);
    document.body.appendChild(backdrop);

    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    mount(MentionProfilePopover, {
      props: { user: mk(), accountId: 'acc-1', anchor },
      attachTo: backdrop,
    });

    const popover = backdrop.querySelector('nldd-popover') as HTMLElement;
    expect(popover.contains(backdrop.querySelector('nldd-icon-button[accessible-label="Sluiten"]'))).toBe(true);
    popover.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(onBackdrop).not.toHaveBeenCalled();
  });
});
