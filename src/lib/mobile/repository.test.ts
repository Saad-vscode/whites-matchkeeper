import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { openDatabase, stores, transact } from "./database";
import { openMobileRepository } from "./repository";
import type { Command } from "../protocol/protocol";
import { acceptanceConformance } from "../../test/protocol-conformance";
import { uid } from "../../test/protocol-ids";
import {
  ball,
  fixtureId,
  installation,
  matchCreator,
  mobileOwner,
  mobileSeed,
  presentation,
  scoreCommand,
  testSigner,
} from "../../test/mobile-fixtures";
import { mobileHarness } from "../../test/mobile-harness";
import { generateFixtures } from "../cricket/fixture-generator";
import { makeDraw } from "../cricket/playoffs";
import { nativeScenarios } from "../../test/mobile-scenarios";

acceptanceConformance(
  "IndexedDB adapter conformance (simulated IndexedDB)",
  async (allowed = () => true) => {
    const h = await mobileHarness();
    const other = await h.open();
    let next = h.first;
    const entries = new WeakMap<object, { host: typeof next; command: Command }>();
    return {
      async prepare(command) {
        const host = next;
        next = next === h.first ? other : h.first;
        const p = await host.repository.prepare(command, await h.sign(command));
        entries.set(p, { host, command });
        return p;
      },
      async commit(prepared, fault) {
        const entry = entries.get(prepared);
        if (!entry) throw new Error("foreign/forged preparation");
        if (!allowed(entry.command))
          await entry.host.administration.replacePolicy(uid(1), {
            ...mobileSeed.policy,
            generation: 1,
            activeActors: [],
          });
        h.control.fault = fault;
        return entry.host.repository.commit(prepared);
      },
      async recover(c) {
        return h.first.repository.recover(c, await h.sign(c));
      },
      inspect: h.inspect,
      freeze: () => h.first.administration.freeze(uid(1)),
      close: h.close,
    };
  },
  { sessionBound: true },
);

describe("mobile persistence scenarios (simulated IndexedDB)", () => {
  for (const [name, run] of Object.entries(nativeScenarios)) it(name, run);

  it("keeps a pending proposal when acceptance rolls back", async () => {
    const h = await mobileHarness();
    try {
      const command = presentation();
      const token = await h.sign(command);
      await h.first.repository.enqueue(command, token);
      h.control.fault = "outbox";
      expect(await h.submit(command)).toMatchObject({ code: "rollback" });
      expect(await h.first.repository.listPendingCommands(uid(1), 1)).toEqual([command]);
      expect(await h.first.repository.recover(command, token)).toBeNull();
      expect((await h.submit(command)).status).toBe("committed");
      expect(await h.first.repository.listPendingCommands(uid(1), 1)).toEqual([]);
    } finally {
      h.close();
    }
  });

  it("recovers an accepted deletion by its former creator and fails closed without the tombstone", async () => {
    const h = await mobileHarness();
    try {
      const creator = await h.open(matchCreator);
      const command: Command<"deleteScheduledFixture"> = {
        ...presentation({ actorSubject: matchCreator }),
        operation: "deleteScheduledFixture",
        arguments: [fixtureId],
        expected: { tournament: 0, matches: { [fixtureId]: 0 } },
      };
      const token = await h.sign(command);
      const accepted = await h.submit(command, creator);
      expect(accepted.status).toBe("committed");
      creator.repository.close();
      const reopened = await h.open(matchCreator);
      expect(await reopened.repository.recover(command, token)).toEqual(accepted);
      expect(await h.submit(command, reopened)).toEqual(accepted);

      const db = await openDatabase({ name: h.name });
      await transact<void>(db, [stores.deletedMatches], "readwrite", (tx) => {
        tx.store(stores.deletedMatches).delete([uid(1), fixtureId]);
        tx.result(undefined);
      });
      db.close();
      await expect(reopened.repository.recover(command, token)).rejects.toThrow("denied");
      expect(await h.submit(command, reopened)).toMatchObject({ code: "denied" });
    } finally {
      h.close();
    }
  });

  it("persists expiry, revocations and clock high-water on denial across reopen", async () => {
    const h = await mobileHarness();
    try {
      const command = presentation();
      const token = await h.sign(command);
      const accepted = await h.submit(command);
      expect(accepted.status).toBe("committed");
      const prepared = await h.first.repository.prepare(command, token);
      h.clock.now = 500;
      expect(await h.first.repository.commit(prepared)).toMatchObject({ code: "denied" });
      h.first.repository.close();
      const restarted = await h.open();
      h.clock.now = 499;
      await expect(restarted.repository.recover(command, token)).rejects.toThrow("denied");
      h.clock.now = 501;
      const renewed = await h.sign(command, { exp: 1000 });
      expect(await restarted.repository.recover(command, renewed)).toEqual(accepted);
      const pending = await restarted.repository.prepare(command, renewed);
      await restarted.administration.revoke("capability", command.capabilityId);
      expect(await restarted.repository.commit(pending)).toMatchObject({ code: "denied" });
      restarted.repository.close();
      await expect((await h.open()).repository.recover(command, renewed)).rejects.toThrow("denied");
      const credential = await h.sign(presentation({ capabilityId: uid(100) }), { exp: 1000 });
      await (await h.open()).administration.revoke("key", "test-key");
      await expect(
        (await h.open()).repository.readPrivateChanges(uid(1), credential, null, 1),
      ).rejects.toThrow("denied");
    } finally {
      h.close();
    }
  });

  it("does not disclose a receipt when policy changes during hashing", async () => {
    const h = await mobileHarness();
    try {
      const command = presentation();
      const token = await h.sign(command);
      expect((await h.submit(command)).status).toBe("committed");
      const cryptoAdapter = {
        subtle: {
          verify: crypto.subtle.verify.bind(crypto.subtle),
          digest: async (algorithm: AlgorithmIdentifier, data: BufferSource) => {
            await h.first.administration.revoke("capability", command.capabilityId);
            return crypto.subtle.digest(algorithm, data);
          },
        } as SubtleCrypto,
      };
      const raced = await openMobileRepository({
        name: h.name,
        actor: mobileOwner,
        installationId: installation,
        keys: h.keys,
        crypto: cryptoAdapter,
        now: () => h.clock.now,
      });
      try {
        await expect(raced.repository.recover(command, token)).rejects.toThrow("denied");
      } finally {
        raced.repository.close();
      }
      await expect(h.first.repository.recover(command, token)).rejects.toThrow("denied");
    } finally {
      h.close();
    }
  });

  it("gates missing reducers and verifies authoritative playoff no-change context", async () => {
    const h = await mobileHarness();
    try {
      const create: Command<"createTeam"> = {
        ...presentation(),
        operation: "createTeam",
        arguments: [
          {
            tournament_id: uid(1),
            name: "New",
            short_name: null,
            color: "black",
            players: [],
            logo_url: null,
            captain: null,
            vice_captain: null,
          },
        ],
      };
      expect(await h.submit(create)).toMatchObject({ code: "gated" });
      const command: Command<"syncPlayoffs"> = {
        ...presentation(),
        operation: "syncPlayoffs",
        arguments: [
          {
            tournament: mobileSeed.tournament,
            teams: mobileSeed.teams,
            groups: mobileSeed.groups,
            matches: mobileSeed.matches,
            deliveries: mobileSeed.deliveries,
            playoff: null,
            token: "ignored",
          },
        ],
      };
      const before = await h.inspect();
      expect(await h.submit(command)).toEqual({
        status: "no-change",
        operation: "syncPlayoffs",
        result: 0,
      });
      expect(await h.inspect()).toEqual(before);
      const forged = structuredClone(command);
      if ("tournamentId" in forged.arguments[0]) throw new Error("Expected legacy context");
      forged.arguments[0].deliveries = [];
      expect(await h.submit(forged)).toMatchObject({ code: "invalid" });
      const repo = h.first.repository;
      const token = await h.sign(command);
      await repo.enqueue(command, token, true);
      expect(await repo.retryPendingCommand(command, token)).toMatchObject({ status: "no-change" });
      expect(await repo.listPendingCommands(uid(1), 10)).toEqual([]);
      expect(await repo.readIntent(uid(1))).toEqual(command);
      expect(await repo.recover(command, token)).toBeNull();
      expect(await repo.retryPendingCommand(command, token)).toMatchObject({ status: "no-change" });
      expect(await h.inspect()).toEqual(before);
      await repo.acknowledgeIntent(command);
      expect(await repo.readIntent(uid(1))).toBeNull();
    } finally {
      h.close();
    }
  });

  it("validates combined envelope size before persistence", async () => {
    const h = await mobileHarness();
    try {
      const command = scoreCommand();
      command.arguments[2].reason = "r".repeat(1_047_000);
      const prior = await h.inspect();
      expect(await h.submit(command)).toMatchObject({ code: "invalid" });
      expect(await h.inspect()).toEqual(prior);
      const accepted = await h.submit(scoreCommand());
      expect(accepted.status).toBe("committed");
    } finally {
      h.close();
    }
  });

  it("retains aggregate accepted history past the individual wire budget", async () => {
    const h = await mobileHarness();
    try {
      expect((await h.submit(scoreCommand())).status).toBe("committed");
      for (let index = 1; index <= 8; index++) {
        const id = uid(300 + index);
        const command = scoreCommand(id, index, index);
        command.arguments[2] = {
          id,
          kind: "edit",
          patch: {},
          reason: "correction-".repeat(13_000),
          delivery: { ...ball, runs_bat: index % 2 },
        };
        expect((await h.submit(command)).status).toBe("committed");
      }
      const token = await h.sign(presentation());
      const checkpoint = await h.first.repository.exportRecovery(uid(1), token);
      expect(JSON.stringify(checkpoint.events).length).toBeGreaterThan(1_048_576);
      expect(checkpoint.outbox).toEqual(checkpoint.events);
      expect(checkpoint.receipts).toHaveLength(9);
      expect((await h.first.repository.readPrivateChanges(uid(1), token, null, 1)).hasMore).toBe(
        true,
      );
    } finally {
      h.close();
    }
  });
});

describe("Phase 5 remediation", () => {
  it("rejects unrelated ball effects and impossible wickets, then derives the canonical ball state", async () => {
    const h = await mobileHarness();
    try {
      const original = scoreCommand();
      const ballOnly = await h.sign(original, { permissions: ["score:ball"] });
      const withAbandon = scoreCommand();
      withAbandon.arguments[2].patch = { status: "abandoned" };
      expect(await h.first.repository.commit(await h.first.repository.prepare(withAbandon, ballOnly)))
        .toMatchObject({ status: "rejected", code: "invalid" });
      const withWicket = scoreCommand();
      withWicket.arguments[2].delivery = {
        ...ball, extra_type: "noball", extras: 1, wicket: { kind: "bowled", playerOut: ball.striker },
      };
      expect(await h.submit(withWicket)).toMatchObject({ status: "rejected", code: "invalid" });
      const duplicateBatter = scoreCommand();
      duplicateBatter.arguments[2] = { id: duplicateBatter.operationId, kind: "state", delivery: null,
        reason: "", patch: { live: { innings: 1, striker: ball.striker, nonStriker: ball.striker, bowler: ball.bowler } } };
      expect(await h.submit(duplicateBatter)).toMatchObject({ status: "rejected", code: "invalid" });
      expect(await h.submit(original)).toMatchObject({ status: "committed" });
    } finally {
      h.close();
    }
  });

  it("exports and verifies exact frozen state without re-enabling acceptance or publication", async () => {
    const h = await mobileHarness();
    const destination = await openMobileRepository({
      name: "checkpoint-destination-" + crypto.randomUUID(), actor: mobileOwner, installationId: installation,
      keys: h.keys, now: () => h.clock.now,
    });
    try {
      const command = scoreCommand();
      const token = await h.sign(command);
      await h.submit(command);
      await h.first.administration.freeze(uid(1));
      const { backup, digest } = await h.first.repository.exportCheckpoint(uid(1), token);
      expect(JSON.parse(backup).authority).toMatchObject({ status: "frozen", sequence: 1 });
      await expect(h.first.repository.readOutbox(uid(1), token, null, 1)).rejects.toThrow();
      const cached = await h.first.repository.prepare(command, token);
      expect(await h.first.repository.commit(cached)).toMatchObject({ status: "rejected" });
      const other = structuredClone(mobileSeed);
      other.authority.tournamentId = uid(301);
      other.tournament.id = uid(301);
      other.matches = [];
      other.deliveries = [];
      other.groups = [];
      other.teams = [];
      await destination.administration.provision(other);
      await expect(destination.administration.restoreCheckpoint(backup + " ", digest, mobileSeed.policy)).rejects.toThrow("integrity");
      expect(await destination.repository.readSpectator(uid(1))).toBeNull();
      await destination.administration.restoreCheckpoint(backup, digest, mobileSeed.policy);
      expect((await destination.repository.exportCheckpoint(uid(1), token)).digest).toBe(digest);
      await expect(destination.administration.restoreCheckpoint(backup, digest, mobileSeed.policy)).rejects.toThrow();
      expect((await destination.repository.exportCheckpoint(uid(1), token)).digest).toBe(digest);
    } finally {
      destination.repository.close();
      h.close();
    }
  });

  it("checks installation binding even when a reader opened before provisioning", async () => {
    const signer = await testSigner();
    const options = { name: "late-install-" + crypto.randomUUID(), actor: mobileOwner, keys: signer.keys, now: () => 100 };
    const stale = await openMobileRepository({ ...options, installationId: uid(99) });
    const current = await openMobileRepository({ ...options, installationId: installation });
    try {
      await current.administration.provision(mobileSeed);
      const command = scoreCommand();
      await current.repository.enqueue(command, await signer.sign(command));
      await expect(stale.repository.listPendingCommands(uid(1), 10)).rejects.toThrow();
      expect(await current.repository.discardPendingCommand(command)).toBe(true);
      expect(await current.repository.discardPendingCommand(command)).toBe(false);
    } finally {
      current.repository.close();
      stale.repository.close();
    }
  });

  it("accepts the same operation UUID in different tournaments but not changed content in one", async () => {
    const h = await mobileHarness();
    try {
      const other = structuredClone(mobileSeed);
      other.authority.tournamentId = uid(301);
      other.tournament.id = uid(301);
      other.matches = [];
      other.deliveries = [];
      other.groups = [];
      other.teams = [];
      await h.first.administration.provision(other);
      const first = presentation({ arguments: [uid(1), false, 8] });
      const second = presentation({ tournamentId: uid(301), arguments: [uid(301), false, 8] });
      expect(await h.submit(first)).toMatchObject({ status: "committed" });
      expect(await h.submit(second)).toMatchObject({ status: "committed" });
      expect(await h.submit({ ...second, arguments: [uid(301), false, 9] })).toMatchObject({ code: "id-reuse" });
    } finally {
      h.close();
    }
  });

  it("reopens a completed deciding toss without rewriting Super Over deliveries", async () => {
    const signer = await testSigner();
    const tied = structuredClone(mobileSeed);
    tied.matches[0] = {
      ...tied.matches[0]!, overs: 1, balls_per_over: 1, live: { innings: 4 },
      status: "completed", rules: { playoffNode: "final" }, tie_break_toss_winner: "B",
    };
    const inning = (innings: 1 | 2 | 3 | 4, balls: number) =>
      Array.from({ length: balls }, (_, index) => {
        const first = innings === 1 || innings === 4;
        return { ...ball, id: uid(400 + innings * 10 + index), match_id: uid(10), innings,
          seq: index + 1, runs_bat: 0, striker: first ? "Asha" : "Binu",
          non_striker: first ? "Anu" : "Banu", bowler: first ? "Binu" : "Asha" };
      });
    tied.deliveries = [...tied.deliveries.filter((row) => row.match_id !== uid(10)),
      ...inning(1, 1), ...inning(2, 1), ...inning(3, 6), ...inning(4, 6)];
    const host = await openMobileRepository({
      name: "deciding-toss-" + crypto.randomUUID(), actor: mobileOwner, installationId: installation,
      keys: signer.keys, now: () => 100,
    });
    try {
      await host.administration.provision(tied);
      const command = scoreCommand();
      command.arguments[2] = { id: command.operationId, kind: "state", delivery: null,
        patch: { tie_break_toss_winner: null, status: "paused" }, reason: "Reopened deciding toss for correction" };
      const result = await host.repository.commit(await host.repository.prepare(command, await signer.sign(command)));
      expect(result).toMatchObject({ status: "committed", result: { match: { status: "paused", tie_break_toss_winner: null } } });
      expect(result.status === "committed" && result.result.deliveries).toHaveLength(tied.deliveries.filter((row) => row.match_id === uid(10)).length);
    } finally {
      host.repository.close();
    }
  });

  it("persists a clock advance before readmitting commands and denies delayed connections", async () => {
    const h = await mobileHarness();
    let samples = 0;
    const admission = await openMobileRepository({
      name: h.name, actor: mobileOwner, installationId: installation, keys: h.keys,
      now: () => ++samples === 1 ? 100 : 500,
    });
    try {
      const command = scoreCommand();
      const token = await h.sign(command);
      const result = await admission.repository.commit(await admission.repository.prepare(command, token));
      expect(result).toMatchObject({ status: "rejected", code: "denied" });
      h.clock.now = 499;
      expect(await h.first.repository.commit(await h.first.repository.prepare(command, token)))
        .toMatchObject({ status: "rejected", code: "denied" });
      expect((await h.inspect()).events).toHaveLength(0);
    } finally {
      admission.repository.close();
      h.close();
    }
  });

  it("rejects a foreign playoff seed without provisioning partial data", async () => {
    const h = await mobileHarness();
    try {
      const other = structuredClone(mobileSeed);
      other.authority.tournamentId = uid(301);
      other.tournament.id = uid(301);
      other.matches = [];
      other.deliveries = [];
      other.groups = [];
      other.teams = [];
      other.playoff = { tournament_id: uid(301), approved: true, revision: 0,
        draw: { format: "single", seeds: [uid(11)], decisions: {}, nodes: [] } };
      await expect(h.first.administration.provision(other)).rejects.toThrow("invalid playoff");
      expect(await h.first.repository.readSpectator(uid(301))).toBeNull();
    } finally {
      h.close();
    }
  });

  it("preserves legacy drafts without granting authority and includes assets and checksums", async () => {
    const h = await mobileHarness();
    try {
      const command = scoreCommand();
      const token = await h.sign(command);
      const raw = JSON.stringify({ base: { match: mobileSeed.matches[0], deliveries: [ball] }, queue: [command.arguments[2]] });
      const source = { tournamentId: uid(1), actor: mobileOwner, matchId: uid(10), raw, acknowledged: [command.operationId] };
      const key = ["crease", "score", "v1", mobileOwner, uid(10)].join(":");
      await expect(h.first.administration.preserveLegacyDraft(source, key + "wrong")).rejects.toThrow("identity");
      const marker = await h.first.administration.preserveLegacyDraft(source, key);
      expect(await h.first.administration.preserveLegacyDraft(source, key)).toBe(marker);
      await expect(h.first.administration.preserveLegacyDraft({ ...source, acknowledged: [] }, key)).rejects.toThrow();
      const asset = await h.first.administration.storeAsset(uid(1), uid(901), "image/png", "aW1hZ2U=");
      const domain = await h.first.repository.readTournament(uid(1), token);
      expect(domain.assets[0]).toMatchObject({ digest: asset, tournamentId: uid(1) });
      expect((await h.first.repository.exportRecovery(uid(1), token)).legacyImports[0])
        .toMatchObject({ digest: marker, raw, acknowledged: [command.operationId] });
      expect(await h.first.repository.listPendingCommands(uid(1), 10)).toEqual([]);
      expect(await h.first.repository.recover(command, token)).toBeNull();
    } finally {
      h.close();
    }
  });

  it("does not let an edit-only credential reopen an abandoned match", async () => {
    const h = await mobileHarness();
    try {
      const abandon = scoreCommand(uid(450));
      abandon.arguments[2] = { id: abandon.operationId, kind: "state", delivery: null, patch: { status: "abandoned" }, reason: "" };
      expect(await h.submit(abandon)).toMatchObject({ status: "committed" });
      const correction = scoreCommand(uid(451), 1, 1);
      correction.arguments[2] = {
        id: correction.operationId, kind: "edit", patch: {}, reason: "Correct first delivery",
        delivery: { ...ball, id: uid(150), seq: 1, runs_bat: 5 },
      };
      const editOnly = await h.sign(correction, { permissions: ["score:edit"] });
      const result = await h.first.repository.commit(await h.first.repository.prepare(correction, editOnly));
      expect(result).toMatchObject({ status: "committed", result: { match: { status: "abandoned" }, deliveries: [{ runs_bat: 5 }] } });
      const undo = scoreCommand(uid(452), 2, 2);
      undo.arguments[2] = { ...correction.arguments[2], id: undo.operationId, kind: "undo", reason: "" };
      expect(await h.submit(undo)).toMatchObject({ status: "rejected", code: "invalid" });
    } finally {
      h.close();
    }
  });

  it("rejects a historical wicket before a retained delivery by that batter, without modifying the log", async () => {
    const signer = await testSigner();
    const host = await openMobileRepository({
      name: "history-correction-" + crypto.randomUUID(), actor: mobileOwner, installationId: installation,
      keys: signer.keys, now: () => 100,
    });
    try {
      const seed = structuredClone(mobileSeed);
      seed.matches[0] = { ...seed.matches[0]!, overs: 1, balls_per_over: 2 };
      await host.administration.provision(seed);
      const ballCommand = scoreCommand();
      const commit = async (c: Command<"applyScoreOperation">) =>
        host.repository.commit(await host.repository.prepare(c, await signer.sign(c)));
      expect(await commit(ballCommand)).toMatchObject({ status: "committed", result: { match: { status: "innings_break" } } });
      const token = await signer.sign(ballCommand);
      const before = await host.repository.exportRecovery(uid(1), token);
      const edit = scoreCommand(uid(455), 1, 1);
      edit.arguments[2] = {
        id: edit.operationId, kind: "edit", patch: {}, reason: "Change the first ball to a dismissal",
        delivery: { ...ball, id: uid(150), seq: 1, wicket: { kind: "bowled", playerOut: "Asha" } },
      };
      expect(await commit(edit)).toMatchObject({ status: "rejected", code: "history-conflict", detail: expect.stringContaining("delivery 2") });
      expect(await host.repository.exportRecovery(uid(1), token)).toEqual(before);
    } finally {
      host.repository.close();
    }
  });

  it("reopens the deciding toss after a latest-ball correction that preserves a tied Super Over", async () => {
    const signer = await testSigner();
    const seed = structuredClone(mobileSeed);
    seed.matches[0] = {
      ...seed.matches[0]!, overs: 1, balls_per_over: 1, live: { innings: 4 }, status: "completed",
      rules: { playoffNode: "final" }, tie_break_toss_winner: "B",
    };
    const innings = [1, 2, 3, 4] as const;
    seed.deliveries = [
      ...seed.deliveries.filter((row) => row.match_id !== uid(10)),
      ...innings.flatMap((innings) => Array.from({ length: innings > 2 ? 6 : 1 }, (_, index) => {
        const first = innings === 1 || innings === 4;
        return {
          ...ball, id: uid(500 + innings * 10 + index), match_id: uid(10), innings, seq: index + 1,
          runs_bat: 0, striker: first ? "Asha" : "Binu", non_striker: first ? "Anu" : "Banu",
          bowler: first ? "Binu" : "Asha",
        };
      })),
    ];
    const host = await openMobileRepository({
      name: "latest-super-correction-" + crypto.randomUUID(), actor: mobileOwner, installationId: installation,
      keys: signer.keys, now: () => 100,
    });
    try {
      await host.administration.provision(seed);
      const edit = scoreCommand(uid(550));
      const { match_id: _match, ...delivery } = seed.deliveries.at(-1)!;
      edit.arguments[2] = {
        id: edit.operationId, kind: "edit", patch: {}, reason: "Correct last-ball striker",
        delivery: { ...delivery, striker: "Anu", non_striker: "Asha" },
      };
      const token = await signer.sign(edit, { permissions: ["score:edit"] });
      expect(await host.repository.commit(await host.repository.prepare(edit, token))).toMatchObject({
        status: "committed", result: { match: { status: "paused", tie_break_toss_winner: null, live: { innings: 4 } } },
      });
    } finally {
      host.repository.close();
    }
  });

  it("keeps other actors' drafts private and restores them only to their own frozen actor queue", async () => {
    const h = await mobileHarness();
    const other = await h.open(matchCreator);
    const destinationName = "actor-recovery-" + crypto.randomUUID();
    const options = { name: destinationName, installationId: installation, keys: h.keys, now: () => 100 };
    const destination = await openMobileRepository({ ...options, actor: mobileOwner });
    try {
      const earlier: Command<"deleteScheduledFixture"> = {
        ...presentation({ operationId: uid(590), actorSubject: matchCreator, expected: { tournament: 0, matches: { [fixtureId]: 0 } } }),
        operation: "deleteScheduledFixture", arguments: [fixtureId],
      };
      const later = { ...earlier, operationId: uid(580) };
      for (const c of [earlier, later]) await other.repository.enqueue(c, await h.sign(c));
      const legacy = {
        tournamentId: uid(1), actor: matchCreator, matchId: fixtureId,
        raw: JSON.stringify({ base: { match: mobileSeed.matches.find((m) => m.id === fixtureId), deliveries: [] }, queue: [] }),
        acknowledged: [],
      };
      await other.administration.preserveLegacyDraft(legacy, ["crease", "score", "v1", matchCreator, fixtureId].join(":"));
      const actorGrant = await h.sign(earlier, { permissions: ["recoverActorDrafts"] });
      const ownerGrant = await h.sign(presentation());
      await expect(other.repository.exportActorDrafts(uid(1), actorGrant)).rejects.toThrow("denied");
      await h.first.administration.freeze(uid(1));
      const checkpoint = await h.first.repository.exportCheckpoint(uid(1), ownerGrant);
      expect(JSON.parse(checkpoint.backup)).toMatchObject({ pending: [], legacyImports: [] });
      await expect(h.first.repository.exportActorDrafts(uid(1), actorGrant)).rejects.toThrow("denied");
      await expect(other.repository.exportActorDrafts(uid(1), await h.sign(earlier))).rejects.toThrow("denied");
      const supplement = await other.repository.exportActorDrafts(uid(1), actorGrant);
      const initial = structuredClone(mobileSeed);
      initial.authority.tournamentId = initial.tournament.id = uid(591);
      initial.matches = []; initial.deliveries = []; initial.groups = []; initial.teams = [];
      await destination.administration.provision(initial);
      await destination.administration.restoreCheckpoint(checkpoint.backup, checkpoint.digest, mobileSeed.policy);
      await expect(destination.repository.restoreActorDrafts(supplement.backup, supplement.digest, actorGrant)).rejects.toThrow();
      const restored = await openMobileRepository({ ...options, actor: matchCreator });
      try {
        await expect(restored.repository.restoreActorDrafts(supplement.backup, "0".repeat(64), actorGrant)).rejects.toThrow("integrity");
        await restored.repository.restoreActorDrafts(supplement.backup, supplement.digest, actorGrant);
        expect(await restored.repository.listPendingCommands(uid(1), 10)).toEqual([earlier, later]);
        expect(await restored.repository.exportActorDrafts(uid(1), actorGrant)).toEqual(supplement);
        await expect(restored.repository.restoreActorDrafts(supplement.backup, supplement.digest, actorGrant)).rejects.toThrow("conflicting");
        expect(await restored.repository.retryPendingCommand(earlier, await h.sign(earlier))).toMatchObject({ status: "rejected" });
        await expect(restored.repository.readOutbox(uid(1), actorGrant, null, 1)).rejects.toThrow();
        expect(await destination.repository.exportCheckpoint(uid(1), ownerGrant)).toEqual(checkpoint);
      } finally {
        restored.repository.close();
      }
    } finally {
      destination.repository.close();
      h.close();
    }
  });

  it("uses the same complete history validation for provisioning and checksummed restore", async () => {
    const source = await mobileHarness();
    const token = await source.sign(presentation());
    try {
      for (const patch of [{ seq: 99 }, { non_striker: "" }]) {
        const invalid = structuredClone(mobileSeed);
        invalid.deliveries[0] = { ...invalid.deliveries[0]!, ...patch };
        await expect(source.first.administration.provision(invalid)).rejects.toThrow(/delivery/);
      }
      await source.first.administration.freeze(uid(1));
      const checkpoint = await source.first.repository.exportCheckpoint(uid(1), token);
      const invalid = JSON.parse(checkpoint.backup);
      const first = invalid.records.find((record: { id: string }) => record.id === uid(150));
      first.seq = first.value.seq = 99;
      const backup = JSON.stringify(invalid);
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(backup))),
        (byte) => byte.toString(16).padStart(2, "0")).join("");
      await expect(source.first.administration.restoreCheckpoint(backup, digest, mobileSeed.policy)).rejects.toThrow(/delivery/);
      expect(await source.first.repository.exportCheckpoint(uid(1), token)).toEqual(checkpoint);
    } finally {
      source.close();
    }
  });


  it("accepts a complete last-man history with a vacant non-striker and preserves strike after an odd run", async () => {
    const signer = await testSigner();
    const host = await openMobileRepository({
      name: "seed-last-man-" + crypto.randomUUID(), actor: mobileOwner, installationId: installation,
      keys: signer.keys, now: () => 100,
    });
    try {
      const seed = structuredClone(mobileSeed);
      seed.matches[0] = {
        ...seed.matches[0]!, players_per_team: 2, rules: { lastManBats: true },
        live: { innings: 1, striker: "Anu", nonStriker: null, bowler: "Binu" },
      };
      seed.deliveries[0] = {
        ...seed.deliveries[0]!, wicket: { kind: "bowled", playerOut: "Asha" },
      };
      seed.deliveries.push({
        ...ball, match_id: uid(10), striker: "Anu", non_striker: "", runs_bat: 1,
      });
      await host.administration.provision(seed);
      const next = scoreCommand(uid(595));
      next.arguments[2].delivery = {
        ...ball, id: uid(596), seq: 3, striker: "Anu", non_striker: "", runs_bat: 1,
      };
      const grant = await signer.sign(next);
      expect(await host.repository.commit(await host.repository.prepare(next, grant))).toMatchObject({
        status: "committed", result: { match: { live: { striker: "Anu", nonStriker: null } } },
      });
    } finally {
      host.repository.close();
    }
  });

});

it("advances a cancelled final exactly once with a bounded reference and a history over 1 MiB", async () => {
  const seed = structuredClone(mobileSeed);
  seed.tournament.players_per_team = 2;
  const [first, second] = seed.teams;
  const final = {
    ...seed.matches[2]!, team_a_id: first!.id, team_b_id: second!.id,
    status: "cancelled", toss_winner: null, toss_decision: null, live: null,
  };
  const live = seed.matches[0]!;
  seed.matches = [final, ...Array.from({ length: 20 }, (_, index) => ({
    ...live, id: uid(100 + index),
  }))];
  seed.deliveries = seed.matches.slice(1).flatMap((match, index) =>
    Array.from({ length: 260 }, (_, n) => ({
      ...ball, id: uid(1000 + index * 260 + n), match_id: match.id, seq: n + 1,
      runs_bat: 0, extras: 1, extra_type: "wide" as const,
    })),
  );
  expect(new TextEncoder().encode(JSON.stringify(seed.deliveries)).byteLength).toBeGreaterThan(1048576);
  seed.playoff = { tournament_id: uid(1), draw: makeDraw([first!.id, second!.id], "single"), approved: true, revision: 1 };
  const h = await mobileHarness(indexedDB, seed);
  try {
    const repo = h.first.repository;
    const reference: Command<"syncPlayoffs"> = {
      ...presentation(), operation: "syncPlayoffs", arguments: [{ tournamentId: uid(1), revision: 0 }],
    };
    const result = await h.submit(reference);
    expect(result).toMatchObject({ status: "committed", result: 1 });
    expect(await h.submit(reference)).toEqual(result);
    expect(await h.submit({ ...reference, operationId: uid(51) })).toMatchObject({ code: "conflict" });
    expect(await h.submit({
      ...reference, operationId: uid(52), expected: { tournament: 1, matches: {} },
      arguments: [{ tournamentId: uid(1), revision: 1 }],
    })).toMatchObject({ status: "no-change", result: 0 });
    const records = (await repo.readTournament(uid(1), await h.sign(reference))).records;
    const finals = records.filter(row => row.entity === "match" && row.value.name === "Coastal Cup");
    expect(records).toContainEqual(expect.objectContaining({ id: final.id, value: final }));
    expect(finals).toHaveLength(1);
    expect((await h.inspect()).events).toHaveLength(1);
  } finally {
    h.close();
  }
});

it("clears a committed lost-ack intent under a fresh scorer grant without replay or receipt access", async () => {
  const h = await mobileHarness();
  try {
    const repo = h.first.repository;
    const command = scoreCommand();
    const original = await h.sign(command, { permissions: ["score:ball", "readScoreSnapshot"] });
    await repo.enqueue(command, original, true);
    h.control.fault = "after-commit";
    expect(await repo.retryPendingCommand(command, original)).toMatchObject({ status: "indeterminate" });
    await h.first.administration.revoke("capability", command.capabilityId);
    await expect(repo.recover(command, original)).rejects.toThrow();
    await expect(repo.resolveAcceptedScoreIntent(command, original)).rejects.toThrow();
    const fresh = await h.sign(command, { jti: uid(77), permissions: ["readScoreSnapshot"], matches: [command.arguments[0]] });
    await expect(repo.recover(command, fresh)).rejects.toThrow();
    const changed = structuredClone(command);
    changed.arguments[2].reason = "different original";
    await expect(repo.resolveAcceptedScoreIntent(changed, fresh)).rejects.toThrow();
    expect(await repo.readIntent(uid(1))).toEqual(command);
    const accepted = await h.inspect();
    await repo.resolveAcceptedScoreIntent(command, fresh);
    expect(await repo.readIntent(uid(1))).toBeNull();
    expect(await h.inspect()).toEqual(accepted);
  } finally {
    h.close();
  }
});

it("protects generated group pairs but accepts ordinary manual-only rematches", async () => {
  const seed = structuredClone(mobileSeed);
  seed.matches = [];
  seed.deliveries = [];
  seed.tournament.players_per_team = 2;
  const [a, b] = seed.teams;
  const group = seed.groups[0]!;
  const [home, away] = [a!, b!];
  const draft = {
    created_by: mobileOwner, tournament_id: uid(1), team_a_id: home.id, team_b_id: away.id,
    name: seed.tournament.name, team_a: home.name, team_b: away.name,
    team_a_players: home.players, team_b_players: away.players, overs: seed.tournament.overs,
    balls_per_over: seed.tournament.balls_per_over, players_per_team: 2,
    rules: { tournamentStage: { kind: "group", groupId: group.id, title: group.name } },
    match_date: null, scheduled_time: null, venue: null,
  };
  const manual = (operationId: string, revision: number): Command<"createManualFixture"> => ({
    ...presentation(), operation: "createManualFixture", operationId,
    expected: { tournament: revision, matches: {} }, arguments: [draft],
  });
  const ordinary = await mobileHarness(indexedDB, seed);
  try {
    for (const revision of [0, 1]) {
      const command = manual(uid(520 + revision), revision);
      const token = await ordinary.sign(command, { permissions: ["createManualFixture"] });
      const repo = ordinary.first.repository;
      expect(await repo.commit(await repo.prepare(command, token))).toMatchObject({ status: "committed" });
    }
  } finally {
    ordinary.close();
  }
  const protectedPair = await mobileHarness(indexedDB, seed);
  try {
    const repo = protectedPair.first.repository;
    const token = await protectedPair.sign(presentation(), {
      permissions: ["loadFixtureContext", "saveGeneratedFixtures", "createManualFixture"],
    });
    const context = await repo.readFixtureContext(uid(1), group.id, token);
    const preview = generateFixtures(context, "round_robin", 1);
    const requestId = uid(530);
    const command: Command<"saveGeneratedFixtures"> = {
      ...presentation(), operation: "saveGeneratedFixtures", operationId: requestId,
      arguments: [context, "round_robin", preview.target, preview.pairs, requestId],
    };
    expect(await repo.commit(await repo.prepare(command, token))).toMatchObject({ status: "committed" });
    expect(await repo.commit(await repo.prepare(manual(uid(531), 1), token))).toMatchObject({ code: "invalid" });
    expect((await protectedPair.inspect()).events).toHaveLength(1);
  } finally {
    protectedPair.close();
  }
});
