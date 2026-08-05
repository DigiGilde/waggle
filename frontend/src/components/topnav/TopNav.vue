<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';

import { useLogout } from '../../api/hooks';
import { OVERVIEW_ICON, TRACK_ICON } from '../../lib/cardIcons';
import { useComposer } from '../../stores/composer';
import { useSearchOverlay } from '../../stores/searchOverlay';
import { useShortcutHelp } from '../../stores/shortcutHelp';
import Hint from '../hints/Hint.vue';
import DevUserSwitcher from './DevUserSwitcher.vue';

defineProps<{
  /** Whether to include the "Zoeken" item in the dropdown. Pages without
   *  searchable content (Settings) should pass `false`. */
  showSearch?: boolean;
  /** When true, shows a coach-mark anchored to the menu trigger. */
  hintActive?: boolean;
}>();

const emit = defineEmits<{
  hintClose: [reason: string];
  /** Fires when the dropdown closes. The inbox tour waits for this before
   *  advancing to step 2, so its coach-mark never lands behind the open menu. */
  menuClosed: [];
}>();

const router = useRouter();
const overlay = useSearchOverlay();
const composer = useComposer();
const shortcutHelp = useShortcutHelp();
const logout = useLogout();

const triggerRef = ref<HTMLButtonElement | null>(null);
const menuRef = ref<(HTMLElement & {
  anchorElement: Element | null;
  showPopover: () => void;
  hidePopover: () => void;
}) | null>(null);
const open = ref(false);

function toggle() {
  const menu = menuRef.value;
  if (!menu || !triggerRef.value) return;
  if (open.value) {
    menu.hidePopover();
  } else {
    menu.anchorElement = triggerRef.value;
    menu.showPopover();
  }
}

function onMenuToggle(e: Event) {
  const ev = e as ToggleEvent;
  open.value = ev.newState === 'open';
  if (ev.newState !== 'open') emit('menuClosed');
}

function onMenuSelect(e: Event) {
  // nldd-menu-item's `select` event has no detail; identify the clicked
  // item via e.target (composed=true re-targets to the host).
  const target = e.target;
  if (!(target instanceof HTMLElement)) return;
  const value = target.getAttribute('value');
  if (!value) return;
  switch (value) {
    case 'compose':
      composer.open();
      break;
    case 'inbox':
      router.push('/');
      break;
    case 'leeslijst':
      router.push('/leeslijst');
      break;
    case 'concepten':
      router.push('/concept-berichten');
      break;
    case 'uitgaande-post':
      router.push('/uitgaande-post');
      break;
    case 'notities':
      router.push('/notities');
      break;
    case 'instellingen':
      router.push('/instellingen');
      break;
    case 'sneltoetsen':
      shortcutHelp.open();
      break;
    case 'voorwaarden':
      router.push('/voorwaarden');
      break;
    case 'search':
      overlay.open();
      break;
    case 'logout':
      // Navigation happens inside the mutation's onSettled — see useLogout.
      logout.mutate();
      break;
  }
}

onMounted(() => {
  menuRef.value?.addEventListener('toggle', onMenuToggle);
});
onBeforeUnmount(() => {
  menuRef.value?.removeEventListener('toggle', onMenuToggle);
});
</script>

<template>
  <header :class="$style.header">
    <Hint
      :active="!!hintActive"
      text="Het menu en zoeken"
      supporting-text="Inbox, leeslijst, instellingen en zoeken zitten hier - of druk op / om direct te zoeken."
      placement="bottom"
      @close="emit('hintClose', $event)"
    >
      <button
        ref="triggerRef"
        type="button"
        :class="$style.trigger"
        :aria-expanded="open"
        aria-haspopup="menu"
        aria-label="Waggle-menu"
        @click="toggle"
      >
        <span
          :class="$style.logo"
          aria-hidden="true"
        >W</span>
        <span
          :class="$style.wordmark"
          aria-hidden="true"
        >aggle</span>
        <nldd-icon
          name="chevron-down"
          :class="[$style.chevron, open ? $style.chevronOpen : '']"
          size="16"
          aria-hidden="true"
        />
      </button>
    </Hint>
    <nldd-menu
      ref="menuRef"
      placement="bottom"
      width="220px"
      @select="onMenuSelect"
    >
      <nldd-menu-item
        value="compose"
        text="Nieuw bericht"
        icon="file-text-pencil"
      />
      <nldd-menu-divider />
      <nldd-menu-item
        value="inbox"
        text="Inbox"
        :icon="TRACK_ICON.inbox"
      />
      <nldd-menu-item
        value="leeslijst"
        text="Leeslijst"
        :icon="TRACK_ICON.reading_list"
      />
      <nldd-menu-divider />
      <nldd-menu-item value="concepten" text="Concepten" :icon="OVERVIEW_ICON.drafts" />
      <nldd-menu-item value="uitgaande-post" text="Uitgaande post" :icon="OVERVIEW_ICON.outbox" />
      <nldd-menu-item value="notities" text="Notities" :icon="OVERVIEW_ICON.notes" />
      <nldd-menu-divider />
      <nldd-menu-item
        v-if="showSearch"
        value="search"
        text="Zoeken"
        icon="magnifier"
      />
      <nldd-menu-divider v-if="showSearch" />
      <nldd-menu-item value="instellingen" text="Instellingen" icon="gear" />
      <nldd-menu-item value="sneltoetsen" text="Sneltoetsen" icon="question-mark-circle" />
      <nldd-menu-item value="voorwaarden" text="Voorwaarden" :icon="OVERVIEW_ICON.terms" />
      <nldd-menu-item value="logout" text="Uitloggen" icon="square-arrow-right-top" />
    </nldd-menu>
    <DevUserSwitcher />
  </header>
</template>

<style module>
.header {
  display: flex;
  justify-content: center;
  align-items: center;
  height: var(--topnav-height);
  box-sizing: border-box;
  padding: 0 var(--primitives-space-24);
  background: var(--semantics-surfaces-base-background-color);
  position: sticky;
  top: 0;
  /* Above dragged cards (z-index 2), below modal overlay (z-index 100). */
  z-index: 10;
}

.trigger {
  display: inline-flex;
  align-items: center;
  /* W-block flows into "aggle" as one wordmark ([W]aggle). */
  gap: 4px;
  background: transparent;
  border: 0;
  padding: 4px;
  margin: -4px;
  border-radius: var(--primitives-corner-radius-xs);
  color: var(--semantics-content-color);
  font-family: inherit;
}
.trigger:hover .chevron {
  color: var(--semantics-content-color);
}

.logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  /* NLDD's own brand bar puts the mark at 40-48px and the wordmark at
     18-22.78px, rising with the breakpoint. Ours is a compact square rather
     than the Rijkslogo ribbon, so this follows the ratio and not the absolute
     size: a 32px block against the lg wordmark. */
  width: var(--primitives-space-32);
  height: var(--primitives-space-32);
  background: var(--semantics-links-color);
  color: var(--color-primary-fg);
  border-radius: var(--primitives-corner-radius-sm);
  font-size: var(--primitives-font-size-200);
  font-weight: var(--primitives-font-weight-body-bold);
  line-height: 1;
  flex-shrink: 0;
}

.wordmark {
  /* display-4-sm: what nldd-top-navigation-bar itself uses on desktop. */
  font-size: var(--primitives-font-size-300);
  font-weight: var(--primitives-font-weight-body-bold);
  white-space: nowrap;
  letter-spacing: -0.01em;
}

.chevron {
  color: var(--semantics-content-secondary-color);
  transition: transform var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default), color var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default);
  margin-left: 2px;
}
.chevronOpen {
  transform: rotate(180deg);
  color: var(--semantics-content-color);
}
</style>
