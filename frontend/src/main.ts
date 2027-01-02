import { createApp } from 'vue';
import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';

// NLDD design-system (npm: @nldd/design-system): register <nldd-*> custom elements + load global styles/fonts/tokens.
// A la carte, not the `@nldd/design-system` main entry: that registers every component, and each module defines its
// tag on import, so none of it tree-shakes (WDR-0017). One subpath per used component; a subpath can define several
// tags (./menu -> nldd-menu, -item, -divider). nlddImports.test.ts guards it.
import '@nldd/design-system/activity-indicator';
import '@nldd/design-system/avatar';
import '@nldd/design-system/badge';
import '@nldd/design-system/banner';
import '@nldd/design-system/box';
import '@nldd/design-system/button';
import '@nldd/design-system/button-group';
import '@nldd/design-system/card';
import '@nldd/design-system/cell';
import '@nldd/design-system/checkbox';
import '@nldd/design-system/checkbox-field';
import '@nldd/design-system/collection';
import '@nldd/design-system/container';
import '@nldd/design-system/date-field';
import '@nldd/design-system/date-picker';
import '@nldd/design-system/divider';
import '@nldd/design-system/dropdown';
import '@nldd/design-system/file-field';
import '@nldd/design-system/form-field';
import '@nldd/design-system/form-field-row';
import '@nldd/design-system/icon';
import '@nldd/design-system/icon-button';
import '@nldd/design-system/icon-cell';
import '@nldd/design-system/image';
import '@nldd/design-system/inline-dialog';
import '@nldd/design-system/just-in-time-education';
import '@nldd/design-system/keyboard-shortcut';
import '@nldd/design-system/list';
import '@nldd/design-system/list-item';
import '@nldd/design-system/menu';
import '@nldd/design-system/modal-dialog';
import '@nldd/design-system/navigation-split-view';
import '@nldd/design-system/notification';
import '@nldd/design-system/page';
import '@nldd/design-system/password-field';
import '@nldd/design-system/popover';
import '@nldd/design-system/radio-button-field';
import '@nldd/design-system/radio-button-group';
import '@nldd/design-system/rich-text';
import '@nldd/design-system/search-field';
import '@nldd/design-system/segmented-control';
import '@nldd/design-system/sheet';
import '@nldd/design-system/shell';
import '@nldd/design-system/simple-section';
import '@nldd/design-system/skip-link';
import '@nldd/design-system/spacer';
import '@nldd/design-system/spacer-cell';
import '@nldd/design-system/status-bar';
import '@nldd/design-system/switch-field';
import '@nldd/design-system/tab-bar';
import '@nldd/design-system/table';
import '@nldd/design-system/tag';
import '@nldd/design-system/text';
import '@nldd/design-system/text-cell';
import '@nldd/design-system/text-field';
import '@nldd/design-system/time-field';
import '@nldd/design-system/title';
import '@nldd/design-system/title-cell';
import '@nldd/design-system/toggle-button';
import '@nldd/design-system/toggle-button-group';
import '@nldd/design-system/token';
import '@nldd/design-system/token-field';
import '@nldd/design-system/toolbar';
import '@nldd/design-system/tooltip';
import '@nldd/design-system/top-title-bar';
import '@nldd/design-system/validation-list';
import '@nldd/design-system/visually-hidden';
import '@nldd/design-system/window';
import '@nldd/design-system/styles';

// Local Waggle styles (reset + design tokens + base layout)
import './styles/reset.css';
import './styles/tokens.css';
import './styles/base.css';
// Shared styling for rendered Mattermost markdown (v-html output, so global).
import './styles/rendered-markdown.css';

import App from './App.vue';
import { followNavigation } from './stores/navigation';
import { useTheme } from './stores/theme';
import { onAuthExpired } from './api/client';
import { qk } from './api/hooks';
import { makeAuthGuard, rememberReturnTo } from './lib/authGuard';
import { clearMentionCache } from './lib/mentionCache';
import { clearPersonalLocalStorage, reloadWhenRestoredAfterSweep } from './lib/localTraces';
import { installDocumentTitle } from './lib/documentTitle';
import { installPageFocus } from './lib/pageFocus';
import { outboxLanding } from './lib/outboxRoute';
import { preloadEditor } from './lib/preloadEditor';
import { rememberScroll, restoreScroll } from './lib/restoreScroll';
import { mainScroller } from './lib/scrollport';
import { installStaleBundleRecovery } from './lib/staleBundle';
import { resetSearchSession } from './stores/searchSession';

const routes: RouteRecordRaw[] = [
  { path: '/inloggen', name: 'login', component: () => import('./routes/Login.vue'), meta: { title: 'Inloggen' } },
  { path: '/account-verwijderd', name: 'account-deleted', component: () => import('./routes/AccountVerwijderd.vue'), meta: { title: 'Account verwijderd' } },
  { path: '/welkom', name: 'welkom', component: () => import('./routes/Welkom.vue'), meta: { requiresAuth: true, hasMenu: false, title: 'Welkom' } },
  { path: '/nog-te-doen/:category?', name: 'nog-te-doen', component: () => import('./routes/NogTeDoen.vue'), meta: { requiresAuth: true, title: 'Nog te doen' } },
  // Static titles: the name of a sender stays out of the browser history.
  { path: '/nog-te-doen/:category/:cardId', name: 'nog-te-doen-message', component: () => import('./routes/NogTeDoen.vue'), meta: { requiresAuth: true, title: 'Bericht - Nog te doen', parent: 'nog-te-doen' } },
  { path: '/leeslijst/:category?', name: 'reading-list', component: () => import('./routes/ReadingList.vue'), meta: { requiresAuth: true, title: 'Leeslijst' } },
  { path: '/leeslijst/:category/:cardId', name: 'reading-list-message', component: () => import('./routes/ReadingList.vue'), meta: { requiresAuth: true, title: 'Bericht - Leeslijst', parent: 'reading-list' } },
  { path: '/concept-berichten', name: 'drafts', component: () => import('./routes/ConceptBerichten.vue'), meta: { requiresAuth: true, title: 'Concepten' } },
  { path: '/concept-berichten/:cardId', name: 'drafts-message', component: () => import('./routes/Bericht.vue'), meta: { requiresAuth: true, title: 'Bericht - Concepten', parent: 'drafts' } },
  { path: '/uitgaande-post', name: 'outbox', redirect: () => outboxLanding(queryClient) },
  { path: '/uitgaande-post/:category', name: 'outbox-category', component: () => import('./routes/UitgaandePost.vue'), meta: { requiresAuth: true, title: 'Uitgaande post' } },
  { path: '/uitgaande-post/:category/:cardId', name: 'outbox-message', component: () => import('./routes/UitgaandePost.vue'), meta: { requiresAuth: true, title: 'Bericht - Uitgaande post', parent: 'outbox-category' } },
  { path: '/notities', name: 'notes', component: () => import('./routes/Notities.vue'), meta: { requiresAuth: true, title: 'Notities' } },
  { path: '/notities/:cardId', name: 'notes-message', component: () => import('./routes/Bericht.vue'), meta: { requiresAuth: true, title: 'Bericht - Notities', parent: 'notes' } },
  { path: '/status', name: 'status', component: () => import('./routes/Status.vue'), meta: { requiresAuth: true, title: 'Status' } },
  // Legacy /bord URLs redirect to the task list (route was removed).
  { path: '/bord', redirect: '/nog-te-doen' },
  { path: '/instellingen', name: 'settings', component: () => import('./routes/Settings.vue'), meta: { requiresAuth: true, title: 'Instellingen' } },
  { path: '/nieuw-in-waggle', name: 'releases', component: () => import('./routes/NieuwInWaggle.vue'), meta: { requiresAuth: true, title: 'Nieuw in Waggle' } },
  { path: '/voorwaarden', name: 'terms', component: () => import('./routes/Voorwaarden.vue'), meta: { requiresAuth: true, title: 'Voorwaarden' } },
  { path: '/', name: 'postvak', component: () => import('./routes/Postvak.vue'), meta: { requiresAuth: true, title: 'Postvak' } },
  { path: '/meelezen', name: 'meelezen', component: () => import('./routes/Meelezen.vue'), meta: { requiresAuth: true, title: 'Meelezen' } },
  { path: '/zoeken', name: 'search', component: () => import('./routes/Zoeken.vue'), meta: { requiresAuth: true, title: 'Zoeken' } },
  { path: '/zoeken/:cardId', name: 'search-message', component: () => import('./routes/Bericht.vue'), meta: { requiresAuth: true, title: 'Bericht - Zoeken', parent: 'search' } },
  { path: '/kanalen', name: 'channels', component: () => import('./routes/Kanalen.vue'), meta: { requiresAuth: true, title: 'Kanalen' } },
  // Static titles: the name of a team, channel or person stays out of the browser history.
  { path: '/kanalen/:accountId/team/:team', name: 'channel-team', component: () => import('./routes/Kanalen.vue'), meta: { requiresAuth: true, title: 'Kanalen' } },
  { path: '/kanalen/:accountId/:channelId', name: 'channel', component: () => import('./routes/Kanalen.vue'), meta: { requiresAuth: true, title: 'Kanaal' } },
  { path: '/:pathMatch(.*)*', redirect: '/' },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
  // Start every navigation at the top, and return to the prior position on
  // browser back/forward. `saved` only says which of the two this is.
  async scrollBehavior(to, _from, saved): Promise<false> {
    // The channel page places itself, at its newest message.
    if (saved && to.name !== 'channel') await restoreScroll(() => router.currentRoute.value === to);
    else mainScroller().scrollTop = 0;
    return false;
  },
});

followNavigation(router);
installStaleBundleRecovery(router);

const queryClient = new QueryClient();
router.beforeEach(makeAuthGuard(() => void queryClient.invalidateQueries({ queryKey: qk.me })));

installDocumentTitle(router);
preloadEditor(router, queryClient);
rememberScroll(router);
installPageFocus(router);

// Initialize theme (reads localStorage / system preference, applies dataset.theme)
useTheme();

// Menu rows keep a pointer cursor. NLDD's nldd-menu-item shadow DOM styles the
// row as `.menu__item` (a button) with no cursor rule, so it falls back to the
// UA default; a clickable menu row should read as clickable. Buttons and
// icon-buttons are deliberately left at NLDD's default cursor - the pointer is
// for links and clickable rows, per NLDD's own convention.
// Adopt a stylesheet into every nldd-* shadow-root - cheap, no observer-per-element.
const nlddCursorSheet = new CSSStyleSheet();
nlddCursorSheet.replaceSync(`
  .menu__item { cursor: pointer; }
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
app.use(VueQueryPlugin, { queryClient });

// On 401 from a protected page, kick off the OIDC code-flow with a
// full-page redirect to /api/auth/login. When Keycloak still has its outer
// SSO cookie (e.g. an active Rijk-SSO session), it issues a new code
// silently and the user lands back in Waggle without a login prompt or
// even a click on "Inloggen". When the outer session is also gone,
// Keycloak shows its own login screen. In dev without OIDC the endpoint
// returns 501.
//
// The requiresAuth guard prevents a background 401 on public pages
// (/inloggen, /account-verwijderd) from racing with their own navigation -
// e.g. useSettings/useAccounts firing on /inloggen would otherwise abort
// Login.vue's router.replace('/') after a successful submit.
onAuthExpired(() => {
  // session gone -> drop persisted personal data
  clearMentionCache();
  clearPersonalLocalStorage();
  resetSearchSession();
  if (router.currentRoute.value.meta.requiresAuth) {
    rememberReturnTo(router.currentRoute.value.fullPath);
    window.location.href = '/api/auth/login';
  }
});
reloadWhenRestoredAfterSweep();

app.mount('#app');
