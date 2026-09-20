/**
 * The "group by team" view of Postvak and Meelezen: one block per team, and
 * one for the conversations that have no team, placed last.
 *
 * Blocks are ordered by their first row and rows keep their order inside a
 * block, so the most urgent row still leads the page and every block leads
 * with its own most urgent row.
 */
import type { PostvakRowData } from '../api/unread';
import { rowTeamId } from './postvakRowIcon';

const NO_TEAM_HEADING = 'Directe berichten';

interface TeamBlock {
  key: string;
  heading: string;
  rows: PostvakRowData[];
}

/** `serverLabel` is given only where rows of several servers share the page:
 *  the heading then names the server too, on the same line. */
export function groupRowsByTeam(
  rows: PostvakRowData[],
  serverLabel?: (accountId: string) => string,
): TeamBlock[] {
  const teams = new Map<string, TeamBlock>();
  const noTeam = new Map<string, TeamBlock>();
  for (const row of rows) {
    const teamId = rowTeamId(row);
    const into = teamId ? teams : noTeam;
    const key = `${row.accountId}:${teamId ? `team:${teamId}` : 'direct'}`;
    let block = into.get(key);
    if (!block) {
      const name = teamId ? row.team_display_name || 'Team' : NO_TEAM_HEADING;
      const heading = serverLabel ? `${name} · ${serverLabel(row.accountId)}` : name;
      block = { key, heading, rows: [] };
      into.set(key, block);
    }
    block.rows.push(row);
  }
  return [...teams.values(), ...noTeam.values()];
}
