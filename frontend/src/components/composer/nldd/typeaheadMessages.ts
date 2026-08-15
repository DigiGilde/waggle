export type TypeaheadMode = 'mention' | 'emoji' | 'channel';

/** One source for the visible empty row and the live region announcing it. */
export function emptyMessage(
  mode: TypeaheadMode,
  hasQuery: boolean,
  mentionUnavailableHint: string | null,
): string {
  if (mode === 'emoji') return 'Geen emoji gevonden';
  if (mode === 'channel') {
    return hasQuery ? 'Geen kanalen gevonden' : 'Begin met typen om een kanaal te vinden';
  }
  // A hint means no people can be supplied at all, so typing more cannot help.
  if (mentionUnavailableHint) return mentionUnavailableHint;
  return hasQuery
    ? 'Geen personen in dit kanaal gevonden'
    : 'Begin met typen om iemand te vinden in dit kanaal';
}
