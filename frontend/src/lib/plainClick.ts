/** A click that stays inside the app. Any other, such as one for a new tab, is the browser's. */
export function isPlainClick(e: MouseEvent): boolean {
  return !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) && e.button === 0;
}
