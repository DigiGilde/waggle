import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  _resetCardActionBridgeForTests,
  registerCardActionRunner,
  runAction,
  runOpenBubblePopover,
  runOpenForReply,
  runSwitchTrack,
  unregisterCardActionRunner,
} from './cardActionBridge';

afterEach(() => {
  _resetCardActionBridgeForTests();
});

describe('cardActionBridge', () => {
  it('is a no-op with no card focused', () => {
    expect(runAction('v')).toBe(false);
  });

  it('runs the registered runner with the action keys for "v"', () => {
    const run = vi.fn().mockReturnValue(true);
    registerCardActionRunner({ run });
    expect(runAction('v')).toBe(true);
    expect(run).toHaveBeenCalledWith([
      { key: 'complete' },
      { key: 'toggle-read', guard: expect.any(Function) },
    ]);
  });

  it('runs the registered runner with the action keys for "d" and "l"', () => {
    const run = vi.fn().mockReturnValue(true);
    registerCardActionRunner({ run });
    runAction('d');
    expect(run).toHaveBeenCalledWith([
      { key: 'to-doe-nu' },
      { key: 'pop-bubble' },
      { key: 'toggle-read', guard: expect.any(Function) },
    ]);
    runAction('l');
    expect(run).toHaveBeenCalledWith([
      { key: 'to-backlog-new' },
      { key: 'to-backlog-other' },
    ]);
  });

  it('propagates false when the runner had nothing to do', () => {
    registerCardActionRunner({ run: () => false });
    expect(runAction('v')).toBe(false);
  });

  it('unregister clears the active runner', () => {
    const runner = { run: vi.fn().mockReturnValue(true) };
    registerCardActionRunner(runner);
    unregisterCardActionRunner(runner);
    expect(runAction('v')).toBe(false);
  });

  it('a stale unregister cannot clear a newer registration', () => {
    // Guards the same race useCardKeyboardNav's activeNav guards against: an
    // unmount that fires after a different card has already taken focus.
    const stale = { run: vi.fn().mockReturnValue(true) };
    const fresh = { run: vi.fn().mockReturnValue(true) };
    registerCardActionRunner(stale);
    registerCardActionRunner(fresh);
    unregisterCardActionRunner(stale);
    expect(runAction('v')).toBe(true);
    expect(fresh.run).toHaveBeenCalledOnce();
    expect(stale.run).not.toHaveBeenCalled();
  });

  it('"b" is a no-op with no card focused', () => {
    expect(runOpenBubblePopover()).toBe(false);
  });

  it('"b" delegates to the registered runner\'s openBubblePopover', () => {
    const openBubblePopover = vi.fn().mockReturnValue(true);
    registerCardActionRunner({
      run: vi.fn(), openBubblePopover, switchTrack: vi.fn(), openForReply: vi.fn(),
    });
    expect(runOpenBubblePopover()).toBe(true);
    expect(openBubblePopover).toHaveBeenCalledOnce();
  });

  it('"w" is a no-op with no card focused', () => {
    expect(runSwitchTrack()).toBe(false);
  });

  it('"w" delegates to the registered runner\'s switchTrack', () => {
    const switchTrack = vi.fn().mockReturnValue(true);
    registerCardActionRunner({
      run: vi.fn(), openBubblePopover: vi.fn(), switchTrack, openForReply: vi.fn(),
    });
    expect(runSwitchTrack()).toBe(true);
    expect(switchTrack).toHaveBeenCalledOnce();
  });

  it('"r" is a no-op with no card focused', () => {
    expect(runOpenForReply()).toBe(false);
  });

  it('"r" delegates to the registered runner\'s openForReply', () => {
    const openForReply = vi.fn().mockReturnValue(true);
    registerCardActionRunner({
      run: vi.fn(), openBubblePopover: vi.fn(), switchTrack: vi.fn(), openForReply,
    });
    expect(runOpenForReply()).toBe(true);
    expect(openForReply).toHaveBeenCalledOnce();
  });
});
