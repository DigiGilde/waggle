"""Shared classification of Mattermost send failures into user-facing reasons.

Both the scheduled runner (fail-vs-retry) and the immediate-send endpoint
(4xx-vs-502) consult this, so a permanent MM rejection reads the same wherever it
surfaces instead of the runner having Dutch reasons while the API returns an
opaque 502.
"""

from __future__ import annotations

# Shown whenever a stored token stops being accepted. One constant, because three
# endpoints raise it and a user who reads it in two places should not get two
# different instructions.
RECONNECT_REQUIRED_DETAIL = (
    "Je Mattermost-token is niet meer geldig. Koppel de server opnieuw in Instellingen."
)

# MM statuses where a retry would only fail again: the request itself is wrong.
# Everything else (429, 5xx, timeouts, network errors -> status_code None) is
# transient. 401 is handled separately (token invalid).
PERMANENT_MM_STATUSES = frozenset({400, 403, 404, 413})

# WCAG 3.3.3: a clear, actionable Dutch reason per permanent status. The sanitized
# technical string is kept elsewhere (last_error), not shown as the reason.
PERMANENT_MM_DETAIL = {
    400: "Mattermost weigerde het bericht (mogelijk te lang of ongeldig).",
    403: "Geen toegang tot dit kanaal (of je mag hier niet posten).",
    404: "Dit kanaal bestaat niet meer.",
    413: "Het bericht of de bijlage is te groot voor Mattermost.",
}


def permanent_mm_detail(status_code: int | None) -> str | None:
    """The Dutch reason for a permanent MM rejection, or None when transient."""
    if status_code in PERMANENT_MM_STATUSES:
        return PERMANENT_MM_DETAIL[status_code]
    return None
