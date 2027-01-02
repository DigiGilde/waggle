import type { Target } from '../types/api';

export function queryTokens(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function haystack(t: Target): string {
  return [t.display_name, t.username, t.team_display_name].filter(Boolean).join(' ').toLowerCase();
}

export function matchesTokens(t: Target, tokens: string[]): boolean {
  const hay = haystack(t);
  return tokens.every((tok) => hay.includes(tok));
}

function atWordStart(hay: string, tok: string): boolean {
  for (let i = hay.indexOf(tok); i !== -1; i = hay.indexOf(tok, i + 1)) {
    if (i === 0 || !/[\p{L}\p{N}]/u.test(hay[i - 1])) return true;
  }
  return false;
}

function kindRank(t: Target): number {
  if (t.kind === 'person' || t.channel_type === 'D') return 0;
  if (t.channel_type === 'G') return 1;
  return 2;
}

/**
 * Orders search results by relevance: a match at the start of a word before one
 * inside a word, then 1:1 conversations and people, group conversations,
 * channels, and within those what the reader muted last. The sort is stable,
 * so recency still decides within a rank.
 */
export function rankTargets(targets: Target[], tokens: string[]): Target[] {
  if (tokens.length === 0) return targets;
  const rank = (t: Target) => {
    const hay = haystack(t);
    return (tokens.every((tok) => atWordStart(hay, tok)) ? 0 : 3) + kindRank(t);
  };
  return targets
    .map((t) => ({ t, r: rank(t) }))
    .sort((a, b) => a.r - b.r || Number(a.t.muted) - Number(b.t.muted))
    .map(({ t }) => t);
}
