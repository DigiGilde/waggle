<script setup lang="ts">
// One channel row: the header and its counts. Expanding mounts
// UnreadMessageList, which owns the messages, the seen-tracking and the
// read-cursor actions; rendering the row itself never fetches or writes.
import { computed } from 'vue';

import { rowKey, type PostvakRowData } from '../../api/unread';
import { mmAvatarUrl } from '../../lib/mmLinks';
import { rowAvatarIds, rowSlotIcon, rowTeamLogoId } from '../../lib/postvakRowIcon';
import { initials } from '../cards/cardViewUtils';
import Hint from '../hints/Hint.vue';
import ChannelPlacementMenu from './ChannelPlacementMenu.vue';
import UnreadMessageList from './UnreadMessageList.vue';

const props = defineProps<{
  row?: PostvakRowData;
  /** Static placeholder in place of a real row - no data yet. */
  skeleton?: boolean;
  open: boolean;
  /** A heading above the row names the team: no team logo or name here. */
  teamInHeading?: boolean;
  /** Set with more than one server. Never shown: the tab or heading carries it
   *  visually, but a screen reader moving from row to row skips headings. */
  serverLabel?: string;
  /** First-run tour coach-marks: only ever set on the first row. */
  rowHintActive?: boolean;
  doneHintActive?: boolean;
}>();

const emit = defineEmits<{
  toggle: [];
  rowHintClose: [reason: string];
  doneHintClose: [reason: string];
}>();

const slotIcon = computed(() => (props.row ? rowSlotIcon(props.row) : null));

const avatarIds = computed(() => (props.row ? rowAvatarIds(props.row) : []));

/** No `v=` cache-buster: the unread listing hands out participant ids and no
 *  avatar versions, so a changed picture is picked up when the day-long
 *  browser cache expires. */
function avatarSrc(userId: string): string {
  return mmAvatarUrl(userId, props.row?.accountId);
}

const teamId = computed(() => (props.row ? rowTeamLogoId(props.row, props.teamInHeading) : ''));
const teamName = computed(() => (props.teamInHeading ? '' : (props.row?.team_display_name ?? '')));

/** The team's logo, so a channel row has a visual anchor too. A team without
 *  one answers 404 rather than a placeholder, which is what makes nldd-avatar
 *  fall back to the initials below. */
function teamImageSrc(id: string): string {
  return `/api/mm/team-image/${encodeURIComponent(id)}?account_id=${encodeURIComponent(props.row?.accountId ?? '')}`;
}

const teamInitials = computed(() => initials(props.row?.team_display_name));

/** A DM's channel name is the other person's name, so it supplies the initials
 *  the avatar falls back to. A group's name lists several, which no single
 *  avatar can stand for. */
const dmInitials = computed(() => initials(props.row?.display_name, 'first-two'));

const key = computed(() => (props.row ? rowKey(props.row) : null));
const bodyId = computed(() => `postvak-row-body-${key.value ?? 'sk'}`);

const ariaLabel = computed(() => {
  if (!props.row) return '';
  // Team and server whatever is visible: two Town Squares must not share a name.
  const bits = [props.row.display_name || 'Kanaal'];
  if (props.row.team_display_name) bits.push(props.row.team_display_name);
  if (props.serverLabel) bits.push(props.serverLabel);
  if (props.row.mention_count) bits.push(`${props.row.mention_count} vermeldingen`);
  bits.push(`${props.row.unread_count} ongelezen`);
  if (props.row.muted) bits.push('gedempt');
  return bits.join(', ');
});
</script>

<template>
  <li
    :class="$style.row"
    :data-card-id="key ?? undefined"
    :data-nav-id="key ?? undefined"
    :aria-busy="skeleton ? 'true' : undefined"
  >
    <template v-if="skeleton || !row">
      <div :class="$style.header">
        <span
          :class="[$style.skeletonBar, $style.skeletonChevron]"
          data-testid="skeleton"
        />
        <span
          :class="[$style.skeletonBar, $style.skeletonAvatar]"
          data-testid="skeleton"
        />
        <span
          :class="[$style.skeletonBar, $style.skeletonName]"
          data-testid="skeleton"
        />
        <span :class="$style.spacer" />
        <span
          :class="[$style.skeletonBar, $style.skeletonBadge]"
          data-testid="skeleton"
        />
        <span
          :class="[$style.skeletonBar, $style.skeletonBadge]"
          data-testid="skeleton"
        />
      </div>
    </template>
    <template v-else>
      <div :class="$style.headerRow">
        <Hint
          :active="!!rowHintActive"
          text="Een rij"
          supporting-text="Een rij is een kanaal. Open 'm om te zien wat er nieuw is."
          placement="bottom"
          @close="emit('rowHintClose', $event)"
        >
          <!-- Only text the aria-label starts with may sit in the button (WCAG 2.5.3). -->
          <div
            :class="$style.header"
            @click="emit('toggle')"
          >
            <nldd-icon
              :icon="open ? 'chevron-down-small' : 'chevron-right-small'"
              size="16"
              :class="$style.caret"
              aria-hidden="true"
            />
            <!-- Fixed slot: a conversation puts a face or an icon here, a
               channel its team's logo, and every name lines up on the same
               left edge. The header button carries its own aria-label, so
               nothing in here needs a name of its own. -->
            <span :class="$style.iconSlot">
              <nldd-avatar
                v-if="avatarIds[0]"
                size="20"
                :src="avatarSrc(avatarIds[0])"
                :initials="dmInitials"
                decorative
              />
              <nldd-avatar
                v-else-if="teamId"
                size="20"
                :src="teamImageSrc(teamId)"
                :initials="teamInitials"
                decorative
              />
              <nldd-icon
                v-else-if="slotIcon"
                :icon="slotIcon"
                size="20"
                :class="$style.slotIcon"
                aria-hidden="true"
              />
            </span>
            <button
              type="button"
              :class="$style.toggle"
              :aria-expanded="open"
              :aria-controls="bodyId"
              :aria-label="ariaLabel"
            >
              <span :class="$style.labels">
                <span :class="$style.name">{{ row.display_name || 'Kanaal' }}</span>{{ ' ' }}<span
                  v-if="teamName"
                  :class="$style.team"
                >{{ teamName }}</span>
              </span>
              <span :class="$style.spacer" />
            </button>
            <nldd-badge
              v-if="row.mention_count > 0"
              color="critical"
              icon="at"
              :number="row.mention_count"
              :max="99"
              decorative
            />
            <!-- Mattermost zeroes a muted channel's unread count but keeps its
               mentions, so an unconditional badge renders a bare "0". -->
            <nldd-badge
              v-if="row.unread_count > 0"
              color="neutral"
              :number="row.unread_count"
              :max="99"
              decorative
            />
          </div>
        </Hint>
        <!-- Beside the header button, never inside it: a button in a button is
             invalid, and this menu is about where the channel lives rather
             than about opening it. -->
        <nldd-icon-button
          size="sm"
          appearance="neutral-transparent"
          icon="ellipsis"
          popup-type="menu"
          :class="$style.rowMenu"
          :accessible-label="`Plaatsing van ${row.display_name || 'dit kanaal'}`"
          data-testid="row-menu"
        >
          <ChannelPlacementMenu
            slot="popup"
            :row="row"
          />
        </nldd-icon-button>
      </div>

      <div
        v-if="open"
        :id="bodyId"
        :class="$style.body"
      >
        <UnreadMessageList
          :row="row"
          :done-hint-active="doneHintActive"
          @done-hint-close="emit('doneHintClose', $event)"
        />
      </div>
    </template>
  </li>
</template>

<style module>
.row {
  list-style: none;
}

/* The header button takes the width it can get; the menu keeps its own,
   fixed corner of the row so the badges never sit under it. No gap: the hover
   covers both, and a strip between them would light up without a click target. */
.headerRow {
  display: flex;
  align-items: center;
  border-radius: var(--primitives-corner-radius-sm);
}

.headerRow:hover {
  background: var(--semantics-list-items-is-hovered-background-color);
}

/* On the wrapper: the Hint around it is `display: contents`. */
.header {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-4);
  flex: 1;
  min-width: 0;
  min-height: 36px;
  padding: var(--primitives-space-8) var(--primitives-space-12) var(--primitives-space-8) var(--primitives-space-4);
  border-radius: var(--primitives-corner-radius-sm);
  cursor: pointer;
  color: var(--semantics-content-color);
}

.header:has(.toggle:focus-visible) {
  outline: var(--semantics-focus-ring-outline);
  outline-offset: var(--semantics-focus-ring-outline-offset);
  box-shadow: var(--semantics-focus-ring-box-shadow);
}

.toggle:focus-visible {
  outline: none;
  box-shadow: none;
}

.toggle {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-4);
  flex: 1;
  min-width: 0;
  padding: 0;
  background: transparent;
  border: 0;
  cursor: pointer;
  text-align: left;
  color: inherit;
}

.caret,
.slotIcon {
  color: var(--semantics-content-secondary-color);
  flex-shrink: 0;
}

/* NLDD has no vertical-dots icon; the button is icon-only and square, so
   rotating the whole host reads as a vertical stack without touching its
   shadow DOM. */
.rowMenu {
  transform: rotate(90deg);
}

/* A plate of its own: a click here opens the menu, not the row. On the host,
   because neutral-transparent hard-codes a transparent hover background. */
.rowMenu:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  border-radius: var(--semantics-controls-sm-corner-radius);
}

/* Reserved so a conversation row and a channel row start their name on the same
   left edge. One 20px avatar or icon is the widest it ever holds, since a group
   shows an icon rather than stacked faces. The list sets the variable to 0 when
   none of its rows has anything to put here. */
.iconSlot {
  display: flex;
  align-items: center;
  /* Against the name, not against the chevron: the face belongs to the row it
     labels, and left-aligning it left a gap between the two. */
  justify-content: flex-end;
  flex: 0 0 var(--postvak-icon-slot, 24px);
  width: var(--postvak-icon-slot, 24px);
  height: 20px;
}

.name {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* The team differs from the name by colour alone. Lighter AND smaller pushed
   it out of scanning range, and the team is what tells two Town Squares apart.
   It shrinks twice as fast as the name, which is what the row is about. Off
   the name, so the eye can tell the channel from where it lives. */
.team {
  flex: 0 2 auto;
  min-width: 0;
  margin-inline-start: var(--primitives-space-8);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--semantics-content-secondary-color);
}

/* Name and team side by side; on a phone the team goes under the name, so
   neither is cut down to a few letters. */
.labels {
  display: flex;
  align-items: baseline;
  flex: 0 1 auto;
  min-width: 0;
}

@media (max-width: 640px) {
  .labels {
    flex-direction: column;
    align-items: flex-start;
  }

  .labels .name,
  .labels .team {
    max-width: 100%;
  }

  .labels .team {
    margin-inline-start: 0;
  }
}

.spacer {
  flex: 1;
  min-width: var(--primitives-space-8);
}

.body {
  padding: 0 var(--primitives-space-4) var(--primitives-space-8) var(--primitives-space-32);
}

/* A phone has no width to spare for lining the messages up under the name. */
@media (max-width: 640px) {
  .body {
    padding-inline: 0;
  }
}

/* Static, no shimmer - see CardRow.vue for the same convention. */
.skeletonBar {
  display: inline-block;
  border-radius: var(--semantics-controls-xs-corner-radius);
  background: var(--semantics-dividers-color);
}

.skeletonChevron { width: 16px; height: 16px; }
.skeletonAvatar { width: 42px; height: 20px; }
.skeletonName { width: 12rem; height: 0.9em; }
/* Same footprint as the two real nldd-badge pills, so a resolving row does
   not reflow the section around it. */
.skeletonBadge { width: 2.25rem; height: 20px; border-radius: 999px; }
</style>
