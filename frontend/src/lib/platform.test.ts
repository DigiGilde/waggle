import { afterEach, describe, expect, it, vi } from 'vitest';

import { altKey, canEmbedPdf, isMacPlatform, modifierKey } from './platform';

/** navigator.platform is read-only, so redefine it per case. */
function setPlatform(platform: string, userAgent = '') {
  vi.stubGlobal('navigator', { platform, userAgent });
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

describe('canEmbedPdf', () => {
  function setDevice(nav: Record<string, unknown>) {
    vi.stubGlobal('navigator', { platform: '', userAgent: '', maxTouchPoints: 0, ...nav });
  }

  it('embeds on a desktop browser with a PDF viewer', () => {
    setDevice({ platform: 'Win32', pdfViewerEnabled: true });
    expect(canEmbedPdf()).toBe(true);
    setDevice({ platform: 'MacIntel', pdfViewerEnabled: true });
    expect(canEmbedPdf()).toBe(true);
  });

  // pdfViewerEnabled is true on iOS, so the platform has to decide.
  it('does not embed on an iPhone, whatever pdfViewerEnabled says', () => {
    setDevice({
      platform: 'iPhone',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
      maxTouchPoints: 5,
      pdfViewerEnabled: true,
    });
    expect(canEmbedPdf()).toBe(false);
  });

  it('does not embed on an iPad that poses as a Mac', () => {
    setDevice({ platform: 'MacIntel', maxTouchPoints: 5, pdfViewerEnabled: true });
    expect(canEmbedPdf()).toBe(false);
  });

  it('does not embed when the browser reports no PDF viewer', () => {
    setDevice({ platform: 'Linux armv8l', pdfViewerEnabled: false });
    expect(canEmbedPdf()).toBe(false);
  });

  it('embeds when the browser predates pdfViewerEnabled', () => {
    setDevice({ platform: 'Linux x86_64' });
    expect(canEmbedPdf()).toBe(true);
  });
});
