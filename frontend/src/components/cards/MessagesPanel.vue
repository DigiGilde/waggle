<!-- The messages of one category, beside the one that is open. -->
<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue';
import { useRouter, type RouteLocationRaw } from 'vue-router';

import type { CardContentLookup } from '../../api/cardContent';
import { PAGE_SIZE, useMoreRows, useOpenRow } from '../../composables/useMoreRows';
import { cardBodyPlaceholder } from '../../lib/cardBodyPlaceholder';
import { messageSnippet } from '../../lib/messageSnippet';
import { mmAvatarUrl } from '../../lib/mmLinks';
import { isPlainClick } from '../../lib/plainClick';
import { formatRelative } from '../../lib/timeFormat';
import type { PanelId } from '../../stores/hiddenPanels';
import type { Card } from '../../types/api';
import SidePanel from '../panels/SidePanel.vue';
import { initials } from './cardViewUtils';

const props = defineProps<{
  title: string;
  /** What the list is narrowed down to. */
  query?: string;
  cards: Card[];
  content: CardContentLookup;
  openId: string;
  routeTo: (id: string) => RouteLocationRaw;
  hiddenPanels: PanelId[];
  sheetPanel?: PanelId;
}>();
const emit = defineEmits<{ pick: [id: string] }>();

const router = useRouter();
const list = useTemplateRef<HTMLElement>('list');
const limit = ref(PAGE_SIZE);
const { shown, showMore } = useMoreRows(computed(() => props.cards), limit, list);
useOpenRow({
  openId: () => props.openId,
  index: () => props.cards.findIndex((c) => c.id === props.openId),
  limit,
  list,
});

const rows = computed(() => shown.value.map((card) => {
  const content = props.content.content(card.id);
  const author = content?.author_display_name || content?.author_username || '';
  const channel = content?.channel_type === 'D'
    ? 'Direct bericht'
    : content?.channel_display_name || card.source_data.channel_name;
  return {
    id: card.id,
    author,
    avatar: content?.author_id && card.account_id
      ? mmAvatarUrl(content.author_id, card.account_id, content.author_avatar_version)
      : undefined,
    overline: [channel, formatRelative(content?.posted_at)].filter(Boolean).join(' · '),
    snippet: content
      ? messageSnippet(content.message) || content.attachments[0]?.name
      : props.content.isMissing(card.id)
        ? 'Niet meer beschikbaar in Mattermost'
        : cardBodyPlaceholder(props.content),
  };
}));

function onClick(e: MouseEvent, id: string): void {
  if (!isPlainClick(e)) return;
  e.preventDefault();
  // Going to where the reader is would take that page to its top.
  if (id !== props.openId) emit('pick', id);
}
</script>

<template>
  <SidePanel
    panel="messages"
    :title="title"
    :supporting-text="query && `Gezocht op &quot;${query}&quot;`"
    place="secondary-sidebar"
    :is-page="false"
    :is-opened="false"
    can-hide
    :hidden-panels="hiddenPanels"
    :sheet-panel="sheetPanel"
  >
    <nldd-list
      ref="list"
      type="navigation"
      :accessible-label="title"
      dividers="on-touch"
    >
      <nldd-list-item
        v-for="row in rows"
        :key="row.id"
        :href="router.resolve(routeTo(row.id)).href"
        :current="row.id === openId || undefined"
        @click="onClick($event, row.id)"
      >
        <nldd-cell
          width="fit-content"
          vertical-alignment="top"
        >
          <nldd-avatar
            size="32"
            decorative
            :src="row.avatar"
            :name="row.author"
            :initials="initials(row.author)"
          />
        </nldd-cell>
        <nldd-spacer-cell size="12" />
        <nldd-text-cell
          min-width="0"
          :overline="row.overline"
          :text="row.author || 'Bericht'"
          :supporting-text="row.snippet"
        />
      </nldd-list-item>
    </nldd-list>
    <nldd-container
      v-if="cards.length > rows.length"
      horizontal-alignment="center"
    >
      <nldd-button
        appearance="secondary"
        text="Toon meer"
        @click="showMore"
      />
    </nldd-container>
  </SidePanel>
</template>
