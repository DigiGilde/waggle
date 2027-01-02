"""The model of Mattermost's English index, held against the index itself.

Every row marked as the index's was read off `ts_lexize('english_stem', ...)`
on Postgres 17.
"""

from __future__ import annotations

import pytest

from waggle.english_index import STOP_WORDS, fold


@pytest.mark.parametrize(
    ("token", "folded"),
    [
        ("tafels", "tafel"),
        ("Tafels", "tafel"),
        ("werkte", "werkt"),
        ("kleine", "klein"),
        ("nieuwe", "nieuw"),
        ("luxe", "lux"),
        ("als", "al"),
        ("kans", "kan"),
        ("mens", "men"),
        ("wees", "wee"),
        ("alles", "all"),
        ("alle", "all"),
        ("onze", "onz"),
        ("categories", "categori"),
        ("categorie", "categori"),
        ("updates", "updat"),
        ("cafés", "café"),
        ("passes", "pass"),
        ("types", "type"),
        ("lies", "lie"),
        ("lied", "lie"),
        ("gebied", "gebi"),
        ("royale", "royal"),
        ("generatie", "generati"),
        ("communicatie", "communicati"),
        # Left whole.
        ("tafel", "tafel"),
        ("zes", "zes"),
        ("jas", "jas"),
        ("gas", "gas"),
        ("mes", "mes"),
        ("tes", "tes"),
        ("bus", "bus"),
        ("plus", "plus"),
        ("yes", "yes"),
        ("zee", "zee"),
        ("twee", "twee"),
        ("die", "die"),
        ("vele", "vele"),
        ("grote", "grote"),
        ("ode", "ode"),
        ("ape", "ape"),
        ("atlas", "atlas"),
        ("news", "news"),
        ("zeeën", "zeeën"),
        ("ze", "ze"),
        ("de", "de"),
    ],
)
def test_fold_is_what_the_index_makes_of_a_word(token: str, folded: str) -> None:
    assert fold(token) == folded


@pytest.mark.parametrize(
    ("word", "another"),
    [
        ("zes", "ze"),
        ("jas", "ja"),
        ("gas", "ga"),
        ("mes", "me"),
        ("tes", "te"),
        ("zee", "ze"),
        ("vele", "vel"),
        ("grote", "grot"),
    ],
)
def test_fold_keeps_apart_what_the_index_keeps_apart(word: str, another: str) -> None:
    assert fold(word) != fold(another)


@pytest.mark.parametrize(
    ("form", "folded"), [("collega's", "collega"), ("collega'", "collega"), ("bus's", "bus")]
)
def test_an_apostrophe_ending_goes_first(form: str, folded: str) -> None:
    # The index splits at the apostrophe. A form of a word comes here whole.
    assert fold(form) == folded


def test_the_steps_for_english_suffixes_are_left_out() -> None:
    # The index holds "vergad".
    assert fold("vergadering") == "vergadering"


def test_the_stop_words_are_those_of_postgres() -> None:
    assert len(STOP_WORDS) == 127
    assert {"in", "over", "of", "is", "was", "had", "me", "been"} <= STOP_WORDS
    assert not {"de", "het", "een", "van"} & STOP_WORDS
