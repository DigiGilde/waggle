import type { RouteLocationNormalizedLoaded, RouteLocationRaw } from 'vue-router';

declare module 'vue-router' {
  interface RouteMeta {
    /** On the page of a message: the name of the route of the list it is in. */
    parent?: string;
  }
}

/** A message, as opened from the page with the route name `page`. */
export function messageRoute(page: string, cardId: string, category?: string): RouteLocationRaw {
  return { name: `${page}-message`, params: category ? { category, cardId } : { cardId } };
}

/** The message the page shows, or nothing on that of a list. */
export function openMessageId(route: Pick<RouteLocationNormalizedLoaded, 'params'>): string | undefined {
  const { cardId } = route.params;
  return typeof cardId === 'string' ? cardId : undefined;
}

/** The name of the page the reader is on. A message is on that of its list. */
export function pageOf(route: Pick<RouteLocationNormalizedLoaded, 'name' | 'meta'>): string {
  return route.meta.parent ?? String(route.name);
}
