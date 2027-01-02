import type { PanelId } from '../stores/hiddenPanels';

/**
 * For each of `panes`, the hidden panels to bring back from there: those
 * between it and the one shown before it. `main`, the page, is the last one.
 */
export function hiddenBefore<P extends PanelId | 'main'>(
  panes: readonly P[],
  { shown, panels, hidden }: { shown: P[]; panels: PanelId[]; hidden: PanelId[] },
): Record<P, PanelId[]> {
  const buttons = Object.fromEntries(panes.map((pane) => [pane, []])) as unknown as Record<P, PanelId[]>;
  let from = 0;
  for (const pane of shown) {
    const to = pane === 'main' ? panels.length : panels.indexOf(pane);
    buttons[pane] = panels.slice(from, to).filter((panel) => hidden.includes(panel));
    from = to;
  }
  return buttons;
}
