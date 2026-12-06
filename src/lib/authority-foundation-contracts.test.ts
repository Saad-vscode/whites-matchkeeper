import { expect, expectTypeOf, it } from "vitest";
import ts from "typescript";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import type { OperationResults, CommitOutcome, NoChangeResult, OperationArguments, MutationRequest, UntrustedMutation, VerifiedAuthorization, AtomicCommitBoundary, PreparedCommit, CommitResult, AcceptedEventOutbox, OutboxRecord, PublicationAcknowledgement, PrivateCursor, PrivateChangeFeed, PostCommitNotifications } from "./authority-foundation-contracts";
import type { TournamentCreator, TournamentConfigurationUpdater } from "./cricket/tournament-write-contracts";
import type { TournamentTeamWriter, TournamentGroupWriter } from "./cricket/team-group-contracts";
import type { ManualFixtureCreator, ScheduledFixtureWriter, FixtureScorerAssigner } from "./cricket/fixture-write-contracts";
import type { GeneratedFixtureOperations, PlayoffOperations, MatchAwardOperations, SharedPresentationOperations } from "./cricket/tournament-operation-contracts";
import type { ScoringTransport } from "./cricket/scoring-transport";
import type { ScoreDraft } from "./cricket/scoring-types";

type Existing = TournamentCreator & TournamentConfigurationUpdater & TournamentTeamWriter & TournamentGroupWriter & ManualFixtureCreator & ScheduledFixtureWriter & FixtureScorerAssigner & Pick<GeneratedFixtureOperations,"saveGeneratedFixtures"> & Pick<PlayoffOperations,"savePlayoffDraw"|"decidePlayoffTie"|"syncPlayoffs"> & Pick<MatchAwardOperations,"publishMatchAward"> & Pick<SharedPresentationOperations,"setTournamentPresentation">;
it("covers every existing mutation without duplicating payloads or changing scoring compatibility", () => {
  expectTypeOf<Omit<OperationArguments,"applyScoreOperation">>().toEqualTypeOf<{[K in keyof Existing]:Parameters<Existing[K]>}>();
  expectTypeOf<OperationArguments["applyScoreOperation"]>().toEqualTypeOf<Parameters<ScoringTransport["applyOperation"]>>();
  expectTypeOf<Extract<MutationRequest,{operation:"deleteScheduledFixture"}>["arguments"]>().toEqualTypeOf<[string]>();
});
it("keeps requests and UI flags outside verified evidence", () => {
  expectTypeOf<UntrustedMutation>().not.toExtend<VerifiedAuthorization>();
  expectTypeOf<{canManage:true;canScore:true}>().not.toExtend<VerifiedAuthorization>();
  expectTypeOf<Parameters<AtomicCommitBoundary["prepare"]>>().toEqualTypeOf<[UntrustedMutation,VerifiedAuthorization]>();
  function compileOnly(request: UntrustedMutation, boundary: AtomicCommitBoundary) {
    // @ts-expect-error An untrusted request is not verified authorization.
    void boundary.prepare(request, request);
    // @ts-expect-error A caller cannot structurally construct a prepared commit.
    void boundary.commit({});
  }
  expect(typeof compileOnly).toBe("function");
});
it("makes atomic acceptance and post-commit notification distinct", () => {
  expectTypeOf<Parameters<AtomicCommitBoundary["commit"]>>().toEqualTypeOf<[PreparedCommit]>();
  expectTypeOf<ReturnType<AtomicCommitBoundary["commit"]>>().toEqualTypeOf<Promise<CommitOutcome>>();
  expectTypeOf<keyof CommitResult>().toEqualTypeOf<"status"|"operation"|"result"|"receipt"|"revisions"|"notice">();
  expectTypeOf<Parameters<PostCommitNotifications["notify"]>>().toEqualTypeOf<[CommitResult["notice"]]>();
});
it("separates accepted outbox records and verified acknowledgement from pending commands", () => {
  expectTypeOf<ScoreDraft["queue"][number]>().not.toExtend<OutboxRecord>();
  expectTypeOf<{ok:true}>().not.toExtend<PublicationAcknowledgement>();
  expectTypeOf<keyof AcceptedEventOutbox>().toEqualTypeOf<"readPending"|"acknowledge">();
});
it("keeps private replay scoped and cursor-based rather than realtime payloads", () => {
  expectTypeOf<string>().not.toExtend<PrivateCursor>();
  expectTypeOf<Parameters<PrivateChangeFeed["read"]>[2]>().toEqualTypeOf<PrivateCursor|null>();
  expectTypeOf<ReturnType<PrivateChangeFeed["observe"]>>().toEqualTypeOf<()=>void>();
  expectTypeOf<Parameters<PrivateChangeFeed["observe"]>[2]>().toEqualTypeOf<()=>void>();
});
it("keeps the full dependency graph host-free and emits no implementation", () => {
  const seen=new Set<string>();
  function visit(file:string) {
    if(seen.has(file))return;seen.add(file);
    const source=readFileSync(file,"utf8");
    expect(source).not.toMatch(/\b(window|document|localStorage|indexedDB)\b|import\s*\(/);
    const ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true);
    for(const n of ast.statements)if((ts.isImportDeclaration(n)||ts.isExportDeclaration(n))&&n.moduleSpecifier){
      const id=(n.moduleSpecifier as ts.StringLiteral).text;
      expect(id.startsWith(".")).toBe(true);
      expect(id).not.toMatch(/react|supabase|offline|use-|database/);
      visit(resolve(dirname(file),id+".ts"));
    }
  }
  const file=resolve("src/lib/authority-foundation-contracts.ts");visit(file);
  expect(ts.transpileModule(readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,removeComments:true}}).outputText.trim()).toBe("export {};");
});

it("preserves all operation-specific business results including scoring success", () => {
  expectTypeOf<Omit<OperationResults,"applyScoreOperation">>().toEqualTypeOf<{[K in keyof Existing]:Awaited<ReturnType<Existing[K]>>}>();
  type ScoreSuccess = Extract<Awaited<ReturnType<ScoringTransport["applyOperation"]>>, {error:null}>["data"];
  expectTypeOf<OperationResults["applyScoreOperation"]>().toEqualTypeOf<ScoreSuccess>();
  expectTypeOf<CommitResult<"createTournament">["result"]>().toEqualTypeOf<{id:string}>();
  expectTypeOf<CommitResult<"saveGeneratedFixtures">["result"]>().toEqualTypeOf<string[]>();
});
it("carries inferred operation identity from preparation to acceptance", () => {
  async function compileOnly(boundary: AtomicCommitBoundary, request: UntrustedMutation<"createTournament">, auth: VerifiedAuthorization) {
    const prepared = await boundary.prepare(request, auth);
    expectTypeOf(prepared).toEqualTypeOf<PreparedCommit<"createTournament">>();
    const outcome = await boundary.commit(prepared);
    expectTypeOf(outcome).toEqualTypeOf<CommitOutcome<"createTournament">>();
    if (outcome.status === "committed") {
      expectTypeOf(outcome.result).toEqualTypeOf<{id:string}>();
      // @ts-expect-error Creation does not return generated fixture IDs.
      const wrong: string[] = outcome.result;
      void wrong;
    }
    // @ts-expect-error Prepared operations cannot be substituted across kinds.
    const wrongPrepared: PreparedCommit<"deleteTeam"> = prepared;
    void wrongPrepared;
  }
  expect(typeof compileOnly).toBe("function");
});
it("models no-change without acceptance artifacts and distinguishes uncertainty", () => {
  const noChange: NoChangeResult<"syncPlayoffs"> = {status:"no-change",operation:"syncPlayoffs",result:0};
  expect(noChange).toEqual({status:"no-change",operation:"syncPlayoffs",result:0});
  expectTypeOf<NoChangeResult<"createTournament">>().toEqualTypeOf<never>();
  function compileOnly(outcome: CommitOutcome<"syncPlayoffs">, notify: PostCommitNotifications) {
    if (outcome.status === "committed") {
      expectTypeOf(outcome.result).toEqualTypeOf<number>();
      notify.notify(outcome.notice);
    }
    if (outcome.status === "no-change") {
      expectTypeOf(outcome.result).toEqualTypeOf<0>();
      // @ts-expect-error No acceptance means no notification handle.
      notify.notify(outcome.notice);
      // @ts-expect-error No-change has no new receipt.
      void outcome.receipt;
    }
    // @ts-expect-error No-change cannot claim nonzero playoff progression.
    const nonzero: NoChangeResult<"syncPlayoffs"> = {status:"no-change",operation:"syncPlayoffs",result:5};
    void nonzero;
    if (outcome.status === "indeterminate") {
      // @ts-expect-error Unknown completion is not a known business result.
      void outcome.result;
    }
  }
  expect(typeof compileOnly).toBe("function");
});
