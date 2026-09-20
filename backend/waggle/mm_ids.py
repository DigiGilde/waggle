"""The shape of a Mattermost id, in one place.

Channel, user, team, post and thread ids are all 26-char lowercase
alphanumerics. Validating request parameters against this before a client is
built keeps a malformed id from ever reaching Mattermost.
"""

from __future__ import annotations

import re

MM_ID_PATTERN = r"^[a-z0-9]{26}$"
MM_ID_RE = re.compile(MM_ID_PATTERN)

# MM emoji-name charset: alphanumeric + `_`, `+`, `-`. Enforced on anything that
# ends up in a reaction URL, so a name cannot traverse out of the path.
MM_EMOJI_NAME_PATTERN = r"^[A-Za-z0-9_+-]+$"
