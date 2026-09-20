/**
 * What a reaction is written against. Two routes, because a Postvak message has
 * no card and must not get one: reacting is the acknowledgement that leaves
 * nothing behind, so it goes through the account-scoped endpoint instead.
 */
export type ReactionTarget =
  | { kind: 'card'; cardId: string }
  | { kind: 'postvak'; accountId: string; channelId: string };

export function cardReactionTarget(cardId: string): ReactionTarget {
  return { kind: 'card', cardId };
}

export function postvakReactionTarget(accountId: string, channelId: string): ReactionTarget {
  return { kind: 'postvak', accountId, channelId };
}
