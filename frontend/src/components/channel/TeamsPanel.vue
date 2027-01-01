<!--
  Every team, the direct messages of every server, and one search through all
  that is in them.
-->
<script setup lang="ts">
import { computed, nextTick, onMounted, useTemplateRef } from 'vue';
import { useRouter } from 'vue-router';

import type { AccountTarget, AllTargetsState } from '../../api/mmCompose';
import { rowKey, type PostvakRowData } from '../../api/unread';
import { PAGE_SIZE, useMoreRows } from '../../composables/useMoreRows';
import { useServerTabs } from '../../composables/useServerTabs';
import { CHANNEL_KIND_ICON, channelKindIcon } from '../../lib/cardIcons';
import type { ChannelGroup } from '../../lib/channelGroups';
import { channelMeta } from '../../lib/channelLabel';
import { channelRoute, teamRoute } from '../../lib/channelRows';
import { isPlainClick } from '../../lib/plainClick';
import { matchesTokens, queryTokens, rankTargets } from '../../lib/targetRanking';
import { focusOnceDrawn } from '../../lib/togglePanel';
import type { PanelId } from '../../stores/hiddenPanels';
import { initials } from '../cards/cardViewUtils';
import SidePanel from '../panels/SidePanel.vue';
import ServerFailureBanner from '../ServerFailureBanner.vue';
import ServerTabs from '../ServerTabs.vue';
import UnreadCell from './UnreadCell.vue';

const props = defineProps<{
  targets: AllTargetsState;
  groups: ChannelGroup[];
  /** The channels with something unread, by rowKey. */
  unread: Map<string, PostvakRowData>;
  /** What is open beside it. */
  openGroup?: ChannelGroup;
  openChannel?: AccountTarget;
  isPage: boolean;
  /** In a PanelSheet, where a team leads to the next panel in it. */
  inSheet?: boolean;
  isOpened: boolean;
  /** See SidePanel. */
  parent?: { text: string };
  canHide: boolean;
  hiddenPanels: PanelId[];
}>();
const emit = defineEmits<{
  team: [group: ChannelGroup];
  back: [];
  /** Just before it goes to a channel. */
  pick: [];
}>();

// Kept by the page, so they are as they were left when the panel comes back.
const query = defineModel<string>('query', { required: true });
const limit = defineModel<number>('limit', { required: true });

const router = useRouter();
const searchField = useTemplateRef<HTMLElement>('searchField');
const body = useTemplateRef<HTMLElement>('body');
const resultList = useTemplateRef<HTMLElement>('resultList');

const { showTabs, activeId, choose, tabs, panelId, panelAttrs } = useServerTabs(
  () => props.targets.accounts,
);
const activeAccount = computed(
  () => props.targets.accounts.find((a) => a.id === activeId.value) ?? null,
);
const namesServer = computed(() => showTabs.value && !activeAccount.value);

function onChooseServer(accountId: string | null) {
  choose(accountId);
  limit.value = PAGE_SIZE;
}

function onActiveServer({ accountId }: { accountId: string }): boolean {
  return !activeAccount.value || accountId === activeAccount.value.id;
}
const items = computed(() => props.targets.items.filter(onActiveServer));
const teams = computed(() => (query.value.trim() ? [] : props.groups.filter(onActiveServer)));

const matches = computed(() => {
  // A row shows "@noor". The username it is matched on carries no "@".
  const tokens = queryTokens(query.value).map((t) => t.replace(/^@/, '')).filter(Boolean);
  const found = items.value.filter((t) => matchesTokens(t, tokens));
  // rankTargets only reorders, so the account fields are still there.
  return rankTargets(found, tokens) as AccountTarget[];
});
const { shown, showMore } = useMoreRows(matches, limit, resultList);

// Under a server tab only that server counts: one that failed without earlier
// items is not empty, and one that answered does not wait for the others.
const activeFailed = computed(() => {
  const account = activeAccount.value;
  return (
    !!account &&
    items.value.length === 0 &&
    props.targets.accountErrors.some((e) => e.accountId === account.id)
  );
});
const isPartial = computed(() => {
  const account = activeAccount.value;
  return props.targets.isPartial && (!account || props.targets.pendingAccountIds.includes(account.id));
});

const emptyText = computed(() => {
  if (activeFailed.value) {
    return `De kanalen en gesprekken op ${activeAccount.value!.label} konden niet worden geladen.`;
  }
  const where = activeAccount.value ? ` op ${activeAccount.value.label}` : '';
  return query.value.trim()
    ? `Geen kanaal of gesprek gevonden voor "${query.value.trim()}"${where}.`
    : `Geen kanalen of gesprekken gevonden${where}.`;
});
const emptySupportingText = computed(() => {
  if (activeFailed.value || !query.value.trim()) return undefined;
  return activeAccount.value
    ? 'Probeer een ander woord, of kijk onder "Alle servers".'
    : 'Probeer een ander woord.';
});

// Without any items a failure replaces the list. Earlier items stay usable.
const showList = computed(
  () => !props.targets.hasNoAccount && (!props.targets.isAllFailed || props.targets.items.length > 0),
);

// Typing swaps the list while focus stays in the field. Nothing while a server
// is still answering: the count would be said twice.
const statusText = computed(() => {
  if (!showList.value || !query.value.trim() || props.targets.isLoading || isPartial.value) return '';
  const count = matches.value.length;
  if (count === 0) return emptyText.value;
  return count === 1 ? '1 kanaal of gesprek' : `${count} kanalen en gesprekken`;
});

// A team without a logo answers 404, and the avatar falls back to the initials.
function teamImageSrc(g: ChannelGroup): string | undefined {
  if (!g.teamId) return undefined;
  return `/api/mm/team-image/${encodeURIComponent(g.teamId)}?account_id=${encodeURIComponent(g.accountId)}`;
}

function groupIcon(g: ChannelGroup) {
  if (g.kind === 'team') return undefined;
  return g.kind === 'direct' ? CHANNEL_KIND_ICON.group : CHANNEL_KIND_ICON.channel;
}

function onSearchInput(e: Event) {
  query.value = (e as CustomEvent<{ value: string }>).detail.value;
  limit.value = PAGE_SIZE;
}

function onSearchKeydown(e: KeyboardEvent) {
  if (e.key !== 'ArrowDown' || e.isComposing) return;
  if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
  const first = body.value?.querySelector<HTMLElement>('nldd-list nldd-list-item');
  if (!first) return;
  e.preventDefault();
  first.focus();
}

function goTo(t: AccountTarget) {
  emit('pick');
  // Going to where the reader is would take that page to its top.
  if (t !== props.openChannel) void router.push(channelRoute(t));
}

function openFirst() {
  if (!query.value.trim()) return;
  const first = shown.value[0];
  if (first) goTo(first);
}

function onTeamClick(e: MouseEvent, g: ChannelGroup) {
  if (!isPlainClick(e)) return;
  e.preventDefault();
  if (props.inSheet) emit('team', g);
  else void router.push(teamRoute(g));
}

function onMatchClick(e: MouseEvent, t: AccountTarget) {
  if (!isPlainClick(e)) return;
  e.preventDefault();
  goTo(t);
}

async function focusSearch(): Promise<void> {
  await nextTick();
  focusOnceDrawn(() => searchField.value);
}
defineExpose({ focusSearch });

onMounted(() => {
  // On a phone the keyboard would cover the list.
  if (props.isOpened && window.matchMedia('(pointer: fine)').matches) void focusSearch();
});
</script>

<template>
  <SidePanel
    panel="teams"
    :title="isPage ? 'Kanalen' : 'Teams'"
    :place="inSheet ? 'sheet' : 'primary-sidebar'"
    :is-page="isPage"
    :is-opened="isOpened"
    :parent="parent"
    :can-hide="canHide"
    :hidden-panels="hiddenPanels"
    @back="emit('back')"
  >
    <!-- Stays mounted: a live region only speaks when its text changes. -->
    <p
      class="visually-hidden"
      role="status"
      data-testid="channel-filter-status"
    >
      {{ statusText }}
    </p>
    <ServerFailureBanner
      :state="targets"
      what="Kanalen en gesprekken"
      :others-hidden="activeFailed"
    />

    <ServerTabs
      v-if="showList && showTabs"
      :tabs="tabs"
      :panel-id="panelId"
      @choose="onChooseServer"
    />

    <nldd-container
      v-if="showList"
      v-bind="panelAttrs"
      ref="body"
      layout="stack"
      gap="16"
    >
      <nldd-search-field
        ref="searchField"
        accessible-label="Zoek een kanaal of gesprek"
        placeholder="Zoek een kanaal"
        :value="query"
        @input="onSearchInput"
        @search="openFirst"
        @keydown="onSearchKeydown"
      />

      <nldd-activity-indicator
        v-if="targets.isLoading"
        show-text
        text="Kanalen laden..."
      />
      <nldd-list
        v-else-if="teams.length > 0"
        type="navigation"
        accessible-label="Teams"
        dividers="on-touch"
      >
        <nldd-list-item
          v-for="g in teams"
          :key="g.key"
          :href="router.resolve(teamRoute(g)).href"
          :current="g.key === openGroup?.key || undefined"
          :data-group="g.key"
          @click="onTeamClick($event, g)"
        >
          <nldd-icon-cell size="32">
            <nldd-avatar
              :src="teamImageSrc(g)"
              :initials="g.kind === 'team' ? initials(g.label) : undefined"
              :icon="groupIcon(g)"
              decorative
            />
          </nldd-icon-cell>
          <nldd-spacer-cell size="12" />
          <nldd-text-cell
            min-width="0"
            :text="g.label"
            :supporting-text="namesServer ? g.accountLabel : undefined"
          />
          <UnreadCell
            :channels="g.items"
            :unread="unread"
            brief
          />
          <nldd-icon-cell
            size="20"
            color="secondary"
            icon="chevron-right"
          />
        </nldd-list-item>
      </nldd-list>
      <nldd-list
        v-else
        ref="resultList"
        type="navigation"
        accessible-label="Kanalen en gesprekken"
        dividers="on-touch"
      >
        <nldd-list-item
          v-for="t in shown"
          :key="rowKey(t)"
          :href="router.resolve(channelRoute(t)).href"
          :current="t === openChannel || undefined"
          @click="onMatchClick($event, t)"
        >
          <nldd-icon-cell
            size="20"
            :icon="channelKindIcon(t.channel_type)"
          />
          <nldd-spacer-cell size="12" />
          <nldd-text-cell
            min-width="0"
            :text="t.display_name"
            :supporting-text="channelMeta(t, namesServer ? t.accountLabel : null)"
          />
          <UnreadCell
            :channels="[t]"
            :unread="unread"
          />
        </nldd-list-item>
        <nldd-inline-dialog
          v-if="shown.length === 0 && !isPartial"
          slot="empty"
          :text="emptyText"
          :supporting-text="emptySupportingText"
        >
          <nldd-button
            v-if="activeFailed && !targets.isAllFailed"
            slot="actions"
            appearance="secondary"
            text="Opnieuw proberen"
            @click="targets.refetch"
          />
        </nldd-inline-dialog>
      </nldd-list>

      <nldd-container
        v-if="teams.length === 0 && matches.length > shown.length"
        horizontal-alignment="center"
      >
        <nldd-button
          appearance="secondary"
          text="Toon meer"
          @click="showMore"
        />
      </nldd-container>
      <nldd-activity-indicator
        v-if="isPartial"
        show-text
        text="Kanalen laden..."
      />
    </nldd-container>
  </SidePanel>
</template>
