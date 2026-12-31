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

  // nldd-page renders its header slot as the banner and the rest as <main>.
  it('puts the nav in the page header and the content outside it', () => {
    const w = mountShell();
    const page = w.get('nldd-page');
    expect(page.get('nldd-skip-link').attributes('slot')).toBe('header');
    expect(page.get('.content').element.closest('[slot="header"]')).toBeNull();
  });

  it('puts the release notes banner above the page content', () => {
    const page = mountShell().get('nldd-page').element.innerHTML;
    expect(page).toContain('release-notes-stub');
    expect(page.indexOf('release-notes-stub')).toBeLessThan(page.indexOf('Inhoud'));
  });

  it('puts the send-problems status above the page content on every page', () => {
    const page = mountShell().get('nldd-page').element.innerHTML;
    expect(page.indexOf('send-problems-stub')).toBeGreaterThanOrEqual(0);
    expect(page.indexOf('send-problems-stub')).toBeLessThan(page.indexOf('Inhoud'));
  });
});
