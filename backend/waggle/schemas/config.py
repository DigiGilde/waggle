"""Schema for the pre-auth /api/config response.

This is the enforcement side of the invariant in api/config.py: the endpoint
is unauthenticated, so `response_model` must drop anything the handler
accidentally adds beyond these inert feature flags.
"""

from pydantic import BaseModel


class DevUser(BaseModel):
    key: str
    name: str


class ConfigResponse(BaseModel):
    dev_login_available: bool
    dev_users: list[DevUser]
