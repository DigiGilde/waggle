<!-- What a list of messages opens over the page: the profile card behind an
     @-mention and the lightbox behind an image. -->
<script setup lang="ts">
import type { UseImageLightboxResult } from '../../composables/useImageLightbox';
import type { MentionPopoverState } from '../../composables/useMentionPopover';
import ImageLightbox from '../cards/ImageLightbox.vue';
import MentionProfilePopover from '../cards/MentionProfilePopover.vue';

defineProps<{
  accountId: string | null;
  mentionPopover: MentionPopoverState | null;
  lightbox: UseImageLightboxResult;
}>();

const emit = defineEmits<{ closeMention: [] }>();
</script>

<template>
  <MentionProfilePopover
    v-if="mentionPopover"
    :user="mentionPopover.user"
    :account-id="accountId"
    :anchor="mentionPopover.anchor"
    @close="emit('closeMention')"
  />

  <ImageLightbox
    v-if="lightbox.isOpen.value && lightbox.currentImage.value"
    :src="lightbox.currentImage.value.src"
    :alt="lightbox.currentImage.value.alt"
    :position="lightbox.position.value ?? undefined"
    :on-prev="lightbox.prev"
    :on-next="lightbox.next"
    :on-close="lightbox.close"
  />
</template>
