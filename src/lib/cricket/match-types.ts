import type { Delivery, InningsState, MatchConfig } from "./engine";

/** JSON shape shared with persisted records, independent of database tooling. */
export type MatchJson = string | number | boolean | null
  | { [key: string]: MatchJson | undefined } | MatchJson[];

/** Storage-compatible record; generated database compatibility is checked in tests. */
export interface MatchRow {
  balls_per_over: number;
  created_at: string;
  created_by: string;
  id: string;
  live: MatchJson;
  match_date: string | null;
  name: string;
  overs: number;
  platform_archived: boolean;
  platform_deleted_at: string | null;
  platform_disabled: boolean;
  platform_hidden: boolean;
  players_per_team: number;
  result: string | null;
  rules: MatchJson;
  scheduled_time: string | null;
  score_revision: number;
  status: string;
  team_a: string;
  team_a_id: string | null;
  team_a_players: string[];
  team_b: string;
  team_b_id: string | null;
  team_b_players: string[];
  tie_break_toss_winner: string | null;
  toss_decision: string | null;
  toss_winner: string | null;
  tournament_id: string | null;
  updated_at: string;
  venue: string | null;
}

export interface LiveState {
  innings?: 1 | 2 | 3 | 4 | undefined;
  striker?: string | null | undefined;
  nonStriker?: string | null | undefined;
  bowler?: string | null | undefined;
}

export interface Derived {
  cfg: MatchConfig;
  first: InningsState;
  second: InningsState;
  innings: 1 | 2 | 3 | 4;
  current: InningsState;
  target: number | null;
  battingSide: "A" | "B" | null;
  bowlingSide: "A" | "B" | null;
  result: string | null;
  regulationCfg: MatchConfig;
  superFirst: InningsState;
  superSecond: InningsState;
  superDeliveries: Delivery[];
  needsSuperOver: boolean;
  needsDecidingToss: boolean;
  winner: "A" | "B" | "tie" | null;
}

