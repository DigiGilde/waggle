import type { CardContentLookup } from '../api/cardContent';

/** What stands in for a card's message: it is loading, or it is not coming. */
export function cardBodyPlaceholder(lookup: CardContentLookup): string {
  if (lookup.isError) return 'Bericht kan niet worden geladen';
  if (lookup.isPaused) return 'Geen verbinding. Het bericht verschijnt zodra je weer online bent.';
  return 'Bericht laden...';
}
