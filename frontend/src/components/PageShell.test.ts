import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./ReleaseNotesBanner.vue', () => ({
  default: { name: 'ReleaseNotesBanner', template: '<div class="release-notes-stub" />' },
}));
vi.mock('./MmStatusBanner.vue', () => ({
  default: { name: 'MmStatusBanner', template: '<div class="mm-status-stub" />' },
}));
vi.mock('./SendProblemsBanner.vue', () => ({
  default: { name: 'SendProblemsBanner', template: '<div class="send-problems-stub" />' },
}));

import PageShell from './PageShell.vue';

function mountShell() {
  return mount(PageShell, {
    slots: {
      nav: '<nav class="nav-stub"><a href="/x">Menu</a></nav>',
      default: '<p class="content">Inhoud</p>',
    },
    attachTo: document.body,
  });
}

describe('PageShell', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('wraps the nav in a skip link', () => {
    const w = mountShell();
    const skip = w.get('nldd-skip-link');
    expect(skip.attributes('text')).toBe('Direct naar de inhoud');
    expect(skip.find('.nav-stub').exists()).toBe(true);
  });

  it('renders the page content in a main landmark', () => {
    const w = mountShell();
    expect(w.get('main').find('.content').exists()).toBe(true);
  });

  it('puts the release notes banner above the page content, inside main', () => {
    const w = mountShell();
    const main = w.get('main').element.innerHTML;
    expect(main).toContain('release-notes-stub');
    expect(main.indexOf('release-notes-stub')).toBeLessThan(main.indexOf('Inhoud'));
  });

  it('puts the send-problems status above the page content on every page', () => {
    const main = mountShell().get('main').element.innerHTML;
    expect(main.indexOf('send-problems-stub')).toBeGreaterThanOrEqual(0);
    expect(main.indexOf('send-problems-stub')).toBeLessThan(main.indexOf('Inhoud'));
  });

  // Load-bearing: without href, nldd-skip-link focuses its own
  // nextElementSibling. Anything between the wrapper and <main> would take
  // the focus instead and the skip link would stop bypassing the nav.
  it('keeps main as the next sibling of the skip link', () => {
    const w = mountShell();
    const skip = w.get('nldd-skip-link').element;
    expect(skip.nextElementSibling?.tagName).toBe('MAIN');
  });
});
