import type { TournamentCreator, TournamentConfigurationUpdater } from "./cricket/tournament-write-contracts";
import type { TournamentTeamWriter, TournamentGroupWriter } from "./cricket/team-group-contracts";
import type { ManualFixtureCreator, ScheduledFixtureWriter, FixtureScorerAssigner } from "./cricket/fixture-write-contracts";
import type { GeneratedFixtureOperations, PlayoffOperations, MatchAwardOperations, SharedPresentationOperations } from "./cricket/tournament-operation-contracts";
import type { ScoreOperation, ScoreSnapshot } from "./cricket/scoring-types";
import type { MatchRow } from "./cricket/match-types";
import type { TournamentRow } from "./cricket/tournament-types";

/** Existing operation arguments, not a versioned command envelope or new CRUD API. */
type Writes = TournamentCreator & TournamentConfigurationUpdater & TournamentTeamWriter & TournamentGroupWriter & ManualFixtureCreator & ScheduledFixtureWriter & FixtureScorerAssigner
  & Pick<GeneratedFixtureOperations, "saveGeneratedFixtures">
  & Pick<PlayoffOperations, "savePlayoffDraw" | "decidePlayoffTie" | "syncPlayoffs">
  & Pick<MatchAwardOperations, "publishMatchAward">
  & Pick<SharedPresentationOperations, "setTournamentPresentation">;
export type OperationArguments = { [K in keyof Writes]: Parameters<Writes[K]> } & {
  applyScoreOperation: [matchId: MatchRow["id"], expectedRevision: MatchRow["score_revision"], operation: ScoreOperation];
};
export type OperationResults = { [K in keyof Writes]: Awaited<ReturnType<Writes[K]>> } & {
  applyScoreOperation: ScoreSnapshot;
};
export type OperationName = keyof OperationArguments;
export type MutationRequest<K extends OperationName = OperationName> = { [P in K]: {
  readonly operation: P;
  readonly arguments: OperationArguments[P];
} }[K];

export type ActorIdentity = Readonly<{ subject: TournamentRow["created_by"] }>;
export type InstallationIdentity = Readonly<{ installationId: string }>;
export type TournamentScope = Readonly<{ tournamentId: TournamentRow["id"] }>;
/** createTournament scope names a proposed new ID, not an already owned record.
 * Authority lookup for creation must validate create-own delegation/uniqueness.
 * Existing cloud-generated IDs need explicit future adapter reconciliation.
 */
export type UntrustedMutation<K extends OperationName = OperationName> = Readonly<{
  actor: ActorIdentity;
  installation: InstallationIdentity;
  scope: TournamentScope;
  request: MutationRequest<K>;
}>;
export type CapabilityOperation = Exclude<keyof OperationArguments, "applyScoreOperation"> | `score:${ScoreOperation["kind"]}` | "loadFixtureContext" | "readPrivateChanges" | "publishOutbox" | "recoverActorDrafts" | "readScoreSnapshot";

/** Non-exported brands prevent accidental structural substitution only. They are
 * NOT cryptographic proof; casts/untrusted deserialization can forge TS types.
 * No constructors or verifier implementations are supplied in Phase 2.
 */
declare const evidence: unique symbol;
declare const handle: unique symbol;
export type AuthorityContext = Readonly<TournamentScope & {
  host: InstallationIdentity;
  mode: "cloud" | "mobile" | "desktop";
  [handle]: "authority";
}>;
export type VerifiedAuthorization = Readonly<{
  actor: ActorIdentity;
  installation: InstallationIdentity;
  scope: TournamentScope;
  operation: CapabilityOperation;
  authority: AuthorityContext;
  [evidence]: "authorization";
}>;
/** Verifier must authenticate identity, installation, operation, exact arguments,
 * entity membership, capability, entitlement and current policy/authority.
 * Scoring maps to score:ball/undo/edit/state; none grants the others.
 * Evidence is bound to the evaluated request, not just its operation name.
 * UI flags, IDs and a supplied authority context are never verification inputs
 * to trust. Expiry/revocation and operation-specific owner/scorer distinctions
 * remain policy obligations. Verification may reject, never silently downgrade.
 */
export interface CapabilityVerifier {
  verifyMutation(request: UntrustedMutation, credentials: unknown): Promise<VerifiedAuthorization>;
  verifyAccess(actor: ActorIdentity, installation: InstallationIdentity, scope: TournamentScope, operation: "loadFixtureContext" | "readPrivateChanges" | "publishOutbox", credentials: unknown): Promise<VerifiedAuthorization>;
}

/** Opaque internal handles; representation, hashes, epochs, sequences and receipt
 * formats belong to Phase 3. Handles must not be serialized as protocol records.
 * One trusted host composition owns issuance and resolution across its verifier,
 * commit boundary, outbox, publisher and feed. Concrete ownership stays private;
 * consumers receive business results through typed outcomes, never side channels.
 * Issuers bind exact immutable arguments, operation, actor, installation, scope
 * and authority/read-set. Every receiver validates issuer/instance compatibility
 * and binding, rejecting forged, foreign, stale or incompatible handles. Handles
 * cannot be transferred between unrelated compositions or revived by casting
 * serialized data. Restart recovery requires validated rehydration through the
 * future protocol, not reuse of in-memory tokens. Shared brands do not establish
 * ownership; tests of runtime provenance remain future adapter conformance.
 */
export type PreparedCommit<K extends OperationName = OperationName> = { [P in K]: Readonly<{
  operation: P;
  [handle]: "prepared-commit";
}> }[K];
export type OperationReceipt = Readonly<{ [handle]: "operation-receipt" }>;
export type CommittedRevisions = Readonly<{ [handle]: "committed-revisions" }>;
export type PrivateChange = Readonly<{ [handle]: "private-change" }>;
export type PrivateCursor = Readonly<{ [handle]: "private-cursor" }>;
export type CommittedChangeNotice = Readonly<TournamentScope & { [handle]: "committed-notice" }>;
export type CommitResult<K extends OperationName = OperationName> = { [P in K]: Readonly<{
  status: "committed";
  operation: P;
  result: OperationResults[P];
  receipt: OperationReceipt;
  revisions: CommittedRevisions;
  notice: CommittedChangeNotice;
}> }[K];
/** Only the existing progression no-op is admitted, not arbitrary skipped writes. */
export type NoChangeResult<K extends OperationName = OperationName> = {
  [P in Extract<K, "syncPlayoffs">]: Readonly<{
    status: "no-change";
    operation: P;
    result: 0;
  }>
}[Extract<K, "syncPlayoffs">];
/** Acceptance may have completed; no success/failure result may be invented.
 * Retain the prepared request for future receipt recovery; do not blindly retry.
 */
export type IndeterminateCommit<K extends OperationName = OperationName> = Readonly<{
  status: "indeterminate";
  operation: K;
}>;
export type CommitOutcome<K extends OperationName = OperationName> =
  CommitResult<K> | NoChangeResult<K> | IndeterminateCommit<K>;
/** Prepare performs domain validation, binds an immutable request/evidence and
 * read-set/expected revisions; it cannot accept canonical changes. Commit must
 * revalidate that binding, durable authority, current policy and read-set inside
 * ONE transaction, then atomically persist raw state, revisions, receipt,
 * audit/events and durable outbox. Any failure rolls ALL of them back. No stored
 * derived cricket totals. Even void-returning operations need internal receipts.
 * No callback allows callers to introduce network I/O inside the transaction.
 * No network publication or observer callbacks occur before successful commit.
 * Resolve only after host transaction completion; never wait for cloud. Conflicts
 * reject without last-write-wins. Unknown completion requires future receipt
 * recovery: report indeterminate, never no-change or a fabricated business result.
 * Expected rejections mean validation failed or rollback is confirmed; unexpected
 * host exceptions must still be treated as potentially uncertain by the host.
 * No-change is decided only after the same authorization/authority/read-set
 * revalidation, returns the existing progression business result (zero), and
 * writes no state, revision, receipt, event or outbox and emits no notification.
 * Both local adapters must satisfy these obligations; interfaces prove none.
 */
export interface AtomicCommitBoundary {
  prepare<K extends OperationName>(request: UntrustedMutation<K>, authorization: VerifiedAuthorization): Promise<PreparedCommit<K>>;
  commit<K extends OperationName>(prepared: PreparedCommit<K>): Promise<CommitOutcome<K>>;
}
/** Best-effort wake-up AFTER commit; failure cannot undo acceptance. Observers
 * resume from durable private feed, not from this notification payload.
 */
export interface PostCommitNotifications {
  notify(notice: CommittedChangeNotice): void;
}

export type OutboxRecord = Readonly<{ change: PrivateChange; [handle]: "outbox-record" }>;
export type PublicationAcknowledgement = Readonly<{ [evidence]: "publication-acknowledgement" }>;
/** Append belongs exclusively to AtomicCommitBoundary, never a separate public
 * append call. These are accepted canonical events, NOT ScoreDraft.queue commands.
 * Pending records survive restart/network failure. Acknowledgement requires
 * verified durable receiver acceptance bound to this scope and exact records,
 * not a send attempt, HTTP success assumption or Redis update. Marking published
 * cannot erase audit/feed history; retention and retry ordering are Phase 3.
 * Private evidence must cover publishOutbox; mismatch rejects at runtime.
 */
export interface AcceptedEventOutbox {
  readPending(scope: TournamentScope, authorization: VerifiedAuthorization, limit: number): Promise<readonly OutboxRecord[]>;
  acknowledge(scope: TournamentScope, authorization: VerifiedAuthorization, records: readonly OutboxRecord[], acknowledgement: PublicationAcknowledgement): Promise<void>;
}
/** Network work is separate from acceptance. Verify receiver acknowledgement
 * before returning evidence; failure leaves outbox pending. No cloud dependency
 * may enter scoring/commit. Backlog denial must preserve local accepted data.
 */
export interface OutboxPublisher {
  publish(scope: TournamentScope, authorization: VerifiedAuthorization, records: readonly OutboxRecord[]): Promise<PublicationAcknowledgement>;
}
export type PrivateChangePage = Readonly<{
  changes: readonly PrivateChange[];
  next: PrivateCursor | null;
  hasMore: boolean;
}>;
/** Private synchronization only, never a spectator projection. Cursors must be
 * validated against scope/authority and retained history; null starts replay.
 * A stale/unavailable cursor rejects explicitly, never silently skips history.
 * Pages are durably ordered; empty page preserves position. Ordering, cursor
 * encoding and checkpoint recovery are Phase 3 decisions, not timestamps/UUIDs.
 * Observation is a wake-up hint (may coalesce/miss), not delivery or replay.
 * Subscribe then retrieve/resume to close races; consumers must also recover
 * after reconnect. Validate readPrivateChanges and current access on every read
 * and during observation. Revocation stops callbacks; unsubscribe is idempotent.
 */
export interface PrivateChangeFeed {
  read(scope: TournamentScope, authorization: VerifiedAuthorization, after: PrivateCursor | null, limit: number): Promise<PrivateChangePage>;
  observe(scope: TournamentScope, authorization: VerifiedAuthorization, onAvailable: () => void): () => void;
}
