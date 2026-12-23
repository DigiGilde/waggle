<!-- The menu, in the panel left of every page. On a narrow screen it comes over the page. -->
<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { useAccounts, useLogout } from '../../api/hooks';
import { useSendProblems } from '../../composables/useSendProblems';
import { useStatusSummary } from '../../composables/useStatusSummary';
import { ACTION_ICON, OVERVIEW_ICON, TRACK_ICON } from '../../lib/cardIcons';
import { pageOf } from '../../lib/messageRoute';
import { isPlainClick } from '../../lib/plainClick';
import { useComposer } from '../../stores/composer';
import { menuHidden } from '../../stores/menuPanel';
import { closeSheet, showInSheet } from '../../stores/panelSheet';
import type { PanelId } from '../../stores/hiddenPanels';
import { useShortcutHelp } from '../../stores/shortcutHelp';
import HidePanelButton from '../panels/HidePanelButton.vue';
import WaggleBrand from './WaggleBrand.vue';

interface MenuItem {
  text: string;
  icon: string;
  /** Below the text. */
  details?: string;
  /** On the line of the text, cut off where it does not fit. */
  value?: string;
  /** Route names it stands for, the first of which it opens. */
  routes?: string[];
  /** The panel it goes on to where the menu is in a sheet. */
  next?: PanelId;
  action?: () => void;
}

const props = defineProps<{
  /** Over the page instead of beside it. */
  inSheet?: boolean;
}>();

const route = useRoute();
const router = useRouter();
const composer = useComposer();
const shortcutHelp = useShortcutHelp();
const logout = useLogout();

const accounts = useAccounts();
/** Without one there are no teams, and the page of Kanalen says so. */
const hasServer = computed(
  () => accounts.data.value?.accounts.some((a) => a.provider === 'mattermost' && a.connected) ?? true,
);

const { count: sendProblems } = useSendProblems();
// Read live from every server, so not while the menu is out of view.
const status = useStatusSummary(computed(() => props.inSheet || !menuHidden.value));

const groups = computed<{ label: string; heading?: string; items: MenuItem[] }[]>(() => [
  {
    label: 'Menu',
    items: [
      { text: 'Zoeken', icon: OVERVIEW_ICON.search, routes: ['search'] },
      { text: 'Postvak', icon: OVERVIEW_ICON.postvak, routes: ['postvak'] },
      { text: 'Nog te doen', icon: TRACK_ICON.todo, routes: ['nog-te-doen'] },
      { text: 'Meelezen', icon: OVERVIEW_ICON.meelezen, routes: ['meelezen'] },
      { text: 'Leeslijst', icon: TRACK_ICON.reading_list, routes: ['reading-list'] },
    ],
  },
  {
    label: 'Overzichten',
    heading: 'Overzichten',
    items: [
      {
        text: 'Kanalen',
        icon: OVERVIEW_ICON.channels,
        routes: ['channels', 'channel-team', 'channel'],
        next: hasServer.value ? 'teams' : undefined,
      },
      { text: 'Concepten', icon: OVERVIEW_ICON.drafts, routes: ['drafts'] },
      {
        text: 'Uitgaande post',
        icon: OVERVIEW_ICON.outbox,
        details: sendProblems.value > 0 ? `${sendProblems.value} niet verzonden` : undefined,
        routes: ['outbox', 'outbox-category'],
      },
      { text: 'Notities', icon: OVERVIEW_ICON.notes, routes: ['notes'] },
    ],
  },
  {
    label: 'Instellingen en uitleg',
    items: [
      { text: 'Status', icon: OVERVIEW_ICON.status, value: status.value, routes: ['status'] },
      { text: 'Instellingen', icon: 'gear', routes: ['settings'] },
      { text: 'Sneltoetsen', icon: 'question-mark-circle', action: () => shortcutHelp.open() },
      { text: 'Nieuw in Waggle', icon: OVERVIEW_ICON.releases, routes: ['releases'] },
      { text: 'Voorwaarden', icon: OVERVIEW_ICON.terms, routes: ['terms'] },
      // Navigation happens inside the mutation's onSettled - see useLogout.
      { text: 'Uitloggen', icon: 'square-arrow-right-top', action: () => logout.mutate() },
    ],
  },
]);

function hrefOf(item: MenuItem): string | undefined {
  return item.routes && router.resolve({ name: item.routes[0] }).href;
}

function isCurrent(item: MenuItem): boolean {
  return !!item.routes?.includes(pageOf(route));
}

function act(action: () => void): void {
  if (props.inSheet) closeSheet(action);
  else action();
}

// A plain click stays inside the SPA. A modified one (new tab) keeps the native link.
function onClick(e: MouseEvent, item: MenuItem): void {
  if (item.action) {
    act(item.action);
    return;
  }
  if (!isPlainClick(e)) return;
  e.preventDefault();
  if (props.inSheet && item.next) {
    void showInSheet(item.next);
    return;
  }
  closeSheet();
  void router.push({ name: item.routes![0] });
}
</script>

<template>
  <nldd-page
    :slot="inSheet ? undefined : 'primary-sidebar'"
    :tabindex="inSheet ? -1 : undefined"
    accessible-label="Menu"
    landmarks="auto"
    sticky-header
  >
    <nldd-top-title-bar
      v-if="inSheet"
      slot="header"
      text="Menu"
      :heading-level="2"
      dismiss-text="Sluit"
    />
    <nldd-container
      v-else
      slot="header"
      layout="row"
      vertical-alignment="center"
      padding-top="6"
      padding-left="16"
      padding-right="6"
    >
      <nldd-container horizontal-alignment="left">
        <WaggleBrand />
      </nldd-container>
      <HidePanelButton
        v-if="!menuHidden"
        panel="menu"
      />
    </nldd-container>
    <nldd-container
      layout="stack"
      gap="32"
      padding="16"
    >
      <nldd-container
        v-for="(group, index) in groups"
        :key="group.label"
        layout="stack"
        :gap="index === 0 ? '16' : '8'"
      >
        <nldd-button
          v-if="index === 0"
          appearance="secondary"
          width="full"
          text="Nieuw bericht"
          :start-icon="ACTION_ICON.compose"
          data-testid="menu-compose"
          @click="act(() => composer.open())"
        />
        <nldd-title
          v-if="group.heading"
          size="display-6"
        >
          <h2>{{ group.heading }}</h2>
        </nldd-title>
        <nldd-list
          type="navigation"
          :accessible-label="group.label"
          dividers="on-touch"
        >
          <nldd-list-item
            v-for="item in group.items"
            :key="item.text"
            :href="hrefOf(item)"
            :button="!item.routes || undefined"
            :current="isCurrent(item) || undefined"
            @click="onClick($event, item)"
          >
            <nldd-icon-cell
              size="20"
              :icon="item.icon"
            />
            <nldd-spacer-cell size="12" />
            <nldd-text-cell
              :width="item.value ? 'fit-content' : undefined"
              :text="item.text"
              :supporting-text="item.details"
            />
            <nldd-spacer-cell
              v-if="item.value"
              size="12"
            />
            <nldd-text-cell
              v-if="item.value"
              min-width="0px"
              color="secondary"
              horizontal-alignment="right"
            >
              <p><span :class="$style.value">{{ item.value }}</span></p>
            </nldd-text-cell>
            <nldd-icon-cell
              v-if="inSheet && item.next"
              size="20"
              color="secondary"
              icon="chevron-right"
            />
          </nldd-list-item>
        </nldd-list>
      </nldd-container>
    </nldd-container>
  </nldd-page>
</template>

<style module>
/* Inside the paragraph: NLDD resets the styles of the paragraph itself. */
.value {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
