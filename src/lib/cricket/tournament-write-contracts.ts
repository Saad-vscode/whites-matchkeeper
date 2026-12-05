import type { TournamentRow } from "./tournament-types";

/** Exact bounded form fields, not an arbitrary persisted-row patch.
 * Values are prepared by the caller (name trimming, date validation, rule
 * preservation and branding restrictions); these types perform no validation.
 */
export type TournamentConfiguration = Pick<TournamentRow,
  "name" | "short_name" | "primary_color" | "accent_color" | "logo_url" |
  "overs" | "balls_per_over" | "players_per_team" | "rules" |
  "points_win" | "points_tie" | "points_loss"
> & Partial<Pick<TournamentRow,
  "points_no_result" | "location" | "description" | "start_date" |
  "end_date" | "competition_format" | "ranking_rule"
>>;

/** created_by must come from authenticated identity, not a user-entered owner.
 * Supplying it is NOT proof of authorization. Backend policy remains authoritative.
 */
export type CreateTournamentInput = TournamentConfiguration & Pick<TournamentRow, "created_by">;
export type TournamentWriteResult = Pick<TournamentRow, "id">;

/** Requires an authenticated creator allowed by current backend policy.
 * Success models select(id).single(), not a receipt or durability/authority grant.
 * Backend/auth/network failures reject without replacing their message or code.
 * No implementation, transaction, idempotency or atomic multi-write guarantee.
 */
export interface TournamentCreator {
  createTournament(input: CreateTournamentInput): Promise<TournamentWriteResult>;
}

/** Requires separately verified management access under current backend policy.
 * Full base configuration is required; optional detail fields may be omitted for
 * legacy schemas. Omission does not mean null. Never accepts owner/moderation edits.
 * Errors reject; no expected revision exists in the current form update path.
 */
export interface TournamentConfigurationUpdater {
  updateTournamentConfiguration(
    tournamentId: TournamentRow["id"],
    configuration: TournamentConfiguration,
  ): Promise<TournamentWriteResult>;
}
