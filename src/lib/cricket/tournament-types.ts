import type { MatchJson } from "./match-types";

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

/** Complete persisted tournament row; schema compatibility is checked in tests. */
export interface TournamentRow {
  accent_color: string;
  balls_per_over: number;
  competition_format: string;
  created_at: string;
  created_by: string;
  description: string | null;
  end_date: string | null;
  id: string;
  location: string | null;
  logo_url: string | null;
  name: string;
  overs: number;
  platform_archived: boolean;
  platform_deleted_at: string | null;
  platform_disabled: boolean;
  platform_hidden: boolean;
  players_per_team: number;
  points_loss: number;
  points_no_result: number;
  points_tie: number;
  points_win: number;
  primary_color: string;
  ranking_rule: string;
  rules: MatchJson;
  short_name: string | null;
  start_date: string | null;
}

/** Complete persisted group row; no context or database adapter dependency. */
export interface TournamentGroup {
  created_at: string;
  id: string;
  name: string;
  team_ids: string[];
  tournament_id: string;
}
