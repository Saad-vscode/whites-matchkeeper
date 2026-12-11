export const MOBILE_DATABASE_VERSION = 3;
export const stores = {
  security: "security",
  authorities: "authorities",
  policies: "policies",
  records: "records",
  revisions: "matchRevisions",
  receipts: "tournamentReceipts",
  events: "events",
  outbox: "outbox",
  pending: "pendingCommands",
  assets: "tournamentAssets",
  legacyImports: "legacyScoreImports",
  deletedMatches: "deletedMatchOwners",
} as const;

type Store = (typeof stores)[keyof typeof stores];

/** Only additive changes. Exceptions abort the versionchange transaction. */
export function upgradeSchema(db: IDBDatabase, tx: IDBTransaction, from: number, to: number): void {
  if (from < 1) {
    db.createObjectStore(stores.security);
    db.createObjectStore(stores.authorities, { keyPath: "tournamentId" });
    db.createObjectStore(stores.policies);
    db.createObjectStore(stores.records, { keyPath: ["entity", "id"] }).createIndex("byScope", [
      "tournamentId",
      "entity",
      "id",
    ]);
    db.createObjectStore(stores.revisions, { keyPath: ["tournamentId", "id"] });
    db.createObjectStore("receipts", { keyPath: "operationId" }).createIndex(
      "byTournament",
      "tournamentId",
    );
    db.createObjectStore(stores.events, { keyPath: ["tournamentId", "sequence"] });
    db.createObjectStore(stores.outbox, { keyPath: ["tournamentId", "sequence"] });
    db.createObjectStore(stores.pending, { keyPath: ["actor", "tournamentId", "operationId"] });
    db.createObjectStore(stores.deletedMatches, { keyPath: ["tournamentId", "id"] });
  }
  if (from < 2 && to >= 2) {
    tx.objectStore(stores.records).createIndex(
      "byDeliveryPosition",
      ["matchId", "innings", "seq"],
      { unique: true },
    );
  }
  if (from < 3 && to >= 3) {
    db.createObjectStore(stores.assets, { keyPath: ["tournamentId", "id"] });
    db.createObjectStore(stores.legacyImports, { keyPath: ["tournamentId", "actor", "matchId"] });
    const receipts = db.createObjectStore(stores.receipts, { keyPath: ["tournamentId", "operationId"] });
    receipts.createIndex("byTournament", "tournamentId");
    const legacy = tx.objectStore("receipts").openCursor();
    legacy.onsuccess = () => {
      const entry = legacy.result;
      if (!entry) return;
      receipts.add(entry.value);
      entry.continue();
    };
    const pending = tx.objectStore(stores.pending);
    pending.createIndex("byOrder", ["actor", "tournamentId", "order"], { unique: true });
    const drafts = pending.openCursor();
    let order = 0;
    drafts.onsuccess = () => {
      const draft = drafts.result;
      if (draft) {
        draft.update({ ...draft.value, order: ++order });
        draft.continue();
        return;
      }
      const security = tx.objectStore(stores.security);
      const installed = security.get("installation");
      installed.onsuccess = () => {
        if (installed.result) security.put({ ...installed.result, pendingOrder: order }, "installation");
        else if (order) tx.abort();
      };
    };
  }
}
export interface DatabaseOptions {
  name: string;
  factory?: IDBFactory;
  onBlocked?: () => void;
  onVersionChange?: () => void;
}

export async function openDatabase(options: DatabaseOptions): Promise<IDBDatabase> {
  const factory = options.factory ?? globalThis.indexedDB;
  if (!factory) throw new Error("IndexedDB is unavailable");
  return new Promise((resolve, reject) => {
    const request = factory.open(options.name, MOBILE_DATABASE_VERSION);
    request.onblocked = () => options.onBlocked?.();
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = ({ oldVersion }) => {
      upgradeSchema(request.result, request.transaction!, oldVersion, MOBILE_DATABASE_VERSION);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        options.onVersionChange?.();
      };
      resolve(db);
    };
  });
}

export function prefix(keys: IDBValidKey[]): IDBKeyRange {
  // The documented suffixes of these compound keys are strings or numbers.
  return IDBKeyRange.bound(keys, [...keys, []], false, true);
}

export class TransactionFailure extends Error {
  constructor(
    readonly outcome: "rollback" | "indeterminate",
    cause: unknown,
  ) {
    super("IndexedDB transaction " + outcome, { cause });
  }
}

export interface TransactionWork<T> {
  store: (name: Store) => IDBObjectStore;
  read: (requests: readonly IDBRequest[], use: () => void) => void;
  result: (value: T) => void;
}

/** Work and read continuations run in IndexedDB's active event tasks, not
 * promise jobs. Default request-error handling aborts the whole transaction. */
export function transact<T>(
  db: IDBDatabase,
  names: readonly Store[],
  mode: IDBTransactionMode,
  work: (tx: TransactionWork<T>) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction([...names], mode);
    } catch (error) {
      reject(new TransactionFailure("rollback", error)); // transaction never started
      return;
    }
    let cause: unknown;
    let outcome: { value: T } | undefined;
    const closed = () => reject(new TransactionFailure("indeterminate", cause));
    db.addEventListener("close", closed, { once: true });
    const detach = () => db.removeEventListener("close", closed);
    tx.onabort = () => {
      detach();
      reject(new TransactionFailure("rollback", cause ?? tx.error));
    };
    tx.oncomplete = () => {
      detach();
      if (outcome) resolve(outcome.value);
      else reject(new TransactionFailure("indeterminate", cause));
    };
    const run = (fn: () => void) => {
      try {
        fn();
      } catch (error) {
        cause = error;
        try {
          tx.abort();
        } catch {
          detach();
          reject(new TransactionFailure("indeterminate", error));
        }
      }
    };
    run(() =>
      work({
        store: (name) => tx.objectStore(name),
        read: (requests, use) => {
          let outstanding = requests.length;
          for (const request of requests) {
            request.onsuccess = () => {
              if (--outstanding === 0) run(use);
            };
          }
        },
        result: (value) => {
          outcome = { value };
        },
      }),
    );
  });
}
