<!--
  :shortcode: list: the rows the typeahead in NlddMarkdownEditor renders.
-->
<script setup lang="ts">
import type { EmojiEntry } from '../../../lib/emojiLookup';
import styles from './EmojiDropdown.module.css';

defineProps<{
  items: EmojiEntry[];
  selectedIndex: number;
  /** What to show when there are no items; the parent owns the wording. */
  emptyMessage: string;
  listboxId: string;
}>();
const emit = defineEmits<{ pick: [item: EmojiEntry] }>();
</script>

<template>
  <div :class="styles.dropdown">
    <ul
      :id="listboxId"
      :class="styles.list"
      role="listbox"
      aria-label="Emoji-suggesties"
    >
      <li
        v-for="(item, index) in items"
        :id="`${listboxId}-opt-${index}`"
        :key="item.shortcode"
        :class="[styles.item, index === selectedIndex ? styles.itemSelected : '']"
        role="option"
        :aria-selected="index === selectedIndex"
        @mousedown.prevent="emit('pick', item)"
      >
        <span :class="styles.glyph">{{ item.emoji }}</span>
        <span :class="styles.label">:{{ item.shortcode }}:</span>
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
