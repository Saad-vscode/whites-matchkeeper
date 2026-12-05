import type { MatchRow } from "./match-types";

/** Exact manual editor field surface. Existing caller selects two distinct eligible
 * tournament teams (same selected group for group stage), requires sufficient
 * registered players and copies the first players_per_team names in order.
 * rules retains custom JSON plus tournamentStage (group ID/title or other title).
 * Empty date/time and trimmed empty venue become null. No runtime validation here.
 */
export type ManualFixtureInput = Pick<MatchRow,
  "created_by" | "tournament_id" | "team_a_id" | "team_b_id" | "name" |
  "team_a" | "team_b" | "team_a_players" | "team_b_players" |
  "players_per_team" | "overs" | "balls_per_over" | "rules" |
  "match_date" | "scheduled_time" | "venue"
>;

/** Requires authenticated creation and backend permission; created_by is not
 * proof of authority. Preserves select(id).single(), not a full row or receipt.
 * Query errors retain messages/codes. Scorer assignment is a separate operation:
 * its failure does not roll back the already created fixture.
 */
export interface ManualFixtureCreator {
  createManualFixture(input: ManualFixtureInput): Promise<Pick<MatchRow, "id">>;
}

export type ScheduledFixtureConfiguration = Pick<MatchRow, "match_date" | "scheduled_time" | "venue">;
/** Requires authenticated match-owner OR tournament-owner permission and a
 * scheduled match with no deliveries. Backend remains authoritative. Missing
 * record, permission, status and stale revision errors reject unchanged.
 * Editing maps PGRST202 to existing migration guidance in the UI. No revision
 * increment or transactional/durability guarantee is added by this interface.
 */
export interface ScheduledFixtureWriter {
  editScheduledFixture(matchId: MatchRow["id"], expectedScoreRevision: MatchRow["score_revision"], configuration: ScheduledFixtureConfiguration): Promise<void>;
  /** Existing delete RPC takes no expected revision. */
  deleteScheduledFixture(matchId: MatchRow["id"]): Promise<void>;
}

/** Separate match-owner-authorized operation, not tournament-owner permission
 * alone. Backend trims/case-normalizes email, requires an existing account and
 * ignores duplicate assignment. Preserve Not allowed / No account found errors.
 * No verified authorization, cross-operation atomicity or receipt is supplied.
 */
export interface FixtureScorerAssigner {
  assignFixtureScorer(matchId: MatchRow["id"], email: string): Promise<void>;
}
