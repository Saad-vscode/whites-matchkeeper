import { openDatabase, stores, transact } from "../lib/mobile/database";
import { openMobileRepository } from "../lib/mobile/repository";
import type { Command } from "../lib/protocol/protocol";
import type { OperationName } from "../lib/authority-foundation-contracts";
import type { ReferenceAuthority } from "./protocol-reference";
import { installation, mobileOwner, mobileSeed, presentation, testSigner } from "./mobile-fixtures";

export type MobileFault = "state" | "revisions" | "receipt" | "event" | "outbox" | "after-commit" | "delivery" | "match-revision" | "deleted-owner" | "pending-removal";
export type FaultControl = { fault?: MobileFault | undefined; transactions?: IDBTransaction[] };
const faultStore = {
  state: stores.records,
  revisions: stores.authorities,
  receipt: stores.receipts,
  event: stores.events,
  outbox: stores.outbox,
  delivery: stores.records,
  "match-revision": stores.revisions,
  "deleted-owner": stores.deletedMatches,
  "pending-removal": stores.pending,
};

/** Inject into real request/transaction lifecycle; no production fault switches. */
function instrumentFactory(factory: IDBFactory, control: FaultControl): IDBFactory {
  return Object.assign(Object.create(factory) as IDBFactory, {
    open(name: string, version: number) {
      const request = factory.open(name, version);
      request.addEventListener("success", () => {
        const db = request.result;
        const transaction = db.transaction.bind(db);
        db.transaction = (names, mode, options) => {
          const tx = transaction(names, mode, options);
          if (
            mode !== "readwrite" ||
            !tx.objectStoreNames.contains(stores.outbox) ||
            !tx.objectStoreNames.contains(stores.deletedMatches)
          )
            return tx;
          // The conformance test checks that the two admissions use distinct
          // connections, with both transactions opened before the first settles.
          control.transactions?.push(tx);
          const fault = control.fault;
          if (!fault) return tx;
          control.fault = undefined;
          if (fault === "after-commit") {
            // Simulate a lost completion at the adapter boundary, not a crash.
            const nativeAdd = db.addEventListener.bind(db);
            db.addEventListener = (
              type: string,
              callback: EventListenerOrEventListenerObject,
              options?: boolean | AddEventListenerOptions,
            ) => {
              nativeAdd(type, callback, options);
              if (type === "close" && typeof callback === "function") {
                tx.addEventListener("complete", () => callback.call(db, new Event("close")), {
                  once: true,
                });
                db.addEventListener = nativeAdd;
              }
            };
          } else {
            const objectStore = tx.objectStore.bind(tx);
            tx.objectStore = (name) => {
              const store = objectStore(name);
              if (name !== faultStore[fault]) return store;
              for (const method of ["add", "put"] as const) {
                const write = store[method].bind(store);
                store[method] = (value, key) => {
                  const request = write(value, key);
                  if (fault !== "pending-removal" && (fault !== "delivery" || value?.entity === "delivery"))
                    request.addEventListener("success", () => tx.abort(), { once: true });
                  return request;
                };
              }
              if (fault === "pending-removal") {
                const remove = store.delete.bind(store);
                store.delete = (key) => {
                  const request = remove(key);
                  request.addEventListener("success", () => tx.abort(), { once: true });
                  return request;
                };
              }
              return store;
            };
          }
          return tx;
        };
      });
      return request;
    },
  });
}

export async function mobileHarness(factory: IDBFactory = indexedDB, seed = mobileSeed) {
  const name = "crease-test-" + crypto.randomUUID();
  const signer = await testSigner();
  const control: FaultControl = {};
  const instrumented = instrumentFactory(factory, control);
  const clock = { now: 100 };
  const hosts: Awaited<ReturnType<typeof openMobileRepository>>[] = [];
  const open = async (actor = mobileOwner, installationId = installation) => {
    const host = await openMobileRepository({
      name,
      installationId,
      actor,
      keys: signer.keys,
      factory: instrumented,
      now: () => clock.now,
    });
    hosts.push(host);
    return host;
  };
  const first = await open();
  await first.administration.provision(seed);
  const sign = signer.sign;
  const submit = async <K extends OperationName>(c: Command<K>, host = first) =>
    host.repository.commit(await host.repository.prepare(c, await sign(c as Command)));
  const inspect = async () => {
    const db = await openDatabase({ name, factory });
    try {
      return await transact<ReturnType<ReferenceAuthority["inspect"]>>(
        db,
        [stores.records, stores.authorities, stores.receipts, stores.events, stores.outbox],
        "readonly",
        (tx) => {
          const authority = tx.store(stores.authorities).get(mobileSeed.tournament.id);
          const raw = tx.store(stores.records).get(["presentation", mobileSeed.tournament.id]);
          const receipts = tx.store(stores.receipts).getAll();
          const events = tx.store(stores.events).getAll();
          const outbox = tx.store(stores.outbox).getAll();
          tx.read([authority, raw, receipts, events, outbox], () =>
            tx.result({
              authority: authority.result,
              revisions: { tournament: authority.result.revision, matches: {} },
              raw: raw.result ? { presentation: raw.result.value } : {},
              receipts: Object.fromEntries(receipts.result.map((row) => [row.operationId, row])),
              events: events.result.map((row) => row.event as unknown),
              outbox: outbox.result.map((row) => row.event as unknown),
            }),
          );
        },
      );
    } finally {
      db.close();
    }
  };
  const close = () => {
    hosts.forEach((host) => host.repository.close());
  };
  return {
    name,
    factory,
    open,
    first,
    clock,
    control,
    sign,
    keys: signer.keys,
    submit,
    inspect,
    close,
    presentation,
  };
}
