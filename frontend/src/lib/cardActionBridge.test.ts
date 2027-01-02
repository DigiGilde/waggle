import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  _resetCardActionBridgeForTests,
  registerCardActionRunner,
  runAction,
  runOpenBubblePopover,
  runOpenForReply,
  runStep,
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
    ], 'v');
  });

  it('runs the registered runner with the action keys for "d" and "l"', () => {
    const run = vi.fn().mockReturnValue(true);
    registerCardActionRunner({ run });
    runAction('d');
    expect(run).toHaveBeenCalledWith([
      { key: 'to-doe-nu' },
      { key: 'pop-bubble' },
      { key: 'toggle-read', guard: expect.any(Function) },
    ], 'd');
    runAction('l');
    expect(run).toHaveBeenCalledWith([
      { key: 'to-backlog-new' },
      { key: 'to-backlog-other' },
    ], 'l');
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

  it('"j" and "k" are only for a runner that has a step, as a card in a list has none', () => {
    const rest = { run: vi.fn(), openBubblePopover: vi.fn(), switchTrack: vi.fn(), openForReply: vi.fn() };
    expect(runStep(1)).toBe(false);
    registerCardActionRunner(rest);
    expect(runStep(1)).toBe(false);

    const step = vi.fn((delta: 1 | -1) => delta === 1);
    registerCardActionRunner({ ...rest, step });
    expect(runStep(1)).toBe(true);
    expect(runStep(-1)).toBe(false);
  });
});
