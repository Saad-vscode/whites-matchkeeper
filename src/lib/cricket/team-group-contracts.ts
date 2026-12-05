import type { TournamentGroup, TournamentTeam } from "./tournament-types";

/** Roster/leadership are saved together, not independent patch operations.
 * Persisted leaders remain nullable for compatibility. The existing editor
 * requires both leaders, in the first two player rows, and validates trimmed,
 * nonempty, distinct names using validatePlayerRows before submitting.
 * Nullable legacy leaders must not be silently replaced with invented players.
 */
export type TeamRoster = Pick<TournamentTeam, "players" | "captain" | "vice_captain">;
export type TeamConfiguration = Pick<TournamentTeam,
  "name" | "short_name" | "color" | "logo_url"
> & TeamRoster;
export type CreateTeamInput = TeamConfiguration & Pick<TournamentTeam, "tournament_id">;
export type TeamWriteResult = Pick<TournamentTeam, "id">;

/** Requires backend-authorized tournament management. IDs and payloads are
 * requirements, not evidence of authorization. Errors reject with existing
 * messages/codes; the editor maps PGRST204 to leadership migration guidance.
 * These type-only operations promise no transaction, revision or durability.
 */
export interface TournamentTeamWriter {
  createTeam(input: CreateTeamInput): Promise<TeamWriteResult>;
  updateTeam(tournamentId: TournamentTeam["tournament_id"], teamId: TournamentTeam["id"], configuration: TeamConfiguration): Promise<TeamWriteResult>;
  /** Existing UI refuses deletion when fixtures reference this team.
   * Backend permissions/constraints remain authoritative. Current deletion
   * removes team membership from groups; no cascade/history rewrite is promised.
   */
  deleteTeam(tournamentId: TournamentTeam["tournament_id"], teamId: TournamentTeam["id"]): Promise<TeamWriteResult>;
}

/** Preserve selected order, including an empty membership list. Members must
 * be distinct existing teams in this tournament and not assigned to another
 * group. Updates cannot move a group between tournaments. Name is trimmed and
 * must satisfy existing UI/schema validation; no validator is implemented here.
 */
export type GroupConfiguration = Pick<TournamentGroup, "name" | "team_ids">;
export type CreateGroupInput = GroupConfiguration & Pick<TournamentGroup, "tournament_id">;

/** Requires backend-authorized management independently of these inputs.
 * Creation maps to save_tournament_group with null id; update supplies group id.
 * Both return the RPC's UUID string (not {id}) and currently set tournament
 * competition_format to groups. Do not infer this side effect for deletion.
 * Existing permission/membership/not-found/schema errors reject unchanged.
 * No verified capability, concurrency token or atomic implementation is supplied.
 */
export interface TournamentGroupWriter {
  createGroup(input: CreateGroupInput): Promise<TournamentGroup["id"]>;
  updateGroup(tournamentId: TournamentGroup["tournament_id"], groupId: TournamentGroup["id"], configuration: GroupConfiguration): Promise<TournamentGroup["id"]>;
  /** Existing delete returns select(id).single(); teams/matches are retained. */
  deleteGroup(tournamentId: TournamentGroup["tournament_id"], groupId: TournamentGroup["id"]): Promise<Pick<TournamentGroup, "id">>;
}
