<!-- A status emoji by its Mattermost name: the character, or the server's own image. -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import { customEmojiImageUrl, emojiFromMattermostName, isCustomEmojiName } from '../../lib/emojiLookup';
import { NO_EMOJI } from './statusDraft';

const props = defineProps<{ name: string; accountId: string | null }>();

const failed = ref(false);
watch(() => [props.name, props.accountId], () => (failed.value = false));

const shown = computed(() => props.name || NO_EMOJI);
const custom = computed(() => isCustomEmojiName(shown.value));
</script>

<template>
  <img
    v-if="custom && accountId && !failed"
    class="custom-emoji"
    :src="customEmojiImageUrl(shown, accountId)"
    :alt="`:${shown}:`"
    @error="failed = true"
  >
  <span
    v-else
    :class="$style.glyph"
    role="img"
    :aria-label="shown.replaceAll('_', ' ')"
  >{{ emojiFromMattermostName(custom ? NO_EMOJI : shown) }}</span>
</template>

<style module>
/* At the size of the text an emoji is smaller than the icons beside it. */
.glyph {
  font-size: var(--primitives-space-24);
}
</style>
