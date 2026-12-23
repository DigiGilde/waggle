"""The Dutch word forms, measured on a fixed set of word families."""

from __future__ import annotations

import os
import subprocess
import sys
import unicodedata
from itertools import permutations

import pytest

from tests.unit.word_form_families import (
    ACCENTS,
    COMMON_WORK_WORDS,
    MORE_NOUNS_VERBS_ADJECTIVES,
)
from waggle.english_index import fold
from waggle.word_forms import _COMMON_FOLDS, MAX_FORMS, MIN_LENGTH, variants


def _pairs(families: str) -> list[tuple[str, str]]:
    return [
        pair for line in families.strip().splitlines() for pair in permutations(line.split(), 2)
    ]


ALL_WORDS = sorted(
    {w for f in (COMMON_WORK_WORDS, MORE_NOUNS_VERBS_ADJECTIVES, ACCENTS) for w in f.split()}
)


@pytest.mark.parametrize(
    ("families", "total", "known_misses"),
    [
        pytest.param(
            COMMON_WORK_WORDS, 226, {("ei", "eieren"), ("eieren", "ei")}, id="common-work-words"
        ),
        pytest.param(
            MORE_NOUNS_VERBS_ADJECTIVES,
            404,
            {
                ("afronden", "rondt"),
                ("rondt", "afronden"),
                ("afgerond", "rondt"),
                ("rondt", "afgerond"),
            },
            id="more-nouns-verbs-adjectives",
        ),
        pytest.param(ACCENTS, 22, set(), id="accents"),
    ],
)
def test_every_word_of_a_family_finds_the_others(
    families: str, total: int, known_misses: set[tuple[str, str]]
) -> None:
    pairs = _pairs(families)
    assert len(pairs) == total
    missed = {(typed, other) for typed, other in pairs if other not in variants(typed)}
    assert missed - known_misses == set(), "a rule change lost these pairs"
    assert known_misses - missed == set(), "found now: take these out of the known misses"


def test_never_the_word_itself_never_twice_and_never_too_many() -> None:
    for word in ALL_WORDS:
        forms = variants(word)
        assert word not in forms
        assert len(forms) == len(set(forms))
        assert len(forms) <= MAX_FORMS
        assert all(len(form) >= MIN_LENGTH for form in forms)


@pytest.mark.parametrize(
    "word",
    ["", "ei", "ok", "é", "de", "het", "worden", "één", "2026", "v2", "abc123", "a.b.c", "---"],
)
def test_no_forms_for_a_short_common_or_non_alphabetic_word(word: str) -> None:
    assert variants(word) == []


def test_no_very_common_word_as_a_form() -> None:
    # One such word in the query fills the newest 100 hits with noise.
    assert "kan" not in variants("kans")
    assert "zij" not in variants("zijde")
    assert "een" not in variants("één")


@pytest.mark.parametrize("word", [*ALL_WORDS, "kansen", "mensen", "uitje", "dansen", "wijze"])
def test_no_form_the_index_holds_as_a_very_common_word(word: str) -> None:
    # Mattermost searches "kans" as "kan". The price: kansen does not find kans.
    own = fold(word)
    asked_as = {fold(form) for form in variants(word)} - {own}
    assert asked_as & _COMMON_FOLDS == set()


@pytest.mark.parametrize(
    ("typed", "other"),
    [
        ("coordinatoren", "coördinator"),
        ("coördinatoren", "coordinator"),
        ("beeindigden", "beëindigen"),
        ("beëindigden", "beeindigen"),
    ],
)
def test_a_long_word_keeps_the_stem_of_its_other_spelling(typed: str, other: str) -> None:
    assert other in variants(typed)


@pytest.mark.parametrize(
    ("typed", "stem", "another_word"),
    [("wetten", "wet", "weten"), ("letten", "let", "leden"), ("redden", "red", "reden")],
)
def test_a_doubled_consonant_gives_its_stem_and_not_a_shorter_one(
    typed: str, stem: str, another_word: str
) -> None:
    assert stem in variants(typed)
    assert another_word not in variants(typed)
    assert "start" in variants("startte")
    assert "zetten" in variants("zette")


@pytest.mark.parametrize(
    ("word", "verb"),
    [
        ("week", "wijken"),
        ("weken", "wijken"),
        ("reden", "rijden"),
        ("leden", "lijden"),
        ("namen", "nemen"),
        ("wonen", "winnen"),
        ("lassen", "lezen"),
    ],
)
def test_a_past_tense_that_is_another_word_first_stays_out_of_its_verb(
    word: str, verb: str
) -> None:
    assert verb not in variants(word)
    assert word not in variants(verb)


def test_a_word_kept_out_of_a_verb_keeps_its_own_forms_and_the_verb_its_others() -> None:
    assert "wijk" not in variants("week")
    assert "weken" in variants("week")
    assert {"redenen", "rede"} <= set(variants("reden"))
    assert {"reed", "gereden"} <= set(variants("rijden"))
    assert {"afweek", "afgeweken"} <= set(variants("afwijken"))
    assert "lid" in variants("leden")
    assert "naam" in variants("namen")
    assert {"woon", "woont", "gewoond"} <= set(variants("wonen"))
    assert {"won", "wonnen", "gewonnen"} <= set(variants("winnen"))
    assert {"las", "lazen", "gelezen"} <= set(variants("lezen"))


@pytest.mark.parametrize(
    ("word", "others"),
    [
        ("reden", {"reed", "reeds", "gereed"}),
        ("leden", {"leed", "geleden", "lijdt"}),
        ("namen", {"nam", "neemt", "genomen"}),
        ("wonen", {"won", "wint", "gewonnen"}),
        ("lassen", {"lees", "leest", "gelezen"}),
    ],
)
def test_a_word_kept_out_of_a_verb_asks_for_none_of_its_forms(word: str, others: set[str]) -> None:
    assert others.isdisjoint(variants(word))


def test_no_form_of_a_form() -> None:
    # kans -> kan -> kant would be two steps.
    assert "kansen" in variants("kans")
    assert "kant" not in variants("kans")


@pytest.mark.parametrize("word", ["vergadering", "reünie", "geïnstalleerd", "collega's"])
def test_case_and_unicode_form_of_the_input_do_not_matter(word: str) -> None:
    forms = variants(word)
    assert forms
    assert variants(word.upper()) == forms
    assert variants(unicodedata.normalize("NFD", word)) == forms


def test_the_same_forms_in_the_same_order_in_every_process() -> None:
    # String hashing differs per process, and with it the order of a set.
    code = (
        "from waggle.word_forms import variants\n"
        "print([variants(w) for w in ('reizen', 'vergadering', 'beëindigen')])"
    )
    answers = {
        subprocess.run(  # noqa: S603 - fixed code, own interpreter
            [sys.executable, "-c", code],
            env={**os.environ, "PYTHONHASHSEED": seed, "PYTHONIOENCODING": "utf-8"},
            capture_output=True,
            check=True,
        ).stdout
        for seed in ("1", "2", "3")
    }
    assert len(answers) == 1


@pytest.mark.parametrize("word", ["pen", "ten", "ren", "zen", "den"])
def test_a_three_letter_word_on_en(word: str) -> None:
    assert word + "nen" in variants(word)


@pytest.mark.parametrize(
    ("typed", "other"),
    [
        ("virus", "virussen"),
        ("musicus", "musici"),
        ("musici", "musicus"),
        ("mailtjes", "mail"),
        ("balletje", "bal"),
        ("vergaderinkje", "vergadering"),
        ("bezems", "bezempje"),
    ],
)
def test_latin_plurals_and_diminutives(typed: str, other: str) -> None:
    assert other in variants(typed)
