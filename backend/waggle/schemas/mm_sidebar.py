"""Schemas for the caller's own Mattermost sidebar arrangement.

`Sidebar` is a whitelist like `Target`: how teams and channels are arranged, and
never a raw Mattermost object. Channels appear as bare ids, because their names
come from `GET /api/mm/targets`. A category name is plain text its owner typed in
Mattermost: the frontend shows it as the text of a list cell, like a channel
name. That cell draws `**` as bold. The name never reaches the markdown
renderer or an href.
"""

from typing import Literal

from pydantic import BaseModel

SidebarCategoryKind = Literal["favorites", "channels", "custom"]
SidebarSorting = Literal["alpha", "recent", "manual"]


class SidebarCategory(BaseModel):
    id: str
    # A type Mattermost adds later arrives as 'custom', under its own name.
    kind: SidebarCategoryKind
    display_name: str
    # 'alpha' = muted channels last, then by name. 'recent' = newest post first.
    # 'manual' = the order of `channel_ids`.
    sorting: SidebarSorting
    collapsed: bool
    # May name channels `/api/mm/targets` leaves out, such as archived ones, and
    # direct or group conversations inside favorites.
    channel_ids: list[str]


class TeamSidebar(BaseModel):
    team_id: str
    categories: list[SidebarCategory]


class Sidebar(BaseModel):
    # The preference as stored: empty when never set, may name teams the caller
    # has left and may miss teams joined later.
    team_order: list[str]
    teams: list[TeamSidebar]
