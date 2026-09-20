"""Shared classification of Mattermost send failures into user-facing reasons.

Both the scheduled runner (fail-vs-retry) and the immediate-send endpoint
(4xx-vs-502) consult this, so a permanent MM rejection reads the same wherever it
surfaces instead of the runner having Dutch reasons while the API returns an
opaque 502.
"""

from __future__ import annotations

from fastapi import HTTPException

from .config import Settings
from .integrations.mattermost import MattermostError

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


def http_from_mm_error(exc: MattermostError) -> HTTPException:
    """A permanent MM rejection (400/403/404/413) surfaces as that same 4xx with a
    clear Dutch reason; everything else (5xx, timeouts, no status) is a 502 upstream
    error. Shared by every path that talks to Mattermost on a user's behalf, so a
    rejection reads the same wherever it surfaces."""
    status = exc.status_code
    detail = permanent_mm_detail(status)
    if status is None or detail is None:
        return HTTPException(
            status_code=502, detail=f"Mattermost gaf een fout terug ({type(exc).__name__})."
        )
    return HTTPException(status_code=status, detail=detail)


def refuse_dry_run(settings: Settings) -> None:
    """503 on every write to Mattermost while the server runs read-only.

    One helper, one wording: seven endpoints refuse the same way, and a user who
    hits two of them should not read two different explanations.
    """
    if settings.dry_run:
        raise HTTPException(
            status_code=503,
            detail=(
                "De server staat in read-only-modus (WAGGLE_DRY_RUN=1). "
                "Schrijfacties naar Mattermost zijn uitgeschakeld."
            ),
        )
