import { computed } from 'vue';

import { MAX_ATTACHMENTS } from '../components/attachments/attachmentLimits';
import { useFileUpload } from './useFileUpload';

/**
 * The attachment core shared by ReplyComposer (a reply to a card) and
 * ComposeOverlay (a new message): file uploads plus the derived state both
 * composers need to gate sending and describe upload progress to a screen
 * reader. It deliberately does NOT own send/schedule/undo: those orchestrations
 * differ (a reply runs a state machine and a sent-view; a new message owns its
 * draft across the undo window and closes optimistically), while both already
 * share the scheduleDelayedSend primitive. Draft persistence, target/thread and
 * the editor stack stay with each caller.
 */
export function useMessageComposer() {
  const upload = useFileUpload();
  const { files, addFile } = upload;

  // The refs of files that finished parking - the only ones that can travel with
  // a send or a schedule.
  const doneRefs = computed(() =>
    files.value.flatMap((f) => (f.status === 'done' && f.ref ? [f.ref] : [])),
  );
  const uploadingCount = computed(
    () => files.value.filter((f) => f.status === 'pending' || f.status === 'uploading').length,
  );
  const erroredFiles = computed(() => files.value.filter((f) => f.status === 'error'));

  // Announced through an aria-live region so a keyboard/screen-reader user hears
  // why send is disabled instead of hitting a silently dead button.
  const attachmentStatus = computed(() => {
    if (erroredFiles.value.length > 0) {
      const detail = erroredFiles.value
        .map((f) => (f.error ? `${f.name} (${f.error})` : f.name))
        .join(', ');
      return `Uploaden mislukt: ${detail}. Verwijder de bijlage of probeer opnieuw.`;
    }
    if (uploadingCount.value > 0) {
      return uploadingCount.value === 1
        ? 'Een bijlage wordt geüpload...'
        : `${uploadingCount.value} bijlagen worden geüpload...`;
    }
    return '';
  });

  // Add files up to the MAX_ATTACHMENTS cap. `onError` receives a Dutch message
  // when nothing fit (already at the cap) or when some files were dropped because
  // they exceeded the remaining slots; the caller routes it to its own error line.
  function addFilesUpToCap(incoming: File[], onError: (msg: string) => void): void {
    const slots = MAX_ATTACHMENTS - files.value.length;
    if (slots <= 0) {
      onError(`Maximaal ${MAX_ATTACHMENTS} bijlagen per bericht.`);
      return;
    }
    if (incoming.length > slots) {
      onError(`Maximaal ${MAX_ATTACHMENTS} bijlagen per bericht. Extra bestanden niet toegevoegd.`);
    }
    incoming.slice(0, slots).forEach(addFile);
  }

  return {
    // re-exported from useFileUpload: files, addFile, seedDone, removeFile, retry, clear
    ...upload,
    doneRefs,
    uploadingCount,
    erroredFiles,
    attachmentStatus,
    addFilesUpToCap,
  };
}
