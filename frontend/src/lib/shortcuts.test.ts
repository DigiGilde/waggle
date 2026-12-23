import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Router } from 'vue-router';

import {
  _resetCardActionBridgeForTests,
  registerCardActionRunner,
} from './cardActionBridge';
import {
  CHORD_TIMEOUT_MS,
  createShortcutDispatcher,
  keyGroupLabel,
  setShortcutsEnabled,
  shortcutFor,
  SHORTCUTS,
} from './shortcuts';
import { _resetStatusNotificationForTests, showStatusNotification } from './statusNotification';
import { _resetNotificationsForTests } from '../components/notifications/useNotifications';
import { useComposer } from '../stores/composer';
import { useSearchOverlay } from '../stores/searchOverlay';
import { useShortcutHelp } from '../stores/shortcutHelp';

function fakeRouter() {
  return { push: vi.fn() } as unknown as Router;
}

function press(key: string, target: EventTarget = document) {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(ev);
  return ev;
}

describe('createShortcutDispatcher', () => {
  let router: Router;
  let dispatch: (e: KeyboardEvent) => void;

  beforeEach(() => {
    router = fakeRouter();
    dispatch = createShortcutDispatcher({ router });
    document.addEventListener('keydown', dispatch);
    setShortcutsEnabled(true);
  });

  afterEach(() => {
    document.removeEventListener('keydown', dispatch);
    useComposer().close();
    useSearchOverlay().close();
    useShortcutHelp().close();
    document.body.replaceChildren();
    _resetStatusNotificationForTests();
    _resetNotificationsForTests();
    _resetCardActionBridgeForTests();
    vi.useRealTimers();
  });

  it('"c" opens the composer, "/" the search overlay, "?" the help', () => {
    press('c');
    expect(useComposer().isOpen.value).toBe(true);
    press('/');
    expect(useSearchOverlay().isOpen.value).toBe(true);
    press('?');
    expect(useShortcutHelp().isOpen.value).toBe(true);
  });

  it('does not fire while typing in an input', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    press('c', input);
    expect(useComposer().isOpen.value).toBe(false);
  });

  it('does not fire with a modifier held', () => {
    const ev = new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true, cancelable: true });
    document.dispatchEvent(ev);
    expect(useComposer().isOpen.value).toBe(false);
  });

  it('does not fire while a modal dialog is open', () => {
    const dialog = document.createElement('dialog');
    dialog.setAttribute('open', '');
    document.body.appendChild(dialog);
    press('c');
    expect(useComposer().isOpen.value).toBe(false);
  });

  it('does nothing while shortcuts are disabled', () => {
    setShortcutsEnabled(false);
    press('c');
    press('g');
    press('l');
    expect(useComposer().isOpen.value).toBe(false);
    expect(router.push).not.toHaveBeenCalled();
  });

  it('"g" then "l" navigates to the reading list', () => {
    press('g');
    press('l');
    expect(router.push).toHaveBeenCalledWith({ name: 'reading-list' });
  });

  it('"g" then "k" navigates to the channel picker', () => {
    press('g');
    press('k');
    expect(router.push).toHaveBeenCalledWith({ name: 'channels' });
  });

  it('"g" then "z" navigates to the search page, and a lone "z" still undoes', () => {
    press('g');
    press('z');
    expect(router.push).toHaveBeenCalledWith({ name: 'search' });
    expect(router.push).toHaveBeenCalledTimes(1);

    press('z');
    expect(router.push).toHaveBeenCalledTimes(1);
  });

  it('a pending chord swallows the plain meaning of the second key', () => {
    press('g');
    press('c'); // g+c = Concepten, must NOT open the composer
    expect(router.push).toHaveBeenCalledWith({ name: 'drafts' });
    expect(useComposer().isOpen.value).toBe(false);
  });

  it('an unknown second key cancels the chord without side effects', () => {
    press('g');
    press('x');
    expect(router.push).not.toHaveBeenCalled();
    // and the chord is gone: "l" now does nothing on its own
    press('l');
    expect(router.push).not.toHaveBeenCalled();
  });

  it('the chord expires after CHORD_TIMEOUT_MS', () => {
    vi.useFakeTimers();
    press('g');
    vi.advanceTimersByTime(CHORD_TIMEOUT_MS + 10);
    press('l');
    expect(router.push).not.toHaveBeenCalled();
  });

  it('"m" opens the focused card\'s Mattermost link', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const card = document.createElement('div');
    card.setAttribute('data-card-id', 'abc');
    card.tabIndex = 0;
    const link = document.createElement('a');
    link.setAttribute('data-mm-open', '');
    link.setAttribute('href', 'https://mm.example/team/pl/123');
    card.appendChild(link);
    document.body.appendChild(card);
    card.focus();

    const ev = new KeyboardEvent('keydown', { key: 'm', bubbles: true, cancelable: true });
    card.dispatchEvent(ev);

    expect(open).toHaveBeenCalledWith('https://mm.example/team/pl/123', '_blank', 'noopener,noreferrer');
    expect(ev.defaultPrevented).toBe(true);
    open.mockRestore();
  });

  it('"m" without a focused card is a no-op that consumes nothing', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const ev = new KeyboardEvent('keydown', { key: 'm', bubbles: true, cancelable: true });
    document.dispatchEvent(ev);
    expect(open).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(false);
    open.mockRestore();
  });

  it('"v" runs the focused card\'s registered action', () => {
    const run = vi.fn().mockReturnValue(true);
    registerCardActionRunner({ run });
    const ev = press('v');
    expect(run).toHaveBeenCalledOnce();
    expect(ev.defaultPrevented).toBe(true);
  });

  it('"v" with no card focused is a no-op that consumes nothing', () => {
    const ev = press('v');
    expect(ev.defaultPrevented).toBe(false);
  });

  it('"d" runs the focused card\'s registered action', () => {
    const run = vi.fn().mockReturnValue(true);
    registerCardActionRunner({ run });
    const ev = press('d');
    expect(run).toHaveBeenCalledOnce();
    expect(ev.defaultPrevented).toBe(true);
  });

  it('"d" with no card focused is a no-op that consumes nothing', () => {
    const ev = press('d');
    expect(ev.defaultPrevented).toBe(false);
  });

  it('"l" runs the focused card\'s registered action', () => {
    const run = vi.fn().mockReturnValue(true);
    registerCardActionRunner({ run });
    const ev = press('l');
    expect(run).toHaveBeenCalledOnce();
    expect(ev.defaultPrevented).toBe(true);
  });

  it('"l" with no card focused is a no-op that consumes nothing', () => {
    const ev = press('l');
    expect(ev.defaultPrevented).toBe(false);
  });

  it('"b" runs the focused card\'s registered openBubblePopover', () => {
    const openBubblePopover = vi.fn().mockReturnValue(true);
    registerCardActionRunner({ run: vi.fn(), openBubblePopover, switchTrack: vi.fn() });
    const ev = press('b');
    expect(openBubblePopover).toHaveBeenCalledOnce();
    expect(ev.defaultPrevented).toBe(true);
  });

  it('"b" with no card focused is a no-op that consumes nothing', () => {
    const ev = press('b');
    expect(ev.defaultPrevented).toBe(false);
  });

  it('"w" runs the focused card\'s registered switchTrack', () => {
    const switchTrack = vi.fn().mockReturnValue(true);
    registerCardActionRunner({ run: vi.fn(), openBubblePopover: vi.fn(), switchTrack });
    const ev = press('w');
    expect(switchTrack).toHaveBeenCalledOnce();
    expect(ev.defaultPrevented).toBe(true);
  });

  it('"w" with no card focused is a no-op that consumes nothing', () => {
    const ev = press('w');
    expect(ev.defaultPrevented).toBe(false);
  });

  it('"r" runs the focused card\'s registered openForReply', () => {
    const openForReply = vi.fn().mockReturnValue(true);
    registerCardActionRunner({
      run: vi.fn(), openBubblePopover: vi.fn(), switchTrack: vi.fn(), openForReply,
    });
    const ev = press('r');
    expect(openForReply).toHaveBeenCalledOnce();
    expect(ev.defaultPrevented).toBe(true);
  });

  it('"r" with no card focused is a no-op that consumes nothing', () => {
    const ev = press('r');
    expect(ev.defaultPrevented).toBe(false);
  });

  it('"z" runs the pending status undo and consumes the event', () => {
    const undo = vi.fn();
    showStatusNotification({ message: 'Voltooid', undo });
    const ev = press('z');
    expect(undo).toHaveBeenCalledOnce();
    expect(ev.defaultPrevented).toBe(true);
  });

  it('"z" with no notification up does not consume the event', () => {
    const ev = press('z');
    expect(ev.defaultPrevented).toBe(false);
  });
});

describe('shortcutsEnabled persistence', () => {
  const KEY = 'waggle-shortcuts-enabled';

  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it('stays off with nothing stored until the settings answer', async () => {
    const { shortcutsEnabled, shortcutsUnknown, setShortcutsEnabled } = await import('./shortcuts');
    expect(shortcutsEnabled.value).toBe(false);
    expect(shortcutsUnknown.value).toBe(true);
    expect(localStorage.getItem(KEY)).toBeNull();

    setShortcutsEnabled(true);
    expect(shortcutsEnabled.value).toBe(true);
    expect(shortcutsUnknown.value).toBe(false);
  });

  it('starts from a stored "on" without waiting for the settings', async () => {
    localStorage.setItem(KEY, '1');
    const { shortcutsEnabled } = await import('./shortcuts');
    expect(shortcutsEnabled.value).toBe(true);
  });

  it('a user who switched shortcuts off never has them live after a reload', async () => {
    localStorage.setItem(KEY, '0');
    const { shortcutsEnabled, createShortcutDispatcher } = await import('./shortcuts');
    // Off before any dispatcher runs, i.e. before the settings request even resolves.
    expect(shortcutsEnabled.value).toBe(false);

    const dispatch = createShortcutDispatcher({ router: fakeRouter() });
    document.addEventListener('keydown', dispatch);
    const { useComposer: useComposerFresh } = await import('../stores/composer');
    press('c');
    expect(useComposerFresh().isOpen.value).toBe(false);
    document.removeEventListener('keydown', dispatch);
  });

  it('persists a change so the next reload starts from it', async () => {
    const { setShortcutsEnabled } = await import('./shortcuts');
    setShortcutsEnabled(false);
    expect(localStorage.getItem(KEY)).toBe('0');
  });

  it('the server wins over a stale local value once it answers', async () => {
    localStorage.setItem(KEY, '0');
    const { shortcutsEnabled, setShortcutsEnabled } = await import('./shortcuts');
    expect(shortcutsEnabled.value).toBe(false);

    setShortcutsEnabled(true); // what App.vue's settings watcher does on resolve
    expect(shortcutsEnabled.value).toBe(true);
    expect(localStorage.getItem(KEY)).toBe('1');
  });
});

describe('SHORTCUTS registry', () => {
  it('never binds the same key twice within the same chord namespace', () => {
    const seen = new Set<string>();
    for (const s of SHORTCUTS.filter((s) => !s.helpOnly)) {
      for (const k of s.keys) {
        const id = `${s.chord ?? ''}+${k}`;
        expect(seen.has(id), `duplicate binding ${id}`).toBe(false);
        seen.add(id);
      }
    }
  });

  it('every entry has a Dutch label for the help dialog', () => {
    for (const s of SHORTCUTS) expect(s.label.length).toBeGreaterThan(0);
  });

  it('lists the channel overview right before the drafts, as the menu does', () => {
    const labels = SHORTCUTS.map((s) => s.label);
    expect(labels[labels.indexOf('Naar concepten') - 1]).toBe('Naar kanalen');
  });

  it('lists the search page right before the channel overview, as the menu does', () => {
    const labels = SHORTCUTS.map((s) => s.label);
    expect(labels[labels.indexOf('Naar kanalen') - 1]).toBe('Naar zoeken');
  });
});

describe('keyGroupLabel', () => {
  it('capitalises letters and leaves everything else as written', () => {
    expect(keyGroupLabel(['Ctrl', 'b'])).toBe('Ctrl+B');
    expect(keyGroupLabel(['⌘', 'Shift', 'Enter'])).toBe('⌘+Shift+Enter');
    expect(keyGroupLabel(['v'])).toBe('V');
    expect(keyGroupLabel(['?'])).toBe('?');
  });
});

describe('shortcut ids', () => {
  it('gives every id exactly one row', () => {
    const ids = SHORTCUTS.flatMap((s) => (s.id ? [s.id] : []));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('shortcutFor', () => {
  afterEach(() => setShortcutsEnabled(true));

  it('spells a key as its keycap and a chord as "G P"', () => {
    setShortcutsEnabled(true);
    expect(shortcutFor('compose')).toBe('C');
    expect(shortcutFor('search')).toBe('/');
    expect(shortcutFor('nav.postvak')).toBe('G P');
  });

  it('drops a character-key hint once those shortcuts are off, and keeps a modifier combo', () => {
    setShortcutsEnabled(false);
    expect(shortcutFor('compose')).toBe('');
    expect(shortcutFor('nav.postvak')).toBe('');
    expect(shortcutFor('item.complete')).toBe('');
    expect(shortcutFor('editor.send')).toMatch(/^(Ctrl|⌘)\+Enter$/);
  });

  it('shows exactly the keys that run the action: pressing a hint fires its row', () => {
    const router = fakeRouter();
    const dispatch = createShortcutDispatcher({ router });
    for (const def of SHORTCUTS.filter((s) => s.id && !s.helpOnly)) {
      const run = vi.spyOn(def, 'run').mockReturnValue(undefined);
      for (const cap of shortcutFor(def.id!).split(' ')) {
        dispatch(new KeyboardEvent('keydown', { key: cap.toLowerCase(), cancelable: true }));
      }
      expect(run, def.id).toHaveBeenCalledOnce();
      run.mockRestore();
    }
  });
});
