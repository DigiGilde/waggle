# WDR-0018: Waggle searches Mattermost live and keeps no index

- **Status**: Accepted
- **Date**: 2026-12-22

## Context

Finding an earlier message was a reason to keep opening the Mattermost app.
Mattermost's own search is weak for Dutch: it matches whole words, without
Dutch word forms, and answers at most the newest 100 hits. The obvious remedy
is an index of our own, with Dutch stemming and typo tolerance.

That index would hold the text of every message its users can read, colleagues'
messages included. Waggle promises the opposite: message content does not rest
in it ([security.md](../security.md), "Content at rest", and
[privacy.md](../privacy.md), "What Waggle does not store"). Breaking that needs
a privacy assessment first, and none has been carried out.

We measured how much of the gap needs an index, on a throwaway Mattermost
12.2.1 with synthetic posts. For 14 queries that used another form of the word
than some of the posts ("vergadering" for "vergaderingen"), Mattermost's own
search found every expected post for none of them. Widened with the right word
forms, as one "or" query to the same search, it found them all for 14 of 14,
without storing a message. The forms were written by hand by someone who knew
the answers, so that is a ceiling, not what an automatic method will reach.

## Decision

Waggle searches live, through Mattermost's `POST /posts/search` under the
user's own token, and keeps no index or copy of messages. Three things make
that search usable: filters on person, channel and period, paging by date to
get past the 100 hits, and a channel page that opens at the hit.

Word forms are not part of this step. They can be added later on the same
route.

## Consequences

- The limits of Mattermost's search are ours. It matches whole words (`notar*`
  matches a prefix), gives 100 hits per query, drops English stop words, some
  of which are Dutch words too ("of", "over", "was"), and does not search the
  text in bot attachments.
- Hits come newest first. There is no ranking by relevance. More than 100 hits
  on one day cannot all be reached without narrowing the search.
- Mattermost answers a query it could not run with an empty list. Waggle asks a
  control question to tell that from "no hits", which can cost an extra call.
- Every search depends on the Mattermost server being up and on a valid token,
  and that server sees what is searched for.
- Several servers mean one search per server, merged in the browser.
- Word forms came later, on the same route and still without an index: Waggle
  makes the other Dutch forms of a typed word by rule and asks Mattermost for
  any of them. Mattermost cannot combine "any form of this word" with "and any
  form of that one", so a search of several words costs up to four queries and
  Waggle checks the hits itself, in memory.

## Revisit when

- Expanding the query with word forms has been built and turns out not to be
  enough in practice. An index then starts with the privacy assessment, not
  with the code.
- An administrator enables a search engine on the server (Elasticsearch or
  OpenSearch). Matching, the 100-hit limit and paging then need measuring
  again.
