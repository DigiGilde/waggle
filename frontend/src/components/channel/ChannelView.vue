<!--
  One channel or conversation, opened to look something up: its name, its
  messages and a composer to write in it. One instance per channel - the route
  keys it - because the pages it holds belong to that channel alone.

  Opened at a message (`anchorId`, from a search hit) it shows the messages
  around that one. While the channel goes on after them there is no composer:
  a message sent would not show up under a window into history.
-->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

import { useChannelHistory } from '../../api/channels';
import { ApiError } from '../../api/client';
import { useMattermostAccounts } from '../../api/hooks';
import { isTokenExpired, type PostvakRowData } from '../../api/unread';
import { useCursorWrites } from '../../composables/useCursorWrites';
import { useStepUp } from '../../composables/useStepUp';
import { OVERVIEW_ICON } from '../../lib/cardIcons';
import { channelMeta, channelTargetFromPost } from '../../lib/channelLabel';
import { isSendBusy } from '../../lib/delayedSend';
import { failureText, relinkText } from '../../lib/mattermostFailure';
import { isPlainClick } from '../../lib/plainClick';
import type { PanelId } from '../../stores/hiddenPanels';
import { useSearchSession } from '../../stores/searchSession';
import ReplyComposer from '../composer/ReplyComposer.vue';
import { channelMessageKey, channelMessageTarget } from '../composer/replyTarget';
import { notificationBus } from '../notifications';
import PageShell from '../PageShell.vue';
import ChannelMessages from './ChannelMessages.vue';

const props = defineProps<{
  accountId: string;
  channelId: string;
  /** The message to open at, the newest one without it. */
  anchorId?: string;
  /** What is unread in it, when that is anything. */
  unread?: PostvakRowData;
  /** The hidden panels to bring back from here. */
  hiddenPanels: PanelId[];
  /** See PageShell. */
  sheetPanel?: PanelId;
}>();

const router = useRouter();
const history = useChannelHistory(props.accountId, props.channelId, props.anchorId);
const { mattermostAccounts } = useMattermostAccounts();

/** This channel at its newest message. */
const latestRoute = computed(() => ({
  name: 'channel',
  params: { accountId: props.accountId, channelId: props.channelId },
}));

function toLatest(e: MouseEvent): void {
  if (!isPlainClick(e)) return;
  e.preventDefault();
  void router.push(latestRoute.value);
}

const channel = computed(() => history.channel.value);
const account = computed(() => mattermostAccounts.value.find((a) => a.id === props.accountId));
const title = computed(() => channel.value?.display_name || 'Kanaal');

const meta = computed(() => {
  const c = channel.value;
  if (!c) return undefined;
  const server = mattermostAccounts.value.length > 1 ? account.value?.label : null;
  return [channelMeta(c, server), c.archived && 'gearchiveerd'].filter(Boolean).join(', ');
});

const stepUp = useStepUp();

const isConversation = computed(
  () => channel.value?.channel_type === 'D' || channel.value?.channel_type === 'G',
);

// The search page opens with this channel as its only filter. The words and
// results of an earlier search go: this starts a new one.
function searchHere(): void {
  const c = channel.value;
  if (!c) return;
  useSearchSession().startIn({
    accountId: props.accountId,
    channelId: c.channel_id,
    label: c.display_name,
  });
  void router.push({ name: 'search' });
}

type Failure = {
  text: string;
  supportingText?: string;
  action: 'retry' | 'channels' | 'latest' | null;
};

/** The channel answered, the message to open at did not. */
function isMessageGone(error: Error): boolean {
  if (!(error instanceof ApiError) || error.status !== 404) return false;
  return (error.body as { detail?: unknown } | null)?.detail === 'message not found';
}

const failure = computed<Failure | null>(() => {
  const error = history.error.value;
  if (!error) return null;
  const notFound = error instanceof ApiError && (error.status === 404 || error.status === 422);
  // An account whose token expired answers 404 as well: the server no longer
  // counts it as linked. The status banner above the page is where
  // reconnecting happens.
  const unlinked = notFound && account.value !== undefined && account.value.status !== 'ok';
  if (isTokenExpired(error) || unlinked) {
    return { text: relinkText('Berichten'), action: null };
  }
  if (isMessageGone(error)) {
    return {
      text: 'Dit bericht is niet gevonden.',
      supportingText: 'Het is verwijderd, of het staat niet in dit kanaal.',
      action: 'latest',
    };
  }
  // 422 is an id Mattermost could never have issued: as unknown as a 404.
  if (notFound) {
    return {
      text: 'Dit kanaal of gesprek is niet gevonden.',
      supportingText: 'Het bestaat niet meer, of je bent er geen lid van.',
      action: 'channels',
    };
  }
  return { text: failureText([error], 'Berichten'), action: 'retry' };
});

const messageTarget = computed(() => {
  const c = channel.value;
  if (!c) return null;
  return channelMessageTarget({
    accountId: props.accountId,
    channelId: c.channel_id,
    channelTarget: channelTargetFromPost({
      channel_type: c.channel_type,
      channel_display_name: c.display_name,
      team_display_name: c.team_display_name,
    }),
  });
});

// A message sent just before the page was opened again is still in the local
// copy until its request settles: a composer mounted now would offer it as
// unsent text. The composer that is sending stays, this only holds a new one.
const messageKey = channelMessageKey(props.accountId, props.channelId);
const earlierSend = ref(isSendBusy(messageKey));
watch(
  () => isSendBusy(messageKey),
  (busy) => {
    if (!busy) earlierSend.value = false;
  },
);

// A sent message shows up in the list above, so the composer starts over
// instead of showing what was just sent.
const composerRound = ref(0);
const endRef = ref<HTMLElement | null>(null);
const composerRef = ref<{ focus: () => void } | null>(null);

async function onSent(): Promise<void> {
  // Someone still in the field goes on typing in the new one. Focus that has
  // moved elsewhere stays there.
  const wasWriting = !!endRef.value?.contains(document.activeElement);
  composerRound.value += 1;
  if (!wasWriting) return;
  await nextTick();
  composerRef.value?.focus();
}

const { channelUnboundedWrite, threadWrite, runWrites } = useCursorWrites(() => ({
  accountId: props.accountId,
  channelId: props.channelId,
}));
const isMarking = ref(false);

/** Also what came in since: this is the one button that says "Alles". */
async function markAllRead(): Promise<void> {
  if (!props.unread || isMarking.value) return;
  const { threads, last_activity_at } = props.unread;
  const hadFocus = document.activeElement?.matches('[data-testid="channel-read-all"]');
  isMarking.value = true;
  await runWrites([channelUnboundedWrite(), ...threads.map((t) => threadWrite(t.id, last_activity_at))]);
  isMarking.value = false;
  await nextTick();
  // The button goes with the last unread message.
  if (hadFocus && !props.unread) endRef.value?.focus({ preventScroll: true });
}

function onScheduled(): void {
  notificationBus.add({
    message: 'Bericht ingepland. Je vindt het onder Uitgaande post.',
    variant: 'success',
  });
}
</script>

<template>
  <PageShell
    :title="title"
    :hidden-panels="hiddenPanels"
    :sheet-panel="sheetPanel"
  >
    <nldd-title
      size="display-3"
      :supporting-text="meta || undefined"
    >
      <h1 id="page-title">
        {{ title }}
      </h1>
      <!-- A channel Mattermost no longer describes has no name for the filter. -->
      <nldd-button
        v-if="channel?.display_name"
        slot="end"
        appearance="secondary"
        size="sm"
        :start-icon="OVERVIEW_ICON.search"
        :text="isConversation ? 'Zoek in dit gesprek' : 'Zoek in dit kanaal'"
        data-testid="channel-search"
        @click="searchHere"
      />
    </nldd-title>

    <nldd-container
      gap="16"
      padding-top="16"
    >
      <nldd-activity-indicator
        v-if="history.isLoading.value"
        show-text
        text="Berichten laden..."
      />
      <nldd-banner
        v-else-if="failure"
        variant="critical"
        :text="failure.text"
        :supporting-text="failure.supportingText"
      >
        <nldd-button
          v-if="failure.action === 'retry'"
          slot="actions"
          appearance="secondary"
          text="Opnieuw proberen"
          :loading="history.isFetching.value || undefined"
          data-testid="channel-retry"
          @click="history.refetch"
        />
        <nldd-button
          v-else-if="failure.action === 'channels'"
          slot="actions"
          appearance="secondary"
          text="Alle kanalen"
          data-testid="channel-other"
          @click="stepUp({ name: 'channels' })"
        />
        <!-- replace: the address of a message that is gone stays out of the
             way of "back". -->
        <nldd-button
          v-else-if="failure.action === 'latest'"
          slot="actions"
          appearance="secondary"
          text="Toon het kanaal"
          data-testid="channel-latest"
          @click="router.replace(latestRoute)"
        />
      </nldd-banner>
      <ChannelMessages
        v-else-if="channel"
        :account-id="accountId"
        :channel="channel"
        :messages="history.messages.value"
        :has-unread="!!unread && !history.hasLater.value"
        :collapsed-threads="history.collapsedThreads.value"
        :current-user="history.currentUser.value"
        :has-earlier="history.hasEarlier.value"
        :loading-earlier="history.isLoadingEarlier.value"
        :earlier-failed="history.earlierFailed.value"
        :anchor-id="anchorId"
        :anchor-root-id="history.anchorPostId.value"
        :has-later="history.hasLater.value"
        :loading-later="history.isLoadingLater.value"
        :later-failed="history.laterFailed.value"
        @load-earlier="history.loadEarlier"
        @load-later="history.loadLater"
      >
        <template #end>
          <nldd-container
            ref="endRef"
            gap="8"
            tabindex="-1"
          >
            <nldd-container
              v-if="unread && !history.hasLater.value"
              horizontal-alignment="left"
            >
              <nldd-button
                size="sm"
                appearance="secondary"
                start-icon="check-mark"
                text="Alles gelezen"
                :loading="isMarking || undefined"
                data-testid="channel-read-all"
                @click="markAllRead"
              />
            </nldd-container>
            <nldd-banner
              v-if="history.isStale.value"
              variant="warning"
              size="sm"
              text="Verversen is mislukt. Je ziet de berichten van eerder."
            />
            <nldd-button
              v-if="history.hasLater.value"
              appearance="accent-transparent"
              width="full"
              end-icon="arrow-right"
              text="Naar de nieuwste berichten"
              :href="router.resolve(latestRoute).href"
              data-testid="channel-to-latest"
              @click="toLatest"
            />
            <nldd-activity-indicator
              v-else-if="earlierSend"
              show-text
              text="Bericht verzenden..."
              data-testid="channel-sending"
            />
            <!-- A channel Mattermost no longer describes cannot be written in,
                 and neither can an archived one. -->
            <ReplyComposer
              v-else-if="messageTarget && channel.display_name && !channel.archived"
              :key="composerRound"
              ref="composerRef"
              :target="messageTarget"
              data-testid="channel-compose"
              @sent="onSent"
              @scheduled="onScheduled"
            />
            <nldd-inline-dialog
              v-if="channel.archived"
              text="Dit kanaal is gearchiveerd"
              supporting-text="Je kunt het lezen. Schrijven en reageren kan hier niet meer."
              data-testid="channel-archived"
            />
          </nldd-container>
        </template>
      </ChannelMessages>
    </nldd-container>
  </PageShell>
</template>
