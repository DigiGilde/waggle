import type { Router } from 'vue-router';

declare module 'vue-router' {
  interface RouteMeta {
    title?: string;
    requiresAuth?: boolean;
  }
}

export function setDocumentTitle(title?: string): void {
  document.title = title ? `${title} - Waggle` : 'Waggle';
}

// SPA route changes don't touch <title>; set it like a real navigation
// would, so screen readers announce the new page (WCAG 2.4.2) and browser
// tabs read "Leeslijst - Waggle" instead of a stale title.
export function installDocumentTitle(router: Router): void {
  router.afterEach((to) => setDocumentTitle(to.meta.title));
}
