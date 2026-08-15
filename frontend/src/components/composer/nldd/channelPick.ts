/**
 * What a picked ~channel row turns into. Split out of NlddMarkdownEditor
 * because the element it commits into does not boot in happy-dom.
 */
import type { ChannelCandidate } from '../../../types/api';

/**
 * The backend picks `reference`'s form (`~slug` or an absolute URL): only it
 * knows which team the message is posted in.
 */
export function channelInsertText(c: ChannelCandidate): string {
  return `${c.reference} `;
}

/**
 * How the live region names the highlighted row. It has to say which of the two
 * texts gets inserted: the link icon carrying that visually is not readable.
 */
export function channelLabel(c: ChannelCandidate): string {
  return c.same_team
    ? c.display_name
    : `${c.display_name} in ${c.team_display_name}, voegt een link in`;
}
