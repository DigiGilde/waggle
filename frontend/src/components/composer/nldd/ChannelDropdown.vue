<!-- ~channel list: the rows the typeahead in NlddMarkdownEditor renders. -->
<script setup lang="ts">
import type { ChannelCandidate } from '../../../types/api';
import styles from './ChannelDropdown.module.css';

defineProps<{
  items: ChannelCandidate[];
  selectedIndex: number;
  /** What to show when there are no items; the parent owns the wording. */
  emptyMessage: string;
  listboxId: string;
}>();
const emit = defineEmits<{ pick: [item: ChannelCandidate] }>();
</script>

<template>
  <div :class="styles.dropdown">
    <ul
      :id="listboxId"
      :class="styles.list"
      role="listbox"
      aria-label="Kanaal-suggesties"
    >
      <li
        v-for="(item, index) in items"
        :id="`${listboxId}-opt-${index}`"
        :key="item.id"
        :class="[styles.item, index === selectedIndex ? styles.itemSelected : '']"
        role="option"
        :aria-selected="index === selectedIndex"
        @mousedown.prevent="emit('pick', item)"
      >
        <nldd-icon
          :icon="item.type === 'P' ? 'lock-closed' : 'globe'"
          size="16"
        />
        <span :class="styles.names">
          <span :class="styles.displayName">{{ item.display_name }}</span>
          <span :class="styles.meta">{{
            item.same_team ? item.reference : item.team_display_name
          }}</span>
        </span>
        <!-- Outside the team being posted in there is no ~slug, so this row
             inserts the URL. The live region says the same in words. -->
        <nldd-icon
          v-if="!item.same_team"
          :class="styles.linkIcon"
          icon="link"
          size="16"
        />
      </li>
      <!-- role=presentation: a listbox may only own options, and this is a
           message. The live region in NlddMarkdownEditor announces it. -->
      <li
        v-if="!items.length"
        :class="styles.empty"
        role="presentation"
      >
        {{ emptyMessage }}
      </li>
    </ul>
  </div>
</template>
