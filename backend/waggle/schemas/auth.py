"""Schema for the GET /api/auth/me response.

The frontend types itself against this payload, so it is the one auth
response where a silent backend change would drift under the client.
"""

from uuid import UUID

from pydantic import BaseModel


class MeResponse(BaseModel):
    """The current user's identity.

    Everything below `terms_accepted` is conditional on session state: the
    synthetic dev-session omits `user_id`/`email` when its User row is
    missing, `dry_run` is only present when dry-run is on, and
    `document_preview` only when previews are on (a converter URL, and in
    production both converter credentials too). The handler
    leaves those unset and the route serializes with `exclude_unset`, so an
    absent field stays absent rather than becoming an explicit null.
    """

    authenticated: bool
    terms_accepted: bool
    # A str, not a datetime: the handler already formats with
    # datetime.isoformat() ("+00:00"), which pydantic would re-emit as "Z".
    terms_accepted_at: str | None = None
    user_id: UUID | None = None
    email: str | None = None
    dry_run: bool | None = None
    document_preview: bool | None = None
