import type { SelectionRange } from '@codemirror/state';

/**
 * Whether the selection touches `[from, to]` - the rule NLDD's
 * `syntax="hidden"` follows: a construct shows its raw source while the caret
 * is inside or against it, and renders otherwise.
 */
export function isEditing(sel: SelectionRange, from: number, to: number): boolean {
  return sel.from <= to && sel.to >= from;
}
