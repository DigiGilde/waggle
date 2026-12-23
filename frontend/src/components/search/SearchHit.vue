<!--
  One search hit: a line saying where the message is, then the message as the
  rest of the app draws it. A hit has no composer; it leads to its channel,
  which opens at the message.
-->
<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { useRouter } from 'vue-router';

import type { LightboxImage } from '../../composables/useImageLightbox';
import { CHANNEL_KIND_ICON, channelKindIcon, STAGE_ICON, TRACK_ICON } from '../../lib/cardIcons';
import { channelMeta } from '../../lib/channelLabel';
import { isPlainClick } from '../../lib/plainClick';
import type { MergedHit } from '../../lib/searchMerge';
import { formatDateTime } from '../../lib/timeFormat';
import { useSearchSession } from '../../stores/searchSession';
import type { Card, ReactionGroup, Reactor } from '../../types/api';
import MessageItem from '../cards/MessageItem.vue';
import { postvakReactionTarget } from '../composer/reactionTarget';
import MessageActionBar from '../messages/MessageActionBar.vue';
import MessagePromoteMenu from '../postvak/MessagePromoteMenu.vue';

const props = defineProps<{
  hit: MergedHit;
  currentUser: Reactor | null;
  /** More than one server is connected, so the line names which one. */
  showServer: boolean;
  /** The Mattermost link for the message, or null when it cannot be built. */
  permalink: string | null;
}>();

const emit = defineEmits<{ openImages: [images: LightboxImage[], index: number] }>();

const router = useRouter();

const kind = computed(() => props.hit.channel?.channel_type ?? null);
const isConversation = computed(() => kind.value === 'D' || kind.value === 'G');

const kindIcon = computed(() => (kind.value ? channelKindIcon(kind.value) : CHANNEL_KIND_ICON.channel));

const name = computed(() => {
  const given = props.hit.channel?.display_name.trim();
  if (given) return given;
  return isConversation.value ? 'Gesprek' : 'Kanaal';
});

const place = computed(() =>
  channelMeta(props.hit.channel ?? {}, props.showServer ? props.hit.accountLabel : null),
);

const isReply = computed(() => !!props.hit.message.root_id);
const archived = computed(() => props.hit.channel?.archived ?? false);

const cardTag = computed(() => {
  const card = props.hit.card;
  if (!card) return null;
  if (card.completed) return { text: 'Afgerond', icon: STAGE_ICON.voltooid };
  return card.track === 'reading_list'
    ? { text: 'Op je leeslijst', icon: TRACK_ICON.reading_list }
    : { text: 'Op je takenlijst', icon: TRACK_ICON.todo };
});

const target = computed(() => postvakReactionTarget(props.hit.accountId, props.hit.channelId));

// The timestamp is what tells two hits from one person apart in speech. To the
// minute: a relative time is the same for every hit of a month long ago.
const subject = computed(() => {
  const m = props.hit.message;
  return `${m.author_display_name || m.author_username || 'onbekend'}, ${formatDateTime(m.posted_at)}`;
});

const openText = computed(() => (isConversation.value ? 'Toon in gesprek' : 'Toon in kanaal'));

const channelRoute = computed(() => ({
  name: 'channel',
  params: { accountId: props.hit.accountId, channelId: props.hit.channelId },
  query: { bericht: props.hit.message.post_id },
}));

function onOpenClick(e: MouseEvent): void {
  if (!isPlainClick(e)) return;
  e.preventDefault();
  void router.push(channelRoute.value);
}

const { updateHit } = useSearchSession();

function onReactionsChange(reactions: ReactionGroup[]): void {
  updateHit(props.hit.accountId, props.hit.message.post_id, (held) => ({
    ...held,
    message: { ...held.message, reactions },
  }));
}

function onPromoted({ id, track, completed_at }: Card): void {
  updateHit(props.hit.accountId, props.hit.message.post_id, (held) => ({
    ...held,
    card: { id, track, completed: completed_at !== null },
  }));
}

const message = shallowRef<InstanceType<typeof MessageItem> | null>(null);
const bar = shallowRef<InstanceType<typeof MessageActionBar> | null>(null);

// The bar reveals on hover: a menu whose trigger fades from under the pointer is a trap.
const menuOpen = ref(false);

function onMenuToggle(e: Event): void {
  menuOpen.value = (e as ToggleEvent).newState === 'open';
}
</script>

<template>
  <li
    :class="$style.hit"
    data-testid="search-hit"
  >
    <nldd-container
      layout="wrap"
      gap="8"
      padding-inline="12"
      vertical-alignment="center"
    >
      <nldd-icon
        :class="$style.kindIcon"
        :icon="kindIcon"
        size="16"
        aria-hidden="true"
      />
      <span :class="$style.name">{{ name }}</span>
      <span
        v-if="place"
        :class="$style.place"
      >{{ place }}</span>
      <nldd-tag
        v-if="archived"
        color="neutral"
        size="sm"
        text="Gearchiveerd"
      />
      <nldd-tag
        v-if="isReply"
        color="neutral"
        size="sm"
        text="Antwoord in een draadje"
      />
      <nldd-tag
        v-if="cardTag"
        color="neutral"
        size="sm"
        variant="icon-and-text"
        :icon="cardTag.icon"
        :text="cardTag.text"
      />
    </nldd-container>
    <ul role="presentation">
      <MessageItem
        ref="message"
        :msg="hit.message"
        :target="target"
        :account-id="hit.accountId"
        :mentions="{}"
        :current-user="currentUser"
        hide-add-reaction
        :read-only="archived"
        @open-images="(images, index) => emit('openImages', images, index)"
        @focus-add-reaction="bar?.focusReact()"
        @reactions-change="onReactionsChange"
      >
        <template #actions>
          <MessageActionBar
            ref="bar"
            :subject="subject"
            :active="menuOpen"
            :account-id="hit.accountId"
            hide-reply
            :hide-react="archived"
            @react="message?.toggleReaction($event)"
          >
            <template #extra>
              <nldd-button
                size="sm"
                appearance="neutral-base"
                :text="openText"
                :href="router.resolve(channelRoute).href"
                :accessible-label="`${openText}, bericht van ${subject}`"
                data-testid="search-hit-open"
                @click="onOpenClick"
              />
              <nldd-icon-button
                size="sm"
                appearance="neutral-transparent"
                icon="ellipsis"
                popup-type="menu"
                :class="$style.ellipsisMenu"
                :accessible-label="`Meer acties voor het bericht van ${subject}`"
                data-testid="message-action-more"
              >
                <MessagePromoteMenu
                  slot="popup"
                  :account-id="hit.accountId"
                  :channel-id="hit.channelId"
                  :post-id="hit.message.post_id"
                  :permalink="permalink"
                  @toggle="onMenuToggle"
                  @promoted="onPromoted"
                />
              </nldd-icon-button>
            </template>
          </MessageActionBar>
        </template>
      </MessageItem>
    </ul>
  </li>
</template>

<style module>
.name,
.place {
  font-size: var(--primitives-font-size-80);
  overflow-wrap: anywhere;
}

.name {
  font-weight: var(--primitives-font-weight-body-bold);
}

.kindIcon,
.place {
  color: var(--semantics-content-secondary-color);
}

/* NLDD has no vertical-dots icon: rotating the square host reads as one. */
.ellipsisMenu {
  transform: rotate(90deg);
}

.hit :global(.wg-message-actions-extra) {
  gap: var(--primitives-space-4);
}

/* The bar parks its extra control in the message's corner on a phone, which
   fits a lone menu button and not a labelled one: keep both in the bar. */
@media (pointer: coarse), (max-width: 640px) {
  .hit :global(.wg-message-actions-extra) {
    position: static;
  }
}
</style>
