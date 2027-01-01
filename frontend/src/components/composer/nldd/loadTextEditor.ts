/**
 * Loads `<waggle-text-editor>` in a chunk of its own: with CodeMirror it is the
 * largest part of the app, and a page is usable without it.
 */
import { shallowRef } from 'vue';

import { importQuietly } from '../../../lib/staleBundle';

export const textEditorLoaded = shallowRef(false);
export const textEditorFailed = shallowRef(false);

let loading: Promise<void> | null = null;

const importEditor = () => import('./WaggleTextEditor');

function load(attempt: () => Promise<boolean>): Promise<void> {
  loading ??= attempt().then((loaded) => {
    textEditorLoaded.value = loaded;
    textEditorFailed.value = !loaded;
    if (loaded) return;
    loading = null;
    window.addEventListener('online', () => void loadTextEditor(), { once: true });
  });
  return loading;
}

/** Never rejects. A failed load is tried again on the next call, or once back online. */
export function loadTextEditor(): Promise<void> {
  return load(() => importQuietly(importEditor));
}

/**
 * For the retry button. Not quiet: staleBundle.ts then reloads the page when a
 * newer build replaced the chunk, and says so when there is no connection.
 */
export function retryTextEditor(): Promise<void> {
  textEditorFailed.value = false;
  // Vite resolves to nothing when that reload is under way.
  return load(() => importEditor().then(Boolean, () => false));
}
