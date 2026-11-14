<script setup lang="ts">
// The shared body of the Postvak and Meelezen pages: same row rendering,
// expand behaviour, loading/empty/error states - only the filtered rows and
// the empty-state text differ per page (see Postvak.vue / Meelezen.vue).
import { computed, nextTick, ref, useId, watch } from 'vue';

import {
  isRateLimited,
  isTokenExpired,
  rowKey,
  type PostvakRowData,
  type UnreadState,
} from '../../api/unread';
import { useSettings } from '../../api/hooks';
import { getFocusableWithin, useCardKeyboardNav } from '../../composables/useCardKeyboardNav';
import { isEditableTarget } from '../../lib/editableTarget';
import { listNeedsIconSlot } from '../../lib/postvakRowIcon';
import { loadServerTab, saveServerTab } from '../../lib/serverTab';
import { groupRowsByTeam } from '../../lib/postvakTeamBlocks';
import EmptyState from '../cards/EmptyState.vue';
import PostvakRow from './PostvakRow.vue';

const SKELETON_ROWS = 3;

const props = defineProps<{
  unread: UnreadState;
  rows: PostvakRowData[];
  emptyText: string;
  emptySupportingText: string;
  accessibleLabel: string;
  /** First-run tour coach-marks, both anchored on the first row only. */
  rowHintActive?: boolean;
  doneHintActive?: boolean;
}>();

const emit = defineEmits<{ rowHintClose: [reason: string]; doneHintClose: [reason: string] }>();

// With one server there is nothing to choose between: no tab bar at all.
const showTabs = computed(() => props.unread.accounts.length > 1);

// `null` is "Alle servers". A stored account that is no longer connected falls
// back to it without being forgotten: the accounts are still loading on the
// first render too.
const chosenTab = ref<string | null>(loadServerTab());
const activeTab = computed(() => {
  const id = chosenTab.value;
  return showTabs.value && id && props.unread.accounts.some((a) => a.id === id) ? id : null;
});

function onTabChange(event: Event) {
  const item = (event as CustomEvent<{ item: HTMLElement }>).detail?.item;
  const id = item?.dataset.accountId || null;
  chosenTab.value = id;
  saveServerTab(id);
}

function unreadSum(rows: PostvakRowData[]): number {
  return rows.reduce((sum, row) => sum + row.unread_count, 0);
}

/** No count while loading: "(0)" read as nothing unread on every server. */
function tabText(label: string, rows: PostvakRowData[]): string {
  return props.unread.isLoading ? label : `${label} (${unreadSum(rows)})`;
}

const tabs = computed(() => [
  { accountId: null, text: tabText('Alle servers', props.rows) },
  ...props.unread.accounts.map((a) => ({
    accountId: a.id,
    text: tabText(a.label, props.rows.filter((row) => row.accountId === a.id)),
  })),
]);

const idPrefix = useId();
function tabDomId(accountId: string | null): string {
  return `${idPrefix}-tab-${accountId ?? 'all'}`;
}

interface RowBlock {
  key: string;
  /** The server under "Alle servers", or the team when grouped by team. */
  heading: string | null;
  rows: PostvakRowData[];
  /** The heading names the team, so the rows do not repeat it. */
  teamInHeading?: boolean;
}

const settings = useSettings();
const groupByTeam = computed(() => settings.data.value?.group_unread_by_team ?? false);

function serverLabel(accountId: string): string {
  return props.unread.accounts.find((a) => a.id === accountId)?.label ?? '';
}

const blocks = computed<RowBlock[]>(() => {
  const active = activeTab.value;
  if (groupByTeam.value) {
    const rows = active ? props.rows.filter((row) => row.accountId === active) : props.rows;
    const withServer = showTabs.value && !active;
    return groupRowsByTeam(rows, withServer ? serverLabel : undefined).map((b) => ({
      ...b,
      teamInHeading: true,
    }));
  }
  if (!showTabs.value) return [{ key: 'all', heading: null, rows: props.rows }];
  if (active) {
    return [{ key: active, heading: null, rows: props.rows.filter((row) => row.accountId === active) }];
  }
  return props.unread.accounts
    .map((a) => ({ key: a.id, heading: a.label, rows: props.rows.filter((row) => row.accountId === a.id) }))
    .filter((block) => block.rows.length > 0);
});

const visibleRowCount = computed(() => blocks.value.reduce((n, b) => n + b.rows.length, 0));

// "Tot hier gelezen" only exists once its row is expanded, so the tour opens
// the first row on the caller's behalf for that step.
const firstRowKey = computed(() => {
  const row = blocks.value.find((b) => b.rows.length > 0)?.rows[0];
  return row ? rowKey(row) : null;
});

// Each server or team block is its own group: arrows move within it, Tab jumps on.
const bodyRef = ref<HTMLElement | null>(null);

/**
 * What sits inside an expanded row, in the order it is drawn: its messages and
 * the "Tot hier gelezen" button that ends it. Read from the DOM rather than
 * passed up - the stream is assembled a component deeper and grows as earlier
 * history is revealed, and its rendered order is exactly the order to walk.
 */
function innerIdsOf(rowKeyValue: string): string[] {
  const container = bodyRef.value;
  if (!container) return [];
  const rowEl = container.querySelector(`[data-nav-id="${CSS.escape(rowKeyValue)}"]`);
  if (!rowEl) return [];
  return Array.from(rowEl.querySelectorAll<HTMLElement>('[data-nav-id]'))
    .map((el) => el.getAttribute('data-nav-id'))
    .filter((id): id is string => !!id);
}

/** One flat walk per block: every row, and everything an open row shows. The
 *  arrows go down the page the way the eye does, so k comes back into the row
 *  above at its last message rather than at its header. */
function getGroups() {
  return blocks.value.map((b) => ({
    cardIds: b.rows.flatMap((row) => {
      const key = rowKey(row);
      return openRowId.value === key ? [key, ...innerIdsOf(key)] : [key];
    }),
  }));
}
const { updateGetGroups } = useCardKeyboardNav({
  containerRef: bodyRef,
  cardAttr: 'data-nav-id',
  // A message carries tabindex="-1" and focuses itself; a row hands focus to
  // its header button, as every card does.
  focusTarget: (unit) =>
    unit.hasAttribute('data-post-id') ? unit : (getFocusableWithin(unit)[0] ?? unit),
  getGroups,
});
watch(blocks, () => updateGetGroups(getGroups));

function messageElement(navId: string): HTMLElement | null {
  return bodyRef.value?.querySelector<HTMLElement>(`[data-nav-id="${CSS.escape(navId)}"]`) ?? null;
}

/**
 * The shortcut past a row's contents: ArrowRight opens a row and jumps to its
 * first message, ArrowLeft returns to the row's own header from anywhere
 * inside it. j/k need neither - they already walk everything - but a row can
 * hold a hundred messages, and leaving one should not take a hundred presses.
 */
function onTreeKey(e: KeyboardEvent) {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  if (isEditableTarget(e)) return;
  const el = e.target instanceof HTMLElement ? e.target : null;
  const unit = el?.closest<HTMLElement>('[data-nav-id]');
  if (!unit) return;
  // A row carries both attributes; everything inside it only has the nav one.
  const isRow = unit.hasAttribute('data-card-id');

  if (e.key === 'ArrowLeft') {
    if (isRow) return;
    const row = unit.parentElement?.closest<HTMLElement>('[data-nav-id]');
    if (!row) return;
    e.preventDefault();
    (getFocusableWithin(row)[0] ?? row).focus();
    return;
  }

  // ArrowRight only means something on a row: there is no level below a message.
  if (!isRow) return;
  const key = unit.getAttribute('data-nav-id');
  if (!key) return;
  e.preventDefault();
  // Closed: open it first. The messages arrive asynchronously, so the jump
  // waits for the row that asked for it.
  openRowId.value = key;
  void nextTick().then(() => {
    const first = innerIdsOf(key)[0];
    if (first) messageElement(first)?.focus();
  });
}


// Some, but not all, connected accounts failed: those rows are just missing,
// the page stays up. Distinct from isAllFailed, which blocks the whole page.
const partialFailure = computed(
  () => !props.unread.isAllFailed && props.unread.accountErrors.length > 0,
);

// Token-expired is already the MmStatusBanner's job (see PageShell.vue) -
// restating it here would be a second banner saying the same thing, so this
// only covers the cases that banner does not.
const failureMessage = computed(() => {
  const errors = props.unread.accountErrors;
  if (errors.some((e) => isRateLimited(e.error))) {
    return 'Mattermost limiteert onze aanvragen. Probeer het over een paar minuten opnieuw.';
  }
  if (errors.length > 0 && errors.every((e) => isTokenExpired(e.error))) {
    return 'Ongelezen berichten kunnen niet worden geladen tot de Mattermost-koppeling is hersteld.';
  }
  return 'Mattermost is niet bereikbaar.';
});

// Which row is expanded - opening one closes any other.
const openRowId = ref<string | null>(null);
function toggleRow(id: string) {
  openRowId.value = openRowId.value === id ? null : id;
}

watch(
  () => props.doneHintActive,
  (active) => {
    if (active && firstRowKey.value) openRowId.value = firstRowKey.value;
  },
);
</script>

<template>
  <div
    ref="bodyRef"
    :class="['page-column', $style.body]"
    @keydown="onTreeKey"
  >
    <!-- "/" is the Postvak, so this is the first thing a new account sees. -->
    <EmptyState v-if="unread.hasNoAccount" />

    <nldd-banner
      v-else-if="unread.isAllFailed"
      variant="critical"
      :text="failureMessage"
    >
      <nldd-button
        slot="actions"
        appearance="secondary"
        text="Opnieuw proberen"
        @click="unread.refetch"
      />
    </nldd-banner>

    <template v-else>
      <nldd-tab-bar
        v-if="showTabs"
        :class="$style.tabs"
        accessible-label="Servers"
        @tab-change="onTabChange"
      >
        <nldd-tab-bar-item
          v-for="tab in tabs"
          :id="tabDomId(tab.accountId)"
          :key="tab.accountId ?? ''"
          :data-account-id="tab.accountId ?? ''"
          :text="tab.text"
          :current="activeTab === tab.accountId || undefined"
        />
      </nldd-tab-bar>

      <nldd-banner
        v-if="partialFailure"
        variant="warning"
        size="sm"
        :text="`Kon geen verbinding maken met ${unread.accountErrors.map((e) => e.label).join(', ')}. De andere account(s) worden wel getoond.`"
      />

      <!-- The tab's button lives in the item's shadow root, so no aria-controls
           can reach this panel; the panel points back at the item instead. -->
      <div
        :role="showTabs ? 'tabpanel' : undefined"
        :aria-labelledby="showTabs ? tabDomId(activeTab) : undefined"
      >
        <!-- `|| undefined`: NLDD reads this with hasAttribute(), so a written
             "false" would read as complete. See CardListView.vue. -->
        <nldd-activity-indicator :complete="!unread.isLoading || undefined">
          <ul
            v-if="unread.isLoading"
            :class="$style.list"
          >
            <PostvakRow
              v-for="n in SKELETON_ROWS"
              :key="`sk-${n}`"
              skeleton
              :open="false"
            />
          </ul>
          <!-- No visible rows here means the fetch settled with nothing, not
               that it is still loading or failed (the banners above cover
               that) - nldd-list's own empty state says so. -->
          <nldd-list
            v-else-if="visibleRowCount === 0"
            appearance="simple"
            :accessible-label="accessibleLabel"
          >
            <nldd-inline-dialog
              slot="empty"
              icon="sparkles"
              icon-color="accent"
              :text="emptyText"
              :supporting-text="emptySupportingText"
              data-testid="empty-state"
            />
          </nldd-list>
          <template v-else>
            <section
              v-for="block in blocks"
              :key="block.key"
              :class="$style.block"
            >
              <h2
                v-if="block.heading"
                :class="$style.blockHeading"
              >{{ block.heading }}</h2>
              <ul
                :class="$style.list"
                :style="{ '--postvak-icon-slot': listNeedsIconSlot(block.rows, block.teamInHeading) ? undefined : '0px' }"
              >
                <PostvakRow
                  v-for="row in block.rows"
                  :key="rowKey(row)"
                  :row="row"
                  :open="openRowId === rowKey(row)"
                  :team-in-heading="block.teamInHeading"
                  :server-label="showTabs ? serverLabel(row.accountId) : undefined"
                  :row-hint-active="!!rowHintActive && rowKey(row) === firstRowKey"
                  :done-hint-active="!!doneHintActive && rowKey(row) === firstRowKey"
                  @toggle="toggleRow(rowKey(row))"
                  @row-hint-close="emit('rowHintClose', $event)"
                  @done-hint-close="emit('doneHintClose', $event)"
                />
              </ul>
            </section>
          </template>
        </nldd-activity-indicator>
      </div>
    </template>
  </div>
</template>

<style module>
/* Off the page title, tab bar or not: the first thing under it sat flush
   against the heading. */
.body {
  margin-block-start: var(--primitives-space-16);
}

.tabs {
  margin-block-end: var(--primitives-space-16);
}

.block + .block {
  margin-block-start: var(--primitives-space-24);
}

/* The tier of a section header on Nog te doen, not a page title: at nldd-title
   size 4 it read as the same level as the h1 above it. */
.blockHeading {
  margin: 0;
  padding-block: var(--primitives-space-8);
  font: inherit;
  font-weight: var(--primitives-font-weight-body-medium);
}

.list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
</style>
