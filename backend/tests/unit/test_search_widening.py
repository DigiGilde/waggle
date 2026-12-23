"""Unit tests for widening a search with the other forms of its words: how the
typed terms are split, Waggle's own check on a message, and how the answers of
several queries become one answer with one cursor."""

from __future__ import annotations

import unicodedata
from typing import Any

import pytest

from waggle.search_widening import AS_TYPED, Answer, combine, plan, tokens

FORMS = {
    "vergadering": ["vergaderingen", "vergaderde"],
    "notaris": ["notarissen"],
    "afspraak": ["afspraken", "afspraakje"],
    "besluit": ["besloten", "besluiten"],
    "collega": ["collega's", "collegae"],
    "reunie": ["reünie", "reünies"],
    "zaal": ["zalen"],
    "tafel": ["tafels", "tafeltje"],
    "been": ["benen"],
    "benen": ["been", "beentje"],
    "operatie": ["operaties"],
    "thee": ["the", "theetje"],
    "ons": ["onze"],
    "allen": ["alle"],
}


def _forms(word: str) -> list[str]:
    return FORMS.get(word.lower(), [])


def _plan(terms: str):
    return plan(terms, forms_of=_forms)


def _post(pid: str, create_at: int, message: str = "") -> tuple[str, dict[str, Any]]:
    return pid, {"id": pid, "create_at": create_at, "message": message}


def _full(start: int, message: str = "", prefix: str = "m") -> list[tuple[str, dict[str, Any]]]:
    """A hundred posts, newest first, the oldest at `start`."""
    return [_post(f"{prefix}{i}", start + i, message) for i in reversed(range(100))]


# ---------------------------------------------------------------------------
# Splitting what was typed
# ---------------------------------------------------------------------------


def test_one_word_goes_out_with_its_forms_behind_it():
    p = _plan("Vergadering")

    assert p.single
    assert [w.text for w in p.widened] == ["Vergadering"]
    assert p.any_of(p.widened[0]) == "Vergadering vergaderingen vergaderde"


def test_the_real_rules_are_the_default():
    p = plan("vergadering")

    assert p.single
    assert p.any_of(p.widened[0]).split()[0] == "vergadering"
    assert "vergaderingen" in p.any_of(p.widened[0]).split()


@pytest.mark.parametrize(
    ("terms", "flags"),
    [
        ("from:sam vergadering", "from:sam"),
        ("vergadering IN:abc after:2025-01-01", "IN:abc after:2025-01-01"),
        ("in: ontw vergadering from: @noor", "in: ontw from: @noor"),
        ('from: "noor de wit" vergadering', 'from: "noor de wit"'),
        ("vergadering ext:pdf on:2025-05-10", "ext:pdf on:2025-05-10"),
        ("vergadering in:", "in:"),
    ],
)
def test_the_typed_flags_follow_the_words_as_typed(terms, flags):
    p = _plan(terms)

    assert p.single
    assert p.any_of(p.widened[0]) == f"vergadering vergaderingen vergaderde {flags}"


def test_a_flag_without_a_value_takes_the_next_piece():
    assert _plan("in: vergadering") is AS_TYPED
    assert _plan('from: "een zin" notaris').single


@pytest.mark.parametrize(
    "terms",
    [
        "vergader*",
        "vergadering #zomer",
        "vergadering @sam",
        "vergadering -in:abc",
        "vergadering -from: sam",
        'vergadering -"zaal 3"',
        "vergadering woo-verzoek",
        "vergadering 10.24",
        "vergadering collega's",
        "vergadering a_b",
        "vergadering -",
        "vergadering login:x",
        "vergadering op:",
        '"vergadering',
        'vergadering "zaal 3',
        # Mattermost reads the minus with the phrase: in:abc and -"zaal 3".
        'in:abc-"zaal 3" vergadering',
        'vergadering-"zaal 3"',
        "",
    ],
)
def test_a_piece_that_cannot_be_widened_leaves_the_search_as_typed(terms):
    assert _plan(terms) is AS_TYPED


@pytest.mark.parametrize(
    "terms", ['"vergadering"', '"vergadering" "notaris"', "de 3 zoiets", "-zaal"]
)
def test_a_search_without_a_word_that_has_forms_stays_as_typed(terms):
    assert _plan(terms) is AS_TYPED


def test_a_quote_glued_to_a_flag_without_a_minus_still_widens():
    p = _plan('in:abc"zaal 3" vergadering')

    assert p.flags == ("in:abc",)
    assert p.phrases == (("zaal", "3"),)


@pytest.mark.parametrize(
    ("terms", "message"),
    [
        ("vergadering in januari", "De vergaderingen van januari"),
        ("Vergadering IN januari", "De vergaderingen van januari"),
        ("vergadering over", "De vergaderingen zijn klaar"),
        ("vergadering -in", "De vergaderingen in mei"),
    ],
)
def test_a_word_mattermost_ignores_decides_nothing(terms, message):
    assert _plan(terms).matches(message)


def test_next_to_an_ignored_word_one_word_is_still_one_word():
    p = _plan("vergadering over")

    assert p.single
    assert [w.text for w in p.words] == ["vergadering"]


def test_an_ignored_word_keeps_its_forms_only_when_it_stands_alone():
    alone = _plan("been")

    assert alone.single
    assert alone.any_of(alone.widened[0]) == "been benen"
    assert [w.text for w in _plan("been vergadering").words] == ["vergadering"]


@pytest.mark.parametrize("terms", ["over", "been in", 'been "zaal 3"', "been -zaal"])
def test_ignored_words_without_a_single_one_to_widen_stay_as_typed(terms):
    assert _plan(terms) is AS_TYPED


def test_a_form_the_index_ignores_is_not_asked_for():
    p = _plan("thee")

    assert p.any_of(p.widened[0]) == "thee theetje"


@pytest.mark.parametrize(
    ("terms", "message"),
    [
        # The index holds "ons" as "on" and "alle" as "all", and no literal on or all.
        ("ons vergadering", "De vergaderingen zijn on hold"),
        ("alle vergadering", "All hands: de vergaderingen zijn verplaatst"),
        ("thee afspraak", "Afspraken for the team"),
        # No query for benen answers this one, so the cursor could not vouch for it.
        ("benen operatie", "been operaties"),
    ],
)
def test_a_word_the_index_ignores_in_a_message_is_not_a_typed_word(terms, message):
    assert not _plan(terms).matches(message)


@pytest.mark.parametrize(
    ("terms", "message"),
    [
        ("vergadering -ons", "De vergaderingen zijn on hold"),
        ("vergadering -alle", "All hands: de vergaderingen zijn verplaatst"),
    ],
)
def test_a_word_the_index_ignores_in_a_message_is_not_an_excluded_word(terms, message):
    assert _plan(terms).matches(message)


@pytest.mark.parametrize(
    ("terms", "message"),
    [
        ('vergadering "ons"', "De vergaderingen zijn on hold"),
        ('vergadering "alle"', "All hands: de vergaderingen zijn verplaatst"),
        ('vergadering "ons team"', "De vergaderingen: on team level"),
    ],
)
def test_a_word_the_index_ignores_in_a_message_is_not_a_quoted_word(terms, message):
    assert not _plan(terms).matches(message)


@pytest.mark.parametrize(
    ("terms", "message"),
    [
        ('vergadering "on hold"', "De vergaderingen zijn on hold"),
        ('vergadering "ons"', "De vergaderingen van ons"),
        ('vergadering "alle hens"', "Alle hens aan dek bij de vergaderingen"),
    ],
)
def test_a_quoted_word_is_read_as_written(terms, message):
    assert _plan(terms).matches(message)


def test_a_word_the_index_ignores_in_a_message_is_not_the_word_as_typed():
    p = _plan("ons")

    assert p.as_typed("Ons overleg")
    assert not p.as_typed("On hold: onze vergadering")


def test_a_search_for_one_ignored_word_reads_it_in_a_message():
    p = _plan("been")

    assert p.as_typed("Mijn benen, been there")
    assert not p.as_typed("Mijn benen")


def test_also_found_names_no_word_the_index_ignores():
    assert _plan("allen").also_found(["All hands for allen", "Alle hens"]) == ["alle"]


def test_as_typed_widens_nothing():
    assert AS_TYPED.widened == ()
    assert not AS_TYPED.single
    assert AS_TYPED.also_found(["vergaderingen"]) == []


def test_a_phrase_or_an_excluded_word_makes_it_more_than_one_word():
    assert not _plan('vergadering "zaal 3"').single
    assert not _plan("vergadering -zaal").single
    assert not _plan("vergadering notaris").single
    assert not _plan("vergadering 2025").single
    # A phrase without a word in it asks for nothing.
    assert _plan('vergadering ""').single
    assert _plan('vergadering "..."').single


def test_a_quoted_word_gets_no_forms():
    p = _plan('"vergadering" notaris')

    assert [w.text for w in p.widened] == ["notaris"]
    assert p.matches("De notaris komt naar de vergadering")
    assert not p.matches("De notaris komt naar de vergaderingen")


def test_at_most_three_words_are_widened_the_longest_first():
    p = _plan("zaal notaris tafel vergadering afspraak")

    assert [w.text for w in p.widened] == ["vergadering", "afspraak", "notaris"]
    assert [w.text for w in p.words] == ["zaal", "notaris", "tafel", "vergadering", "afspraak"]


def test_words_of_one_length_keep_the_typed_order_and_a_word_without_forms_is_not_asked():
    assert [w.text for w in _plan("besluit iets notaris").widened] == ["besluit", "notaris"]
    assert [w.text for w in _plan("notaris overigens besluit").widened] == ["notaris", "besluit"]


def test_a_word_typed_twice_counts_once():
    p = _plan("Vergadering vergadering")

    assert p.single
    assert len(p.words) == 1


def test_an_unnormalised_word_is_the_same_word():
    nfd = unicodedata.normalize("NFD", "reünie")
    p = plan(f"reünie {nfd}", forms_of=lambda word: ["reunie"])

    assert p.single
    assert p.matches("de reunie")
    assert p.as_typed(f"de {nfd}")


# ---------------------------------------------------------------------------
# Tokens and folding
# ---------------------------------------------------------------------------


def test_a_message_is_split_in_lower_case_words():
    nfd = unicodedata.normalize("NFD", "Reünie")

    assert tokens(f"De {nfd} van_de collega's: 10.24, woo-verzoek!") == [
        "de",
        "reünie",
        "van",
        "de",
        "collega",
        "s",
        "10",
        "24",
        "woo",
        "verzoek",
    ]


# ---------------------------------------------------------------------------
# Waggle's own check
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("message", "kept"),
    [
        ("De notaris heeft de afspraak bevestigd", True),
        ("Twee notarissen, drie AFSPRAKEN.", True),
        ("Het afspraakje bij de notaris's kantoor", True),
        ("De notaris belt terug", False),
        ("Afspraken zijn er genoeg", False),
        ("De notarisklerk maakt een afspraak", False),
        ("", False),
    ],
)
def test_every_word_has_to_be_there_as_itself_or_as_a_form(message, kept):
    assert _plan("notaris afspraak").matches(message) is kept


def test_a_short_word_is_not_its_shorter_neighbour():
    p = _plan("zes vergadering")

    assert p.matches("Zes vergaderingen gepland")
    assert not p.matches("Ze hebben vergaderingen gepland")


def test_a_word_without_forms_has_to_be_there_too():
    p = _plan("notaris 2025")

    assert p.matches("De notarissen van 2025")
    assert not p.matches("De notarissen van 2024")


@pytest.mark.parametrize(
    ("message", "kept"),
    [
        ("De collega's werkten aan tafels", True),
        ("Een collega werkte aan de tafel", True),
        ("De collegae hebben een tafeltje", True),
        ("De collegas en de tafele", True),
        ("Het college aan tafel", False),
    ],
)
def test_words_count_as_the_same_when_their_folds_are_equal(message, kept):
    assert _plan("collega tafel").matches(message) is kept


@pytest.mark.parametrize(
    ("message", "kept"),
    [
        ("De vergadering is aan de nieuwe tafel vandaag", True),
        ("Vergaderingen aan Nieuwe Tafels.", True),
        ("De vergadering is aan de nieuwe ronde tafel", False),
        ("Aan tafel een nieuwe vergadering", False),
        ("De vergadering is nieuwe", False),
        # A phrase gets no forms.
        ("De vergadering heeft nieuwe tafeltjes", False),
        # Nor does it start or end inside a word.
        ("De vergadering aan de vernieuwe tafel", False),
        ("De vergadering met een nieuwe tafelaar", False),
    ],
)
def test_a_phrase_has_to_stand_together(message, kept):
    assert _plan('vergadering "nieuwe tafel"').matches(message) is kept


@pytest.mark.parametrize(
    ("message", "kept"),
    [
        ("De vergaderingen gaan door", True),
        ("De vergaderingen in de zaal gaan door", False),
        ("De vergaderingen in de zalen gaan door", True),
        ("De vergaderingen in de zaals gaan door", False),
    ],
)
def test_an_excluded_word_rules_a_message_out(message, kept):
    assert _plan("vergadering -Zaal").matches(message) is kept


@pytest.mark.parametrize(
    ("message", "typed"),
    [
        ("De vergadering begint", True),
        ("VERGADERING!", True),
        ("De vergaderings begint", True),
        ("De vergaderingen beginnen", False),
        ("We vergaderde lang", False),
    ],
)
def test_a_message_holds_the_word_as_typed_when_a_token_folds_to_it(message, typed):
    assert _plan("vergadering").as_typed(message) is typed


# ---------------------------------------------------------------------------
# Also found
# ---------------------------------------------------------------------------


def test_also_found_names_the_other_forms_most_hits_first():
    p = _plan("vergadering notaris")

    found = p.also_found(
        [
            "De notaris en de Notarissen op de vergadering",
            "Vergaderingen, vergaderingen en nog eens VERGADERINGEN",
            "De notarissen vergaderde",
            "Notarissen bij de vergaderingen",
        ]
    )

    assert found == ["notarissen", "vergaderingen", "vergaderde"]


def test_also_found_leaves_out_what_folds_to_a_typed_word():
    p = _plan("besluit besluiten tafel")

    assert p.also_found(["besluiten besloten tafels tafeltje besluite"]) == ["besloten", "tafeltje"]


def test_also_found_keeps_the_first_seen_order_among_equals_and_stops_at_eight():
    forms = [f"vorm{chr(97 + i)}" for i in range(10)]
    p = plan("woord", forms_of=lambda word: forms)

    found = p.also_found([" ".join(reversed(forms)), "vormc"])

    assert found == ["vormc", *reversed([f for f in forms if f != "vormc"])][:8]
    assert len(found) == 8


# ---------------------------------------------------------------------------
# One answer out of several
# ---------------------------------------------------------------------------


def test_a_search_as_typed_is_its_one_answer():
    posts = [_post("b", 2_000), _post("c", 2_000), _post("a", 1_000)]

    hits, cursor = combine(AS_TYPED, Answer(posts, capped=False), [])

    assert [(h.post_id, h.exact) for h in hits] == [("b", True), ("c", True), ("a", True)]
    assert cursor is None


def test_a_capped_search_as_typed_reaches_its_oldest_post():
    posts = _full(5_000)

    hits, cursor = combine(AS_TYPED, Answer(posts, capped=True), [])

    assert len(hits) == 100
    assert cursor == 5_000


def test_one_word_keeps_all_its_query_answered_and_says_which_hold_it_as_typed():
    answer = Answer(
        [
            _post("c", 3_000, "Twee vergaderingen"),
            _post("b", 2_000, "De vergadering"),
            _post("a", 1_000, "Iets wat alleen Mattermost begrijpt"),
        ],
        capped=False,
    )

    hits, cursor = combine(_plan("vergadering"), None, [answer])

    assert [(h.post_id, h.exact) for h in hits] == [("c", False), ("b", True), ("a", False)]
    assert cursor is None


def test_one_capped_word_reaches_its_oldest_post():
    hits, cursor = combine(_plan("vergadering"), None, [Answer(_full(7_000), capped=True)])

    assert len(hits) == 100
    assert cursor == 7_000


def test_a_hit_only_a_form_brought_is_kept_when_the_check_passes():
    p = _plan("notaris afspraak")
    exact = Answer([_post("e", 5_000, "notaris afspraak")], capped=False)
    notaris = Answer(
        [
            _post("n1", 6_000, "De notarissen maken afspraken"),
            _post("e", 5_000, "notaris afspraak"),
            _post("n2", 4_000, "De notarissen bellen"),
        ],
        capped=False,
    )
    afspraak = Answer(
        [
            _post("a1", 7_000, "Afspraken zonder de ander"),
            _post("n1", 6_000, "De notarissen maken afspraken"),
            _post("e", 5_000, "notaris afspraak"),
            _post("a2", 3_000, "Het afspraakje met de notaris"),
        ],
        capped=False,
    )

    hits, cursor = combine(p, exact, [notaris, afspraak])

    assert [(h.post_id, h.exact) for h in hits] == [("n1", False), ("e", True), ("a2", False)]
    assert cursor is None


def test_a_hit_of_the_exact_query_is_kept_whatever_the_check_says():
    p = _plan("notaris afspraak")
    exact = Answer([_post("e", 5_000, "Iets wat alleen Mattermost begrijpt")], capped=False)

    hits, _ = combine(p, exact, [Answer([], capped=False), Answer([], capped=False)])

    assert [(h.post_id, h.exact) for h in hits] == [("e", True)]


def test_hits_of_one_moment_keep_the_order_they_came_in():
    p = _plan("notaris afspraak")
    exact = Answer([_post("b", 2_000, "x"), _post("a", 2_000, "x")], capped=False)
    forms = Answer(
        [_post("d", 3_000, "notarissen afspraken"), _post("c", 2_000, "notarissen afspraken")],
        capped=False,
    )

    hits, _ = combine(p, exact, [forms, forms])

    assert [h.post_id for h in hits] == ["d", "b", "a", "c"]


def test_the_cursor_is_the_newer_of_what_the_exact_query_and_the_forms_reach():
    """The exact query is rarer and reaches further back than the forms do. What
    it found beyond their reach waits for the next page: between the two
    edges the forms are not known yet."""
    p = _plan("notaris afspraak")
    both = "notaris afspraak"
    exact = Answer(_full(1_000, both, "e"), capped=True)
    common = Answer(_full(8_000, "notarissen afspraken", "c"), capped=True)
    rarer = Answer(_full(4_000, "notarissen afspraken", "r"), capped=True)

    hits, cursor = combine(p, exact, [common, rarer])

    assert cursor == 4_000
    assert min(h.post["create_at"] for h in hits) == 4_000
    # e3 sits at 1_003, beyond the reach of the forms, and e99 at 1_099 too.
    assert not any(h.post_id.startswith("e") for h in hits)
    assert sum(h.post_id.startswith("r") for h in hits) == 100
    assert sum(h.post_id.startswith("c") for h in hits) == 100
    assert [h.post["create_at"] for h in hits] == sorted(
        (h.post["create_at"] for h in hits), reverse=True
    )


def test_the_forms_reach_as_far_as_the_query_that_reaches_furthest():
    p = _plan("notaris afspraak")
    exact = Answer([], capped=False)
    common = Answer(_full(8_000, "notarissen afspraken", "c"), capped=True)
    rarer = Answer(_full(4_000, "afspraken", "r"), capped=True)

    hits, cursor = combine(p, exact, [common, rarer])

    assert cursor == 4_000
    assert len(hits) == 100


def test_one_form_query_that_is_not_capped_makes_the_forms_complete():
    p = _plan("notaris afspraak")
    exact = Answer([_post("e", 500, "notaris afspraak")], capped=False)
    common = Answer(_full(8_000, "notarissen afspraken", "c"), capped=True)
    rare = Answer([_post("r", 100, "notarissen afspraken")], capped=False)

    hits, cursor = combine(p, exact, [common, rare])

    assert cursor is None
    assert [h.post_id for h in hits[-2:]] == ["e", "r"]
    assert len(hits) == 102


def test_a_capped_exact_query_bounds_complete_forms():
    p = _plan("notaris afspraak")
    exact = Answer(_full(5_000, "notaris afspraak", "e"), capped=True)
    rare = Answer(
        [_post("new", 9_000, "notarissen afspraken"), _post("old", 100, "notarissen afspraken")],
        capped=False,
    )

    hits, cursor = combine(p, exact, [rare, rare])

    assert cursor == 5_000
    assert hits[0].post_id == "new"
    assert "old" not in [h.post_id for h in hits]
    assert len(hits) == 101


def test_a_capped_exact_query_that_reaches_less_far_than_the_forms_sets_the_cursor():
    p = _plan("notaris afspraak")
    exact = Answer(_full(6_000, "notaris afspraak", "e"), capped=True)
    forms = Answer(_full(2_000, "notarissen afspraken", "f"), capped=True)

    hits, cursor = combine(p, exact, [forms, forms])

    assert cursor == 6_000
    assert min(h.post["create_at"] for h in hits) == 6_000


def test_the_edge_counts_posts_the_check_drops():
    p = _plan("notaris afspraak")
    exact = Answer([], capped=False)
    forms = Answer(_full(3_000, "alleen notarissen", "f"), capped=True)

    hits, cursor = combine(p, exact, [forms, forms])

    assert hits == []
    assert cursor == 3_000
