import type {
  OperationName,
  OperationResults,
} from "../authority-foundation-contracts";
import type { FixtureContext } from "../cricket/fixture-generator";
import type { MatchRow } from "../cricket/match-types";
import type { PlayoffContext } from "../cricket/playoffs";
import type { TournamentReadResult, TournamentReader } from "../cricket/tournament-repository";
import type { TournamentConfiguration } from "../cricket/tournament-write-contracts";
import {
  parseCommand,
  sameAuthority,
  type Authority,
  type Command,
  type Outcome,
  type ProtocolArguments,
  type Revisions,
} from "../protocol/protocol";
import type { openMobileRepository } from "./repository";
import { recordsOf } from "./records";
import { playoffContext } from "./tournament-domain";

type Repository = Awaited<ReturnType<typeof openMobileRepository>>["repository"];
export type MobileCredential = Readonly<{ token: string; capabilityId: string }>;
export type MobileTournament = Readonly<{
  id: string;
  authority: Authority;
  management?: MobileCredential;
  scoring?: MobileCredential;
  creation?: MobileCredential;
  draftRecovery?: MobileCredential;
  creationFeatures?: Partial<import("../authorization/policy").PolicyFacts["features"]>;
  matchIds?: readonly string[];
}>;
type Admission = { authority: Authority; expected: Revisions };

const failureText = {
  conflict:
    "Another connection changed this tournament. The original draft is retained. Review it before discarding and re-entering.",
  authority: "This phone no longer has active authority for this tournament.",
  "id-reuse": "This operation ID was already used for a different change.",
  gated: "This change is unavailable for the current roster or activation.",
  denied: "Local permission is unavailable, expired, or restricted.",
  invalid: "The change does not fit the current tournament or match state.",
  rollback: "Nothing was committed. Check available storage, then retry the original change.",
};

import type { MobileWorkerSession } from "../pwa";

export class MobileApplication implements TournamentReader {
  readonly mode = "mobile" as const;

  subscribe = (listener: () => void) => {
    this.events.addEventListener("local-change", listener);
    return () => this.events.removeEventListener("local-change", listener);
  };

  private notify() {
    this.events.dispatchEvent(new Event("local-change"));
  }

  constructor(
    private readonly repo: Repository,
    readonly actor: string,
    readonly installation: string,
    readonly entry: MobileTournament,
    private readonly session?: MobileWorkerSession,
    private readonly events = new EventTarget(),
  ) {}

  forSession(session: MobileWorkerSession) {
    return new MobileApplication(this.repo, this.actor, this.installation, this.entry, session, this.events);
  }

  private write<T>(run: () => Promise<T>) {
    return this.session ? this.session.runWrite(run) : run();
  }

  get id() {
    return this.entry.id;
  }

  private manager() {
    const credential = this.entry.management;
    if (!credential)
      throw new Error("Tournament management authorization is unavailable on this phone.");
    return credential;
  }

  private scorer() {
    const credential = this.entry.scoring;
    if (!credential) throw new Error("Scoring authorization is unavailable on this phone.");
    return credential;
  }

  private checkScope(id: string) {
    if (id !== this.id) throw new Error("Tournament is outside the local session.");
  }

  async readManagement(checkPending = false) {
    const { records, authority, features, scoreIds, unsettled } = await this.repo.readTournament(
      this.id,
      this.manager().token,
      checkPending,
    );
    if (!sameAuthority(this.entry.authority, authority.authority))
      throw new Error("Activation does not match local authority.");
    const context = playoffContext(records, authority.revision);
    if (!context) throw new Error("Tournament stored on this phone is unavailable.");
    return {
      context,
      features,
      scoreIds,
      unsettled,
      award: recordsOf(records, "award"),
      revision: authority.revision,
    };
  }

  async readTournament(id: string): Promise<TournamentReadResult> {
    this.checkScope(id);
    const { context, revision } = await this.readManagement();
    const { tournament, teams, groups, matches, deliveries } = context;
    return { tournament, teams, groups, matches, deliveries, schemaPending: false, localRevision: revision };
  }

  async loadPlayoffs(id: string): Promise<PlayoffContext> {
    this.checkScope(id);
    return (await this.readManagement()).context;
  }

  async loadFixtureContext(id: string, groupId: string): Promise<FixtureContext> {
    this.checkScope(id);
    return this.repo.readFixtureContext(id, groupId, this.manager().token);
  }

  localPresence = () => this.repo.readSpectator(this.id);
  async assignScorer(matchId: string, email: string) {
    const { context, revision } = await this.readManagement();
    const match = context.matches.find((m) => m.id === matchId);
    if (!match) throw new Error("Local match not found.");
    await this.manage("assignFixtureScorer", [matchId, email], revision, match);
  }

  readScore = (matchId: string) =>
    this.repo.readScoreSnapshot(this.id, matchId, this.scorer().token);
  readRecovery = () => this.repo.exportCheckpoint(this.id, this.manager().token);
  readActorDrafts = () =>
    this.repo.exportActorDrafts(
      this.id,
      (this.entry.draftRecovery ?? this.entry.management ?? this.scorer()).token,
    );
  readIntent = () => this.repo.readIntent(this.id);
  pending = () => this.repo.listPendingCommands(this.id, 100);

  async create(config: TournamentConfiguration) {
    if (!this.entry.creation)
      throw new Error("A signed creation slot has not been activated for this phone.");
    return this.submit(
      "createTournament",
      [{ ...config, created_by: this.actor }],
      { authority: this.entry.authority, expected: { tournament: 0, matches: {} } },
      this.entry.creation,
    );
  }

  manage<K extends OperationName>(
    operation: K,
    args: ProtocolArguments[K],
    revision: number,
    match?: MatchRow,
    id?: string,
  ) {
    return this.submit(operation, args, this.admission(revision, match), this.manager(), id);
  }

  score<K extends "applyScoreOperation" | "publishMatchAward">(
    operation: K,
    args: ProtocolArguments[K],
    revision: number,
    match: MatchRow,
    id?: string,
  ) {
    return this.submit(operation, args, this.admission(revision, match), this.scorer(), id);
  }

  private admission(tournament: number, match?: MatchRow): Admission {
    return {
      authority: this.entry.authority,
      expected: { tournament, matches: match ? { [match.id]: match.score_revision } : {} },
    };
  }

  private async submit<K extends OperationName>(
    operation: K,
    args: ProtocolArguments[K],
    scope: Admission,
    credential: MobileCredential,
    id = crypto.randomUUID() as string,
  ): Promise<OperationResults[K]> {
    return this.write(async () => {
      const command = {
        protocolVersion: 1,
        domainVersion: 1,
        operationId: id,
        capabilityId: credential.capabilityId,
        actorSubject: this.actor,
        installationId: this.installation,
        tournamentId: this.id,
        ...scope,
        operation,
        arguments: args,
      } as Command<K>;
      try {
        const status = await this.repo.enqueue(parseCommand(command), credential.token, true);
        const outcome =
          status === "accepted"
            ? await this.repo.recover(command, credential.token)
            : await this.repo.retryPendingCommand(command, credential.token);
        return await this.finish(command, outcome);
      } finally {
        this.notify();
      }
    });
  }

  private async finish<K extends OperationName>(
    command: Command<K>,
    outcome: Outcome<K> | null,
  ): Promise<OperationResults[K]> {
    if (!outcome || outcome.status === "indeterminate")
      throw new Error(
        "Save not confirmed. Check the original change in Local recovery before entering it again.",
      );
    if (outcome.status === "rejected")
      throw new Error(
        outcome.code === "history-conflict" ? outcome.detail : failureText[outcome.code],
      );
    await this.repo.acknowledgeIntent(parseCommand(command));
    return outcome.result as OperationResults[K];
  }

  async retry(command: Command) {
    return this.write(async () => {
      this.checkScope(command.tournamentId);
      const credentials = [this.entry.creation, this.entry.management, this.entry.scoring];
      const credential = credentials.find((c) => c?.capabilityId === command.capabilityId);
      if (!credential)
        throw new Error("The original local authorization must be renewed before retrying.");
      try {
        const receipt = await this.repo.recover(command, credential.token);
        await this.finish(
          command,
          receipt ?? (await this.repo.retryPendingCommand(command, credential.token)),
        );
      } finally {
        this.notify();
      }
    });
  }

  async resolveAcceptedScore(command: Command) {
    return this.write(async () => {
      this.checkScope(command.tournamentId);
      try {
        await this.repo.resolveAcceptedScoreIntent(command, this.scorer().token);
      } finally {
        this.notify();
      }
    });
  }

  async discard(command: Command) {
    return this.write(async () => {
      this.checkScope(command.tournamentId);
      const result = await this.repo.discardPendingCommand(command);
      this.notify();
      return result;
    });
  }
}
