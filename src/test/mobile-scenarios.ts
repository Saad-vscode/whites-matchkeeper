import { openMobileRepository } from "../lib/mobile/repository";
﻿import { openDatabase, stores, transact, upgradeSchema } from "../lib/mobile/database";
import { derive } from "../lib/cricket/match-derivation";
import { parseEvent } from "../lib/protocol/protocol";
import { mobileHarness, type MobileFault } from "./mobile-harness";
import { ball, fixtureId, installation, matchCreator, mobileOwner, mobileSeed, presentation, scoreCommand } from "./mobile-fixtures";
import { uid } from "./protocol-ids";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function openVersion(
  name: string,
  version: number,
  upgrade?: (request: IDBOpenDBRequest) => void,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version);
    if (upgrade) request.onupgradeneeded = () => upgrade(request);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

/** Identical scenario bodies run against the simulator and native browser IDB. */
export const nativeScenarios = {
  async "serializes overlapping writes on separate database connections"() {
    const h = await mobileHarness();
    try {
      const first = presentation();
      const second = presentation({ operationId: uid(99), arguments: [uid(1), false, 9] });
      const other = await h.open();
      const [a, b] = await Promise.all([
        h.sign(first).then((token) => h.first.repository.prepare(first, token)),
        h.sign(second).then((token) => other.repository.prepare(second, token)),
      ]);
      const transactions: IDBTransaction[] = [];
      h.control.transactions = transactions;
      const results = await Promise.all(
        [h.first.repository.commit(a), other.repository.commit(b)].map((promise) =>
          promise.then((result) => {
            check(
              transactions.length === 2,
              "both acceptance transactions must have opened before either settled",
            );
            return result;
          }),
        ),
      );
      check(
        transactions[0]!.db !== transactions[1]!.db,
        "writers did not use distinct connections",
      );
      check(
        results.filter((result) => result.status === "committed").length === 1,
        "expected exactly one accepted write",
      );
      check(
        results.some((result) => result.status === "rejected" && result.code === "conflict"),
        "expected stale revision rejection",
      );
      const state = (await h.inspect()) as {
        events: unknown[];
        outbox: unknown[];
        receipts: object;
      };
      check(
        state.events.length === 1 &&
          state.outbox.length === 1 &&
          Object.keys(state.receipts).length === 1,
        "partial/duplicate acceptance",
      );
    } finally {
      h.close();
    }
  },

  async "reopens durable raw scoring, exact receipts, ordered private events, and the outbox"() {
    const h = await mobileHarness();
    try {
      const command = scoreCommand();
      const token = await h.sign(command);
      check(
        (await h.first.repository.enqueue(command, token)) === "queued",
        "pending command not enqueued",
      );
      check(
        ((await h.inspect()) as { events: unknown[] }).events.length === 0,
        "pending command became an event",
      );
      h.first.repository.close();
      const restarted = await h.open();
      check(
        (await restarted.repository.listPendingCommands(uid(1), 10))[0]?.operationId ===
          command.operationId,
        "lost pending draft",
      );
      const committed = await restarted.repository.commit(
        await restarted.repository.prepare(command, token),
      );
      check(committed.status === "committed", JSON.stringify(committed));
      check(
        derive(committed.result.match, committed.result.deliveries).current.runs === 8,
        "incorrect derived score",
      );
      check(
        committed.result.match.result === null &&
          committed.revisions.matches[command.arguments[0]] === 1,
        "bad raw state or revision",
      );
      const undo = scoreCommand(uid(31), 1, 1);
      undo.arguments[2] = { id: uid(31), kind: "undo", delivery: ball, reason: "", patch: {} };
      const undone = await h.submit(undo, restarted);
      check(
        undone.status === "committed" && undone.result.deliveries.length === 1,
        "undo did not preserve original delivery",
      );
      restarted.repository.close();
      const reopened = await h.open();
      check(
        (await reopened.repository.listPendingCommands(uid(1), 10)).length === 0,
        "accepted draft not removed",
      );
      check(
        (await reopened.repository.recover(command, token))?.sequence === 1,
        "lost acceptance receipt after reopen",
      );
      const first = await reopened.repository.readPrivateChanges(uid(1), token, null, 1);
      const second = await reopened.repository.readPrivateChanges(uid(1), token, first.next, 1);
      const event = await parseEvent(second.events[0]);
      check(
        first.hasMore &&
          !second.hasMore &&
          event.receipt.sequence === 2 &&
          event.changes.some(
            (change) =>
              change.entity === "delivery" && change.before !== null && change.after === null,
          ),
        "missing ordered undo history",
      );
      const outbox = await reopened.repository.readOutbox(uid(1), token, null, 10);
      check(outbox.events.length === 2, "lost outbox after reopen");
      const projection = JSON.stringify(await reopened.repository.readSpectator(uid(1)));
      check(
        !projection.includes("capabilityId") &&
          !projection.includes("created_by") &&
          !projection.includes("deliveries") &&
          !projection.includes("payloadHash"),
        "spectator result contains private records",
      );
      const scoreOnly = await h.sign(command, { permissions: ["score:ball"] });
      let denied = false;
      try {
        await reopened.repository.readPrivateChanges(uid(1), scoreOnly, null, 1);
      } catch {
        denied = true;
      }
      check(denied, "scoring permission exposed private events");
    } finally {
      h.close();
    }
  },

  async "rolls back each write boundary and recovers a simulated lost acknowledgement"() {
    const h = await mobileHarness();
    try {
      const command = presentation();
      const token = await h.sign(command);
      const prepared = await h.first.repository.prepare(command, token);
      const before = JSON.stringify(await h.inspect());
      for (const fault of ["state", "revisions", "receipt", "event", "outbox"] as MobileFault[]) {
        h.control.fault = fault;
        const outcome = await h.first.repository.commit(prepared);
        check(
          outcome.status === "rejected" && outcome.code === "rollback",
          "did not confirm rollback at " + fault,
        );
        check(JSON.stringify(await h.inspect()) === before, "partial artifacts at " + fault);
      }
      h.control.fault = "after-commit";
      const outcome = await h.first.repository.commit(prepared);
      check(
        outcome.status === "indeterminate",
        "unexpected acknowledgement despite injected completion loss",
      );
      const receipt = await h.first.repository.recover(command, token);
      check(receipt?.sequence === 1, "could not recover committed receipt");
      check((await h.submit(command)).status === "committed", "identical retry failed");
      check(
        ((await h.inspect()) as { events: unknown[] }).events.length === 1,
        "recovery repeated acceptance",
      );
    } finally {
      h.close();
    }
  },

  async "rolls back delivery, match revision, pending removal and deleted owner writes"() {
    const h = await mobileHarness();
    try {
      const command = scoreCommand();
      const token = await h.sign(command);
      const second = await h.open();
      const competing = scoreCommand(uid(99));
      const [firstQueued, secondQueued] = await Promise.all([
        h.first.repository.enqueue(command, token),
        second.repository.enqueue(competing, await h.sign(competing)),
      ]);
      check(firstQueued === "queued" && secondQueued === "queued", "concurrent queue write failed");
      const page = await h.first.repository.pagePendingCommands(uid(1), 1);
      check(page.commands.length === 1 && page.next !== null, "first queue page missing");
      check((await second.repository.pagePendingCommands(uid(1), 1, page.next)).commands.length === 1, "second queue page missing");
      const snapshot = () => h.first.repository.exportRecovery(uid(1), token);
      const before = JSON.stringify(await snapshot());
      for (const fault of ["delivery", "match-revision", "pending-removal"] as const) {
        h.control.fault = fault;
        const outcome = await h.submit(command);
        check(outcome.status === "rejected" && outcome.code === "rollback", "missing rollback at " + fault);
        check(JSON.stringify(await snapshot()) === before, "partial scoring commit at " + fault);
      }
      const accepted = await h.submit(command);
      check(accepted.status === "committed" && accepted.revisions.matches[command.arguments[0]] === 1, "no scoring commit");
      const deletion = {
        ...presentation({ operationId: uid(211), expected: { tournament: 1, matches: { [uid(20)]: 0 } } }),
        operation: "deleteScheduledFixture" as const,
        arguments: [uid(20)] as [string],
      };
      const beforeDelete = JSON.stringify(await snapshot());
      h.control.fault = "deleted-owner";
      const denied = await h.submit(deletion);
      check(denied.status === "rejected" && denied.code === "rollback", "missing deletion rollback");
      check(JSON.stringify(await snapshot()) === beforeDelete, "partial fixture deletion");
      check((await h.submit(deletion)).status === "committed", "no fixture deletion committed");
      check((await snapshot()).deletedOwners.length === 1, "deletion evidence missing");
    } finally {
      h.close();
    }
  },

  async "round-trips a private actor supplement without changing frozen authority"() {
    const h = await mobileHarness();
    const name = "native-private-restore-" + crypto.randomUUID();
    const options = { name, installationId: installation, keys: h.keys, now: () => 100 };
    const owner = await openMobileRepository({ ...options, actor: mobileOwner });
    try {
      const actor = await h.open(matchCreator);
      const proposal = {
        ...presentation({ actorSubject: matchCreator, expected: { tournament: 0, matches: { [fixtureId]: 0 } } }),
        operation: "deleteScheduledFixture" as const,
        arguments: [fixtureId] as [string],
      };
      await actor.repository.enqueue(proposal, await h.sign(proposal));
      await h.first.administration.freeze(uid(1));
      const ownerGrant = await h.sign(presentation());
      const actorGrant = await h.sign(proposal, { permissions: ["recoverActorDrafts"] });
      const checkpoint = await h.first.repository.exportCheckpoint(uid(1), ownerGrant);
      const supplement = await actor.repository.exportActorDrafts(uid(1), actorGrant);
      check(JSON.parse(checkpoint.backup).pending.length === 0, "owner checkpoint exposed another actor's drafts");
      const seed = structuredClone(mobileSeed);
      seed.authority.tournamentId = seed.tournament.id = uid(608);
      seed.matches = []; seed.deliveries = []; seed.groups = []; seed.teams = [];
      await owner.administration.provision(seed);
      await owner.administration.restoreCheckpoint(checkpoint.backup, checkpoint.digest, mobileSeed.policy);
      const restored = await openMobileRepository({ ...options, actor: matchCreator });
      try {
        await restored.repository.restoreActorDrafts(supplement.backup, supplement.digest, actorGrant);
        const queue = await restored.repository.listPendingCommands(uid(1), 10);
        check(queue.length === 1 && queue[0]?.operationId === proposal.operationId, "frozen actor draft was not restored");
        const result = await restored.repository.retryPendingCommand(proposal, await h.sign(proposal));
        check(result.status === "rejected", "draft recovery reopened scoring authority");
        check((await owner.repository.exportCheckpoint(uid(1), ownerGrant)).digest === checkpoint.digest, "actor restore changed checkpoint");
      } finally {
        restored.repository.close();
      }
    } finally {
      owner.repository.close();
      h.close();
    }
  },

  async "upgrades additively, waits for a blocker, and closes on version change"() {
    const name = "crease-v1-test-" + crypto.randomUUID();
    const legacy = await openVersion(name, 1, (request) => {
      upgradeSchema(request.result, request.transaction!, 0, 1);
      request
        .transaction!.objectStore(stores.records)
        .add({
          entity: "presentation",
          id: uid(1),
          tournamentId: uid(1),
          value: { playing: true, seconds: 7 },
        });
    });
    let blocked = false;
    let changed = false;
    try {
      const current = await openDatabase({
        name,
        onBlocked: () => {
          blocked = true;
          legacy.close();
        },
        onVersionChange: () => {
          changed = true;
        },
      });
      try {
        check(blocked && current.version === 3, "expected a blocked upgrade followed by v3");
        const retained = await transact(current, [stores.records], "readonly", (tx) => {
          const records = tx.store(stores.records);
          check(records.index("byDeliveryPosition").unique, "delivery position uniqueness missing");
          const row = records.get(["presentation", uid(1)]);
          tx.read([row], () => tx.result(row.result.value.seconds as number));
        });
        check(retained === 7, "upgrade lost the prior record");
        const future = await openVersion(name, 4);
        future.close();
        check(changed, "existing connection was not notified of version change");
        let refused = false;
        try {
          await openDatabase({ name });
        } catch {
          refused = true;
        }
        check(refused, "older adapter opened an incompatible future schema");
      } finally {
        current.close();
      }
    } finally {
      legacy.close();
    }
  },

  async "aborts an unsafe upgrade without deleting the existing database"() {
    const name = "crease-invalid-v1-" + crypto.randomUUID();
    const first = await openVersion(name, 1, (request) => {
      upgradeSchema(request.result, request.transaction!, 0, 1);
      const store = request.transaction!.objectStore(stores.records);
      store.add({
        entity: "delivery",
        id: uid(500),
        tournamentId: uid(1),
        matchId: uid(10),
        innings: 1,
        seq: 1,
      });
      store.add({
        entity: "delivery",
        id: uid(501),
        tournamentId: uid(1),
        matchId: uid(10),
        innings: 1,
        seq: 1,
      });
    });
    first.close();
    let failed = false;
    try {
      await openDatabase({ name });
    } catch {
      failed = true;
    }
    check(failed, "unsafe duplicate delivery index upgrade succeeded");
    const retained = await openVersion(name, 1);
    try {
      const count = await transact(retained, [stores.records], "readonly", (tx) => {
        const records = tx.store(stores.records).count();
        tx.read([records], () => tx.result(records.result));
      });
      check(count === 2, "failed upgrade erased stored records");
    } finally {
      retained.close();
    }
  },

  async "rejects stale match revisions, stale epochs, expiry and durable revocation"() {
    const h = await mobileHarness();
    try {
      const stale = await h.submit(scoreCommand(uid(35), 0, 1));
      check(
        stale.status === "rejected" && stale.code === "conflict",
        "accepted stale match read-set",
      );
      const wrongEpoch = await h.submit(
        presentation({ authority: { ...mobileSeed.authority.authority, epoch: 2 } }),
      );
      check(
        wrongEpoch.status === "rejected" && wrongEpoch.code === "authority",
        "accepted future epoch",
      );
      const command = presentation();
      const token = await h.sign(command);
      const accepted = await h.submit(command);
      check(accepted.status === "committed", "fixture acceptance failed");
      h.clock.now = 500;
      const expired = await h.first.repository.commit(
        await h.first.repository.prepare(command, token),
      );
      check(
        expired.status === "rejected" && expired.code === "denied",
        "expired credential disclosed receipt",
      );
      h.first.repository.close();
      const reopened = await h.open();
      h.clock.now = 499;
      const rollbackClock = await reopened.repository.commit(
        await reopened.repository.prepare(command, token),
      );
      check(
        rollbackClock.status === "rejected" && rollbackClock.code === "denied",
        "clock rollback after reopen disclosed receipt",
      );
      h.clock.now = 501;
      const renewed = await h.sign(command, { exp: 600 });
      check(
        (await reopened.repository.recover(command, renewed))?.sequence === 1,
        "renewal could not recover exact receipt",
      );
      await reopened.administration.revoke("capability", command.capabilityId);
      reopened.repository.close();
      const revoked = await h.open();
      let denied = false;
      try {
        await revoked.repository.recover(command, renewed);
      } catch {
        denied = true;
      }
      check(denied, "revoked capability recovered a receipt");
      check((await h.inspect()).events.length === 1, "denials left acceptance artifacts");
    } finally {
      h.close();
    }
  },
};
