"""Dutch word forms by rule, for a search that asks for any of them.

It over-generates on purpose: a form nobody wrote finds nothing, while a form
that is missing hides a message. What it never does is take a form of a form:
one step from the typed word to a stem, one from the stem to its forms.
Chaining is where false friends come from (kans -> kan -> kant).
"""

from __future__ import annotations

import unicodedata
from functools import cache

from .english_index import fold

MIN_LENGTH = 3
MAX_FORMS = 150

_VOWELS = frozenset("aeiouy")
_LONG = {"a": "aa", "e": "ee", "o": "oo", "u": "uu"}
_DIAERESIS = {"e": "ë", "i": "ï", "u": "ü", "o": "ö", "a": "ä"}

# Too common to widen, and never worth adding to someone else's search.
_COMMON = frozenset(
    "de het een en van in op te dat die is voor met zijn was als aan er maar om ook dan nog wel "  # noqa: SIM905
    "niet bij uit naar door over tot of we wij ik je jij hij zij ze u men dit deze had heb heeft "
    "hebben word wordt worden kan kon zal zou moet mag wil wat wie waar hoe nu al zo toch dus want "
    "omdat na geen meer veel heel alle alles iets niets ons onze mijn jouw hun haar hem mij me ben "
    "bent waren werd werden zullen kunnen moeten mogen willen daar hier er eens even weer".split()
)
# Mattermost's index holds "kans" as "kan", so that form asks for the common word.
_COMMON_FOLDS = frozenset(map(fold, _COMMON))
# A past tense, or what is spelled like one, that is another word first: a week
# is not wijken, wonen not winnen.
_OTHER_WORD_FIRST = frozenset({"week", "weken", "reden", "leden", "namen", "wonen", "lassen"})
# The spelling rule gives these a stem that is the past tense they are kept out of.
_NOT_ITS_STEM = frozenset({("reden", "reed"), ("leden", "leed")})

# Infinitive, past singular, participle, and the present forms where the
# spelling rule does not give them.
_STRONG: tuple[tuple[str, ...], ...] = (
    ("bedriegen", "bedroog", "bedrogen"),
    ("beginnen", "begon", "begonnen"),
    ("bergen", "borg", "geborgen"),
    ("bevelen", "beval", "bevolen"),
    ("bewegen", "bewoog", "bewogen"),
    ("bidden", "bad", "gebeden"),
    ("bieden", "bood", "geboden"),
    ("bijten", "beet", "gebeten"),
    ("binden", "bond", "gebonden"),
    ("blijken", "bleek", "gebleken"),
    ("blijven", "bleef", "gebleven"),
    ("breken", "brak", "gebroken"),
    ("brengen", "bracht", "gebracht"),
    ("buigen", "boog", "gebogen"),
    ("denken", "dacht", "gedacht"),
    ("doen", "deed", "gedaan", "doe doet"),
    ("dragen", "droeg", "gedragen"),
    ("drijven", "dreef", "gedreven"),
    ("dringen", "drong", "gedrongen"),
    ("drinken", "dronk", "gedronken"),
    ("duiken", "dook", "gedoken"),
    ("dwingen", "dwong", "gedwongen"),
    ("eten", "at", "gegeten"),
    ("gaan", "ging", "gegaan", "ga gaat"),
    ("gelden", "gold", "gegolden"),
    ("genezen", "genas", "genezen"),
    ("genieten", "genoot", "genoten"),
    ("geven", "gaf", "gegeven"),
    ("gieten", "goot", "gegoten"),
    ("glijden", "gleed", "gegleden"),
    ("graven", "groef", "gegraven"),
    ("grijpen", "greep", "gegrepen"),
    ("hangen", "hing", "gehangen"),
    ("helpen", "hielp", "geholpen"),
    ("houden", "hield", "gehouden"),
    ("kiezen", "koos", "gekozen"),
    ("kijken", "keek", "gekeken"),
    ("klimmen", "klom", "geklommen"),
    ("klinken", "klonk", "geklonken"),
    ("komen", "kwam", "gekomen", "kom komt"),
    ("kopen", "kocht", "gekocht"),
    ("krijgen", "kreeg", "gekregen"),
    ("krimpen", "kromp", "gekrompen"),
    ("laten", "liet", "gelaten"),
    ("lezen", "las", "gelezen"),
    ("liegen", "loog", "gelogen"),
    ("liggen", "lag", "gelegen"),
    ("lijden", "leed", "geleden"),
    ("lijken", "leek", "geleken"),
    ("lopen", "liep", "gelopen"),
    ("meten", "mat", "gemeten"),
    ("mijden", "meed", "gemeden"),
    ("nemen", "nam", "genomen"),
    ("prijzen", "prees", "geprezen"),
    ("rijden", "reed", "gereden"),
    ("roepen", "riep", "geroepen"),
    ("ruiken", "rook", "geroken"),
    ("schenken", "schonk", "geschonken"),
    ("schieten", "schoot", "geschoten"),
    ("schijnen", "scheen", "geschenen"),
    ("schrijven", "schreef", "geschreven"),
    ("schuiven", "schoof", "geschoven"),
    ("slaan", "sloeg", "geslagen", "sla slaat"),
    ("slapen", "sliep", "geslapen"),
    ("sluiten", "sloot", "gesloten"),
    ("snijden", "sneed", "gesneden"),
    ("spreken", "sprak", "gesproken"),
    ("springen", "sprong", "gesprongen"),
    ("staan", "stond", "gestaan", "sta staat"),
    ("steken", "stak", "gestoken"),
    ("stelen", "stal", "gestolen"),
    ("sterven", "stierf", "gestorven"),
    ("stijgen", "steeg", "gestegen"),
    ("strijden", "streed", "gestreden"),
    ("treden", "trad", "getreden"),
    ("treffen", "trof", "getroffen"),
    ("trekken", "trok", "getrokken"),
    ("vallen", "viel", "gevallen"),
    ("vangen", "ving", "gevangen"),
    ("varen", "voer", "gevaren"),
    ("vechten", "vocht", "gevochten"),
    ("verdwijnen", "verdween", "verdwenen"),
    ("vergeten", "vergat", "vergeten"),
    ("verliezen", "verloor", "verloren"),
    ("vinden", "vond", "gevonden"),
    ("vliegen", "vloog", "gevlogen"),
    ("vragen", "vroeg", "gevraagd"),
    ("wegen", "woog", "gewogen"),
    ("werpen", "wierp", "geworpen"),
    ("werven", "wierf", "geworven"),
    ("weten", "wist", "geweten"),
    ("wijken", "week", "geweken"),
    ("wijzen", "wees", "gewezen"),
    ("winnen", "won", "gewonnen"),
    ("zeggen", "zei", "gezegd", "zeg zegt zeiden"),
    ("zenden", "zond", "gezonden"),
    ("zien", "zag", "gezien", "zie ziet"),
    ("zingen", "zong", "gezongen"),
    ("zinken", "zonk", "gezonken"),
    ("zitten", "zat", "gezeten"),
    ("zoeken", "zocht", "gezocht"),
    ("zwemmen", "zwom", "gezwommen"),
    ("zwijgen", "zweeg", "gezwegen"),
)
_INSEPARABLE = ("be", "ver", "ont", "her", "ge", "er")
_SEPARABLE = (
    "aan", "achter", "af", "bij", "binnen", "door", "goed", "in", "mee", "na", "om", "onder",
    "op", "over", "samen", "terug", "toe", "uit", "vast", "voor", "weg",
)  # fmt: skip

# Plurals no rule reaches.
_IRREGULAR = (
    ("stad", "steden"),
    ("schip", "schepen"),
    ("lid", "leden"),
    ("smid", "smeden"),
    ("koe", "koeien"),
    ("kind", "kinderen"),
    ("blad", "bladeren"),
    ("lied", "liederen"),
    ("rund", "runderen"),
    ("kalf", "kalveren"),
    ("lam", "lammeren"),
    ("volk", "volkeren"),
    ("goed", "goederen"),
    ("been", "beenderen"),
)
# One syllable, a short vowel, and still a plural without a doubled consonant:
# dag -> dagen. Everything else that short doubles it (wet -> wetten), and
# writing "weten" for it would drag a verb into a search for a law.
_SHORT_WITH_LONG_PLURAL = frozenset(
    "bad blad dag dak dal gat glas god graf hof hol lot pad "  # noqa: SIM905
    "schot slag slot spel staf trog vat weg".split()
)

# Words whose mark sits where no rule can guess it.
_MARKED = {
    w: m
    for m, w in (
        (m, "".join(c for c in unicodedata.normalize("NFD", m) if unicodedata.category(c) != "Mn"))
        for m in (  # noqa: SIM905
            "enquête carrière barrière première scène crème ampère après déjà dépôt voilà café "
            "privé comité cliché resumé procedé exposé attaché communiqué abonné logé prové coupé "
            "naïef naïeve naïviteit ruïne ruïnes egoïst egoïstisch heroïne poëzie poëtisch "
            "coëfficiënt israël israëlisch oriënteren oriëntatie hiërarchie hiërarchisch diëten "
            "diëtist officiële financiële ideële essentiële initiële potentiële materiële "
            "industriële commerciële skiën hawaï mozaïek prozaïsch archaïsch judaïsme altruïsme "
            "intuïtie intuïtief continuïteit ambiguïteit fluïde druïde tweeën drieën reëel reële "
            "zoëven vacuüm bacteriën koloniën"
        ).split()
    )
}
# A prefix ending in a vowel, and the vowel after it that would otherwise
# read as one sound with it: geïnstalleerd, beëindigen, reünie, coördinatie.
_PREFIX_MARKS = (("ge", "eiu"), ("be", "ei"), ("re", "eiu"), ("de", "i"), ("co", "o"), ("pre", "e"))


def _is_consonant(c: str) -> bool:
    return c.isalpha() and c not in _VOWELS


def _plain(word: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", word) if unicodedata.category(c) != "Mn")


def _lengthen(base: str) -> str | None:
    """lop -> loop, afsprak -> afspraak, factur -> factuur."""
    if (
        len(base) >= 2
        and _is_consonant(base[-1])
        and base[-2] in _LONG
        and (len(base) == 2 or base[-3] not in _VOWELS)
    ):
        return base[:-2] + _LONG[base[-2]] + base[-1]
    return None


def _syllables(word: str) -> int:
    count, inside = 0, False
    for c in word:
        vowel = c in _VOWELS or (c == "j" and inside)
        count += vowel and not inside
        inside = vowel
    return count


def _soften(stem: str) -> str:
    """A stem never ends in v or z: briev -> brief, lez -> les."""
    if stem.endswith("v"):
        return stem[:-1] + "f"
    if stem.endswith("z"):
        return stem[:-1] + "s"
    return stem


def _written_stems(base: str) -> set[str]:
    """What the part before -en or -e can be a spelling of: lop -> loop and
    lop (dagen keeps its short dag), katt -> kat, briev -> brief."""
    if len(base) >= 3 and base[-1] == base[-2] and _is_consonant(base[-1]):
        return {base[:-1]}
    long = _lengthen(base)
    if long and _syllables(base) == 1 and _soften(base) not in _SHORT_WITH_LONG_PLURAL:
        return {_soften(long)}
    return {_soften(s) for s in (base, long) if s}


def _verb_stem(infinitive: str) -> str:
    """The one stem the spelling rule gives: lopen -> loop, zitten -> zit."""
    base = infinitive[:-2] if infinitive.endswith("en") else infinitive[:-1]
    if len(base) >= 3 and base[-1] == base[-2] and _is_consonant(base[-1]):
        return base[:-1]
    return _soften(_lengthen(base) or base)


def _en_forms(stem: str, *, both: bool = False) -> set[str]:
    """Every way stem + en is spelled: loop -> lopen, kat -> katten, brief ->
    brieven, gemeente -> gemeenten, categorie -> categorieën."""
    out: set[str] = set()
    bases = {stem}
    if stem.endswith("f"):
        bases.add(stem[:-1] + "v")
    if stem.endswith("s"):
        bases.add(stem[:-1] + "z")
    plain_too = both or _syllables(stem) > 1 or stem in _SHORT_WITH_LONG_PLURAL
    for b in bases:
        if len(b) >= 3 and b[-2] == b[-3] and b[-2] in _LONG and _is_consonant(b[-1]):
            out.add(b[:-3] + b[-2:] + "en")
        elif (
            len(b) >= 2
            and _is_consonant(b[-1])
            and b[-2] in _VOWELS
            and (len(b) == 2 or b[-3] not in _VOWELS)
        ):
            out.add(b + b[-1] + "en")
            if plain_too:
                out.add(b + "en")
        else:
            out.add(b + "en")
    if stem.endswith("e"):
        out |= {stem + "n", stem + "ën"}
        if stem.endswith("ie"):
            out.add(stem[:-1] + "ën")
    return out


def _noun_forms(stem: str) -> set[str]:
    en = _en_forms(stem)
    small = {stem + "je", stem + "tje", stem + "etje"}
    small |= {f[:-2] + "etje" for f in en if f.endswith("en") and f[-4:-3] == f[-3:-2]}
    if stem.endswith("m"):
        small.add(stem + "pje")
    if stem.endswith("ng"):
        small.add(stem[:-1] + "kje")
    out = {stem, stem + "s"} | en | small | {s + "s" for s in small}
    if stem[-1] in "aiouyé":
        out.add(stem + "'s")
    if stem.endswith("heid"):
        out.add(stem[:-4] + "heden")
    if stem.endswith("um"):
        out.add(stem[:-2] + "a")
    if stem.endswith("us"):
        out.add(stem[:-2] + "i")
    return out


def _endings(stem: str) -> tuple[str, ...]:
    """t or d, by the stem's last sound. A written f or s can stand for a v
    or z (leefde, reisde), and a loan verb's e hides the sound, so those
    get both."""
    if stem.endswith(("f", "s", "e")):
        return ("t", "d")
    return ("t",) if stem.endswith(("t", "k", "p", "ch", "x", "c")) else ("d",)


def _participles(stem: str) -> set[str]:
    # A stem that already ends in t takes no second one: getest, gepost.
    tails = [stem if stem.endswith(e) else stem + e for e in _endings(stem)]
    if stem.startswith(("ver", "ont", "her")):
        return set(tails)
    out = set(tails) if stem.startswith(_INSEPARABLE) else set()
    for prefix in _SEPARABLE:
        if stem.startswith(prefix) and len(stem) - len(prefix) >= 3:
            out |= {prefix + "ge" + t[len(prefix) :] for t in tails}
    # ge + a vowel takes a diaeresis: geïnstalleerd, geüpdatet.
    head = _DIAERESIS[stem[0]] if stem[0] in "eiu" else stem[0]
    return out | {"ge" + head + t[1:] for t in tails}


def _verb_forms(stem: str) -> set[str]:
    out = {stem} | _en_forms(stem) | _participles(stem)
    for e in _endings(stem):
        out |= {stem + e + "e", stem + e + "en"}
    if not stem.endswith("t"):
        out.add(stem + "t")
    return out


def _adjective_forms(stem: str) -> set[str]:
    return {stem} | {f[:-1] for f in _en_forms(stem) if f.endswith("en")}


def _all_forms(stem: str) -> set[str]:
    return _noun_forms(stem) | _verb_forms(stem) | _adjective_forms(stem)


@cache
def _strong_families() -> dict[str, frozenset[str]]:
    index: dict[str, set[str]] = {}
    for infinitive, past, participle, *extra in _STRONG:
        stem = _verb_stem(infinitive)
        present = (
            set(extra[0].split()) if extra else {stem, stem if stem.endswith("t") else stem + "t"}
        )
        for prefix in ("", *_INSEPARABLE, *_SEPARABLE):
            done = participle.removeprefix("ge") if prefix in _INSEPARABLE else participle
            family = {
                prefix + f for f in {infinitive, past, *present} | _en_forms(past, both=True)
            } | {prefix + done}
            family -= _OTHER_WORD_FIRST
            for form in family:
                index.setdefault(form, set()).update(family)
    return {form: frozenset(family) for form, family in index.items()}


def _stems(w: str) -> list[tuple[str, str]]:
    """Each stem `w` can be a form of, with the kind of word that makes it one."""
    found: list[tuple[str, str]] = []
    if w.endswith("en"):
        found += [("any", s) for s in sorted(_written_stems(w[:-2])) if (w, s) not in _NOT_ITS_STEM]
        # gemeenten, bijlagen and the English loan verbs: updaten -> update.
        found.append(("any", w[:-1]))
    if w.endswith("ën"):
        found.append(("noun", w[:-2]))
        if w.endswith("iën"):
            found.append(("noun", w[:-2] + "e"))
    if w.endswith("'s"):
        found.append(("noun", w[:-2]))
    elif w.endswith("s") and len(w) > 3:
        found.append(("noun", w[:-1]))
        if w.endswith("jes"):
            found += _small(w[:-1])
    if w.endswith("heden"):
        found.append(("noun", w[:-5] + "heid"))
    if w.endswith("a") and len(w) > 4:
        found.append(("noun", w[:-1] + "um"))
    if w.endswith("i") and len(w) > 4:
        found.append(("noun", w[:-1] + "us"))
    found += _small(w)
    if (w.endswith("t") and len(w) > 3) or (w.endswith("d") and w.startswith(_INSEPARABLE)):
        found.append(("verb", w[:-1]))
    if w.endswith(("t", "d")):
        if w.startswith("ge") and len(w) > 5:
            body = _plain(w[2]) + w[3:]
            found += [("verb", body[:-1]), ("verb", body)]
        for prefix in _SEPARABLE:
            if w.startswith(prefix + "ge") and len(w) > len(prefix) + 5:
                body = prefix + w[len(prefix) + 2 :]
                found += [("verb", body[:-1]), ("verb", body)]
    for ending in ("te", "de"):
        if w.endswith(ending) and len(w) > 4:
            found.append(("verb", w[:-2]))
        if w.endswith(ending + "n") and len(w) > 5:
            found.append(("verb", w[:-3]))
    if w.endswith("e") and len(w) > 3:
        found += [("adjective", s) for s in sorted(_written_stems(w[:-1]))]
    return found


def _small(w: str) -> list[tuple[str, str]]:
    """What a diminutive is small for: mailtje -> mail, balletje -> bal."""
    if w.endswith("etje") and len(w) > 6:
        base = w[:-4]
        return [("noun", base[:-1] if base[-1] == base[-2] else base)]
    if w.endswith("kje") and len(w) > 5:
        return [("noun", w[:-3] + "g"), ("noun", w[:-2])]
    if w.endswith(("tje", "pje")) and len(w) > 5:
        return [("noun", w[:-3]), ("noun", w[:-2])]
    if w.endswith("je") and len(w) > 4:
        return [("noun", w[:-2])]
    return []


_FORMS = {
    "any": _all_forms,
    "noun": _noun_forms,
    "verb": _verb_forms,
    "adjective": _adjective_forms,
}


def _accents(word: str) -> set[str]:
    """The same word with and without its marks: reunie <-> reünie."""
    plain = _plain(word)
    out = {plain}
    if plain in _MARKED:
        out.add(_MARKED[plain])
    for prefix, vowels in _PREFIX_MARKS:
        after = plain[len(prefix) : len(prefix) + 1]
        if plain.startswith(prefix) and after and after in vowels:
            out.add(prefix + _DIAERESIS[after] + plain[len(prefix) + 1 :])
    # cliënt, patiënt, financiën, categorieën, ideeën.
    i = plain.find("ien")
    while i != -1:
        out.add(plain[: i + 1] + "ë" + plain[i + 2 :])
        i = plain.find("ien", i + 1)
    if plain.endswith(("ieen", "eeen")):
        out.add(plain[:-2] + "ën")
    return out


def _expandable(w: str) -> bool:
    letters = w.replace("-", "").replace("'", "")
    return len(letters) >= MIN_LENGTH and letters.isalpha() and _plain(w) not in _COMMON


def variants(word: str) -> list[str]:
    """Other forms of `word`, likeliest first. Never the word itself, and
    nothing at all for a word that is too short, too common or not a word."""
    typed = unicodedata.normalize("NFC", word).lower()
    if not _expandable(typed):
        return []
    spellings = [typed, *sorted(_accents(typed) - {typed})]
    ordered: list[str] = spellings[1:]
    for w in spellings:
        ordered += sorted(_strong_families().get(w, ()))
        for a, b in _IRREGULAR:
            if w in (a, b):
                ordered += [a, b]
    for w in spellings:
        ordered += sorted(_all_forms(w), key=lambda f: (len(f), f))
    for w in spellings:
        for kind, stem in _stems(w):
            if len(stem) >= 2:
                ordered += sorted(_FORMS[kind](stem), key=lambda f: (f != stem, len(f), f))
    own = fold(_plain(typed))
    keep = dict.fromkeys(
        f
        for f in ordered
        if f != typed
        and len(f) >= MIN_LENGTH
        and _plain(f) not in _COMMON
        and (fold(_plain(f)) not in _COMMON_FOLDS or fold(_plain(f)) == own)
    )
    return list(keep)[:MAX_FORMS]
