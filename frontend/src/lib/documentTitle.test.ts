import { describe, expect, it } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';

import { installDocumentTitle } from './documentTitle';

const Stub = { template: '<div />' };

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Stub, meta: { title: 'Inbox' } },
      { path: '/leeslijst', component: Stub, meta: { title: 'Leeslijst' } },
      { path: '/naamloos', component: Stub },
    ],
  });
}

describe('installDocumentTitle', () => {
  it('sets "<title> - Waggle" on navigation', async () => {
    const router = makeRouter();
    installDocumentTitle(router);
    await router.push('/leeslijst');
    expect(document.title).toBe('Leeslijst - Waggle');
    await router.push('/');
    expect(document.title).toBe('Inbox - Waggle');
  });

  it('falls back to plain "Waggle" without a meta title', async () => {
    const router = makeRouter();
    installDocumentTitle(router);
    await router.push('/naamloos');
    expect(document.title).toBe('Waggle');
  });
});
