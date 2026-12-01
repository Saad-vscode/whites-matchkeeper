/** Complete persisted team row shape, independent of database tooling.
 * Structural equality with generated types is checked by summary domain tests.
 */
export interface TournamentTeam {
  captain: string | null;
  color: string;
  created_at: string;
  id: string;
  logo_url: string | null;
  name: string;
  players: string[];
  short_name: string | null;
  tournament_id: string;
  vice_captain: string | null;
}
