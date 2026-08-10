import type { Router } from 'vue-router';

declare module 'vue-router' {
  interface RouteMeta {
    title?: string;
    requiresAuth?: boolean;
  }
}

// SPA route changes don't touch <title>; set it like a real navigation
// would, so screen readers announce the new page (WCAG 2.4.2) and browser
// tabs read "Leeslijst - Waggle" instead of a stale title.
export function installDocumentTitle(router: Router): void {
  router.afterEach((to) => {
    const title = to.meta.title;
    document.title = title ? `${title} - Waggle` : 'Waggle';
  });
}
