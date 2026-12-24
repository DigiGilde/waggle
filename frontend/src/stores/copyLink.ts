import { readonly, ref } from 'vue';

import { notificationBus } from '../components/notifications';
import { toMmUrl } from '../lib/mmLinks';

// The link that could not be copied, for CopyLinkDialog to show instead.
const uncopiedLink = ref<string | null>(null);

/**
 * Put a Mattermost link on the clipboard, always as a web link: it has to work
 * for whoever it is sent to, also when Waggle itself opens the desktop app.
 *
 * Call it straight from the click: Safari refuses a clipboard write that does
 * not start in one.
 */
export async function copyMmLink(link: string | null | undefined): Promise<void> {
  const url = toMmUrl(link, 'https');
  if (!url) return;
  try {
    // `navigator.clipboard` is undefined over plain HTTP, which throws too.
    await navigator.clipboard.writeText(url);
    notificationBus.add({ message: 'Link gekopieerd', id: 'copy-link' });
  } catch {
    uncopiedLink.value = url;
  }
}

export function useUncopiedLink() {
  return {
    link: readonly(uncopiedLink),
    dismiss: () => { uncopiedLink.value = null; },
  };
}
