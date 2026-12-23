<script setup lang="ts">
// The app menu itself, meant for an nldd-button's `popup` slot - the caller
// sets slot="popup" on this component and Vue passes it to the nldd-menu
// below. A component rather than inline markup because more than one trigger
// can carry it.
import { ref } from 'vue';
import { useRouter } from 'vue-router';

import { useLogout } from '../../api/hooks';
import { useStatusSummary } from '../../composables/useStatusSummary';
import { useSendProblems } from '../../composables/useSendProblems';
import { ACTION_ICON, OVERVIEW_ICON, TRACK_ICON } from '../../lib/cardIcons';
import { useComposer } from '../../stores/composer';
import { useSearchOverlay } from '../../stores/searchOverlay';
import { useShortcutHelp } from '../../stores/shortcutHelp';

defineProps<{
  /** Whether to include the "Zoeken" item. Pages without searchable content
   *  (Settings) should pass `false`. */
  showSearch?: boolean;
  /** Pin the dropdown to a width; omit to let it size to its items. */
  width?: string;
}>();

const emit = defineEmits<{ openChange: [boolean] }>();

const router = useRouter();
const overlay = useSearchOverlay();
const composer = useComposer();
const shortcutHelp = useShortcutHelp();
const logout = useLogout();
const { count: sendProblems } = useSendProblems();
// Read live from every server, so not before the menu shows it.
const opened = ref(false);
const statusDetails = useStatusSummary(opened);

// Actions only. Navigation items are real links handled in onNavClick;
// their select event falls through here as a no-op.
function onMenuSelect(e: Event) {
  // nldd-menu-item's `select` event has no detail; identify the clicked
  // item via e.target (composed=true re-targets to the host).
  const target = e.target;
  if (!(target instanceof HTMLElement)) return;
  switch (target.getAttribute('value')) {
    case 'compose':
      composer.open();
      break;
    case 'search':
      overlay.open();
      break;
    case 'sneltoetsen':
      shortcutHelp.open();
      break;
    case 'logout':
      // Navigation happens inside the mutation's onSettled - see useLogout.
      logout.mutate();
      break;
  }
}

function onMenuToggle(e: Event) {
  const open = (e as ToggleEvent).newState === 'open';
  if (open) opened.value = true;
  emit('openChange', open);
}

// Plain left click stays inside the SPA; modified clicks (new tab) keep the
// native link behavior. Listener sits on the item itself: events do not
// reliably bubble through an nldd-* ancestor in happy-dom.
function onNavClick(e: MouseEvent) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
  const path = (e.currentTarget as HTMLElement).getAttribute('href');
  if (!path) return;
  e.preventDefault();
  router.push(path);
}
</script>

<template>
  <nldd-menu
    placement="bottom-end"
    :width="width"
    @select="onMenuSelect"
    @toggle="onMenuToggle"
  >
    <nldd-menu-item
      value="compose"
      text="Nieuw bericht"
      :icon="ACTION_ICON.compose"
    />
    <nldd-menu-divider />
    <nldd-menu-item
      value="postvak"
      text="Postvak"
      :icon="OVERVIEW_ICON.postvak"
      href="/"
      @click="onNavClick"
    />
    <nldd-menu-item
      value="nog-te-doen"
      text="Nog te doen"
      :icon="TRACK_ICON.todo"
      href="/nog-te-doen"
      @click="onNavClick"
    />
    <nldd-menu-item
      value="meelezen"
      text="Meelezen"
      :icon="OVERVIEW_ICON.meelezen"
      href="/meelezen"
      @click="onNavClick"
    />
    <nldd-menu-item
      value="leeslijst"
      text="Leeslijst"
      :icon="TRACK_ICON.reading_list"
      href="/leeslijst"
      @click="onNavClick"
    />
    <nldd-menu-group text="Overzichten">
      <nldd-menu-item
        value="kanalen"
        text="Kanalen"
        :icon="OVERVIEW_ICON.channels"
        href="/kanalen"
        @click="onNavClick"
      />
      <nldd-menu-item
        value="concepten"
        text="Concepten"
        :icon="OVERVIEW_ICON.drafts"
        href="/concept-berichten"
        @click="onNavClick"
      />
      <nldd-menu-item
        value="uitgaande-post"
        text="Uitgaande post"
        :icon="OVERVIEW_ICON.outbox"
        :details="sendProblems > 0 ? `${sendProblems} niet verzonden` : undefined"
        href="/uitgaande-post"
        @click="onNavClick"
      />
      <nldd-menu-item
        value="notities"
        text="Notities"
        :icon="OVERVIEW_ICON.notes"
        href="/notities"
        @click="onNavClick"
      />
    </nldd-menu-group>
    <nldd-menu-divider />
    <nldd-menu-item
      v-if="showSearch"
      value="search"
      text="Zoeken"
      icon="magnifier"
    />
    <nldd-menu-divider v-if="showSearch" />
    <nldd-menu-item
      value="status"
      text="Status"
      :icon="OVERVIEW_ICON.status"
      :details="statusDetails"
      href="/status"
      @click="onNavClick"
    />
    <nldd-menu-item
      value="instellingen"
      text="Instellingen"
      icon="gear"
      href="/instellingen"
      @click="onNavClick"
    />
    <nldd-menu-item
      value="sneltoetsen"
      text="Sneltoetsen"
      icon="question-mark-circle"
    />
    <nldd-menu-item
      value="nieuw-in-waggle"
      text="Nieuw in Waggle"
      :icon="OVERVIEW_ICON.releases"
      href="/nieuw-in-waggle"
      @click="onNavClick"
    />
    <nldd-menu-item
      value="voorwaarden"
      text="Voorwaarden"
      :icon="OVERVIEW_ICON.terms"
      href="/voorwaarden"
      @click="onNavClick"
    />
    <nldd-menu-item
      value="logout"
      text="Uitloggen"
      icon="square-arrow-right-top"
    />
  </nldd-menu>
</template>
