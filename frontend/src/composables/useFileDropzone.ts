import { ref } from 'vue';

/**
 * File drag-and-drop for a composer, shared by ReplyComposer and ComposeOverlay
 * so the drop wiring lives in one place. The caller binds `events` on its own
 * wrapper (no extra DOM level) and renders `<AttachmentDropOverlay>` while
 * `isDraggingFile` is true; the wrapper must be a positioning context.
 *
 * `onFiles` receives the dropped files - route it to `addFilesUpToCap`.
 */
export function useFileDropzone(onFiles: (files: File[]) => void) {
  const isDraggingFile = ref(false);
  // dragenter/leave fire per child element, so count depth rather than toggling
  // a bool - otherwise the overlay flickers while dragging across children.
  let depth = 0;

  function onDragEnter(e: DragEvent): void {
    e.preventDefault();
    if (!e.dataTransfer?.types.includes('Files')) return;
    depth += 1;
    isDraggingFile.value = true;
  }
  function onDragOver(e: DragEvent): void {
    // Required: without preventing dragover the drop event never fires.
    e.preventDefault();
  }
  function onDragLeave(): void {
    depth -= 1;
    if (depth <= 0) {
      depth = 0;
      isDraggingFile.value = false;
    }
  }
  function onDrop(e: DragEvent): void {
    e.preventDefault();
    depth = 0;
    isDraggingFile.value = false;
    onFiles(Array.from(e.dataTransfer?.files ?? []));
  }

  // For a long-lived host (ComposeOverlay stays mounted between opens) that must
  // clear a drag left dangling.
  function reset(): void {
    depth = 0;
    isDraggingFile.value = false;
  }

  return {
    isDraggingFile,
    reset,
    events: {
      dragenter: onDragEnter,
      dragover: onDragOver,
      dragleave: onDragLeave,
      drop: onDrop,
    },
  };
}
