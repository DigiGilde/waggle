import { afterEach, describe, expect, it } from 'vitest';

import { _resetReplyFocusForTests, consumeReplyFocus, requestReplyFocus } from './replyFocus';

afterEach(() => {
  _resetReplyFocusForTests();
});

describe('replyFocus', () => {
  it('consumeReplyFocus is false with nothing requested', () => {
    expect(consumeReplyFocus('card-1')).toBe(false);
  });

  it('consumeReplyFocus is true for the requested card, then clears', () => {
    requestReplyFocus('card-1');
    expect(consumeReplyFocus('card-1')).toBe(true);
    expect(consumeReplyFocus('card-1')).toBe(false);
  });

  it('a request for one card does not match a consume for another', () => {
    requestReplyFocus('card-1');
    expect(consumeReplyFocus('card-2')).toBe(false);
    // Still pending for card-1: the mismatched consume must not clear it.
    expect(consumeReplyFocus('card-1')).toBe(true);
  });

  it('a second request overwrites the first', () => {
    requestReplyFocus('card-1');
    requestReplyFocus('card-2');
    expect(consumeReplyFocus('card-1')).toBe(false);
    expect(consumeReplyFocus('card-2')).toBe(true);
  });
});
