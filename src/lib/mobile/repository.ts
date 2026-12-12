import {
  OfflineAuthorizer,
  type AuthorizationHandle,
  type CurrentAuthorization,
  type TrustedKey,
} from "../authorization/capability";
import { authorizePublic } from "../authorization/policy";
import { observeOfflineTime } from "../authorization/time";
import { draftKey, type ScoreDraft } from "../cricket/offline";
import type { OperationName } from "../authority-foundation-contracts";
import { canonical, type Json } from "../protocol/canonical";
import {
  bindCommand,
  eventWire,
  nextRevision,
  parseCommand,
  parseEvent,
  parseReceipt,
  receiptWire,
  sameAuthority,
  sameRevisions,
  validatePreparedEvent,
  type AcceptedEvent,
  type AuthorityState,
  type BoundCommand,
  type Command,
  type Outcome,
  type Receipt,
  type Revisions,
  type StreamCursor,
} from "../protocol/protocol";
import { uuid, revision } from "../protocol/shapes";
import {
  openDatabase,
  prefix,
  stores,
  transact,
  TransactionFailure,
  type DatabaseOptions,
  type TransactionWork,
} from "./database";
import { decide } from "./domain";
import { fixtureContext } from "./tournament-domain";
import {
  readPolicy,
  recordsOf,
  seedRows,
  writable,
  type MobileSeed,
  type Policy,
  type RecordRow,
} from "./records";

type Security = {
  installationId: string;
  highWater: number;
  pendingOrder?: number;
  creationSlots?: Record<string, CreationSlot>;
  revokedCapabilities: string[];
  revokedKeys: string[];
};
type CreationSlot = { tournamentId: string; actor: string; capabilityId: string; policy: Policy };
type StoredRevision = { tournamentId: string; id: string; revision: number };
type DeletedOwner = { tournamentId: string; id: string; owner: string };
type StoredEvent = { tournamentId: string; sequence: number; event: unknown };
type TrackedIntent = BoundCommand & { noChange?: true };
type Pending = { actor: string; tournamentId: string; operationId: string; order: number; bound: BoundCommand };
type Prepared<K extends OperationName> = { readonly operation: K };
type Entry = { bound: BoundCommand; evidence: AuthorizationHandle; pendingHead?: true };
type Scope = {
  authority: AuthorityState;
  rows: RecordRow[];
  authorization: CurrentAuthorization;
  refreshTime: () => void;
  allocatePendingOrder: () => number;
  genesis?: Policy;
  creationSlot?: CreationSlot;
  scorerDirectory: Readonly<Record<string, string>>;
  limits: Policy["limits"];
};
type RecoveryExport = {
  version: 1;
  authority: AuthorityState;
  records: RecordRow[];
  revisions: StoredRevision[];
  receipts: unknown[];
  events: unknown[];
  outbox: unknown[];
  deletedOwners: DeletedOwner[];
  pending: Command[];
  assets: AssetRecord[];
  legacyImports: LegacyImport[];
};
type ActorDraftRecovery = {
  version: 1;
  purpose: "actor-drafts";
  actor: string;
  authority: AuthorityState;
  pending: BoundCommand[];
  legacyImports: LegacyImport[];
};
type AssetRecord = { tournamentId: string; id: string; mediaType: string; data: string; digest: string };
type LegacyImport = { tournamentId: string; actor: string; matchId: string; raw: string; digest: string; acknowledged: string[] };
type SpectatorTournament = {
  id: string;
  name: string;
  presentation: { playing: boolean; seconds: number };
  matches: {
    id: string;
    name: string;
    status: string;
    teamA: string;
    teamB: string;
    scheduledTime: string | null;
    matchDate: string | null;
  }[];
};
const securityKey = "installation";
const scopeStores = [stores.security, stores.authorities, stores.policies, stores.records];

interface HostOptions extends DatabaseOptions {
  /** Established by trusted host composition, never by request/UI input. */
  installationId: string;
  actor: string;
  keys: readonly TrustedKey[];
  crypto?: Pick<Crypto, "subtle">;
  now?: () => number;
}

function reject<K extends OperationName>(
  operation: K,
  code: Exclude<Extract<Outcome, { status: "rejected" }>["code"], "history-conflict">,
): Outcome<K> {
  return { status: "rejected", operation, code };
}

function boundedLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("invalid page limit");
  return limit;
}

/** Composition root only. Keep the returned administration port out of UI,
 * scorer and spectator code. The current app does not activate this host. */
export async function openMobileRepository(options: HostOptions) {
  if (!uuid(options.actor) || !uuid(options.installationId))
    throw new Error("invalid host identity");
  const crypto = options.crypto ?? globalThis.crypto;
  const verifier = new OfflineAuthorizer(options.keys, crypto);
  const db = await openDatabase(options);
  const repository = new MobileRepository(
    db,
    verifier,
    crypto,
    options.installationId,
    options.actor,
    options.now ?? (() => Math.floor(Date.now() / 1000)),
  );
  try {
    await repository.checkInstallation();
  } catch (error) {
    db.close();
    throw error;
  }
  // Trusted maintenance only: no key/credential issuance, no authority takeover.
  const administration = {
    enrollCreationSlot: (slot: CreationSlot) => repository.enrollCreationSlot(slot),
    provision: (seed: MobileSeed) => repository.provision(seed),
    replacePolicy: (id: string, policy: Policy) => repository.replacePolicy(id, policy),
    revoke: (kind: "key" | "capability", id: string) => repository.revoke(kind, id),
    freeze: (id: string) => repository.freeze(id),
    storeAsset: (id: string, assetId: string, mediaType: string, data: string) => repository.storeAsset(id, assetId, mediaType, data),
    preserveLegacyDraft: (input: Omit<LegacyImport, "digest">, sourceKey: string) => repository.preserveLegacyDraft(input, sourceKey),
    restoreCheckpoint: (backup: string, digest: string, policy: Policy) => repository.restoreCheckpoint(backup, digest, policy),
  };
  const {
    prepare,
    commit,
    recover,
    enqueue,
    listPendingCommands,
    pagePendingCommands,
    discardPendingCommand,
    retryPendingCommand,
    readPrivateChanges,
    readOutbox,
    exportRecovery,
    exportCheckpoint,
    exportActorDrafts,
    restoreActorDrafts,
    readSpectator,
    readTournament,
    readScoreSnapshot,
    readFixtureContext,
    readIntent,
    acknowledgeIntent,
    resolveAcceptedScoreIntent,
    close,
  } = repository;
  return {
    repository: {
      prepare,
      commit,
      recover,
      enqueue,
      listPendingCommands,
      pagePendingCommands,
      discardPendingCommand,
      retryPendingCommand,
      readPrivateChanges,
      readOutbox,
      exportRecovery,
      exportCheckpoint,
      exportActorDrafts,
      restoreActorDrafts,
      readSpectator,
      readTournament,
      readScoreSnapshot,
      readFixtureContext,
      readIntent,
      acknowledgeIntent,
      resolveAcceptedScoreIntent,
      close,
    },
    administration,
  };
}

class MobileRepository {
  private readonly prepared = new WeakMap<object, Entry>();

  constructor(
    private readonly db: IDBDatabase,
    private readonly verifier: OfflineAuthorizer,
    private readonly crypto: Pick<Crypto, "subtle">,
    private readonly installationId: string,
    private readonly actor: string,
    private readonly now: () => number,
  ) {}

  close = () => this.db.close();

  async checkInstallation(): Promise<void> {
    await transact<void>(this.db, [stores.security, stores.authorities], "readonly", (tx) => {
      const security = tx.store(stores.security).get(securityKey);
      const count = tx.store(stores.authorities).count();
      tx.read([security, count], () => {
        if (security.result) this.security(security.result);
        else if (count.result) throw new Error("missing trusted installation state");
        tx.result(undefined);
      });
    });
  }

  private security(value: Security | undefined): Security {
    if (
      !value ||
      value.installationId !== this.installationId ||
      !revision(value.highWater) ||
      !Array.isArray(value.revokedKeys) ||
      !Array.isArray(value.revokedCapabilities)
    ) {
      throw new Error("missing or incompatible trusted installation state");
    }
    return value;
  }

  /** Trusted installation setup only. This reserves one ID; it creates no
   * tournament/authority and grants no power without the matching signature. */
  async enrollCreationSlot(input: CreationSlot): Promise<void> {
    const { tournamentId, actor, capabilityId } = input;
    const policy = readPolicy(input.policy);
    if (![tournamentId, actor, capabilityId].every(uuid) || actor !== this.actor ||
        policy.generation !== 0 || policy.maintenance || !policy.limits || Object.keys(policy.scorers).length ||
        canonical(policy.activeActors) !== canonical([actor]) ||
        canonical(policy.offlineActors) !== canonical([actor]))
      throw new Error("invalid creation slot");
    await transact(this.db, [stores.security, stores.authorities], "readwrite", tx => {
      const security = tx.store(stores.security);
      const prior = security.get(securityKey);
      const existing = tx.store(stores.authorities).get(tournamentId);
      const count = tx.store(stores.authorities).count();
      tx.read([prior, existing, count], () => {
        if (!prior.result && count.result) throw new Error("missing trusted installation state");
        const state: Security = prior.result ? this.security(prior.result) : {
          installationId: this.installationId,
          highWater: observeOfflineTime(this.now(), 0).nextHighWater,
          revokedKeys: [], revokedCapabilities: [],
        };
        const slots = state.creationSlots ?? {};
        const slot = { tournamentId, actor, capabilityId, policy };
        if (existing.result || (slots[tournamentId] && canonical(slots[tournamentId]) !== canonical(slot)))
          throw new Error("creation slot already reserved or used");
        security.put({ ...state, creationSlots: { ...slots, [tournamentId]: slot } }, securityKey);
        tx.result(undefined);
      });
    });
  }

  async provision(seed: MobileSeed): Promise<void> {
    const rows = seedRows(seed, this.installationId);
    const policy = readPolicy(seed.policy);
    const authority = structuredClone(seed.authority);
    await transact<void>(this.db, [...scopeStores, stores.revisions], "readwrite", (tx) => {
      const securityStore = tx.store(stores.security);
      const security = securityStore.get(securityKey);
      const count = tx.store(stores.authorities).count();
      tx.read([security, count], () => {
        if (security.result) this.security(security.result);
        else {
          if (count.result) throw new Error("missing trusted installation state");
          const { nextHighWater } = observeOfflineTime(this.now(), 0);
          securityStore.add(
            {
              installationId: this.installationId,
              highWater: nextHighWater,
              revokedCapabilities: [],
              revokedKeys: [],
            } satisfies Security,
            securityKey,
          );
        }
        tx.store(stores.authorities).add(authority);
        tx.store(stores.policies).add(policy, authority.tournamentId);
        for (const row of rows) {
          tx.store(stores.records).add(row);
          if (row.entity === "match")
            tx.store(stores.revisions).add({
              tournamentId: row.tournamentId,
              id: row.id,
              revision: row.value.score_revision,
            } satisfies StoredRevision);
        }
        tx.result(undefined);
      });
    });
  }

  async replacePolicy(id: string, input: Policy): Promise<void> {
    const policy = readPolicy(input);
    await transact<void>(this.db, [stores.policies], "readwrite", (tx) => {
      const store = tx.store(stores.policies);
      const prior = store.get(id);
      tx.read([prior], () => {
        if (!prior.result || policy.generation !== nextRevision(prior.result.generation))
          throw new Error("stale or missing policy");
        store.put(policy, id);
        tx.result(undefined);
      });
    });
  }

  async revoke(kind: "key" | "capability", id: string): Promise<void> {
    if (kind === "capability" ? !uuid(id) : kind !== "key" || !id)
      throw new Error("invalid revocation");
    await this.updateSecurity((state) => {
      const revoked = kind === "key" ? state.revokedKeys : state.revokedCapabilities;
      if (!revoked.includes(id)) revoked.push(id);
    });
  }

  async freeze(id: string): Promise<void> {
    await transact<void>(this.db, [stores.authorities], "readwrite", (tx) => {
      const store = tx.store(stores.authorities);
      const prior = store.get(id);
      tx.read([prior], () => {
        if (!prior.result || prior.result.status === "surrendered")
          throw new Error("authority cannot be frozen");
        store.put({ ...prior.result, status: "frozen" });
        tx.result(undefined);
      });
    });
  }

  private updateSecurity(update: (state: Security) => void): Promise<void> {
    return transact(this.db, [stores.security], "readwrite", (tx) => {
      const store = tx.store(stores.security);
      const current = store.get(securityKey);
      tx.read([current], () => {
        const security = this.security(current.result);
        update(security);
        store.put(security, securityKey);
        tx.result(undefined);
      });
    });
  }

  /** Never combine a newly observed clock high-water with a fallible acceptance.
   * The first transaction observing a later time commits only security state,
   * then retries against current durable authorization and revisions. */
  private async withClock<T>(run: (sample: (state: Security) => number) => Promise<T>): Promise<T> {
    await this.updateSecurity((state) => {
      state.highWater = observeOfflineTime(this.now(), state.highWater).nextHighWater;
    });
    for (let attempt = 0; attempt < 4; attempt++) {
      let advanced = false;
      const result = await run((security) => {
        const now = this.now();
        observeOfflineTime(now, security.highWater);
        advanced ||= now > security.highWater;
        return now;
      });
      if (!advanced) return result;
    }
    throw new TransactionFailure("rollback", new Error("Clock advanced repeatedly before admission"));
  }

  private readScope<T>(
    tx: TransactionWork<T>,
    id: string,
    sample: (state: Security) => number,
    use: (scope: Scope | null) => void,
    deletedId?: string,
    creation?: Command<"createTournament">,
  ) {
    const securityStore = tx.store(stores.security);
    const securityRequest = securityStore.get(securityKey);
    const authorityRequest = tx.store(stores.authorities).get(id);
    const policyRequest = tx.store(stores.policies).get(id);
    const records = tx
      .store(stores.records)
      .index("byScope")
      .getAll(prefix([id]));
    const deleted = deletedId ? tx.store(stores.deletedMatches).get([id, deletedId]) : undefined;
    tx.read(
      [securityRequest, authorityRequest, policyRequest, records, ...(deleted ? [deleted] : [])],
      () => {
        const security = this.security(securityRequest.result);
        let authority = authorityRequest.result as AuthorityState | undefined;
        let policy = policyRequest.result as Policy | undefined;
        const rows = records.result as RecordRow[];
        const tournament = recordsOf(rows, "tournament")[0]?.value;
        const slot = security.creationSlots?.[id];
        const creationSlot = creation && slot?.actor === this.actor && slot.capabilityId === creation.capabilityId ? slot : undefined;
        let genesis: Policy | undefined;
        if (creationSlot && !authority && !policy && !rows.length) {
          genesis = policy = creationSlot.policy;
          authority = { tournamentId: id, authority: { hostId: this.installationId, mode: "mobile", epoch: 1 },
            revision: 0, sequence: 0, status: "active" };
        }
        const observe = () => {
          const now = sample(security);
          const highWaterTime = security.highWater;
          security.highWater = observeOfflineTime(now, highWaterTime).nextHighWater;
          if (security.highWater !== highWaterTime) securityStore.put(security, securityKey);
          return { now, highWaterTime };
        };
        const times = observe();
        if (times.now > times.highWaterTime || !authority || !policy || (!genesis && tournament?.id !== id)) return use(null);
        const deletedOwner = deleted?.result as DeletedOwner | undefined;
        const scorerDirectory = Object.fromEntries(Object.entries(policy.scorerDirectory ?? {}).filter(([, subject]) =>
          policy.activeActors.includes(subject) && policy.offlineActors.includes(subject)));
        const knownScorers = new Set(Object.values(scorerDirectory));
        const assignments = recordsOf(rows, "scorerAssignment");
        const authorization: CurrentAuthorization = {
          ...times,
          installationId: this.installationId,
          authority: authority.authority,
          authorityActive:
            authority.status === "active" &&
            authority.authority.mode === "mobile" &&
            authority.authority.hostId === this.installationId,
          authorityFrozen: authority.status === "frozen" && authority.authority.mode === "mobile" && authority.authority.hostId === this.installationId,
          revokedCapabilities: security.revokedCapabilities,
          revokedKeys: security.revokedKeys,
          facts: {
            actor: this.actor,
            active: policy.activeActors.includes(this.actor),
            tournament: { id, owner: tournament?.created_by ?? this.actor, writable: !tournament || writable(tournament) },
            maintenance: policy.maintenance,
            features: { ...policy.features, offline: policy.offlineActors.includes(this.actor) },
            matches: Object.fromEntries(
              recordsOf(rows, "match").map(({ value }) => [
                value.id,
                {
                  tournamentId: value.tournament_id ?? "",
                  owner: value.created_by,
                  writable: writable(value),
                  scorers: [...(policy.scorers[value.id] ?? []), ...assignments
                    .filter(row => row.value.matchId === value.id && knownScorers.has(row.value.actor)).map(row => row.value.actor)],
                },
              ]),
            ),
            deletedMatchOwners:
              deletedOwner && deletedOwner.id === deletedId
                ? { [deletedOwner.id]: deletedOwner }
                : {},
            teams: Object.fromEntries(
              recordsOf(rows, "team").map(({ value }) => [value.id, value.tournament_id]),
            ),
            groups: Object.fromEntries(
              recordsOf(rows, "group").map(({ value }) => [value.id, value.tournament_id]),
            ),
            argumentsAllowed: false,
            validatedCommand: "",
          },
        };
        use({
          authority,
          rows,
          authorization,
          scorerDirectory,
          limits: policy.limits,
          ...(genesis ? { genesis } : {}),
          ...(creationSlot ? { creationSlot } : {}),
          refreshTime: () => {
            const updated = observe();
            Object.assign(authorization, updated);
            if (updated.now > updated.highWaterTime) {
              authorization.authorityActive = false;
              authorization.authorityFrozen = false;
            }
          },
          allocatePendingOrder: () => {
            security.pendingOrder = nextRevision(security.pendingOrder ?? 0);
            securityStore.put(security, securityKey);
            return security.pendingOrder;
          },
        });
      },
    );
  }

  private async bind(
    input: unknown,
    credential: unknown,
    purpose: "submission" | "recovery",
  ): Promise<Entry> {
    try {
      const command = parseCommand(input);
      const [bound, evidence] = await Promise.all([
        bindCommand(command, this.crypto),
        this.verifier.bindCredential(command, credential, purpose),
      ]);
      return { bound, evidence };
    } catch (error) {
      await this.updateSecurity((state) => {
        state.highWater = observeOfflineTime(this.now(), state.highWater).nextHighWater;
      });
      throw error;
    }
  }

  prepare = async <K extends OperationName>(
    input: Command<K>,
    credential: unknown,
  ): Promise<Prepared<K>> => {
    const entry = await this.bind(input, credential, "submission");
    const handle = Object.freeze({ operation: entry.bound.command.operation as K });
    this.prepared.set(handle, entry);
    return handle;
  };

  commit = async <K extends OperationName>(handle: Prepared<K>): Promise<Outcome<K>> => {
    const entry = this.prepared.get(handle);
    if (!entry) throw new Error("foreign/forged preparation");
    const { bound, evidence } = entry;
    const command = bound.command;
    const { tournamentId, operationId } = command;
    const denied = (code: Exclude<Extract<Outcome, { status: "rejected" }>["code"], "history-conflict">) =>
      reject(handle.operation, code);
    try {
      return await this.withClock((sample) =>
        transact<Outcome<K>>(this.db, Object.values(stores), "readwrite", (tx) => {
          const receipt = tx.store(stores.receipts).get([tournamentId, operationId]);
          const ids = Object.keys(command.expected.matches);
          const revisions = ids.map((id) => tx.store(stores.revisions).get([tournamentId, id]));
          const queue = tx.store(stores.pending);
          const pending = queue.get([this.actor, tournamentId, operationId]);
          const head = entry.pendingHead ? queue.index("byOrder").get(prefix([this.actor, tournamentId])) : undefined;
          const intentKey = ["intent", this.actor, tournamentId];
          const journal = tx.store(stores.security);
          const intent = command.operation === "syncPlayoffs" ? journal.get(intentKey) : undefined;
          tx.read([receipt, pending, ...revisions, ...(head ? [head] : []), ...(intent ? [intent] : [])], () => {
            this.readScope(
              tx,
              tournamentId,
              sample,
              (scope) => {
                if (!scope) return tx.result(denied("denied"));
                const { authority, authorization, rows } = scope;
                const currentAuthority =
                  authorization.authorityActive &&
                  sameAuthority(command.authority, authority.authority);
                const receiptAllowed = () => this.receiptAllowed(scope, command, evidence);
                if (receipt.result) {
                  if (!currentAuthority || !receiptAllowed())
                    return tx.result(denied("denied"));
                  const accepted = parseReceipt(receipt.result);
                  return tx.result(
                    accepted.payloadHash === bound.payloadHash
                      ? (accepted as Receipt<K>)
                      : denied("id-reuse"),
                  );
                }
                if (command.operation === "createTournament" && !scope.genesis) return tx.result(denied("denied"));
                // Do not expose revisions or domain validation to unauthorized actors.
                if (!currentAuthority) return tx.result(denied("authority"));
                if (!receiptAllowed())
                  return tx.result(denied("denied"));
                const tracked = intent?.result as TrackedIntent | undefined;
                if (tracked?.noChange && tracked.payloadHash === bound.payloadHash)
                  return tx.result({ status: "no-change", operation: "syncPlayoffs", result: 0 } as Outcome<K>);
                if (head && head.result?.operationId !== operationId)
                  return tx.result(denied("conflict"));
                if (
                  pending.result &&
                  (pending.result as Pending).bound.payloadHash !== bound.payloadHash
                )
                  return tx.result(denied("id-reuse"));
                const expected: Revisions = {
                  tournament: authority.revision,
                  matches: Object.fromEntries(
                    revisions.flatMap((request) => {
                      const row = request.result as StoredRevision | undefined;
                      return row ? [[row.id, row.revision]] : [];
                    }),
                  ),
                };
                if (!sameRevisions(command.expected, expected))
                  return tx.result(denied("conflict"));
                const matches = new Map(recordsOf(rows, "match").map((row) => [row.id, row.value]));
                if (
                  ids.some(
                    (id) =>
                      !matches.has(id) || matches.get(id)!.score_revision !== expected.matches[id],
                  )
                ) {
                  return tx.result(denied("conflict"));
                }
                const decision = decide(
                  command,
                  rows,
                  new Date(authorization.now * 1000).toISOString(),
                  bound.payloadHash,
                  scope.scorerDirectory,
                );
                if (decision === "gated" || decision === "invalid")
                  return tx.result(denied(decision));
                if (!authorization.facts.features.branding && typeof decision === "object" && "changes" in decision &&
                    decision.changes.some(({ before, after }) => after?.entity === "team" &&
                      (before?.entity === "team" ? before.value.logo_url !== after.value.logo_url : after.value.logo_url !== null)))
                  return tx.result(denied("denied"));
                if (command.operation === "createTournament" && !authorization.facts.features.branding) {
                  const [v] = command.arguments;
                  if (v.logo_url !== null || v.primary_color !== "#1f4d3a" || v.accent_color !== "#c8a24a")
                    return tx.result(denied("denied"));
                }
                authorization.facts.argumentsAllowed = true;
                authorization.facts.validatedCommand = canonical(command);
                const authorized = () => {
                  scope.refreshTime();
                  return command.operation === "createTournament"
                    ? !!scope.genesis && this.verifier.revalidateCreation(evidence, command, authorization, false)
                    : this.verifier.revalidate(evidence, command, authorization);
                };
                if (typeof decision === "object" && "conflict" in decision)
                  return tx.result(authorized()
                    ? { status: "rejected", operation: handle.operation, code: "history-conflict", detail: decision.conflict }
                    : denied("denied"));
                if (decision === "no-change") {
                  if (!authorized()) return tx.result(denied("denied"));
                  if (pending.result) queue.delete([this.actor, tournamentId, operationId]);
                  // A no-op has no public protocol receipt; retain its exact
                  // result until the app observes completion, just like a write.
                  if (tracked?.payloadHash === bound.payloadHash)
                    journal.put({ ...bound, noChange: true } satisfies TrackedIntent, intentKey);
                  return tx.result({ status: "no-change", operation: "syncPlayoffs", result: 0 } as Outcome<K>);
                }

                const limits = scope.limits;
                if (limits) {
                  const additions = (entity: "match" | "team") => decision.changes.filter(c => c.after?.entity === entity && !c.before).length;
                  const removals = (entity: "match" | "team") => decision.changes.filter(c => c.before?.entity === entity && !c.after).length;
                  const exceedsCount = (entity: "match" | "team", limit: number | null) => {
                    const net = additions(entity) - removals(entity);
                    return limit !== null && net > 0 && recordsOf(rows, entity).length + net > limit;
                  };
                  const playersOverLimit = limits.players !== null && decision.changes.some(({ before, after }) => {
                    if (after?.entity === "team")
                      return after.value.players.length > limits.players! &&
                        after.value.players.length > (before?.entity === "team" ? before.value.players.length : 0);
                    if (after?.entity === "match" || after?.entity === "tournament") {
                      const prior = before?.entity === "match" || before?.entity === "tournament" ? before.value.players_per_team : 0;
                      return after.value.players_per_team > limits.players! && after.value.players_per_team > prior;
                    }
                    return false;
                  });
                  if (exceedsCount("team", limits.teams) || exceedsCount("match", limits.matches) || playersOverLimit)
                    return tx.result(denied("invalid"));
                }
                const next: Revisions = {
                  tournament: nextRevision(expected.tournament),
                  matches: { ...expected.matches },
                };
                if (decision.changedMatch)
                  next.matches[decision.changedMatch] = nextRevision(
                    expected.matches[decision.changedMatch]!,
                  );
                const deletedMatchIds = new Set(decision.changes
                  .filter(change => change.before?.entity === "match" && !change.after).map(change => change.before!.id));
                const changes = [...decision.changes, ...recordsOf(rows, "scorerAssignment")
                  .filter(row => deletedMatchIds.has(row.value.matchId)).map(before => ({ before, after: null }))];
                const sequence = nextRevision(authority.sequence);
                const prospective = {
                  protocolVersion: 1,
                  eventId: operationId,
                  command,
                  receipt: {
                    protocolVersion: 1,
                    status: "committed",
                    operation: decision.operation,
                    operationId,
                    tournamentId,
                    payloadHash: bound.payloadHash,
                    authority: authority.authority,
                    sequence,
                    revisions: next,
                    result: decision.result,
                  },
                  changes: changes.map(({ before, after }) => ({
                    entity: (after ?? before)!.entity,
                    id: (after ?? before)!.id,
                    // Include storage relationship for a delivery; its UUID alone does not name a match.
                    before: (before ?? null) as unknown as Json,
                    after: (after ?? null) as unknown as Json,
                  })),
                } as AcceptedEvent;
                // Do not write any acceptance artifact until the entire envelope is valid.
                let event: AcceptedEvent;
                try {
                  event = validatePreparedEvent(eventWire(prospective), bound);
                } catch {
                  return tx.result(denied("invalid"));
                }
                if (!authorized()) return tx.result(denied("denied"));
                for (const { before, after } of changes) {
                  if (after) {
                    const store = tx.store(stores.records);
                    if (before) store.put(after);
                    else {
                      store.add(after);
                      if (after.entity === "match") {
                        tx.store(stores.revisions).add({ tournamentId, id: after.id, revision: 0 } satisfies StoredRevision);
                      }
                    }
                  } else if (before) {
                    tx.store(stores.records).delete([before.entity, before.id]);
                    if (before.entity === "match")
                      tx.store(stores.deletedMatches).add({
                        tournamentId,
                        id: before.id,
                        owner: before.value.created_by,
                      } satisfies DeletedOwner);
                  }
                }
                if (decision.changedMatch) {
                  tx.store(stores.revisions).put({
                    tournamentId,
                    id: decision.changedMatch,
                    revision: next.matches[decision.changedMatch]!,
                  } satisfies StoredRevision);
                }
                const nextAuthority = { ...authority, sequence, revision: next.tournament };
                if (scope.genesis) {
                  tx.store(stores.authorities).add(nextAuthority);
                  tx.store(stores.policies).add(scope.genesis, tournamentId);
                } else {
                  tx.store(stores.authorities).put(nextAuthority);
                }
                tx.store(stores.receipts).add(receiptWire(event.receipt));
                const storedEvent = {
                  tournamentId,
                  sequence,
                  event: eventWire(event),
                } satisfies StoredEvent;
                tx.store(stores.events).add(storedEvent);
                tx.store(stores.outbox).add(storedEvent);
                if (pending.result)
                  tx.store(stores.pending).delete([this.actor, tournamentId, operationId]);
                tx.result(event.receipt as Receipt<K>);
              },
              command.operation === "deleteScheduledFixture" ? command.arguments[0] : undefined,
              command.operation === "createTournament" ? command : undefined,
            );
          });
        }),
      );
    } catch (error) {
      if (error instanceof TransactionFailure && error.outcome === "rollback")
        return denied("rollback");
      return { status: "indeterminate", operation: handle.operation };
    }
  };

  private receiptAllowed(scope: Scope, command: Command, evidence: AuthorizationHandle) {
    scope.refreshTime();
    return command.operation === "createTournament"
      ? !!scope.creationSlot && this.verifier.revalidateCreation(evidence, command, scope.authorization, true)
      : this.verifier.revalidateReceipt(evidence, command, scope.authorization);
  }

  recover = async <K extends OperationName>(
    input: Command<K>,
    credential: unknown,
  ): Promise<Receipt<K> | null> => {
    const { bound, evidence } = await this.bind(input, credential, "recovery");
    const command = bound.command;
    const result = await this.withClock((sample) =>
      transact<Receipt<K> | null | "denied" | "id-reuse">(
        this.db,
        [...scopeStores, stores.receipts, stores.deletedMatches],
        "readwrite",
        (tx) => {
          const receipt = tx.store(stores.receipts).get([command.tournamentId, command.operationId]);
          tx.read([receipt], () => {
            this.readScope(
              tx,
              command.tournamentId,
              sample,
              (scope) => {
                if (
                  !scope ||
                  !this.receiptAllowed(scope, command, evidence)
                )
                  return tx.result("denied" as const);
                if (!receipt.result) return tx.result(null);
                const accepted = parseReceipt(receipt.result);
                tx.result(
                  accepted.payloadHash === bound.payloadHash
                    ? (accepted as Receipt<K>)
                    : ("id-reuse" as const),
                );
              },
              command.operation === "deleteScheduledFixture" ? command.arguments[0] : undefined,
              command.operation === "createTournament" ? command : undefined,
            );
          });
        },
      ),
    );
    if (typeof result === "string") throw new Error(result);
    return result;
  };

  enqueue = async (input: Command, credential: unknown, track = false): Promise<"queued" | "accepted"> => {
    const { bound, evidence } = await this.bind(input, credential, "submission");
    const command = bound.command;
    const key = [this.actor, command.tournamentId, command.operationId];
    const status = await this.withClock((sample) =>
      transact<"denied" | "id-reuse" | "queued" | "accepted" | "blocked">(
        this.db,
        [...scopeStores, stores.pending, stores.receipts, stores.deletedMatches],
        "readwrite",
        (tx) => {
          const pending = tx.store(stores.pending);
          const prior = pending.get(key);
          const intentKey = ["intent", this.actor, command.tournamentId];
          const journal = tx.store(stores.security);
          const intent = track ? journal.get(intentKey) : undefined;
          const receipt = tx.store(stores.receipts).get([command.tournamentId, command.operationId]);
          tx.read([prior, receipt, ...(intent ? [intent] : [])], () => {
            this.readScope(
              tx,
              command.tournamentId,
              sample,
              (scope) => {
                if (
                  !scope ||
                  !this.receiptAllowed(scope, command, evidence)
                )
                  return tx.result("denied");
                if (intent?.result && (intent.result as BoundCommand).payloadHash !== bound.payloadHash)
                  return tx.result("blocked");
                if (receipt.result)
                  return tx.result(
                    parseReceipt(receipt.result).payloadHash === bound.payloadHash
                      ? "accepted"
                      : "id-reuse",
                  );
                if (command.operation === "createTournament" && !scope.genesis) return tx.result("denied");
                if (prior.result)
                  return tx.result(
                    (prior.result as Pending).bound.payloadHash === bound.payloadHash
                      ? "queued"
                      : "id-reuse",
                  );
                if (track) journal.put(bound, intentKey);
                pending.add({
                  actor: this.actor,
                  tournamentId: command.tournamentId,
                  operationId: command.operationId,
                  order: scope.allocatePendingOrder(),
                  bound,
                } satisfies Pending);
                tx.result("queued");
              },
              command.operation === "deleteScheduledFixture" ? command.arguments[0] : undefined,
              command.operation === "createTournament" ? command : undefined,
            );
          });
        },
      ),
    );
    if (status === "blocked") throw new Error("Resolve the original change in Local recovery before making another.");
    if (status === "denied" || status === "id-reuse") throw new Error(status);
    return status;
  };

  // The UI intent survives atomic pending removal until the caller observes
  // acceptance. This closes the restart window after a lost commit response.
  readIntent = (id: string) =>
    transact<Command | null>(this.db, [stores.security], "readonly", tx => {
      const store = tx.store(stores.security);
      const installed = store.get(securityKey);
      const intent = store.get(["intent", this.actor, id]);
      tx.read([installed, intent], () => {
        this.security(installed.result);
        tx.result((intent.result as BoundCommand | undefined)?.command ?? null);
      });
    });

  acknowledgeIntent = async (input: Command) => {
    const { command, payloadHash } = await bindCommand(input, this.crypto);
    if (command.actorSubject !== this.actor || command.installationId !== this.installationId)
      throw new Error("intent scope denied");
    await transact(this.db, [stores.security, stores.pending], "readwrite", tx => {
      const store = tx.store(stores.security);
      const key = ["intent", this.actor, command.tournamentId];
      const installed = store.get(securityKey);
      const intent = store.get(key);
      const pending = tx.store(stores.pending).get([this.actor, command.tournamentId, command.operationId]);
      tx.read([installed, intent, pending], () => {
        this.security(installed.result);
        if (!pending.result && (intent.result as BoundCommand | undefined)?.payloadHash === payloadHash)
          store.delete(key);
        tx.result(undefined);
      });
    });
  };

  /** A fresh scorer grant may acknowledge a known local acceptance, never replay it.
   * This discloses no receipt payload and does not change accepted records or history. */
  resolveAcceptedScoreIntent = async (input: Command, credential: unknown): Promise<void> => {
    const { command, payloadHash } = await bindCommand(input, this.crypto);
    if (command.operation !== "applyScoreOperation" || command.actorSubject !== this.actor ||
        command.installationId !== this.installationId) throw new Error("Scoring intent scope denied");
    const matchId = command.arguments[0];
    const evidence = await this.verifier.bindScoreSnapshot(matchId, credential);
    const resolved = await this.withClock(sample =>
      transact<boolean>(this.db, [...scopeStores, stores.receipts, stores.pending], "readwrite", tx => {
        const journal = tx.store(stores.security);
        const key = ["intent", this.actor, command.tournamentId];
        const intent = journal.get(key);
        const receipt = tx.store(stores.receipts).get([command.tournamentId, command.operationId]);
        const pending = tx.store(stores.pending).get([this.actor, command.tournamentId, command.operationId]);
        tx.read([intent, receipt, pending], () => {
          this.readScope(tx, command.tournamentId, sample, scope => {
            scope?.refreshTime();
            if (!scope || !this.verifier.revalidateScoreSnapshot(evidence, matchId, scope.authorization) ||
                !sameAuthority(command.authority, scope.authority.authority) || pending.result ||
                (intent.result as TrackedIntent | undefined)?.payloadHash !== payloadHash ||
                !receipt.result || parseReceipt(receipt.result).payloadHash !== payloadHash)
              return tx.result(false);
            journal.delete(key);
            tx.result(true);
          });
        });
      }),
    );
    if (!resolved) throw new Error("Cannot confirm an accepted score with this local authorization. No change was replayed.");
  };

  /** Device-local drafts confer no acceptance rights. A cursor survives discard. */
  listPendingCommands = async (tournamentId: string, limit: number): Promise<Command[]> =>
    (await this.pagePendingCommands(tournamentId, limit)).commands;

  pagePendingCommands = (tournamentId: string, limit: number, after = 0) => {
    if (!uuid(tournamentId) || !revision(after)) throw new Error("invalid pending cursor");
    const count = boundedLimit(limit);
    const range = IDBKeyRange.bound([this.actor, tournamentId, after], [this.actor, tournamentId, []], true, true);
    return transact<{ commands: Command[]; next: number | null }>(
      this.db, [stores.security, stores.pending], "readonly", (tx) => {
        const security = tx.store(stores.security).get(securityKey);
        const rows = tx.store(stores.pending).index("byOrder").getAll(range, count + 1);
        tx.read([security, rows], () => {
          this.security(security.result);
          const drafts = (rows.result as Pending[]).slice(0, count);
          tx.result({
            commands: drafts.map((draft) => draft.bound.command),
            next: rows.result.length > count ? drafts.at(-1)!.order : null,
          });
        });
      },
    );
  };

  /** Only retry the current head; a conflict leaves it queued for explicit resolution. */
  retryPendingCommand = async <K extends OperationName>(input: Command<K>, credential: unknown): Promise<Outcome<K>> => {
    const handle = await this.prepare(input, credential);
    this.prepared.get(handle)!.pendingHead = true;
    return this.commit(handle);
  };

  discardPendingCommand = async (input: Command): Promise<boolean> => {
    const { command, payloadHash } = await bindCommand(input, this.crypto);
    if (command.actorSubject !== this.actor || command.installationId !== this.installationId)
      return false;
    return transact(this.db, [stores.security, stores.pending], "readwrite", (tx) => {
      const security = tx.store(stores.security).get(securityKey);
      const drafts = tx.store(stores.pending);
      const key = [this.actor, command.tournamentId, command.operationId];
      const draft = drafts.get(key);
      const intentKey = ["intent", this.actor, command.tournamentId];
      const journal = tx.store(stores.security);
      const intent = journal.get(intentKey);
      tx.read([security, draft, intent], () => {
        this.security(security.result);
        const exact = (draft.result as Pending | undefined)?.bound.payloadHash === payloadHash;
        if (exact) {
          drafts.delete(key);
          if ((intent.result as BoundCommand | undefined)?.payloadHash === payloadHash) journal.delete(intentKey);
        }
        tx.result(exact);
      });
    });
  };

  readPrivateChanges = (
    id: string,
    credential: unknown,
    after: StreamCursor | null,
    limit: number,
  ) => this.privatePage("readPrivateChanges", id, credential, after, limit);

  readOutbox = (id: string, credential: unknown, after: StreamCursor | null, limit: number) =>
    this.privatePage("publishOutbox", id, credential, after, limit);

  private async privatePage(
    operation: "readPrivateChanges" | "publishOutbox",
    id: string,
    credential: unknown,
    after: StreamCursor | null,
    limit: number,
  ): Promise<{ events: unknown[]; next: StreamCursor | null; hasMore: boolean }> {
    boundedLimit(limit);
    const cursor = structuredClone(after);
    const evidence = await this.bindPrivateAccess(operation, credential);
    const store = operation === "readPrivateChanges" ? stores.events : stores.outbox;
    const page = await this.withClock((sample) =>
      transact<{ events: unknown[]; next: StreamCursor | null; hasMore: boolean } | null>(
        this.db,
        [...scopeStores, store],
        "readwrite",
        (tx) => {
          this.readScope(tx, id, sample, (scope) => {
            if (!scope || !this.verifier.revalidateAccess(evidence, operation, scope.authorization))
              return tx.result(null);
            const { authority } = scope;
            const start = cursor?.sequence ?? 0;
            if (
              !revision(start) ||
              start > authority.sequence ||
              (cursor &&
                (cursor.tournamentId !== id ||
                  !sameAuthority(cursor.authority, authority.authority) ||
                  cursor.revision !== start))
            ) {
              return tx.result(null);
            }
            const range = IDBKeyRange.bound([id, start], [id, []], true, true);
            const rows = tx.store(store).getAll(range, limit + 1);
            const previous = cursor ? tx.store(store).get([id, start]) : null;
            tx.read(previous ? [rows, previous] : [rows], () => {
              scope.refreshTime();
              if (
                !this.verifier.revalidateAccess(evidence, operation, scope.authorization) ||
                (previous && !previous.result)
              )
                return tx.result(null);
              const found = rows.result as StoredEvent[];
              if (
                found.length !== Math.min(authority.sequence - start, limit + 1) ||
                found.some((row, index) => row.sequence !== start + index + 1)
              )
                return tx.result(null);
              const selected = found.slice(0, limit);
              const last = selected.at(-1);
              tx.result({
                events: selected.map((row) => row.event),
                next: last
                  ? {
                      tournamentId: id,
                      authority: authority.authority,
                      sequence: last.sequence,
                      revision: last.sequence,
                    }
                  : cursor,
                hasMore: found.length > limit,
              });
            });
          });
        },
      ),
    );
    if (!page) throw new Error("access denied or private cursor unavailable");
    return page;
  }

  private async bindPrivateAccess(
    operation: "loadFixtureContext" | "readPrivateChanges" | "publishOutbox",
    credential: unknown,
  ) {
    try {
      return await this.verifier.bindAccess(operation, credential);
    } catch (error) {
      await this.updateSecurity((state) => {
        state.highWater = observeOfflineTime(this.now(), state.highWater).nextHighWater;
      });
      throw error;
    }
  }

  /** Coherent data for trusted recovery tooling, not a portable/encrypted backup
   * and not an authority grant or import format. Never send to spectator code. */
  exportRecovery = async (id: string, credential: unknown) => {
    const evidence = await this.verifier.bindCheckpointExport(credential);
    const exported = await this.withClock((sample) =>
      transact<RecoveryExport | null>(
        this.db,
        [
          ...scopeStores,
          stores.revisions,
          stores.receipts,
          stores.events,
          stores.outbox,
          stores.deletedMatches,
          stores.pending,
          stores.assets,
          stores.legacyImports,
        ],
        "readwrite",
        (tx) => {
          this.readScope(tx, id, sample, (scope) => {
            if (
              !scope ||
              !this.verifier.revalidateCheckpointExport(evidence, scope.authorization)
            )
              return tx.result(null);
            const revisions = tx.store(stores.revisions).getAll(prefix([id]));
            const receipts = tx.store(stores.receipts).index("byTournament").getAll(id);
            const events = tx.store(stores.events).getAll(prefix([id]));
            const outbox = tx.store(stores.outbox).getAll(prefix([id]));
            const deletedOwners = tx.store(stores.deletedMatches).getAll(prefix([id]));
            const pending = tx.store(stores.pending).index("byOrder").getAll(prefix([this.actor, id]));
            const assets = tx.store(stores.assets).getAll(prefix([id]));
            const legacyImports = tx.store(stores.legacyImports).getAll(prefix([id, this.actor]));
            tx.read([revisions, receipts, events, outbox, deletedOwners, pending, assets, legacyImports], () => {
              scope.refreshTime();
              if (
                !this.verifier.revalidateCheckpointExport(evidence, scope.authorization)
              )
                return tx.result(null);
              tx.result({
                version: 1,
                authority: scope.authority,
                records: scope.rows,
                revisions: revisions.result as StoredRevision[],
                receipts: receipts.result as unknown[],
                events: (events.result as StoredEvent[]).map((row) => row.event),
                outbox: (outbox.result as StoredEvent[]).map((row) => row.event),
                deletedOwners: deletedOwners.result as DeletedOwner[],
                pending: (pending.result as Pending[]).map((row) => row.bound.command),
                assets: assets.result as AssetRecord[],
                legacyImports: legacyImports.result as LegacyImport[],
              });
            });
          });
        },
      ),
    );
    if (!exported) throw new Error("access denied");
    return exported;
  };

  readTournament = async (id: string, credential: unknown, checkPending = false) => {
    const evidence = await this.bindPrivateAccess("readPrivateChanges", credential);
    const records = await this.withClock((sample) =>
      transact<{ records: RecordRow[]; assets: AssetRecord[]; authority: AuthorityState;
        features: CurrentAuthorization["facts"]["features"]; scoreIds: string[]; unsettled: boolean } | null>(
        this.db, [...scopeStores, stores.assets, ...(checkPending ? [stores.pending] : [])], "readwrite", (tx) => {
          this.readScope(tx, id, sample, (scope) => {
            if (!scope || !this.verifier.revalidateAccess(evidence, "readPrivateChanges", scope.authorization))
              return tx.result(null);
            const assets = tx.store(stores.assets).getAll(prefix([id]));
            const drafts = checkPending ? tx.store(stores.pending).getAllKeys() : undefined;
            const intents = checkPending ? tx.store(stores.security).getAllKeys(prefix(["intent"])) : undefined;
            tx.read([assets, ...(drafts && intents ? [drafts, intents] : [])], () => {
              scope.refreshTime();
              const unsettled = (drafts?.result.some(key => Array.isArray(key) && key[1] === id) ?? false) ||
                (intents?.result.some(key => Array.isArray(key) && key[2] === id) ?? false);
              tx.result(this.verifier.revalidateAccess(evidence, "readPrivateChanges", scope.authorization)
                ? { records: scope.rows, assets: assets.result as AssetRecord[], authority: scope.authority, unsettled,
                    features: scope.authorization.facts.features,
                    scoreIds: Object.entries(scope.authorization.facts.matches)
                      .filter(([, m]) => m.writable && (m.owner === this.actor || m.scorers.includes(this.actor)))
                      .map(([id]) => id) }
                : null);
            });
          });
        },
      ),
    );
    if (!records) throw new Error("access denied");
    return records;
  };

  readFixtureContext = async (id: string, groupId: string, credential: unknown) => {
    const evidence = await this.bindPrivateAccess("loadFixtureContext", credential);
    const result = await this.withClock(sample =>
      transact<ReturnType<typeof fixtureContext>>(this.db, scopeStores, "readwrite", tx => {
        this.readScope(tx, id, sample, scope => {
          scope?.refreshTime();
          tx.result(scope && this.verifier.revalidateAccess(evidence, "loadFixtureContext", scope.authorization)
            ? fixtureContext(scope.rows, groupId, scope.authority.revision)
            : null);
        });
      }));
    if (!result) throw new Error("Fixture context unavailable");
    return result;
  };

  readScoreSnapshot = async (id: string, matchId: string, credential: unknown) => {
    let evidence: AuthorizationHandle;
    try {
      evidence = await this.verifier.bindScoreSnapshot(matchId, credential);
    } catch (error) {
      await this.updateSecurity(state => { state.highWater = observeOfflineTime(this.now(), state.highWater).nextHighWater; });
      throw error;
    }
    const result = await this.withClock(sample =>
      transact<{ snapshot: import("../cricket/scoring-types").ScoreSnapshot; authority: AuthorityState;
        award: RecordRow<"award">["value"] | null; features: CurrentAuthorization["facts"]["features"] } | null>(this.db, scopeStores, "readwrite", tx => {
        this.readScope(tx, id, sample, scope => {
          scope?.refreshTime();
          if (!scope || !this.verifier.revalidateScoreSnapshot(evidence, matchId, scope.authorization))
            return tx.result(null);
          const match = recordsOf(scope.rows, "match").find(row => row.id === matchId)!.value;
          const deliveries = recordsOf(scope.rows, "delivery").filter(row => row.matchId === matchId)
            .sort((a, b) => a.innings - b.innings || a.seq - b.seq).map(row => row.value);
          const award = recordsOf(scope.rows, "award").find(row => row.id === matchId)?.value;
          tx.result({ authority: scope.authority, snapshot: { match, deliveries }, features: scope.authorization.facts.features,
            award: match.status === "completed" && award?.score_revision === match.score_revision ? award : null });
        });
      }));
    if (!result) throw new Error("Score snapshot access denied");
    return result;
  };

  private async assetRecord(tournamentId: string, id: string, mediaType: string, data: string): Promise<AssetRecord> {
    if (!uuid(tournamentId) || !uuid(id) ||
        !["image/png", "image/jpeg", "image/webp", "image/gif", "audio/mpeg", "audio/ogg", "audio/wav", "audio/webm"].includes(mediaType) ||
        typeof data !== "string" || data.length === 0 || data.length > 6 * 1024 * 1024 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(data) || btoa(atob(data)) !== data)
      throw new Error("invalid asset");
    return { tournamentId, id, mediaType, data, digest: await this.backupDigest(data) };
  }

  async storeAsset(tournamentId: string, id: string, mediaType: string, data: string) {
    const asset = await this.assetRecord(tournamentId, id, mediaType, data);
    await transact<void>(this.db, [stores.security, stores.authorities, stores.records, stores.assets], "readwrite", (tx) => {
      const security = tx.store(stores.security).get(securityKey);
      const authority = tx.store(stores.authorities).get(tournamentId);
      const tournament = tx.store(stores.records).get(["tournament", tournamentId]);
      tx.read([security, authority, tournament], () => {
        this.security(security.result);
        if (authority.result?.status !== "active" || authority.result.authority.hostId !== this.installationId ||
            tournament.result?.value.created_by !== this.actor || !writable(tournament.result.value))
          throw new Error("asset scope denied");
        tx.store(stores.assets).add(asset);
        tx.result(undefined);
      });
    });
    return asset.digest;
  }

  private async legacyRecord(input: Omit<LegacyImport, "digest">, sourceKey: string): Promise<LegacyImport> {
    const { tournamentId, actor, matchId, raw, acknowledged } = structuredClone(input);
    if (!uuid(tournamentId) || !uuid(actor) || !uuid(matchId) || actor !== this.actor ||
        sourceKey !== draftKey(actor, matchId) || typeof raw !== "string")
      throw new Error("invalid legacy draft identity");
    const draft = JSON.parse(raw) as ScoreDraft;
    if (draft.base?.match?.id !== matchId || draft.base.match.tournament_id !== tournamentId ||
        !Array.isArray(draft.base.deliveries) || !Array.isArray(draft.queue) ||
        !draft.queue.every((op) => uuid(op.id) && ["ball", "undo", "edit", "state"].includes(op.kind)) ||
        !Array.isArray(acknowledged) || !acknowledged.every((id) => draft.queue.some((op) => op.id === id)) ||
        new Set(acknowledged).size !== acknowledged.length ||
        new Set(draft.queue.map((op) => op.id)).size !== draft.queue.length)
      throw new Error("invalid legacy queue reconciliation");
    return { tournamentId, actor, matchId, raw, acknowledged, digest: await this.backupDigest(raw) };
  }

  /** Trusted host supplies source ownership and already-verified cloud acknowledgements.
   * This is quarantine, never a conversion into Mobile commands or a cloud write. */
  async preserveLegacyDraft(input: Omit<LegacyImport, "digest">, sourceKey: string) {
    const record = await this.legacyRecord(input, sourceKey);
    const key = [record.tournamentId, record.actor, record.matchId];
    await transact<void>(this.db, [stores.security, stores.records, stores.legacyImports], "readwrite", (tx) => {
      const security = tx.store(stores.security).get(securityKey);
      const match = tx.store(stores.records).get(["match", record.matchId]);
      const imports = tx.store(stores.legacyImports);
      const previous = imports.get(key);
      tx.read([security, match, previous], () => {
        this.security(security.result);
        if (match.result?.tournamentId !== record.tournamentId || match.result.value.created_by !== record.actor)
          throw new Error("legacy source owner or match mismatch");
        if (!previous.result) imports.add(record);
        else if (previous.result.digest !== record.digest ||
            JSON.stringify(previous.result.acknowledged) !== JSON.stringify(record.acknowledged))
          throw new Error("conflicting legacy import");
        tx.result(undefined);
      });
    });
    return record.digest;
  }

  private async backupDigest(backup: string): Promise<string> {
    const digest = await this.crypto.subtle.digest("SHA-256", new TextEncoder().encode(backup));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  exportCheckpoint = async (id: string, credential: unknown) => {
    const snapshot = await this.exportRecovery(id, credential);
    if (snapshot.authority.status !== "frozen") throw new Error("freeze before exporting a checkpoint");
    return this.encodeBackup(snapshot);
  };

  private async encodeBackup(snapshot: RecoveryExport | ActorDraftRecovery) {
    // An aggregate backup can exceed the individual wire message limit.
    const backup = JSON.stringify(snapshot, (_key, value: unknown) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0))
        : value,
    );
    return { backup, digest: await this.backupDigest(backup) };
  }

  /** Private supplement to the owner checkpoint. Each actor exports their own
   * drafts under a purpose-specific grant and retains their own copy and digest. */
  exportActorDrafts = async (id: string, credential: unknown) => {
    const evidence = await this.verifier.bindActorDraftRecovery(credential);
    const snapshot = await this.withClock((sample) =>
      transact<ActorDraftRecovery | null>(
        this.db, [...scopeStores, stores.pending, stores.legacyImports], "readwrite", (tx) => {
          this.readScope(tx, id, sample, (scope) => {
            if (!scope || !this.verifier.revalidateActorDraftRecovery(evidence, scope.authorization))
              return tx.result(null);
            const pending = tx.store(stores.pending).index("byOrder").getAll(prefix([this.actor, id]));
            const legacy = tx.store(stores.legacyImports).getAll(prefix([id, this.actor]));
            tx.read([pending, legacy], () => {
              scope.refreshTime();
              if (!this.verifier.revalidateActorDraftRecovery(evidence, scope.authorization))
                return tx.result(null);
              tx.result({
                version: 1,
                purpose: "actor-drafts",
                actor: this.actor,
                authority: scope.authority,
                pending: (pending.result as Pending[]).map((draft) => draft.bound),
                legacyImports: legacy.result,
              });
            });
          });
        },
      ),
    );
    if (!snapshot) throw new Error("actor draft recovery denied");
    return this.encodeBackup(snapshot);
  };

  /** Restore only this actor's private supplement into the exact frozen
   * checkpoint. Never add records, receipts, or change authority here. */
  restoreActorDrafts = async (backup: string, digest: string, credential: unknown): Promise<void> => {
    const evidence = await this.verifier.bindActorDraftRecovery(credential);
    if (!/^[a-f0-9]{64}$/.test(digest) || await this.backupDigest(backup) !== digest)
      throw new Error("actor draft integrity mismatch");
    const snapshot = JSON.parse(backup) as ActorDraftRecovery;
    const authority = snapshot.authority;
    const id = authority?.tournamentId;
    if (snapshot.version !== 1 || snapshot.purpose !== "actor-drafts" || snapshot.actor !== this.actor ||
        !uuid(id) || authority.status !== "frozen" || authority.authority?.hostId !== this.installationId ||
        !Array.isArray(snapshot.pending) || !Array.isArray(snapshot.legacyImports))
      throw new Error("actor draft scope mismatch");

    const drafts = await Promise.all(snapshot.pending.map(async (draft) => {
      const bound = await bindCommand(draft.command, this.crypto);
      const command = bound.command;
      if (bound.payloadHash !== draft.payloadHash || command.actorSubject !== this.actor ||
          command.installationId !== this.installationId || command.tournamentId !== id ||
          !sameAuthority(command.authority, authority.authority))
        throw new Error("actor draft command mismatch");
      return bound;
    }));
    const imports = await Promise.all(snapshot.legacyImports.map(async (entry) => {
      const validated = await this.legacyRecord(entry, draftKey(entry.actor, entry.matchId));
      if (validated.tournamentId !== id || validated.digest !== entry.digest)
        throw new Error("actor legacy draft mismatch");
      return validated;
    }));

    const restored = await this.withClock((sample) =>
      transact<boolean>(
        this.db, [...scopeStores, stores.pending, stores.legacyImports, stores.deletedMatches], "readwrite", (tx) => {
          this.readScope(tx, id, sample, (scope) => {
            if (!scope || canonical(scope.authority) !== canonical(authority) ||
                !this.verifier.revalidateActorDraftRecovery(evidence, scope.authorization))
              return tx.result(false);
            const pending = tx.store(stores.pending);
            const legacy = tx.store(stores.legacyImports);
            const existingPending = pending.index("byOrder").count(prefix([this.actor, id]));
            const existingLegacy = legacy.count(prefix([id, this.actor]));
            const deletedMatches = imports.map((entry) => tx.store(stores.deletedMatches).get([id, entry.matchId]));
            tx.read([existingPending, existingLegacy, ...deletedMatches], () => {
              scope.refreshTime();
              if (existingPending.result || existingLegacy.result ||
                  !this.verifier.revalidateActorDraftRecovery(evidence, scope.authorization))
                return tx.result(false);
              const matches = new Map(recordsOf(scope.rows, "match").map((row) => [row.id, row.value]));
              for (const [index, entry] of imports.entries()) {
                const match = matches.get(entry.matchId);
                const owner = match ? match.created_by : (deletedMatches[index]?.result as DeletedOwner | undefined)?.owner;
                if (owner !== this.actor) return tx.result(false);
              }
              for (const bound of drafts) {
                pending.add({
                  actor: this.actor, tournamentId: id, operationId: bound.command.operationId,
                  order: scope.allocatePendingOrder(), bound,
                } satisfies Pending);
              }
              for (const entry of imports) legacy.add(entry);
              tx.result(true);
            });
          });
        },
      ),
    );
    if (!restored) throw new Error("actor draft restore denied, conflicting, or checkpoint mismatch");
  };

  /** Trusted maintenance: frozen only, same installation, and never overwrite.
   * The expected digest must come from a trusted copy outside the backup payload. */
  async restoreCheckpoint(backup: string, digest: string, inputPolicy: Policy): Promise<void> {
    if (!/^[a-f0-9]{64}$/.test(digest) || await this.backupDigest(backup) !== digest)
      throw new Error("checkpoint integrity mismatch");
    const snapshot = JSON.parse(backup) as RecoveryExport;
    const { authority } = snapshot;
    const id = authority.tournamentId;
    if (snapshot.version !== 1 || !uuid(id) || authority.status !== "frozen" ||
        authority.authority.hostId !== this.installationId || authority.authority.mode !== "mobile" ||
        !revision(authority.authority.epoch) || authority.authority.epoch < 1 ||
        !revision(authority.sequence) || authority.revision !== authority.sequence ||
        snapshot.events.length !== authority.sequence || snapshot.receipts.length !== authority.sequence ||
        snapshot.outbox.length !== authority.sequence)
      throw new Error("invalid frozen checkpoint");
    const policy = readPolicy(inputPolicy);
    const tournament = recordsOf(snapshot.records, "tournament")[0]?.value;
    if (!tournament) throw new Error("missing checkpoint tournament");
    const rows = seedRows({
      authority: { ...authority, status: "active", sequence: 0, revision: 0 },
      policy, tournament,
      teams: recordsOf(snapshot.records, "team").map((row) => row.value),
      groups: recordsOf(snapshot.records, "group").map((row) => row.value),
      matches: recordsOf(snapshot.records, "match").map((row) => row.value),
      deliveries: recordsOf(snapshot.records, "delivery").map((row) => ({ ...row.value, match_id: row.matchId })),
      playoff: recordsOf(snapshot.records, "playoff")[0]?.value ?? null,
    }, this.installationId);
    const rowKey = (row: RecordRow) => JSON.stringify([row.entity, row.id]);
    const presentation = recordsOf(snapshot.records, "presentation");
    if (presentation.length > 1 || presentation.some((row) =>
      row.id !== id || typeof row.value.playing !== "boolean" || !Number.isInteger(row.value.seconds) ||
      row.value.seconds < 5 || row.value.seconds > 10))
      throw new Error("invalid checkpoint presentation");
    const awards = recordsOf(snapshot.records, "award");
    if (awards.some(row => !recordsOf(rows, "match").some(match =>
      match.id === row.id && row.value.score_revision <= match.value.score_revision) ||
      !revision(row.value.score_revision) || !Number.isFinite(Date.parse(row.value.published_at))))
      throw new Error("invalid checkpoint award");
    const assignments = recordsOf(snapshot.records, "scorerAssignment");
    if (assignments.some(row => !uuid(row.id) || !uuid(row.value.actor) ||
        !recordsOf(rows, "match").some(match => match.id === row.value.matchId)))
      throw new Error("invalid checkpoint scorer assignment");
    rows.push(...presentation, ...awards, ...assignments);
    const byKey = new Map(rows.map((row) => [rowKey(row), row]));
    if (byKey.size !== snapshot.records.length || snapshot.records.some((row) =>
      row.tournamentId !== id || !byKey.has(rowKey(row)) || canonical(row) !== canonical(byKey.get(rowKey(row)))))
      throw new Error("invalid checkpoint record relationship");

    const receipts = new Map(snapshot.receipts.map((wire) => {
      const receipt = parseReceipt(wire);
      return [receipt.operationId, receiptWire(receipt)];
    }));
    const audited = new Map<string, Json>();
    const priorMatchRevisions = new Map<string, number>();
    const deleted = new Map<string, string>();
    const eventRows: StoredEvent[] = [];
    for (const [index, wire] of snapshot.events.entries()) {
      const event = await parseEvent(wire, this.crypto);
      const sequence = index + 1;
      if (event.receipt.tournamentId !== id || event.receipt.sequence !== sequence ||
          !sameAuthority(event.receipt.authority, authority.authority) ||
          canonical(receiptWire(event.receipt)) !== canonical(receipts.get(event.eventId)) ||
          event.receipt.revisions.tournament !== sequence ||
          canonical(wire) !== canonical(snapshot.outbox[index]))
        throw new Error("checkpoint stream mismatch");
      receipts.delete(event.eventId);
      for (const [matchId, value] of Object.entries(event.receipt.revisions.matches)) {
        if (priorMatchRevisions.has(matchId) && event.command.expected.matches[matchId] !== priorMatchRevisions.get(matchId))
          throw new Error("checkpoint match revision gap");
        priorMatchRevisions.set(matchId, value);
      }
      for (const change of event.changes) {
        const key = JSON.stringify([change.entity, change.id]);
        if (audited.has(key) && canonical(audited.get(key)) !== canonical(change.before))
          throw new Error("checkpoint audit gap");
        audited.set(key, change.after);
        if (change.entity === "match" && change.after === null) {
          const prior = change.before as RecordRow<"match"> | null;
          if (prior?.tournamentId !== id || prior.id !== change.id || !uuid(prior.value.created_by))
            throw new Error("invalid checkpoint deletion");
          deleted.set(change.id, prior.value.created_by);
        }
      }
      eventRows.push({ tournamentId: id, sequence, event: wire });
    }
    for (const [key, value] of audited) {
      if (canonical(byKey.get(key) ?? null) !== canonical(value)) throw new Error("checkpoint state mismatch");
    }
    const revisionRows = new Map(snapshot.revisions.map((row) => [row.id, row]));
    if (revisionRows.size !== snapshot.revisions.length ||
        revisionRows.size !== recordsOf(rows, "match").length + deleted.size ||
        snapshot.revisions.some((row) => {
          const match = byKey.get(JSON.stringify(["match", row.id]));
          return row.tournamentId !== id || !revision(row.revision) ||
            (match?.entity === "match"
              ? row.revision !== match.value.score_revision
              : !deleted.has(row.id)) ||
            (priorMatchRevisions.has(row.id) && priorMatchRevisions.get(row.id) !== row.revision);
        }) ||
        snapshot.deletedOwners.length !== deleted.size ||
        new Set(snapshot.deletedOwners.map((row) => row.id)).size !== deleted.size ||
        snapshot.deletedOwners.some((row) => row.tournamentId !== id || deleted.get(row.id) !== row.owner))
      throw new Error("checkpoint ledger mismatch");

    const drafts = await Promise.all(snapshot.pending.map((command) => bindCommand(command, this.crypto)));
    if (drafts.some(({ command }) => command.tournamentId !== id || command.installationId !== this.installationId ||
        command.actorSubject !== this.actor || !sameAuthority(command.authority, authority.authority)))
      throw new Error("checkpoint draft scope mismatch");
    const assets = await Promise.all(snapshot.assets.map(async (asset) => {
      const validated = await this.assetRecord(asset.tournamentId, asset.id, asset.mediaType, asset.data);
      if (validated.tournamentId !== id || validated.digest !== asset.digest) throw new Error("checkpoint asset mismatch");
      return validated;
    }));
    const legacyImports = await Promise.all(snapshot.legacyImports.map(async (entry) => {
      const validated = await this.legacyRecord(entry, draftKey(entry.actor, entry.matchId));
      if (validated.tournamentId !== id || validated.digest !== entry.digest) throw new Error("checkpoint legacy import mismatch");
      return validated;
    }));
    await transact<void>(this.db, Object.values(stores), "readwrite", (tx) => {
      const installation = tx.store(stores.security);
      const security = installation.get(securityKey);
      tx.read([security], () => {
        // Never replace or downgrade revocation, time or installation state from a backup.
        const state = this.security(security.result);
        tx.store(stores.authorities).add(authority);
        tx.store(stores.policies).add(policy, id);
        for (const row of rows) tx.store(stores.records).add(row);
        for (const row of snapshot.revisions) tx.store(stores.revisions).add(row);
        for (const row of snapshot.receipts) tx.store(stores.receipts).add(row);
        for (const row of eventRows) {
          tx.store(stores.events).add(row);
          tx.store(stores.outbox).add(row);
        }
        for (const row of snapshot.deletedOwners) tx.store(stores.deletedMatches).add(row);
        for (const row of assets) tx.store(stores.assets).add(row);
        for (const row of legacyImports) tx.store(stores.legacyImports).add(row);
        for (const bound of drafts) {
          state.pendingOrder = nextRevision(state.pendingOrder ?? 0);
          tx.store(stores.pending).add({
            actor: this.actor, tournamentId: id, operationId: bound.command.operationId,
            order: state.pendingOrder, bound,
          } satisfies Pending);
        }
        installation.put(state, securityKey);
        tx.result(undefined);
      });
    });
  }

  /** A narrow allow-list, not a public path to raw storage or sync records. */
  readSpectator = (id: string) =>
    transact<SpectatorTournament | null>(this.db, [stores.records], "readonly", (tx) => {
      const records = tx
        .store(stores.records)
        .index("byScope")
        .getAll(prefix([id]));
      tx.read([records], () => {
        const rows = records.result as RecordRow[];
        const tournament = recordsOf(rows, "tournament")[0]?.value;
        if (
          !tournament ||
          !authorizePublic({
            exists: true,
            hidden: tournament.platform_hidden,
            deleted: tournament.platform_deleted_at !== null,
          })
        )
          return tx.result(null);
        const matches = recordsOf(rows, "match").filter(({ value }) =>
          authorizePublic({
            exists: true,
            hidden: value.platform_hidden,
            deleted: value.platform_deleted_at !== null,
          }),
        );
        const presentation = recordsOf(rows, "presentation")[0]?.value ?? {
          playing: false,
          seconds: 8,
        };
        tx.result({
          id,
          name: tournament.name,
          presentation,
          matches: matches.map(({ value }) => ({
            id: value.id,
            name: value.name,
            status: value.status,
            teamA: value.team_a,
            teamB: value.team_b,
            scheduledTime: value.scheduled_time,
            matchDate: value.match_date,
          })),
        });
      });
    });
}
