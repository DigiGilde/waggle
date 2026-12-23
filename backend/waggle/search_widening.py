"""Widen a search with the other Dutch forms of its words.

Mattermost's index is English, so "vergadering" does not find "vergaderingen".
A typed word goes out once more with its forms, any of which may match, and
what comes back is held against the whole search here: Mattermost cannot ask
for any form of one word and any form of another in one query.

Pure: no I/O. The words stay in the values this returns, nothing here logs.
"""

from __future__ import annotations

import re
import unicodedata
from collections import Counter
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from itertools import islice
from typing import Any, NamedTuple

from .coercion import as_int, as_str
from .english_index import STOP_WORDS, fold
from .word_forms import variants

MAX_WIDENED_WORDS = 3
MAX_ALSO_FOUND = 8

# The pieces Mattermost splits a search into. A minus right before a quote
# belongs to that phrase, not to the word it is glued to.
_PIECE_RE = re.compile(r'-?"[^"]*"|(?:(?!-")[^\s"])+')
_FLAG_RE = re.compile(r"(-?)(?:from|channel|in|before|after|on|ext):(.*)", re.IGNORECASE)
_TOKEN_RE = re.compile(r"[^\W_]+")

Post = tuple[str, dict[str, Any]]


def tokens(text: str) -> list[str]:
    """The words of `text`, lower-cased."""
    return _TOKEN_RE.findall(unicodedata.normalize("NFC", text).lower())


def _in_phrase(token: str) -> str:
    """The fold of a word of a phrase. One the index ignores stands for itself
    alone: a token holds no underscore, so no fold equals it."""
    return f"{token}_" if token in STOP_WORDS else fold(token)


@dataclass(frozen=True)
class Word:
    text: str
    forms: tuple[str, ...]
    # The fold of the word itself, and those of the word and its forms.
    own: str
    folds: frozenset[str]


@dataclass(frozen=True)
class Plan:
    """What a search has to match, and which of its words get forms."""

    words: tuple[Word, ...] = ()
    # Each a run of words, as `_in_phrase` holds them, that have to follow one another.
    phrases: tuple[tuple[str, ...], ...] = ()
    excluded: frozenset[str] = frozenset()
    flags: tuple[str, ...] = ()

    @property
    def widened(self) -> tuple[Word, ...]:
        """The words asked with their forms, the longest first: a longer word
        is rarer, so its answer reaches further back."""
        with_forms = [word for word in self.words if word.forms]
        return tuple(sorted(with_forms, key=lambda word: -len(word.text))[:MAX_WIDENED_WORDS])

    @property
    def single(self) -> bool:
        """One word and nothing else to match: what any of its forms finds is
        the answer, without a check."""
        return len(self.words) == 1 and not self.phrases and not self.excluded

    def any_of(self, word: Word) -> str:
        """The words of the query that asks for any form of `word`."""
        return " ".join([word.text, *word.forms, *self.flags])

    def _held(self, found: list[str]) -> list[str]:
        """The words of a message the index holds: it leaves out the ones it
        ignores. One that was typed stays, which is the search for it alone."""
        typed = {word.text.lower() for word in self.words}
        return [token for token in found if token not in STOP_WORDS or token in typed]

    def matches(self, message: str) -> bool:
        """Every word is there as itself or as a form, every phrase is, and no
        excluded word."""
        found = tokens(message)
        present = frozenset(map(fold, self._held(found)))
        if not all(word.folds & present for word in self.words) or self.excluded & present:
            return False
        # Folds hold no space, so a phrase stands in the joined text or not at all.
        text = f" {' '.join(map(_in_phrase, found))} "
        return all(f" {' '.join(phrase)} " in text for phrase in self.phrases)

    def as_typed(self, message: str) -> bool:
        """Every word is there as it was typed."""
        present = set(map(fold, self._held(tokens(message))))
        return all(word.own in present for word in self.words)

    def also_found(self, messages: Iterable[str]) -> list[str]:
        """The forms `messages` were found on that are not a typed word, as
        written, the one in the most messages first."""
        typed = {word.own for word in self.words}
        forms = {f for word in self.words for f in word.folds} - typed
        counts: Counter[str] = Counter()
        for message in messages:
            # Once per message, and a dict so equal counts keep the order read.
            held = self._held(tokens(message))
            counts.update(dict.fromkeys((t for t in held if fold(t) in forms), 1))
        return [token for token, _ in counts.most_common(MAX_ALSO_FOUND)]


AS_TYPED = Plan()


def plan(terms: str, forms_of: Callable[[str], list[str]] = variants) -> Plan:
    """How to widen `terms`, or `AS_TYPED` when they hold something forms
    cannot be asked next to (a prefix, a hashtag, a negated flag or phrase, a
    word with punctuation in it) or no word that has forms.

    A word Mattermost ignores is left out, so it decides nothing here either;
    alone it keeps its forms, which the index does hold: been finds benen."""
    if terms.count('"') % 2:
        # A quote left open: what it was meant to hold is not known.
        return AS_TYPED
    words: dict[str, Word] = {}
    ignored: dict[str, Word] = {}
    phrases: list[tuple[str, ...]] = []
    excluded: set[str] = set()
    flags: list[str] = []
    pieces = iter(_PIECE_RE.findall(unicodedata.normalize("NFC", terms)))
    for piece in pieces:
        flag = _FLAG_RE.fullmatch(piece)
        if flag:
            if flag[1]:
                return AS_TYPED
            flags.append(piece)
            if not flag[2]:
                # Mattermost hands a flag without a value the next piece.
                flags += islice(pieces, 1)
        elif piece.startswith('"'):
            phrases.append(tuple(map(_in_phrase, tokens(piece))))
        elif _TOKEN_RE.fullmatch(piece):
            kind = ignored if piece.lower() in STOP_WORDS else words
            if piece.lower() not in kind:
                forms = tuple(f for f in forms_of(piece) if f not in STOP_WORDS)
                folds = frozenset(map(fold, (piece, *forms)))
                kind[piece.lower()] = Word(piece, forms, fold(piece), folds)
        elif piece.startswith("-") and _TOKEN_RE.fullmatch(piece, 1):
            if piece[1:].lower() not in STOP_WORDS:
                excluded.add(fold(piece[1:]))
        else:
            return AS_TYPED
    if not words and len(ignored) == 1 and not phrases and not excluded:
        words = ignored
    if not any(word.forms for word in words.values()):
        return AS_TYPED
    return Plan(
        tuple(words.values()), tuple(p for p in phrases if p), frozenset(excluded), tuple(flags)
    )


class Answer(NamedTuple):
    """What one query answered, newest first, and whether Mattermost gave as
    many hits as it ever does."""

    posts: list[Post]
    capped: bool


class Hit(NamedTuple):
    post_id: str
    post: dict[str, Any]
    # It holds every word as typed, not only as another form.
    exact: bool


def _created(post: dict[str, Any]) -> int:
    return as_int(post.get("create_at"))


def _edge(answer: Answer) -> int:
    return min(_created(post) for _, post in answer.posts)


def _reach(exact: Answer | None, any_of: Sequence[Answer]) -> int | None:
    """The moment down to which the answers together hold every hit, None when
    they hold them all.

    A message that matches the whole search holds a form of every word, so it
    is in the answer of each query for forms that reaches that far: the forms
    are complete down to the oldest of those edges, and altogether when one of
    them is not capped. The whole is complete where both the forms and the
    exact query are.

    Except a word the index does not hold on its own (a/b, a.b, /a, <a>, in a
    URL): the check reads it and no query for it finds it, so such a hit can
    be missing.
    """
    edges: list[int] = []
    if exact is not None and exact.capped:
        edges.append(_edge(exact))
    if any_of and all(answer.capped for answer in any_of):
        edges.append(min(map(_edge, any_of)))
    return max(edges, default=None)


def combine(
    plan: Plan, exact: Answer | None, any_of: Sequence[Answer]
) -> tuple[list[Hit], int | None]:
    """The hits of one answer, newest first, and the `create_at` they are
    complete down to: where an older search picks up. None when this is all.

    `exact` answers the search as typed, `any_of` the queries for the forms of
    `plan.widened`. Without `exact` it is one word, and all its query answered
    is kept. With it, a hit only the forms brought has to pass the check, and
    what is older than the cursor waits for the search that starts there.
    """
    if exact is None:
        hits = [
            Hit(pid, post, plan.as_typed(as_str(post.get("message"))))
            for pid, post in any_of[0].posts
        ]
    else:
        hits = [Hit(pid, post, True) for pid, post in exact.posts]
        typed = {pid for pid, _ in exact.posts}
        others = {pid: post for answer in any_of for pid, post in answer.posts if pid not in typed}
        extra = [
            Hit(pid, post, False)
            for pid, post in others.items()
            if plan.matches(as_str(post.get("message")))
        ]
        if extra:
            # Stable, so posts of one moment keep Mattermost's order.
            hits = sorted([*hits, *extra], key=lambda hit: -_created(hit.post))
    cursor = _reach(exact, any_of)
    if cursor is not None:
        hits = [hit for hit in hits if _created(hit.post) >= cursor]
    return hits, cursor
