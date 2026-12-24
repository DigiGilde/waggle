<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';

import { useMattermostAccounts } from '../api/hooks';
import {
  useClearStatus,
  useCreateStatus,
  useCurrentStatuses,
  useDeleteStatus,
  usePlannedStatuses,
} from '../api/statuses';
import { notificationBus } from '../components/notifications';
import PageShell from '../components/PageShell.vue';
import StatusDialog from '../components/status/StatusDialog.vue';
import { newStatusDraft, NO_EMOJI, type StatusDraft, usableAccounts } from '../components/status/statusDraft';
import StatusForm from '../components/status/StatusForm.vue';
import StatusRow from '../components/status/StatusRow.vue';
import TopNav from '../components/topnav/TopNav.vue';
import { useNow } from '../composables/useNow';
import { OVERVIEW_ICON } from '../lib/cardIcons';
import { showStatusNotification } from '../lib/statusNotification';
import { formatEnd, formatPeriod, tomorrow } from '../lib/statusTime';
import type { CurrentStatus, PlannedStatusCreate, PlannedStatusRead } from '../types/api';

const { mattermostAccounts, isLoading: accountsLoading, isError: accountsError } = useMattermostAccounts();
const current = useCurrentStatuses();
const planned = usePlannedStatuses();
const create = useCreateStatus();
const remove = useDeleteStatus();
const clear = useClearStatus();

const loading = computed(
  () => accountsLoading.value || current.isLoading.value || planned.isLoading.value,
);
/** A later refresh that fails leaves what the page has, a started form included. */
const failedToLoad = computed(
  () =>
    (accountsError.value && mattermostAccounts.value.length === 0) ||
    (current.isError.value && !current.data.value) ||
    (planned.isError.value && !planned.data.value),
);

// Shared, and it ticks: "morgen" is another day after midnight.
const now = useNow();

const labels = computed(() => new Map(mattermostAccounts.value.map((a) => [a.id, a.label])));
const severalServers = computed(() => mattermostAccounts.value.length > 1);
const usable = computed(() => new Set(usableAccounts(mattermostAccounts.value).map((a) => a.id)));
const canPlan = computed(() => usable.value.size > 0);

function withServer(accountId: string, line: string): string {
  return severalServers.value ? `${labels.value.get(accountId) ?? ''} · ${line}` : line;
}

/** Empty when no server has anything to show. */
const currentRows = computed(() => {
  const items = current.data.value?.items ?? [];
  return items.some((c) => c.status || c.problem) ? items : [];
});

const scheduled = computed(() =>
  (planned.data.value?.items ?? []).filter((p) => p.state === 'scheduled'),
);
const failed = computed(() => (planned.data.value?.items ?? []).filter((p) => p.state === 'failed'));

const PROBLEM = {
  reconnect: 'Koppel deze server opnieuw in Instellingen om je status te zien.',
  unreachable: 'Deze server geeft geen antwoord. Je status is nu niet te zien.',
} as const;

function currentLine(c: CurrentStatus): string {
  if (c.problem) return withServer(c.account_id, PROBLEM[c.problem]);
  if (!c.status) return withServer(c.account_id, 'Je hebt geen status ingesteld.');
  return withServer(c.account_id, formatEnd(c.status.expires_at, new Date(now.value)));
}

function period(p: PlannedStatusRead): string {
  return withServer(p.account_id, formatPeriod(p.starts_at, p.ends_at, new Date(now.value)));
}

const WAITING = {
  reconnect: 'Koppel deze server opnieuw in Instellingen, anders wordt deze status niet gezet.',
  retry: 'Mattermost geeft geen antwoord. Waggle blijft het proberen.',
} as const;

const NOW = newStatusDraft();
const dialog = ref<StatusDraft | null>(null);

const nowForm = ref<InstanceType<typeof StatusForm> | null>(null);
const nowFormKey = ref(0);
/** Until Mattermost shows the new status, the form keeps what was set. */
const settling = ref(false);

/** A started form stays when a refresh brings something to show above it. */
const showNowForm = computed(
  () =>
    canPlan.value &&
    (currentRows.value.length === 0 || (nowForm.value?.started && !settling.value)),
);

async function onNowSet(): Promise<void> {
  settling.value = true;
  await current.refetch();
  settling.value = false;
  nowFormKey.value += 1;
  await keepFocus();
}

/** Closing the dialog gives a row's button its focus back, which would open its
 * tooltip. NLDD 0.34 leaves it closed after a click: remove this with that upgrade. */
const noTooltips = ref(false);
watch(dialog, (open) => (noTooltips.value = open !== null), { flush: 'post' });

const planButton = ref<HTMLElement | null>(null);

const heading = ref<HTMLElement | null>(null);

/** For when the row that had the focus went. */
async function keepFocus(): Promise<void> {
  await nextTick();
  if (document.activeElement !== document.body) return;
  (canPlan.value ? planButton.value : heading.value)?.focus();
}

// The button that set a status goes once Mattermost shows that status.
watch(current.data, () => {
  if (document.activeElement !== document.body) void keepFocus();
});

async function closeDialog(): Promise<void> {
  dialog.value = null;
  await keepFocus();
}

/** The end of a status set outside Waggle, which may run into a planned one:
 * that one takes over at its start anyway. */
function endBeforeNext(accountId: string, end: string | null): string | null {
  if (!end) return end;
  const starts = scheduled.value
    .filter((p) => p.account_id === accountId && Date.parse(p.starts_at) > Date.now())
    .map((p) => p.starts_at);
  return [end, ...starts].reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));
}

function editCurrent(c: CurrentStatus): void {
  if (!c.status) return;
  const row = planned.data.value?.items.find((p) => p.id === c.planned_status_id);
  dialog.value = {
    ...newStatusDraft(),
    id: row?.id ?? null,
    beginFixed: true,
    accountId: c.account_id,
    emoji: c.status.emoji,
    text: c.status.text,
    startsAt: row?.starts_at ?? null,
    endsAt: endBeforeNext(c.account_id, c.status.expires_at),
    noEnd: c.status.expires_at === null,
  };
}

function editPlanned(p: PlannedStatusRead): void {
  const past = (iso: string | null) => iso !== null && Date.parse(iso) <= Date.now();
  dialog.value = {
    id: p.id,
    beginFixed: false,
    accountId: p.account_id,
    emoji: p.emoji,
    text: p.text,
    startsAt: past(p.starts_at) ? null : p.starts_at,
    endsAt: past(p.ends_at) ? null : p.ends_at,
    noEnd: p.ends_at === null,
  };
}

/** Runs `action`, and offers to put the status back. */
async function takeAway(
  action: () => Promise<unknown>,
  message: string,
  restore: PlannedStatusCreate,
): Promise<void> {
  // A second click, before the row is gone.
  if (clear.isPending.value || remove.isPending.value) return;
  try {
    await action();
  } catch (e) {
    notificationBus.add({ message: (e as Error).message, variant: 'critical' });
    return;
  }
  void keepFocus();
  showStatusNotification({
    message,
    undo: () => {
      create.mutateAsync(restore).catch((e: Error) => {
        notificationBus.add({ message: `Terugzetten is mislukt. ${e.message}`, variant: 'critical' });
      });
    },
  });
}

function clearCurrent(c: CurrentStatus): void {
  const status = c.status;
  if (!status) return;
  void takeAway(() => clear.mutateAsync(c.account_id), 'Je status is gewist.', {
    account_ids: [c.account_id],
    emoji: status.emoji || NO_EMOJI,
    text: status.text,
    starts_at: null,
    ends_at: endBeforeNext(c.account_id, status.expires_at),
  });
}

function cancelPlanned(p: PlannedStatusRead): void {
  void takeAway(() => remove.mutateAsync(p.id), 'De geplande status is verwijderd.', {
    account_ids: [p.account_id],
    emoji: p.emoji,
    text: p.text,
    starts_at: p.starts_at,
    ends_at: p.ends_at,
  });
}

function dismissFailed(p: PlannedStatusRead): void {
  remove.mutateAsync(p.id).then(
    keepFocus,
    (e: Error) => notificationBus.add({ message: e.message, variant: 'critical' }),
  );
}
</script>

<template>
  <PageShell>
    <template #nav>
      <TopNav :show-search="false" />
    </template>
    <div class="page-column">
      <nldd-container
        layout="stack"
        gap="24"
        padding-top="8"
        padding-bottom="24"
      >
        <nldd-title size="display-3">
          <h1
            ref="heading"
            tabindex="-1"
          >
            Status
          </h1>
        </nldd-title>
        <nldd-activity-indicator
          v-if="loading"
          show-text
          text="Je status laden"
        />
        <nldd-banner
          v-else-if="failedToLoad"
          variant="critical"
          text="Laden is niet gelukt. Controleer je verbinding en probeer het opnieuw."
        />
        <nldd-inline-dialog
          v-else-if="mattermostAccounts.length === 0"
          icon-color="secondary"
          :icon="OVERVIEW_ICON.status"
          text="Koppel eerst een Mattermost-server in Instellingen."
        />
        <template v-else>
          <section
            v-if="failed.length"
            aria-labelledby="status-failed"
          >
            <nldd-container
              layout="stack"
              gap="8"
            >
              <nldd-title size="display-5">
                <h2 id="status-failed">
                  Niet gelukt
                </h2>
              </nldd-title>
              <nldd-list accessible-label="Statussen die niet zijn gezet">
                <StatusRow
                  v-for="p in failed"
                  :key="p.id"
                  :emoji="p.emoji"
                  :text="p.text"
                  :account-id="p.account_id"
                  :line="period(p)"
                  :warning="p.failure_detail ?? undefined"
                  :no-tooltips="noTooltips"
                  edit-label="Opnieuw instellen"
                  remove-label="Verwijderen"
                  @edit="editPlanned(p)"
                  @remove="dismissFailed(p)"
                />
              </nldd-list>
            </nldd-container>
          </section>
          <section
            aria-labelledby="status-current"
          >
            <nldd-container
              layout="stack"
              gap="8"
            >
              <nldd-title size="display-5">
                <h2 id="status-current">
                  Nu
                </h2>
              </nldd-title>
              <nldd-list
                v-if="currentRows.length"
                accessible-label="Je status nu"
              >
                <StatusRow
                  v-for="c in currentRows"
                  :key="c.account_id"
                  :emoji="c.status?.emoji ?? null"
                  :text="c.status?.text ?? ''"
                  :account-id="c.account_id"
                  :line="currentLine(c)"
                  :set-label="!c.problem && usable.has(c.account_id) ? labels.get(c.account_id) : undefined"
                  :no-tooltips="noTooltips"
                  edit-label="Wijzigen"
                  remove-label="Wissen"
                  @edit="editCurrent(c)"
                  @remove="clearCurrent(c)"
                  @set="dialog = { ...newStatusDraft(), accountId: c.account_id }"
                />
              </nldd-list>
              <p v-else-if="!canPlan">
                Je hebt geen status ingesteld.
              </p>
              <nldd-container
                v-if="showNowForm"
                layout="stack"
                gap="16"
                padding-top="8"
                max-width="28rem"
              >
                <StatusForm
                  ref="nowForm"
                  :key="nowFormKey"
                  :draft="NOW"
                  :accounts="mattermostAccounts"
                  :locked="settling"
                  @saved="onNowSet"
                />
                <nldd-button-group orientation="horizontal">
                  <nldd-button
                    appearance="primary"
                    text="Status instellen"
                    :loading="nowForm?.busy || settling || undefined"
                    @click="nowForm?.save()"
                  />
                </nldd-button-group>
              </nldd-container>
            </nldd-container>
          </section>
          <section
            aria-labelledby="status-planned"
          >
            <nldd-container
              layout="stack"
              gap="8"
            >
              <nldd-title size="display-5">
                <h2 id="status-planned">
                  Gepland
                </h2>
              </nldd-title>
              <nldd-list
                v-if="scheduled.length"
                accessible-label="Geplande statussen"
              >
                <StatusRow
                  v-for="p in scheduled"
                  :key="p.id"
                  :emoji="p.emoji"
                  :text="p.text"
                  :account-id="p.account_id"
                  :line="period(p)"
                  :warning="p.waiting_for ? WAITING[p.waiting_for] : undefined"
                  :tag="p.waiting_for ? 'Nog niet gezet' : undefined"
                  :no-tooltips="noTooltips"
                  edit-label="Wijzigen"
                  remove-label="Verwijderen"
                  @edit="editPlanned(p)"
                  @remove="cancelPlanned(p)"
                />
              </nldd-list>
              <nldd-container
                layout="stack"
                gap="8"
                horizontal-alignment="left"
              >
                <p v-if="!scheduled.length">
                  Je hebt geen statussen gepland.
                </p>
                <nldd-button
                  ref="planButton"
                  appearance="secondary"
                  text="Status plannen"
                  :disabled="!canPlan || undefined"
                  @click="dialog = newStatusDraft(tomorrow())"
                />
              </nldd-container>
            </nldd-container>
          </section>
        </template>
      </nldd-container>
    </div>
    <StatusDialog
      v-if="dialog"
      :draft="dialog"
      :accounts="mattermostAccounts"
      @close="closeDialog"
    />
  </PageShell>
</template>
