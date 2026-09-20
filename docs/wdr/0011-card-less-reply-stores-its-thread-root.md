# WDR-0011: A card-less reply stores its own thread root

- **Status**: Accepted
- **Date**: 2026-08-18

## Context

`outgoing_posts` deliberately had no `root_id`. The commit that introduced
`destination` (71f6e24, "Reply in the thread or as a new message in the
channel") stated the rule: threading is resolved at send time, and only when
the row has a card. That was right, and for a card row it still is - the root
lives on the card, resolving it late keeps one source of truth, and a stored
copy could only go stale.

What it did not anticipate was a surface with no cards at all. The Postvak lets
you reply to an unread message that was never saved, and a thread reply needs a
root. The first implementation supplied one by creating a card, born completed,
purely so something could be resolved from. The product owner does not want
those cards: a reply is not an item of work, and Voltooid filled up with rows
nobody had asked for.

Scheduling is what settles it. An immediate reply can resolve its root during
the request and never store it. A scheduled reply fires hours later with no card
behind it, so there is nothing left to resolve from at fire time. Without a
stored root the runner would post the reply at channel level - not a bug the
user could see coming, and not one the row could recover from.

## Decision

`outgoing_posts` gets a nullable `root_id`, set only on a card-less row. A card
row leaves it NULL and keeps resolving from its card at send time, exactly as
before; `ck_outgoing_root_is_card_less` makes that an invariant rather than a
convention. The Postvak reply endpoints (`POST /api/mm/reply` and
`POST /api/mm/reply/scheduled`) resolve the root from the post being answered,
after the membership check, and store it. No card is created by replying, and
`card_service.create_from_post` is gone with the endpoint it was written for.

The reply's record moves from Voltooid to Uitgaande post: the immediate path
writes a `sent` row after Mattermost accepts the post, so the reply is visible
somewhere afterwards, and `root_id` is what lets the outbox show it as a reply
rather than as a loose channel message.

## Consequences

- A scheduled Postvak reply is correct at fire time without a card, which is the
  only thing that makes scheduling from the Postvak possible at all.
- One more column that can disagree with Mattermost. It is narrow: a post's root
  never changes, so a stored root cannot go stale the way a channel could. A
  deleted thread root is the one case, and it fails at send like any other
  Mattermost rejection.
- "Annuleer als de thread verandert" turned out to need no card: `root_id` names
  the conversation just as well, so the scheduled reply snapshots that thread and
  the runner compares against it. The immediate reply still refuses the flag with
  a 422 - there is nothing to abort on when the reply goes out now.
- An immediate reply now writes a row where it used to write nothing, so the
  outbox grows with ordinary use. `Wis verzonden` already covers that.
- Export and import carry `root_id`, or an imported queued reply would fire as a
  loose channel message.

## Revisit when

A check that takes its baseline from a card needs more than a thread root -
something about the card itself rather than about the conversation.
Abort-on-thread-change was the first such check and `root_id` carried it.
