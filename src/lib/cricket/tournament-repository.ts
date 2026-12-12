import type { MatchRow } from "./match-types";
import type { TournamentDelivery } from "./tournament-summary";
import type { TournamentGroup, TournamentRow, TournamentTeam } from "./tournament-types";

/**
 * Existing public tournament page data, not a transactionally consistent snapshot.
 * Separate reads can observe different revisions. No revision/cursor is implied.
 * Arrays preserve reader order: teams/matches by id, groups by name, deliveries
 * by match_id/innings/seq within successive 50-match batches in the cloud path.
 * A missing tournament is null, not a rejected read or an empty-result shortcut.
 * schemaPending preserves the legacy missing competition_format/groups fallback.
 * This models the current typed surface; it does not validate legacy wire records.
 */
export interface TournamentReadResult {
  tournament: TournamentRow | null;
  teams: TournamentTeam[];
  matches: MatchRow[];
  groups: TournamentGroup[];
  deliveries: TournamentDelivery[];
  schemaPending: boolean;
  /** Atomic snapshot revision exposed by the local adapter only. */
  localRevision?: number;
}

/**
 * Public read access only, including when called by a signed-in management page.
 * Returned records confer no management/scoring permission. Those checks remain
 * separate and backend-enforced; this is not a private management-data port.
 * Failures reject; implementations must not disguise partial fetch errors as
 * successful empty collections. No storage, subscription or write API is exposed.
 */
export interface TournamentReader {
  readTournament(tournamentId: string): Promise<TournamentReadResult>;
}
