import { beforeEach, describe, expect, it } from 'vitest';

import { resetSearchOverlay, useSearchOverlay } from './searchOverlay';

describe('useSearchOverlay', () => {
  beforeEach(() => {
    resetSearchOverlay();
  });

  it('start gesloten', () => {
    const { isOpen } = useSearchOverlay();
    expect(isOpen.value).toBe(false);
  });

  it('open() zet isOpen op true', () => {
    const { isOpen, open } = useSearchOverlay();
    open();
    expect(isOpen.value).toBe(true);
  });

  it('close() zet isOpen op false', () => {
    const { isOpen, open, close } = useSearchOverlay();
    open();
    close();
    expect(isOpen.value).toBe(false);
  });

  it('toggle() wisselt open/dicht', () => {
    const { isOpen, toggle } = useSearchOverlay();
    toggle();
    expect(isOpen.value).toBe(true);
    toggle();
    expect(isOpen.value).toBe(false);
  });

  it('state is gedeeld tussen aanroepen', () => {
    const a = useSearchOverlay();
    const b = useSearchOverlay();
    a.open();
    expect(b.isOpen.value).toBe(true);
  });
});
