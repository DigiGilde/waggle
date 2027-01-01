<script lang="ts">
interface LeftList {
  query: string;
  limit: number;
  groupLimits: Record<string, number>;
}

// The list as it was left, per history entry. In memory only: a filter can be
// someone's name, which stays out of the browser history.
const left = new Map<number, LeftList>();
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import { useRouter } from 'vue-router';

import { useAllTargets, type AccountTarget } from '../api/mmCompose';
import { initials } from '../components/cards/cardViewUtils';
import PageShell from '../components/PageShell.vue';
import ServerFailureBanner from '../components/ServerFailureBanner.vue';
import ServerTabs from '../components/ServerTabs.vue';
import TopNav from '../components/topnav/TopNav.vue';
import { useServerTabs } from '../composables/useServerTabs';
import { CHANNEL_KIND_ICON, channelKindIcon } from '../lib/cardIcons';
import { groupChannels, type ChannelGroup } from '../lib/channelGroups';
import { channelMeta } from '../lib/channelLabel';
import { matchesTokens, queryTokens, rankTargets } from '../lib/targetRanking';
import { useSearchOverlay } from '../stores/searchOverlay';
import { useSectionCollapseState } from '../stores/sectionCollapseState';

const PAGE_SIZE = 100;

type OpenableGroup = ChannelGroup & { isOpen: boolean };

const router = useRouter();
const targets = useAllTargets();

const searchField = useTemplateRef<HTMLElement>('searchField');
const panel = useTemplateRef<HTMLElement>('panel');
const resultList = useTemplateRef<HTMLElement>('resultList');

// vue-router numbers the history entries. A new page can take the number of an
// older one, but only a page the reader went on from has one after it.
const entry = router.options.history.state;
const position = entry.position as number;
const restored = entry.forward ? left.get(position) : undefined;
const query = ref(restored?.query ?? '');
const limit = ref(restored?.limit ?? PAGE_SIZE);

const { showTabs, activeId, choose, tabs, panelId, panelAttrs } = useServerTabs(
  () => targets.value.accounts,
);
const activeAccount = computed(
  () => targets.value.accounts.find((a) => a.id === activeId.value) ?? null,
);
const namesServer = computed(() => showTabs.value && !activeAccount.value);

function onChooseServer(accountId: string | null) {
  choose(accountId);
  limit.value = PAGE_SIZE;
}

const items = computed(() => {
  const account = activeAccount.value;
  return account ? targets.value.items.filter((t) => t.accountId === account.id) : targets.value.items;
});

const matches = computed(() => {
  // A row shows "@noor". The username it is matched on carries no "@".
  const tokens = queryTokens(query.value).map((t) => t.replace(/^@/, '')).filter(Boolean);
  const found = items.value.filter((t) => matchesTokens(t, tokens));
  // rankTargets only reorders, so the account fields are still there.
  return rankTargets(found, tokens) as AccountTarget[];
});
const shown = computed(() => matches.value.slice(0, limit.value));

const collapse = useSectionCollapseState({});
const groupLimits = ref(restored?.groupLimits ?? {});

const groups = computed(() =>
  query.value.trim()
    ? []
    : groupChannels(items.value, targets.value.accounts).map((g) => {
        const max = groupLimits.value[g.key] ?? PAGE_SIZE;
        return {
          ...g,
          isOpen: collapse.open[collapseKey(g)] ?? false,
          items: g.items.slice(0, max),
          hasMore: g.items.length > max,
        };
      }),
);

// Under a server tab only that server counts: one that failed without earlier
// items is not empty, and one that answered does not wait for the others.
const activeFailed = computed(() => {
  const account = activeAccount.value;
  return (
    !!account &&
    items.value.length === 0 &&
    targets.value.accountErrors.some((e) => e.accountId === account.id)
  );
});
const isPartial = computed(() => {
  const account = activeAccount.value;
  return targets.value.isPartial && (!account || targets.value.pendingAccountIds.includes(account.id));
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
  () =>
    !targets.value.hasNoAccount &&
    (!targets.value.isAllFailed || targets.value.items.length > 0),
);

// Typing swaps the list while focus stays in the field. Nothing while a server
// is still answering: the count would be said twice.
const statusText = computed(() => {
  if (!showList.value || !query.value.trim() || targets.value.isLoading || isPartial.value) return '';
  const count = matches.value.length;
  if (count === 0) return emptyText.value;
  return count === 1 ? '1 kanaal of gesprek' : `${count} kanalen en gesprekken`;
});

// A Mattermost channel id is only unique within its own server.
function targetKey(t: AccountTarget): string {
  return `${t.accountId}-${t.channel_id}`;
}

function collapseKey(g: ChannelGroup): string {
  return `kanalen:${g.key}`;
}

function channelRoute(t: AccountTarget) {
  return { name: 'channel', params: { accountId: t.accountId, channelId: t.channel_id } };
}

// A team without a logo answers 404, and the avatar falls back to the initials.
function teamImageSrc(g: ChannelGroup): string | undefined {
  if (!g.teamId) return undefined;
  return `/api/mm/team-image/${encodeURIComponent(g.teamId)}?account_id=${encodeURIComponent(g.accountId)}`;
}

function groupIcon(g: ChannelGroup) {
  if (g.kind === 'team') return undefined;
  return g.kind === 'direct' ? CHANNEL_KIND_ICON.group : CHANNEL_KIND_ICON.channel;
}

function groupedSupportingText(t: AccountTarget): string | undefined {
  if (t.channel_type === 'G') return 'Groepsgesprek';
  return t.channel_type === 'D' && t.username ? `@${t.username}` : undefined;
}

function onGroupClick(g: OpenableGroup) {
  collapse.set(collapseKey(g), !g.isOpen);
}

// "Toon meer" moves down or disappears, so focus goes on to the first new row.
// A frame later: nldd-list-item focuses the row that was clicked after our listener.
async function focusRow(parent: Element, index: number) {
  await nextTick();
  await new Promise(requestAnimationFrame);
  parent.querySelectorAll<HTMLElement>(':scope > nldd-list-item')[index]?.focus();
}

function showMoreInGroup(e: MouseEvent, g: ChannelGroup) {
  const groupRow = (e.currentTarget as Element).parentElement!;
  groupLimits.value[g.key] = (groupLimits.value[g.key] ?? PAGE_SIZE) + PAGE_SIZE;
  void focusRow(groupRow, g.items.length);
}

function showMoreMatches() {
  const firstNew = shown.value.length;
  limit.value += PAGE_SIZE;
  void focusRow(resultList.value!, firstNew);
}

function onSearchInput(e: Event) {
  query.value = (e as CustomEvent<{ value: string }>).detail.value;
  limit.value = PAGE_SIZE;
}

function onSearchKeydown(e: KeyboardEvent) {
  if (e.key !== 'ArrowDown' || e.isComposing) return;
  if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
  const first = panel.value?.querySelector<HTMLElement>('nldd-list nldd-list-item');
  if (!first) return;
  e.preventDefault();
  first.focus();
}

function openFirst() {
  if (!query.value.trim()) return;
  const first = shown.value[0];
  if (first) void router.push(channelRoute(first));
}

// Modified clicks (new tab) keep the native link behaviour.
function onRowClick(e: MouseEvent, t: AccountTarget) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
  e.preventDefault();
  void router.push(channelRoute(t));
}

// "/" opens the list filter elsewhere. Here the page's own field is the filter.
const overlay = useSearchOverlay();
watch(
  overlay.isOpen,
  (open) => {
    if (!open) return;
    overlay.close();
    void nextTick(() => searchField.value?.focus());
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  left.set(position, { query: query.value, limit: limit.value, groupLimits: groupLimits.value });
});

onMounted(() => {
  // On a phone the keyboard would cover the list.
  if (window.matchMedia('(pointer: fine)').matches) searchField.value?.focus();
});
</script>

<template>
  <PageShell>
    <template #nav>
      <TopNav :show-search="false" />
    </template>
    <nldd-title
      size="display-3"
      class="page-column"
    >
      <h1>Kanalen</h1>
    </nldd-title>

    <nldd-container
      class="page-column"
      gap="16"
      padding-top="16"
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
        ref="panel"
        gap="16"
      >
        <nldd-search-field
          ref="searchField"
          placeholder="Zoek een kanaal of gesprek"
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
          v-else-if="groups.length > 0"
          type="tree"
          accessible-label="Kanalen en gesprekken"
        >
          <nldd-list-item
            v-for="g in groups"
            :key="g.key"
            button
            :expanded="g.isOpen || undefined"
            @click="onGroupClick(g)"
          >
            <nldd-icon-cell
              size="20"
              color="secondary"
              icon="chevron-right"
              disclosure
              divider-start
            />
            <nldd-spacer-cell size="12" />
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
              :text="g.label"
              :supporting-text="namesServer ? g.accountLabel : undefined"
            />
            <!-- .stop: NLDD focuses the group row on every click that reaches it, and scrolls it into view.
                 The spacers put a row's icon under the group's avatar and its name under the group's. -->
            <nldd-list-item
              v-for="t in g.items"
              :key="t.channel_id"
              slot="children"
              :href="router.resolve(channelRoute(t)).href"
              @click.stop="onRowClick($event, t)"
            >
              <nldd-spacer-cell size="32" />
              <nldd-spacer-cell
                size="4"
                divider-start
              />
              <nldd-icon-cell :icon="channelKindIcon(t.channel_type)" />
              <nldd-spacer-cell size="16" />
              <nldd-text-cell
                :text="t.display_name"
                :supporting-text="groupedSupportingText(t)"
              />
              <nldd-icon-cell icon="chevron-right" />
            </nldd-list-item>
            <nldd-list-item
              v-if="g.hasMore"
              slot="children"
              button
              @click.stop="showMoreInGroup($event, g)"
            >
              <nldd-spacer-cell size="32" />
              <nldd-spacer-cell
                size="4"
                divider-start
              />
              <nldd-spacer-cell size="40" />
              <nldd-text-cell text="Toon meer" />
            </nldd-list-item>
          </nldd-list-item>
        </nldd-list>
        <nldd-list
          v-else
          ref="resultList"
          accessible-label="Kanalen en gesprekken"
        >
          <nldd-list-item
            v-for="t in shown"
            :key="targetKey(t)"
            :href="router.resolve(channelRoute(t)).href"
            @click="onRowClick($event, t)"
          >
            <nldd-icon-cell :icon="channelKindIcon(t.channel_type)" />
            <nldd-spacer-cell size="12" />
            <nldd-text-cell
              :text="t.display_name"
              :supporting-text="channelMeta(t, namesServer ? t.accountLabel : null)"
            />
            <nldd-icon-cell icon="chevron-right" />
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
          v-if="groups.length === 0 && matches.length > shown.length"
          horizontal-alignment="center"
        >
          <nldd-button
            appearance="secondary"
            text="Toon meer"
            @click="showMoreMatches"
          />
        </nldd-container>
        <nldd-activity-indicator
          v-if="isPartial"
          show-text
          text="Kanalen laden..."
        />
      </nldd-container>
    </nldd-container>
  </PageShell>
</template>
