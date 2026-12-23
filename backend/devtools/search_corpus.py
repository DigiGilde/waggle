"""Messages to search in, and the repo's search test set.

Both come from a measurement on Mattermost Team Edition 12.2.1 with its database
search on PostgreSQL 17, on 2026-12-22. `CORPUS` is a selection of the messages
searched there, adapted to the dev mock's channels and people. `QUERIES` covers
the rules that server turned out to follow, with the answers they give on this
selection. The dev mock does not imitate PostgreSQL's English stemming, so no
query here depends on it.

All people and content are invented. Every message is older than the history
devtools.mattermost_dev generates for a channel.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import NamedTuple


@dataclass(frozen=True)
class CorpusMessage:
    key: str
    channel: str
    author: str
    create_at: int  # ms epoch
    text: str
    reply_to: str | None = None  # key of the root message


class SearchCase(NamedTuple):
    terms: str
    is_or_search: bool
    expected: frozenset[str]  # keys


def _id(seed: str) -> str:
    # The ids devtools.mattermost_dev gives out: importing them would be a cycle.
    return seed.ljust(26, "x")


ARCHIVED_CHANNEL_ID = _id("devarchief")

_TOWN = _id("devtown")
_RANDOM = _id("devrandom")
_PROJECT = _id("devproject")
_NOOR_DM = _id("devnoordm")
_GROUP = _id("devgroep")
_DESIGN = _id("devdesign")
_FRONTEND = _id("devfrontend")
_BACKEND = _id("devbackend")
_INCIDENTS = _id("devincidenten")
_NEWS = _id("devaankond")
_COFFEE = _id("devkoffie")
_ZEEAREND = _id("devzeearend")
_OPS = _id("devopsalg")
_OPS_INCIDENTS = _id("devopsinc")

_ME = _id("devme")
_SAM = _id("devsam")
_NOOR = _id("devnoor")
_ALEX = _id("devalex")


def _msg(
    key: str, channel: str, author: str, at: str, text: str, reply_to: str | None = None
) -> CorpusMessage:
    """`at` is a UTC time, "2025-01-06 08:42"."""
    create_at = int(datetime.fromisoformat(at).replace(tzinfo=UTC).timestamp() * 1000)
    return CorpusMessage(key, channel, author, create_at, text, reply_to)


CORPUS: tuple[CorpusMessage, ...] = (
    # Word forms
    _msg("a1", _TOWN, _SAM, "2025-01-06 08:42", "De vergadering is verplaatst naar zaal 3."),
    _msg(
        "a2",
        _OPS,
        _NOOR,
        "2025-01-14 13:05",
        "We plannen twee extra vergaderingen met de leverancier.",
    ),
    _msg(
        "a3", _TOWN, _NOOR, "2025-01-15 07:55", "Ik heb om tien uur een afspraak bij de gemeente."
    ),
    _msg(
        "a4",
        _FRONTEND,
        _ME,
        "2025-01-21 15:31",
        "Onze afspraken met het andere team staan op papier.",
    ),
    _msg("a5", _NEWS, _SAM, "2025-01-23 10:00", "Het besluit is getekend door de directeur."),
    _msg("a6", _NEWS, _ALEX, "2025-02-04 09:12", "Alle besluiten staan onderaan de pagina."),
    _msg("a7", _PROJECT, _ME, "2025-02-05 16:48", "Gisteren hebben we besloten om te wachten."),
    _msg("a8", _OPS, _SAM, "2025-02-10 11:20", "De factuur van de drukker is binnen."),
    _msg(
        "a9",
        _OPS,
        _ME,
        "2025-02-10 11:34",
        "Er liggen nog drie facturen op goedkeuring te wachten.",
        reply_to="a8",
    ),
    _msg("a10", _COFFEE, _NOOR, "2025-02-12 11:58", "Wie wil straks een rondje lopen?"),
    _msg("a11", _BACKEND, _ALEX, "2025-02-13 06:47", "De import loopt weer zonder fouten."),
    _msg(
        "a12", ARCHIVED_CHANNEL_ID, _NOOR, "2025-01-16 14:22", "Dat is vorige keer anders gelopen."
    ),
    _msg("a13", _PROJECT, _SAM, "2025-02-17 12:40", "Het document ligt bij de juristen."),
    _msg(
        "a14",
        ARCHIVED_CHANNEL_ID,
        _ME,
        "2025-01-20 09:03",
        "De documenten zijn naar de provincie gestuurd.",
    ),
    # Compounds
    _msg("b1", _FRONTEND, _SAM, "2025-02-18 08:15", "De zoekfunctie geeft te weinig resultaten."),
    _msg(
        "b2",
        _FRONTEND,
        _NOOR,
        "2025-02-18 09:26",
        "Kan de zoekfunctie ook op naam filteren?",
        reply_to="b1",
    ),
    _msg("b3", _ZEEAREND, _ALEX, "2025-02-20 14:09", "De projectplanning schuift twee weken op."),
    _msg("b4", _ZEEAREND, _ME, "2025-02-24 10:51", "Ik mis de mijlpalen in de projectplanning."),
    _msg(
        "b5",
        _BACKEND,
        _NOOR,
        "2025-02-25 13:37",
        "De bewaartermijn van logbestanden is zes maanden.",
    ),
    _msg("b6", _TOWN, _SAM, "2025-02-27 15:02", "Voor dossiers gelden andere bewaartermijnen."),
    _msg(
        "b7",
        _INCIDENTS,
        _SAM,
        "2025-03-04 05:18",
        "Vannacht was er een beveiligingsincident bij de leverancier.",
    ),
    _msg(
        "b8",
        _OPS_INCIDENTS,
        _ALEX,
        "2025-03-04 08:30",
        "Meld beveiligingsincidenten altijd binnen een uur.",
    ),
    _msg(
        "b9",
        _NEWS,
        _NOOR,
        "2025-03-06 16:55",
        "De kwartaalrapportage gaat morgen naar de minister.",
    ),
    _msg(
        "b10",
        _GROUP,
        _ME,
        "2025-03-03 09:40",
        "Cijfers voor de kwartaalrapportage graag aanleveren.",
    ),
    # Accents
    _msg("c1", _TOWN, _ALEX, "2025-03-10 10:10", "De coördinatie ligt bij het secretariaat."),
    _msg(
        "c2",
        ARCHIVED_CHANNEL_ID,
        _SAM,
        "2025-01-27 12:12",
        "Zonder goede coördinatie wordt het een rommeltje.",
    ),
    _msg("c3", _COFFEE, _NOOR, "2025-03-11 23:52", "De reünie van oud-collega's is in mei."),
    _msg("c4", _COFFEE, _ME, "2025-03-12 00:07", "Wie komt er naar de reünie?", reply_to="c3"),
    _msg("c5", _BACKEND, _SAM, "2025-03-13 07:33", "Er is nog maar één server over."),
    _msg("c6", _PROJECT, _NOOR, "2025-03-17 14:44", "Dat kost ons één dag extra."),
    _msg("c7", _DESIGN, _ALEX, "2025-03-18 11:11", "De lijst telt zeven categorieën."),
    _msg("c8", _DESIGN, _ME, "2025-03-18 11:29", "Welke categorieën vallen af?", reply_to="c7"),
    _msg("c9", _RANDOM, _SAM, "2025-03-20 15:59", "Borrel in het café op de hoek."),
    _msg("c10", _NOOR_DM, _NOOR, "2025-03-20 16:20", "Het café is tot elf uur open."),
    # Words with punctuation in them
    _msg("d1", _OPS, _SAM, "2025-03-24 09:07", "Er is een Woo-verzoek binnengekomen."),
    _msg(
        "d2",
        _TOWN,
        _NOOR,
        "2025-03-25 13:13",
        "Het Woo-verzoek moet binnen vier weken beantwoord zijn.",
    ),
    _msg("d3", _NOOR_DM, _ME, "2025-03-26 08:28", "Stuur me even een e-mail met de cijfers."),
    _msg("d4", _RANDOM, _ALEX, "2025-03-27 06:59", "Mijn e-mail doet het niet meer."),
    _msg("d5", _BACKEND, _SAM, "2025-03-31 17:45", "Versie v2025.3.31 staat op productie."),
    _msg("d6", _OPS_INCIDENTS, _NOOR, "2025-04-01 07:10", "Bug in v2025.3.31 bij het opstarten."),
    _msg("d7", _INCIDENTS, _ALEX, "2025-04-02 22:41", "De machine op 10.24.8.17 reageert niet."),
    _msg("d8", _BACKEND, _ME, "2025-04-03 08:05", "Graag 10.24.8.17 toevoegen aan de firewall."),
    _msg(
        "d9",
        _TOWN,
        _NOOR,
        "2025-04-07 10:36",
        "Zie https://wiki.voorbeeld.nl/handleiding/inloggen voor uitleg.",
    ),
    _msg(
        "d10",
        _GROUP,
        _SAM,
        "2025-04-08 12:00",
        "Uitleg: https://wiki.voorbeeld.nl/handleiding/inloggen",
    ),
    _msg("d11", _FRONTEND, _SAM, "2025-04-09 14:52", "Ticket ABC-1234 is opgelost."),
    _msg("d12", _FRONTEND, _NOOR, "2025-04-07 13:08", "Kun jij ABC-1234 oppakken?"),
    _msg("d13", _TOWN, _NOOR, "2025-04-10 15:27", "Bedankt @sam voor je hulp."),
    _msg("d14", _PROJECT, _ME, "2025-04-14 09:49", "@sam kijk jij hier even naar?"),
    _msg("d15", _NEWS, _NOOR, "2025-04-15 08:00", "Vul je vrije dagen in #zomerplanning"),
    _msg("d16", _OPS, _SAM, "2025-04-22 11:05", "Nog drie mensen missen in #zomerplanning"),
    # Stop words
    _msg("e1", _DESIGN, _SAM, "2025-04-23 13:21", "Kiezen we voor rood of blauw?"),
    _msg("e2", _NOOR_DM, _NOOR, "2025-04-24 09:58", "Praat hem bij over het gras."),
    _msg("e3", _RANDOM, _ALEX, "2025-04-28 06:14", "Het was koud vannacht."),
    # Reach: a private channel, a direct message, the other team, a reply
    _msg("g3", _PROJECT, _SAM, "2025-04-29 16:16", "De parelduiker is hier gezien."),
    _msg("g4", _NOOR_DM, _NOOR, "2025-05-06 18:03", "Zag je die boterbloem in het gras?"),
    _msg("g5", _OPS, _SAM, "2025-05-07 07:22", "De korenwolf is een beschermde soort."),
    _msg("g7", _RANDOM, _NOOR, "2025-05-08 12:31", "Wat zat er op het raam?"),
    _msg("g6", _RANDOM, _ME, "2025-05-08 12:44", "Dat is een waterjuffer.", reply_to="g7"),
    # One word, several authors and days
    _msg("j1", _COFFEE, _SAM, "2025-05-12 05:39", "De nachtegaal zingt hard vandaag."),
    _msg(
        "j2",
        _COFFEE,
        _NOOR,
        "2025-05-12 06:02",
        "Een zachte nachtegaal zingt vandaag.",
        reply_to="j1",
    ),
    _msg("j3", ARCHIVED_CHANNEL_ID, _ALEX, "2025-02-03 21:17", "De nachtegaal zong in november."),
    _msg("j4", _GROUP, _ME, "2025-05-30 20:48", "Nog een nachtegaal gehoord bij de vijver."),
    _msg(
        "k1", ARCHIVED_CHANNEL_ID, _SAM, "2025-02-06 08:56", "Dit project is klaar, dank allemaal!"
    ),
)


def _case(terms: str, *expected: str, is_or: bool = False) -> SearchCase:
    return SearchCase(terms, is_or, frozenset(expected))


QUERIES: tuple[SearchCase, ...] = (
    # Whole words only, every word unless is_or_search
    _case("vergadering", "a1"),
    _case("vergaderingen", "a2"),
    _case("vergadering vergaderingen"),
    _case("vergadering vergaderingen", "a1", "a2", is_or=True),
    _case("besluit besluiten besloten", "a5", "a6", "a7", is_or=True),
    # A trailing star is a prefix, a leading one does nothing
    _case("zoek"),
    _case("zoek*", "b1", "b2"),
    _case("*functie"),
    _case("besluit*", "a5", "a6"),
    # Accents count
    _case("reünie", "c3", "c4"),
    _case("reunie"),
    _case("coordinatie coördinatie", "c1", "c2", is_or=True),
    # A hyphenated word is findable by its parts, a dotted one is not
    _case("Woo-verzoek", "d1", "d2"),
    _case("woo verzoek", "d1", "d2"),
    _case("wooverzoek"),
    _case("abc-1234", "d11", "d12"),
    _case("1234", "d11", "d12"),
    _case("10.24.8.17", "d7", "d8"),
    _case("10.24.8"),
    _case("10.24.8*", "d7", "d8"),
    _case("wiki.voorbeeld.nl", "d9", "d10"),
    _case("handleiding"),
    _case("https://wiki.voorbeeld.nl/handleiding/inloggen"),
    _case("@sam", "d13", "d14"),
    _case("#zomerplanning", "d15", "d16"),
    _case("zomerplanning", "d15", "d16"),
    # English stop words are dropped
    _case("of"),
    _case("we*"),
    _case("was koud", "e3"),
    # Phrases and exclusion
    _case("hard zingt", "j1"),
    _case('"zingt hard"', "j1"),
    _case('"hard zingt"'),
    _case("nachtegaal -zachte", "j1", "j3", "j4"),
    # Modifiers
    _case("nachtegaal from:sam", "j1"),
    _case("from:sam from:noor nachtegaal", "j1", "j2"),
    # A channel's name is only looked up within one team, and this is all of them
    _case("in:koffiehoek nachtegaal"),
    _case(f"in:{_COFFEE} nachtegaal", "j1", "j2"),
    _case("nachtegaal before:2025-05-12", "j3"),
    _case("nachtegaal after:2025-05-12", "j4"),
    _case("nachtegaal on:2025-05-12", "j1", "j2"),
    _case("on:2025-05-30", "j4"),
    # Reach
    _case("parelduiker", "g3"),
    _case("boterbloem", "g4"),
    _case("korenwolf", "g5"),
    _case("waterjuffer", "g6"),
)
