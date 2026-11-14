<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';

import { type MmScheme, parseMmLinks } from '../../lib/mmLinks';
import { overlayHost } from '../../stores/overlayHost';
import type { CardContent, MattermostSourceData } from '../../types/api';

// The card carries the routing refs (channel name, permalink, thread); the
// labels - channel display name, team, DM partner - arrive with the content
// query. `contentSettled` says none is coming - gone post, or failed fetch -
// so the slug is all there will ever be.
const props = defineProps<{
  sd: MattermostSourceData;
  content?: CardContent | null;
  scheme: MmScheme;
  server?: string | null;
  serverUrl?: string | null;
  contentSettled?: boolean;
}>();

// The channel_name slug is Mattermost's URL name, not a name it displays: a last
// resort for a channel that resolved unlabelled, never a stand-in for one still
// loading.
const resolved = computed(() => !!props.content || props.contentSettled === true);

const channelLabel = computed(() => props.content?.channel_display_name || props.sd.channel_name);
const teamName = computed(() => props.content?.team_name || '');

const mmLinks = computed(() => parseMmLinks(props.sd, props.scheme));
const isDm = computed(() => props.content?.channel_type === 'D');

// Leading crumbs (server, team) shown inline on desktop. On narrow screens
// they collapse behind a "…" dropdown so the channel + card-actions still fit.
const hiddenLevels = computed<{ label: string; url: string | null }[]>(() => {
  if (isDm.value) return [];
  const out: { label: string; url: string | null }[] = [];
  if (props.server) out.push({ label: props.server, url: props.serverUrl ?? null });
  if (teamName.value) out.push({ label: teamName.value, url: mmLinks.value?.teamUrl ?? null });
  return out;
});

// Lightweight anchored dropdown, mirroring BubbleMenuButton/TimePresetPicker:
// teleported to <body> (escapes the card's overflow clip), position:fixed just
// below the trigger with a small gap, and always anchored — never a bottom
// sheet. Closes on outside-click / Escape.
const showLevels = ref(false);
const triggerRef = ref<HTMLElement | null>(null);
const menuRef = ref<HTMLElement | null>(null);

function applyMenuPos() {
  const menu = menuRef.value;
  const trigger = triggerRef.value;
  if (!menu || !trigger) return;
  const r = trigger.getBoundingClientRect();
  const GAP = 6;
  const vw = window.innerWidth;
  const width = menu.offsetWidth || 200;
  let left = r.left;
  if (left + width > vw - 8) left = Math.max(8, vw - width - 8);
  // position:fixed -> viewport coords (no scroll offset). CSP-strict: set via
  // the DOM API, not :style, which would emit a blocked inline style attribute.
  menu.style.setProperty('top', `${r.bottom + GAP}px`);
  menu.style.setProperty('left', `${left}px`);
}

function onDocPointer(e: Event) {
  const t = e.target as Node;
  if (menuRef.value?.contains(t) || triggerRef.value?.contains(t)) return;
  showLevels.value = false;
}
function onDocKey(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !showLevels.value) return;
  // Consume the keypress entirely: preventDefault stops the browser's native
  // "Esc closes the topmost <dialog>" default action (this menu usually lives
  // inside CardDetailsModal), stopPropagation stops it reaching ancestor
  // listeners (e.g. the modal's own Escape handler).
  e.preventDefault();
  e.stopPropagation();
  showLevels.value = false;
}

function addListeners() {
  document.addEventListener('mousedown', onDocPointer);
  document.addEventListener('keydown', onDocKey);
  window.addEventListener('resize', applyMenuPos);
  window.addEventListener('scroll', applyMenuPos, true);
}
function removeListeners() {
  document.removeEventListener('mousedown', onDocPointer);
  document.removeEventListener('keydown', onDocKey);
  window.removeEventListener('resize', applyMenuPos);
  window.removeEventListener('scroll', applyMenuPos, true);
}

watch(showLevels, async (open) => {
  if (open) {
    await nextTick();
    applyMenuPos();
    addListeners();
  } else {
    removeListeners();
  }
});
onBeforeUnmount(removeListeners);
</script>

<template>
  <span
    v-if="!resolved"
    :class="$style.skeletonCrumb"
    data-testid="skeleton"
  />
  <template v-else-if="isDm">
    {{ `@${content?.author_username ?? ''}` }}
  </template>
  <template v-else>
    <!-- Narrow screens: collapse server/team behind a "…" dropdown. Hidden on
         desktop via CSS. -->
    <template v-if="hiddenLevels.length">
      <nldd-tooltip text="Toon volledig bron-pad">
        <button
          ref="triggerRef"
          type="button"
          :class="$style.moreCrumb"
          :aria-expanded="showLevels"
          aria-haspopup="menu"
          aria-label="Toon volledig bron-pad"
          @click.stop="showLevels = !showLevels"
          @pointerdown.stop
        >
          <nldd-icon
            icon="ellipsis"
            size="16"
            aria-hidden="true"
          />
        </button>
      </nldd-tooltip>
      <span
        :class="[$style.crumbSep, $style.moreSep]"
        aria-hidden="true"
      >&gt;</span>
      <Teleport :to="overlayHost">
        <div
          v-if="showLevels"
          ref="menuRef"
          :class="$style.levelsMenu"
          role="menu"
        >
          <template
            v-for="lvl in hiddenLevels"
            :key="lvl.label"
          >
            <a
              v-if="lvl.url"
              :href="lvl.url"
              target="_blank"
              rel="noopener noreferrer"
              :class="$style.levelLink"
              role="menuitem"
              @click.stop="showLevels = false"
            >{{ lvl.label }}</a>
            <span
              v-else
              :class="$style.levelLink"
              role="menuitem"
            >{{ lvl.label }}</span>
          </template>
        </div>
      </Teleport>
    </template>

    <!-- Desktop: full inline leading crumbs (hidden on narrow screens). -->
    <span :class="$style.leading">
      <template v-if="server">
        <a
          v-if="serverUrl"
          :href="serverUrl"
          target="_blank"
          rel="noopener noreferrer"
          :class="$style.sourceLink"
          @click.stop
          @pointerdown.stop
        >{{ server }}</a>
        <span v-else>{{ server }}</span>
        <span
          :class="$style.crumbSep"
          aria-hidden="true"
        >&gt;</span>
      </template>
      <template v-if="teamName">
        <a
          v-if="mmLinks?.teamUrl"
          :href="mmLinks.teamUrl"
          target="_blank"
          rel="noopener noreferrer"
          :class="$style.sourceLink"
          @click.stop
          @pointerdown.stop
        >{{ teamName }}</a>
        <template v-else>{{ teamName }}</template>
        <span
          :class="$style.crumbSep"
          aria-hidden="true"
        >&gt;</span>
      </template>
    </span>

    <!-- Current channel + optional thread crumb (always shown). -->
    <a
      v-if="mmLinks?.channelUrl"
      :href="mmLinks.channelUrl"
      target="_blank"
      rel="noopener noreferrer"
      :class="[$style.sourceLink, $style.channel]"
      :title="channelLabel"
      @click.stop
      @pointerdown.stop
    >{{ channelLabel }}</a>
    <span
      v-else
      :class="$style.channel"
      :title="channelLabel"
    >{{ channelLabel }}</span>
    <template v-if="sd.thread_root_id">
      <span
        :class="$style.crumbSep"
        aria-hidden="true"
      >&gt;</span>
      <span :class="$style.threadCrumb">thread</span>
    </template>
  </template>
</template>

<style module>
/* Must shrink the way .channel does: the crumb's flex parent sizes to its
   content, so a fixed width pushes the card into horizontal overflow on a narrow
   screen. Static, no shimmer - see CardRow. */
.skeletonCrumb {
  display: inline-block;
  width: min(11rem, 45vw);
  height: 0.8em;
  vertical-align: middle;
  border-radius: var(--semantics-controls-xs-corner-radius);
  background: var(--semantics-dividers-color);
}

@media (max-width: 700px) {
  .skeletonCrumb { width: min(7rem, 28vw); }
}

.sourceLink {
  color: var(--semantics-content-secondary-color);
  text-decoration: none;
}
.sourceLink:hover {
  color: var(--semantics-links-color);
  text-decoration: underline;
}

.crumbSep {
  color: var(--semantics-content-secondary-color);
  margin: 0 4px;
  opacity: 0.6;
}

.threadCrumb {
  color: var(--semantics-content-secondary-color);
  font-style: italic;
}

/* Cap the channel name so a long one never pushes the card-actions off-edge;
   a truncated name shows an ellipsis. Tighter on narrow screens where the
   action icons compete for the same row. */
.channel {
  display: inline-block;
  max-width: 16rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}

/* Desktop: full trail inline; the collapse affordance is hidden. */
.leading { display: contents; }
.moreCrumb,
.moreSep { display: none; }

/* Teleported anchored dropdown (top-layer-ish via fixed + high z-index). */
.levelsMenu {
  position: fixed;
  z-index: 1000;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: var(--primitives-area-160);
  max-width: calc(100vw - var(--primitives-space-16) * 2);
  padding: var(--primitives-space-4);
  /* Frame as nldd-menu draws one: radius + shadow, no border. */
  background: var(--semantics-surfaces-base-background-color);
  border-radius: var(--semantics-overlays-corner-radius);
  box-shadow: var(--semantics-overlays-box-shadow);
}
.levelLink {
  display: block;
  padding: var(--primitives-space-8) var(--primitives-space-12);
  border-radius: var(--primitives-corner-radius-xs);
  color: var(--semantics-content-color);
  text-decoration: none;
  font-size: var(--primitives-font-size-80);
  white-space: nowrap;
}
.levelLink:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-links-color);
}

/* Narrow screens: hide the inline leading crumbs, show the "…" trigger. */
@media (max-width: 700px) {
  .leading { display: none; }
  .channel { max-width: min(9rem, 32vw); }
  .moreCrumb {
    display: inline-flex;
    align-items: center;
    vertical-align: middle;
    border: 0;
    background: transparent;
    color: var(--semantics-content-secondary-color);
    --context-content-color: var(--semantics-content-secondary-color);
    cursor: pointer;
    padding: 0 2px;
    border-radius: var(--primitives-corner-radius-xs);
  }
  .moreCrumb:hover { color: var(--semantics-links-color); --context-content-color: var(--semantics-links-color); }
  .moreSep { display: inline; }
}
</style>
