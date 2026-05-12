import { createApp } from 'vue';
import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router';
import { VueQueryPlugin } from '@tanstack/vue-query';

// NLDD design-system (npm: @nldd/design-system): register <nldd-*> custom elements + load global styles/fonts/tokens
import '@nldd/design-system';
import '@nldd/design-system/styles';

// Local Waggle styles (reset + design tokens + base layout)
import './styles/reset.css';
import './styles/tokens.css';
import './styles/base.css';
// ProseMirror defaults - extracted at build time from @tiptap/core by
// tiptapProseMirrorCssPlugin in vite.config.ts. We disable Tiptap's runtime
// style-injection (injectCSS: false) to keep CSP strict.
import 'virtual:tiptap-prosemirror.css';

import App from './App.vue';
import { useTheme } from './stores/theme';
import { onAuthExpired } from './api/client';
import { api } from './api/client';

const routes: RouteRecordRaw[] = [
  { path: '/inloggen', name: 'login', component: () => import('./routes/Login.vue') },
  { path: '/account-verwijderd', name: 'account-deleted', component: () => import('./routes/AccountVerwijderd.vue') },
  { path: '/welkom', name: 'welkom', component: () => import('./routes/Welkom.vue'), meta: { requiresAuth: true } },
  { path: '/', name: 'inbox', component: () => import('./routes/Inbox.vue'), meta: { requiresAuth: true } },
  { path: '/leeslijst', name: 'reading-list', component: () => import('./routes/ReadingList.vue'), meta: { requiresAuth: true } },
  // Legacy /bord URLs redirect to focus (route was removed).
  { path: '/bord', redirect: '/' },
  { path: '/instellingen', name: 'settings', component: () => import('./routes/Settings.vue'), meta: { requiresAuth: true } },
  { path: '/:pathMatch(.*)*', redirect: '/' },
];

const router = createRouter({ history: createWebHistory(), routes });

// Auth guard: redirect to /inloggen if not authenticated;
// redirect to /welkom if authenticated but terms not yet accepted.
router.beforeEach(async (to) => {
  if (!to.meta.requiresAuth) return true;
  try {
    const me = await api.get<{ authenticated: boolean; terms_accepted?: boolean }>(
      '/api/auth/me',
      { skipAuthRedirect: true },
    );
    if (!me.authenticated) return { name: 'login' };
    if (!me.terms_accepted && to.name !== 'welkom') return { name: 'welkom' };
    return true;
  } catch {
    return { name: 'login' };
  }
});

// Initialize theme (reads localStorage / system preference, applies dataset.theme)
useTheme();

// Cursor pointer fix: NLDD's button.styles.js only sets cursor on `a.button`,
// not on regular `<button>` elements (which inherit UA-default 'default').
// nldd-menu-item shadow-DOM uses `.menu__item` (also a button) without
// cursor rule. Adopt a stylesheet into every nldd-* shadow-root that
// forces pointer/not-allowed for both classes.
// Constructable-stylesheet pattern - cheap, no MutationObserver-per-element.
const nlddCursorSheet = new CSSStyleSheet();
nlddCursorSheet.replaceSync(`
  .button, .menu__item { cursor: pointer; }
  :host([disabled]) .button,
  :host([disabled]) .menu__item { cursor: not-allowed; }
`);
const nlddElementObserver = new MutationObserver((mutations) => {
  for (const m of mutations) {
    for (const node of m.addedNodes) {
      if (!(node instanceof HTMLElement)) continue;
      const all: HTMLElement[] = [node, ...Array.from(node.querySelectorAll('*'))] as HTMLElement[];
      for (const el of all) {
        if (!el.tagName.toLowerCase().startsWith('nldd-')) continue;
        // Wait one microtask for shadowRoot to attach if needed.
        queueMicrotask(() => {
          const sr = (el as HTMLElement & { shadowRoot: ShadowRoot | null }).shadowRoot;
          if (!sr || sr.adoptedStyleSheets.includes(nlddCursorSheet)) return;
          sr.adoptedStyleSheets = [...sr.adoptedStyleSheets, nlddCursorSheet];
        });
      }
    }
  }
});
nlddElementObserver.observe(document.body, { childList: true, subtree: true });

const app = createApp(App);
app.use(router);
app.use(VueQueryPlugin);

// Redirect to login on 401 from anywhere in the app. Skip when already on
// an unauthenticated landing route — otherwise a background 401 (e.g.
// useSettings/useAccounts firing on the unauthenticated login page) can
// race with Login.vue's own router.replace('/') after a successful submit
// and abort it, leaving the user stuck on /inloggen even though the cookie
// was set. Same applies to /account-verwijderd: the user just deleted
// their account, 401's are expected and must not bounce them away from
// the confirmation screen.
// Only bounce to login if the *current* page actually requires auth.
// Public pages (login, /account-verwijderd) explicitly omit `requiresAuth`
// so background 401's there are expected and must not navigate away.
onAuthExpired(() => {
  if (router.currentRoute.value.meta.requiresAuth) {
    router.replace({ name: 'login' });
  }
});

app.mount('#app');
