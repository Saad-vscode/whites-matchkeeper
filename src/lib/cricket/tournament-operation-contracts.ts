import type { FixtureContext, Pair, ScheduleMode } from "./fixture-generator";
import type { PlayoffContext, PlayoffDraw } from "./playoffs";
import type { MatchRow } from "./match-types";
import type { TournamentRow } from "./tournament-types";

/** Owner-authorized preview/save. Preserve token validation and request ID reuse:
 * identical authorized retry returns prior IDs; changed payload/actor rejects.
 * Existing limits, group membership, roster, pairing and degree checks remain.
 * PGRST202/42883 retain migration guidance. Null save data normalizes to [].
 * These ports implement neither authorization nor idempotency/atomic commits.
 */
export interface GeneratedFixtureOperations {
  loadFixtureContext(tournamentId: string, groupId: string): Promise<FixtureContext>;
  saveGeneratedFixtures(context: FixtureContext, mode: ScheduleMode, target: number, pairs: Pair[], requestId: string): Promise<string[]>;
}

/** Public context read; writes require backend authorization, not a UI flag.
 * Save/decision require tournament ownership and current context token. Draw
 * validity, approval eligibility and protection of started dependencies remain.
 * Decision requires participating team, completed/abandoned match, reason with
 * trimmed length >=5 and raw length <=500; backend binds decision to revision.
 * Progression permits owner OR authorized playoff scorer. The existing service
 * returns 0 when unapproved or no ready/conflict nodes; otherwise derives winners
 * from deliveries, syncs with token and normalizes null count to 0. PLAYOFF_STALE
 * and other errors remain errors; missing-schema guidance stays in the caller.
 */
export interface PlayoffOperations {
  loadPlayoffs(tournamentId: TournamentRow["id"]): Promise<PlayoffContext>;
  savePlayoffDraw(tournamentId: TournamentRow["id"], draw: PlayoffDraw, approve: boolean, token: PlayoffContext["token"]): Promise<void>;
  decidePlayoffTie(tournamentId: TournamentRow["id"], nodeId: string, teamId: string, reason: string, token: PlayoffContext["token"]): Promise<void>;
  syncPlayoffs(context: PlayoffContext): Promise<number>;
}

/** Publication intent only: winners/points are still delivery-derived. */
export type MatchAwardPublication = Pick<MatchRow, "score_revision"> & { published_at: string };
/** Public read returns null for missing/stale/non-completed publication. Publish
 * requires can_score, completed match, matching revision and deliveries. Caller
 * still blocks pending scoring, absent performance and uncredited fielding.
 * Preserve SCORE_CONFLICT and schema guidance; no receipt/durability claim.
 */
export interface MatchAwardOperations {
  readMatchAward(matchId: MatchRow["id"]): Promise<MatchAwardPublication | null>;
  publishMatchAward(matchId: MatchRow["id"], expectedScoreRevision: MatchRow["score_revision"]): Promise<MatchAwardPublication | null>;
}

/** Default read omits persisted identity/timestamp; persisted read includes them. */
export type SharedPresentation = { playing: boolean; seconds: number; tournament_id?: TournamentRow["id"]; updated_at?: string };
/** Public read defaults to false/8. Write requires tournament owner OR authorized
 * scorer of a tournament match, non-null values and integer seconds 5..10;
 * starting requires completed final. Existing honours/TV feature gates and
 * generic UI error remain. Permission requirements are not verified authority.
 */
export interface SharedPresentationOperations {
  readTournamentPresentation(tournamentId: TournamentRow["id"]): Promise<SharedPresentation>;
  setTournamentPresentation(tournamentId: TournamentRow["id"], playing: boolean, seconds: number): Promise<void>;
}
