import type { TournamentRow, TournamentTeam } from "./cricket/tournament-types";

/** Logical existing slots, not URLs, hashes or newly assigned persistent IDs.
 * Device audio is deliberately not falsely scoped to a tournament.
 */
export type AssetIdentity =
  | { kind: "tournament-logo"; tournamentId: TournamentRow["id"] }
  | { kind: "team-logo"; tournamentId: TournamentTeam["tournament_id"]; teamId: TournamentTeam["id"] }
  | { kind: "device-horn" };
/** Unknown metadata is null: legacy external/embedded logos have no File record.
 * Byte length refers to the returned bytes, not the pre-conversion upload.
 */
export type AssetMetadata = { mediaType: string | null; byteLength: number | null; name: string | null };
export type AssetContent = { metadata: AssetMetadata; bytes: Uint8Array };
/** Proposed read seam only; no adapter or existing-row migration. Missing asset
 * returns null; access/decode/storage failures reject, not silent absence.
 * Implementations must resolve team/tournament scope and enforce actual access;
 * an identity is not a capability. Device horn resolves only on the current
 * installation. URL creation/revocation and File conversion remain host work.
 * Existing logo PNG/JPEG/WebP 5MB input and 512px WebP conversion, audio/* 25MB
 * input, feature restrictions and localTrack null-delete semantics are unchanged.
 * No upload, deletion, transfer, caching, availability or durability promise.
 */
export interface AssetReader {
  readAsset(identity: AssetIdentity): Promise<AssetContent | null>;
}
