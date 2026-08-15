# WDR-0007: A card-bound outgoing post derives its route from its card

- **Status**: Accepted
- **Date**: 2026-08-16

## Context

A channel-destined queued reply used to snapshot a `channel_id` onto the
`outgoing_posts` row at scheduling time, the same way a thread-destined row has
always resolved its target late, from the card, at fire time. The two paths
disagreed for no reason: one trusted the card, the other trusted a copy made
earlier. The snapshot also opened a redirect: an imported bundle could carry a
`channel_id` that disagreed with the card it was attached to, and nothing
stopped a queued post from firing at that mismatched channel.

## Decision

A card-bound row (`card_id` is set) always derives its channel from
`card.source_data["channel_id"]` at send time, never from a column on the row
itself. `channel_id` on `outgoing_posts` is now only for a card-less
new-message row. This removes the redirect bug class along with the code that
had to guard against it: about 236 lines across the model, the migration, the
runner, import/export and their tests.

This trades a stored value for a dependency: the resolution is only correct if
a card's channel is effectively write-once. Nothing in the schema enforces
that; it holds today because every writer of `source_data` (sync on card
creation, import of new cards) never rewrites `channel_id` on an existing card.

## Consequences

- One resolution path for both destinations, instead of two that could drift.
- No channel value to import, export or validate against its card - an entire
  class of "row and card disagree" bugs is gone with the code that handled it.
- The card's channel must stay write-once for the life of the row. A future
  re-sync that refreshes channel metadata on an existing card would silently
  redirect every queued channel-destined post for that card, and nothing would
  warn about it beyond the comment at the resolution site
  (`scheduled_runner.py`, where `channel_id` is read off the card).

## Revisit when

A sync path starts refreshing channel metadata (or any `source_data` field the
runner reads) on an *existing* card rather than only writing it at creation.
At that point the write-once assumption breaks and the route needs either a
guard against redirect or a return to snapshotting.
