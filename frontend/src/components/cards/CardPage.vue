<!--
  A saved message as a page of its own, with the list it was opened from behind
  it. Mount it with the card's id as its key: every message starts at the top,
  with focus on its title and nothing of the one before.
-->
<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted } from 'vue';
import type { RouteLocationRaw } from 'vue-router';

import { useCardsContent } from '../../api/cardContent';
import { useSettings } from '../../api/hooks';
import { useAccountBadge } from '../../composables/useAccountBadge';
import { useCard } from '../../composables/useCard';
import { useStepUp } from '../../composables/useStepUp';
import { ACTION_ICON } from '../../lib/cardIcons';
import { isEditableTarget } from '../../lib/editableTarget';
import { mmAvatarUrl, mmSchemeFor, toMmUrl } from '../../lib/mmLinks';
import { PAGE_TITLE_ID } from '../../lib/pageFocus';
import { copyMmLink } from '../../stores/copyLink';
import type { PanelId } from '../../stores/hiddenPanels';
import { isOverlayOpen } from '../../stores/overlayHost';
import PageShell from '../PageShell.vue';
import { initials } from './cardViewUtils';
import MmSourceBreadcrumb from './MmSourceBreadcrumb.vue';

// Apart from the page, so that the editor is not loaded with every list.
const CardDetails = defineAsyncComponent(() => import('./CardDetails.vue'));

const props = defineProps<{
  cardId: string;
  /** The list it was opened from. */
  parent: { text: string; to: RouteLocationRaw };
  /** That list is in view, which makes it the way back. */
  isBesideList?: boolean;
  /** Open at "Mijn notities" rather than at the top: what the search found is in there. */
  openAtNotes?: boolean;
  hiddenPanels?: PanelId[];
  sheetPanel?: PanelId;
  /** The messages before and after it in that list. */
  previous?: string;
  next?: string;
  /** Steps 4-7 of the todo tour live in here. Absent outside the tour. */
  tourStep?: number;
}>();
const emit = defineEmits<{ step: [id: string]; tourClose: [reason: string] }>();

const { card, state, retry } = useCard(props.cardId);
// The query the list runs, for one card: it usually costs no request.
const lookup = useCardsContent(computed(() => (card.value ? [card.value.id] : [])));
const content = computed(() => lookup.value.content(props.cardId));
const author = computed(() => content.value?.author_display_name || content.value?.author_username || '');
const date = computed(() => {
  const posted = content.value?.posted_at;
  return posted && new Date(posted).toLocaleString('nl-NL', { dateStyle: 'full', timeStyle: 'short' });
});
const title = computed(() => (author.value ? `Bericht van ${author.value}` : 'Bericht'));

const settings = useSettings();
const scheme = computed(() => mmSchemeFor(settings.data.value?.open_links_in_desktop_app ?? false));
const server = useAccountBadge(() => card.value);
const source = computed(() => toMmUrl(card.value?.source_data.permalink, scheme.value));

const stepUp = useStepUp();
function close(): void {
  stepUp(props.parent.to);
}

/** Something over the page, or the field with focus, takes Escape before the page does. */
function onKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || e.defaultPrevented || isEditableTarget(e) || isOverlayOpen()) return;
  if (e.composedPath().some((el) => el instanceof Element && el.matches(':popover-open'))) return;
  close();
}
onMounted(() => document.addEventListener('keydown', onKeydown));
onUnmounted(() => document.removeEventListener('keydown', onKeydown));
</script>

<template>
  <PageShell
    :title="title"
    :parent="isBesideList ? undefined : parent"
    :hidden-panels="hiddenPanels"
    :sheet-panel="sheetPanel"
  >
    <template
      v-if="source"
      #toolbar
    >
      <nldd-toolbar accessible-label="Bericht">
        <nldd-toolbar-item slot="end">
          <nldd-icon-button
            appearance="neutral-transparent"
            icon="square-arrow-right-top"
            :text="scheme === 'mattermost' ? 'Openen in desktop-app' : 'Openen in browser'"
            :href="source"
            :target="scheme === 'https' ? '_blank' : undefined"
          />
        </nldd-toolbar-item>
        <nldd-toolbar-item slot="end">
          <nldd-icon-button
            appearance="neutral-transparent"
            :icon="ACTION_ICON.copyLink"
            text="Kopieer link"
            @click="copyMmLink(source)"
          />
        </nldd-toolbar-item>
      </nldd-toolbar>
    </template>

    <nldd-container gap="8">
      <div
        v-if="card"
        :class="$style.source"
      >
        <MmSourceBreadcrumb
          :sd="card.source_data"
          :content="content"
          :content-settled="lookup.isMissing(cardId)"
          :scheme="scheme"
          :server="server?.label"
          :server-url="server?.url"
        />
      </div>
      <nldd-container
        layout="row"
        gap="12"
      >
        <nldd-avatar
          size="40"
          decorative
          :src="content?.author_id && card?.account_id
            ? mmAvatarUrl(content.author_id, card.account_id, content.author_avatar_version)
            : undefined"
          :name="author"
          :initials="initials(author)"
        />
        <nldd-title
          size="display-5"
          :supporting-text="date"
        >
          <h1 :id="PAGE_TITLE_ID">
            <nldd-visually-hidden v-if="author">Bericht van </nldd-visually-hidden>{{ author || 'Bericht' }}
          </h1>
        </nldd-title>
      </nldd-container>
    </nldd-container>

    <CardDetails
      v-if="card"
      :card="card"
      :lookup="lookup"
      :scheme="scheme"
      :previous="previous"
      :next="next"
      :open-at-notes="openAtNotes"
      :tour-step="tourStep"
      @step="emit('step', $event)"
      @close="close"
      @tour-close="emit('tourClose', $event)"
    />
    <nldd-activity-indicator
      v-else-if="state === 'loading'"
      show-text
      text="Bericht laden..."
    />
    <nldd-inline-dialog
      v-else-if="state === 'not-found'"
      text="Dit bericht is niet gevonden."
      supporting-text="Het is niet meer bij je bewaard."
    />
    <nldd-inline-dialog
      v-else
      text="Het bericht kon niet worden geladen."
    >
      <nldd-button
        slot="actions"
        appearance="secondary"
        text="Opnieuw proberen"
        @click="retry"
      />
    </nldd-inline-dialog>
    <slot />
  </PageShell>
</template>

<style module>
/* Where it came from: metadata about the message, not its title. */
.source {
  font-size: var(--primitives-font-size-80);
  color: var(--semantics-content-secondary-color);
}
</style>
