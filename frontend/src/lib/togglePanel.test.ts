import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { focusOnceDrawn } from './togglePanel';

describe('focusOnceDrawn', () => {
  let field: HTMLInputElement;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    field = document.createElement('input');
    document.body.append(field);
  });
  afterEach(() => {
    vi.useRealTimers();
    field.remove();
  });

  it('waits until there is something to focus', () => {
    let drawn: HTMLElement | null = null;
    focusOnceDrawn(() => drawn);
    vi.advanceTimersToNextFrame();
    expect(document.activeElement).toBe(document.body);
    drawn = field;
    vi.advanceTimersToNextFrame();
    expect(document.activeElement).toBe(field);
  });

  it('goes along when the page draws it again elsewhere', () => {
    focusOnceDrawn(() => field);
    vi.advanceTimersToNextFrame();
    field.blur();
    vi.advanceTimersToNextFrame();
    expect(document.activeElement).toBe(field);
  });

  it('leaves focus alone once the reader points somewhere', () => {
    focusOnceDrawn(() => field);
    vi.advanceTimersToNextFrame();
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    field.blur();
    vi.advanceTimersToNextFrame();
    expect(document.activeElement).toBe(document.body);
  });
});
