import type { Reactor } from '../types/api';

// "Jij" for the current user, else the resolved name, else a neutral fallback
// that matches how messages render an unknown author.
export function reactorLabel(r: Reactor): string {
  if (r.mine) return 'Jij';
  return r.display_name || r.username || 'onbekend';
}

// Mine first (so "Jij" leads); the rest keep Mattermost's order. Stable.
export function sortReactorsMineFirst(reactors: Reactor[]): Reactor[] {
  const mine = reactors.filter((r) => r.mine);
  const rest = reactors.filter((r) => !r.mine);
  return [...mine, ...rest];
}

// Optimistic self-entry for a just-added reaction. Reuses the current user's
// MM identity when known so the real (cached) avatar shows immediately; else an
// id-less placeholder that renders initials.
export function buildSelfReactor(currentUser: Reactor | null | undefined): Reactor {
  if (currentUser && currentUser.user_id) {
    return { ...currentUser, mine: true };
  }
  return { user_id: '', display_name: '', username: '', avatar_version: 0, mine: true };
}
