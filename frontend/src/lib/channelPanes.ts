import type { PanelId } from '../stores/hiddenPanels';

/** The minimum widths in .panes of routes/Kanalen.vue. */
const TEAMS_PX = 248;
const CHANNELS_PX = 280;
const MAIN_PX = 440;

/** In the order they stand in. */
const PANES = ['teams', 'channels', 'main'] as const;
export type ChannelPane = (typeof PANES)[number];

const PANELS: PanelId[] = ['menu', 'teams', 'channels'];

interface Situation {
  /** What the panes have together. */
  width: number;
  /** Whether anything fits beside a page at all. */
  sideBySide: boolean;
  picked: 'nothing' | 'team' | 'channel';
  /** Whether the team that was picked, or that the channel is in, has a list to show. */
  hasTeam: boolean;
  /** The panels the reader hid. */
  isHidden: (panel: PanelId) => boolean;
}

export interface ChannelPanes {
  shown: ChannelPane[];
  /** The hidden panels each pane has the button of: those right before it. */
  buttons: Record<ChannelPane, PanelId[]>;
}

/**
 * Which panes show, and where hidden panels can be brought back. A panel
 * that is needed to pick something is there, hidden or not. Where three do not
 * fit the teams go, and the list of channels leads back to them.
 */
export function channelPanes({ width, sideBySide, picked, hasTeam, isHidden }: Situation): ChannelPanes {
  const buttons: ChannelPanes['buttons'] = { teams: [], channels: [], main: [] };
  if (!sideBySide) {
    return { shown: [picked === 'channel' ? 'main' : picked === 'team' ? 'channels' : 'teams'], buttons };
  }

  const fitsAll = width >= TEAMS_PX + CHANNELS_PX + MAIN_PX;
  const hidden = PANELS.filter((panel) => {
    if (!isHidden(panel)) return false;
    if (panel === 'teams') return picked !== 'nothing' && (fitsAll || !hasTeam);
    if (panel === 'channels') return picked === 'channel' && hasTeam;
    return true;
  });
  const shown = PANES.filter((pane) => {
    if (pane === 'main') return true;
    if (hidden.includes(pane)) return false;
    return pane === 'teams' ? fitsAll || !hasTeam : hasTeam;
  });

  let from = 0;
  for (const pane of shown) {
    const to = pane === 'main' ? PANELS.length : PANELS.indexOf(pane);
    buttons[pane] = PANELS.slice(from, to).filter((panel) => hidden.includes(panel));
    from = to;
  }
  return { shown, buttons };
}
