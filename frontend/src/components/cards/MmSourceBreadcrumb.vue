<script setup lang="ts">
import { computed, ref, useId } from 'vue';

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

// Mounted on first use: there is one breadcrumb per card, and only a narrow
// screen shows the trigger. Teleported, or arrow keys in the menu would also
// move between cards.
const levelsMenuId = useId();
const levelsMounted = ref(false);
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
      <nldd-icon-button
        :class="$style.moreCrumb"
        size="xs"
        appearance="neutral-transparent"
        icon="ellipsis"
        accessible-label="Toon volledig bron-pad"
        popup-type="menu"
        :popovertarget="levelsMounted ? levelsMenuId : undefined"
        @focusin="levelsMounted = true"
        @pointerdown.stop="levelsMounted = true"
        @click.stop
      />
      <span
        :class="[$style.crumbSep, $style.moreSep]"
        aria-hidden="true"
      >&gt;</span>
      <Teleport :to="overlayHost">
        <nldd-menu
          v-if="levelsMounted"
          :id="levelsMenuId"
        >
          <nldd-menu-item
            v-for="lvl in hiddenLevels"
            :key="lvl.label"
            :text="lvl.label"
            :href="lvl.url ?? undefined"
            :target="lvl.url && !lvl.url.startsWith('mattermost:') ? '_blank' : undefined"
            :disabled="!lvl.url || undefined"
          />
        </nldd-menu>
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
  /* Not hidden: that puts the baseline at the bottom of the box. */
  overflow: clip;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Desktop: full trail inline; the collapse affordance is hidden. */
.leading { display: contents; }
.moreCrumb,
.moreSep { display: none; }

/* Narrow screens: hide the inline leading crumbs, show the "…" trigger. */
@media (max-width: 700px) {
  .leading { display: none; }
  .channel { max-width: min(9rem, 32vw); }
  .moreCrumb { display: inline-block; vertical-align: middle; }
  .moreSep { display: inline; }
}
</style>
