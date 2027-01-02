"""What Mattermost's English search index does to a word.

Mattermost indexes with Postgres's `english` configuration whatever language a
message is in: it drops English stop words and stems the rest with Snowball's
English algorithm. `fold` mirrors the two steps of that algorithm that touch
Dutch forms, the final -s and the final -e, with their conditions: "tafels" is
"tafel" and "werkte" is "werkt", while "zes" is not "ze" and "zee" is not "ze".
The steps for English suffixes (-ing, -ed, -er) are left out.

Pure: no I/O.
"""

from __future__ import annotations

# Postgres's english.stop: a search word in it is ignored.
STOP_WORDS = frozenset(
    "i me my myself we our ours ourselves you your yours yourself yourselves he "  # noqa: SIM905
    "him his himself she her hers herself it its itself they them their theirs "
    "themselves what which who whom this that these those am is are was were be "
    "been being have has had having do does did doing a an the and but if or "
    "because as until while of at by for with about against between into "
    "through during before after above below to from up down in out on off over "
    "under again further then once here there when where why how all any both "
    "each few more most other some such no nor not only own same so than too "
    "very s t can will just don should now".split()
)

_VOWELS = frozenset("aeiouy")
# Words the algorithm leaves whole.
_INVARIANT = frozenset({"sky", "news", "howe", "atlas", "cosmos", "bias", "andes"})
_R1_AFTER = ("gener", "commun", "arsen")


def _region(word: str, start: int) -> int:
    """Where the part after the first consonant that follows a vowel begins."""
    for at in range(start + 1, len(word)):
        if word[at] not in _VOWELS and word[at - 1] in _VOWELS:
            return at + 1
    return len(word)


def _ends_short(word: str) -> bool:
    """`word` ends in a short syllable: consonant, vowel, consonant other than
    w, x or a y that acts as one. Or it is a vowel and a consonant."""
    if len(word) == 2:
        return word[0] in _VOWELS and word[1] not in _VOWELS
    return (
        len(word) > 2
        and word[-3] not in _VOWELS
        and word[-2] in _VOWELS
        and word[-1] not in _VOWELS
        and word[-1] not in "wxY"
    )


def fold(token: str) -> str:
    """`token` as the index holds it, as far as -s, -'s and -e go."""
    word = token.lower()
    for ending in ("'s'", "'s", "'"):
        if word.endswith(ending):
            word = word[: -len(ending)]
            break
    if len(word) <= 2 or word in _INVARIANT:
        return word
    # A y at the start or after a vowel acts as a consonant.
    letters = list(word)
    for at, letter in enumerate(letters):
        if letter == "y" and (at == 0 or letters[at - 1] in _VOWELS):
            letters[at] = "Y"
    word = "".join(letters)
    prefix = next((p for p in _R1_AFTER if word.startswith(p)), None)
    r1 = len(prefix) if prefix else _region(word, 0)
    r2 = _region(word, r1)

    if word.endswith("sses"):
        word = word[:-2]
    elif word.endswith(("ied", "ies")):
        word = word[:-2] if len(word) > 4 else word[:-1]
    elif word.endswith(("us", "ss")):
        pass
    elif word.endswith("s") and _VOWELS.intersection(word[:-2]):
        word = word[:-1]

    last = len(word) - 1
    if word.endswith("e") and (last >= r2 or (last >= r1 and not _ends_short(word[:-1]))):
        word = word[:-1]
    return word.lower()
