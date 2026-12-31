<!--
  Custom emoji picker built on emojibase-data. Replaces emoji-picker-react
  which has no Vue equivalent.

  Props/events surface matches what ReactionBar and ReplyComposer expect:
  - emit('select', { name: string, unicode: string | null }) on emoji click;
    `unicode` is null for a custom emoji, which Mattermost renders from `:name:`
  - emit('close') for outside-click and Escape

  With an `accountId` it also offers that server's custom emoji.
-->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';

import { useCustomEmoji } from '../../api/customEmoji';
import {
  customEmojiImageUrl,
  getAllEmojiEntries,
  nameFromEmoji,
  searchEmojiWithCustom,
  type EmojiEntry,
  type EmojiMatch,
} from '../../lib/emojiLookup';
import styles from './EmojiPicker.module.css';

const props = defineProps<{
  /** The Mattermost account whose custom emoji to offer; none without it. */
  accountId?: string | null;
  /** Inside a popover, which draws the panel and is the dialog. */
  embedded?: boolean;
}>();

const emit = defineEmits<{
  select: [emoji: { name: string; unicode: string | null }];
  close: [];
}>();

const wrapperRef = ref<HTMLDivElement | null>(null);
const searchQuery = ref('');
const searchFieldRef = ref<HTMLElement | null>(null);

const customEmoji = useCustomEmoji(() => props.accountId);
const customAll = computed(() =>
  [...(customEmoji.data.value ?? [])].sort((a, b) => a.localeCompare(b)),
);

// Categories matching emojibase-data groups (0-9, excluding group 2 = components/modifiers)
// We filter these from emojibase-data via hexcode group info.
// For simplicity, we populate categories from the allEntries shortcode list
// grouped by common prefixes - instead let's use a curated popular set per category.

interface EmojiCategory {
  label: string;
  emojis: EmojiEntry[];
}

// Build categorised lists from getAllEmojiEntries using popular shortcodes
const CATEGORY_SHORTCUTS: Array<{ label: string; prefixes: string[] }> = [
  {
    label: 'Smileys',
    prefixes: [
      'smile', 'grin', 'joy', 'wink', 'blush', 'slightly_smiling_face',
      'heart_eyes', 'kissing', 'thinking', 'neutral_face', 'expressionless',
      'confounded', 'sweat', 'sob', 'rage', 'sunglasses', 'nerd',
      'rolling_on_the_floor_laughing', 'partying', 'hugs', 'saluting_face',
      '+1', '-1', 'clap', 'raised_hands', 'wave', 'pray', 'ok_hand',
      'thumbsup', 'thumbsdown', 'tada', 'rocket', 'fire', 'sparkles',
      'star', 'heart', 'broken_heart', 'white_check_mark', 'x',
      'warning', 'question', 'exclamation', 'bulb', 'eyes', 'see_no_evil',
      'muscle', 'point_right', 'point_left', 'point_up', 'point_down',
    ],
  },
];

const allEntries = getAllEmojiEntries();

// Quick lookup: shortcode -> EmojiEntry
const entryByShortcode = new Map<string, EmojiEntry>();
for (const e of allEntries) {
  entryByShortcode.set(e.shortcode, e);
  for (const alias of e.aliases) {
    if (!entryByShortcode.has(alias)) entryByShortcode.set(alias, e);
  }
}

const categories = computed<EmojiCategory[]>(() => {
  if (searchQuery.value.trim()) return [];
  // Build "popular" category
  const popular: EmojiEntry[] = [];
  const seen = new Set<string>();
  for (const { prefixes } of CATEGORY_SHORTCUTS) {
    for (const prefix of prefixes) {
      const entry = entryByShortcode.get(prefix);
      if (entry && !seen.has(entry.shortcode)) {
        seen.add(entry.shortcode);
        popular.push(entry);
      }
    }
  }
  return [{ label: 'Populair', emojis: popular }];
});

const searchResults = computed<EmojiMatch[]>(() => {
  const q = searchQuery.value.trim();
  if (!q) return [];
  return searchEmojiWithCustom(q, customAll.value, 48);
});

function handleSelect(entry: EmojiEntry) {
  const name = nameFromEmoji(entry.emoji) ?? entry.shortcode;
  emit('select', { name, unicode: entry.emoji });
}

// Only reached with an account: the custom list stays empty without one.
function imageUrl(name: string): string {
  return customEmojiImageUrl(name, props.accountId ?? '');
}

function handleSelectCustom(name: string) {
  emit('select', { name, unicode: null });
}

function onDocClick(e: MouseEvent) {
  if (wrapperRef.value && !wrapperRef.value.contains(e.target as Node)) {
    emit('close');
  }
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    // Element-scoped + stopPropagation so Escape closes only the picker, not an
    // enclosing modal that also listens for Escape (mirrors LinkBar).
    e.preventDefault();
    e.stopPropagation();
    emit('close');
  }
}

onMounted(() => {
  document.addEventListener('mousedown', onDocClick);
  searchFieldRef.value?.focus();
});

onUnmounted(() => {
  document.removeEventListener('mousedown', onDocClick);
});
</script>

<template>
  <div
    ref="wrapperRef"
    :class="[styles.wrapper, !embedded && styles.panel]"
    :role="embedded ? 'group' : 'dialog'"
    aria-label="Emoji kiezen"
    @keydown="onKey"
  >
    <div :class="styles.searchRow">
      <nldd-search-field
        ref="searchFieldRef"
        :value="searchQuery"
        placeholder="Zoek emoji..."
        accessible-label="Zoek emoji"
        @input="searchQuery = ($event as CustomEvent<{ value: string }>).detail.value"
      />
    </div>
    <div
      :class="styles.emojiGrid"
      role="listbox"
      aria-label="Emoji resultaten"
    >
      <template v-if="searchQuery.trim()">
        <template
          v-for="hit in searchResults"
          :key="hit.kind === 'unicode' ? hit.entry.shortcode : `custom:${hit.name}`"
        >
          <button
            v-if="hit.kind === 'unicode'"
            type="button"
            :class="styles.emojiBtn"
            :aria-label="hit.entry.shortcode"
            role="option"
            @click="handleSelect(hit.entry)"
          >{{ hit.entry.emoji }}</button>
          <button
            v-else
            type="button"
            :class="styles.emojiBtn"
            :aria-label="hit.name"
            role="option"
            data-custom-emoji
            @click="handleSelectCustom(hit.name)"
          >
            <img
              class="custom-emoji"
              :src="imageUrl(hit.name)"
              :alt="hit.name"
              loading="lazy"
            >
          </button>
        </template>
        <p
          v-if="searchResults.length === 0"
          :class="styles.empty"
        >Geen resultaten</p>
      </template>
      <template v-else>
        <template
          v-for="cat in categories"
          :key="cat.label"
        >
          <div :class="styles.categoryLabel">{{ cat.label }}</div>
          <button
            v-for="entry in cat.emojis"
            :key="entry.shortcode"
            type="button"
            :class="styles.emojiBtn"
            :aria-label="entry.shortcode"
            role="option"
            @click="handleSelect(entry)"
          >{{ entry.emoji }}</button>
        </template>
        <template v-if="accountId && customAll.length">
          <div :class="styles.categoryLabel">Zelfgemaakte emoji</div>
          <button
            v-for="name in customAll"
            :key="`custom:${name}`"
            type="button"
            :class="styles.emojiBtn"
            :aria-label="name"
            role="option"
            data-custom-emoji
            @click="handleSelectCustom(name)"
          >
            <img
              class="custom-emoji"
              :src="imageUrl(name)"
              :alt="name"
              loading="lazy"
            >
          </button>
        </template>
      </template>
    </div>
  </div>
</template>
