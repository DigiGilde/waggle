import { afterEach, describe, expect, it, vi } from 'vitest';

import { altKey, isMacPlatform, modifierKey, pointerIsCoarse, shortcutHint } from './platform';

/** navigator.platform is read-only, so redefine it per case. */
function setPlatform(platform: string, userAgent = '') {
  vi.stubGlobal('navigator', { platform, userAgent });
}

function setPointer(coarse: boolean) {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: coarse && q.includes('coarse') }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('modifierKey', () => {
  it('names Cmd on macOS', () => {
    setPlatform('MacIntel');
    expect(modifierKey()).toBe('⌘');
  });

  it('names Ctrl on Windows', () => {
    setPlatform('Win32');
    expect(modifierKey()).toBe('Ctrl');
  });

  it('names Ctrl on Linux', () => {
    setPlatform('Linux x86_64');
    expect(modifierKey()).toBe('Ctrl');
  });

  // "Linux armv8l" is Android's platform string; it must not match /mac/ or the
  // substring test would hand an Android phone a Cmd key.
  it('names Ctrl on Android', () => {
    setPlatform('Linux armv8l', 'Mozilla/5.0 (Linux; Android 14)');
    expect(modifierKey()).toBe('Ctrl');
  });

  it('falls back to the user agent when platform is empty', () => {
    setPlatform('', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)');
    expect(isMacPlatform()).toBe(true);
  });
});

describe('altKey', () => {
  it('names Option on macOS', () => {
    setPlatform('MacIntel');
    expect(altKey()).toBe('⌥');
  });

  it('names Alt on Windows and Linux', () => {
    setPlatform('Win32');
    expect(altKey()).toBe('Alt');
    setPlatform('Linux x86_64');
    expect(altKey()).toBe('Alt');
  });
});

describe('shortcutHint', () => {
  it('spells out the combination on a fine pointer', () => {
    setPlatform('MacIntel');
    setPointer(false);
    expect(shortcutHint('Enter')).toBe('⌘ + Enter');
  });

  it('uses Ctrl on a Linux desktop', () => {
    setPlatform('Linux x86_64');
    setPointer(false);
    expect(shortcutHint('Enter')).toBe('Ctrl + Enter');
  });

  // A phone or tablet cannot act on the advice, and an empty string is what makes
  // nldd-tooltip drop both the popover and its aria-describedby.
  it('is empty on a touch device', () => {
    setPlatform('iPhone');
    setPointer(true);
    expect(shortcutHint('Enter')).toBe('');
  });

  it('treats a missing matchMedia as a fine pointer rather than throwing', () => {
    setPlatform('Win32');
    vi.stubGlobal('matchMedia', undefined);
    expect(pointerIsCoarse()).toBe(false);
    expect(shortcutHint('Enter')).toBe('Ctrl + Enter');
  });
});
