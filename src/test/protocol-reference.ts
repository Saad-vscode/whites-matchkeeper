/** NON-PRODUCTION reference model. No durability, SQL isolation, IndexedDB
 * lifetime, credentials or process-crash guarantees. Never import from app code. */
import type { OperationName, OperationResults } from "../lib/authority-foundation-contracts";
import { canonical, snapshot, type Json } from "../lib/protocol/canonical";
import { bindCommand, type BoundCommand, type Command, type Receipt, type Outcome, type AcceptedEvent, type RawChange, type AuthorityState, type Revisions, sameAuthority, sameRevisions, nextRevision, receiptWire, parseReceipt, eventWire, validatePreparedEvent } from "../lib/protocol/protocol";
import { encodeResult } from "../lib/protocol/shapes";

export type Decision<K extends OperationName> = {status:"committed";result:OperationResults[K];changes:RawChange[];changedMatches:string[]}
  | (K extends "syncPlayoffs" ? {status:"no-change";result:0} : never);
export type Domain = { [K in OperationName]?: (command: Command<K>, raw: Readonly<Record<string,Json>>) => Decision<K> };
export type Fault = "state"|"revisions"|"receipt"|"event"|"outbox"|"after-commit";
export type Prepared<K extends OperationName> = {readonly operation:K};
type AcceptanceAuthorization = { receipt: () => boolean; mutation: () => boolean };
// Internal JSON data is validated at individual wire boundaries. Aggregate
// history must not inherit per-message quotas. This also works in jsdom.
function cloneModel<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }

type Model = {authority:AuthorityState;revisions:Revisions;raw:Record<string,Json>;receipts:Record<string,unknown>;events:unknown[];outbox:unknown[]};
export class ReferenceAuthority {
  private model: Model;
  private prepared = new WeakMap<object,BoundCommand>();
  constructor(authority: AuthorityState, private domain: Domain, private authorized: (c:Command)=>boolean, private crypto: Pick<Crypto,"subtle">) {
    this.model = {authority:snapshot(authority),revisions:{tournament:authority.revision,matches:{}},raw:{},receipts:{},events:[],outbox:[]};
  }
  inspect(): Model { return cloneModel(this.model); }
  // Test control only. Real adapters must load these values transactionally.
  seedMatches(matches: Record<string,number>): void { this.model.revisions.matches = snapshot(matches); }
  freeze(): void { this.model.authority.status = "frozen"; }
  private activeAuthority(command: Command): boolean {
    return this.model.authority.status === "active" && sameAuthority(command.authority,this.model.authority.authority);
  }
  async prepare<K extends OperationName>(input:Command<K>): Promise<Prepared<K>> {
    const bound = await bindCommand(input,this.crypto);
    if (!this.authorized(snapshot(bound.command) as Command)) throw new Error("denied");
    const handle = Object.freeze({operation:bound.command.operation});
    this.prepared.set(handle,bound);
    return handle;
  }
  commit<K extends OperationName>(handle:Prepared<K>, fault?:Fault, authorization?: AcceptanceAuthorization): Outcome<K> {
    const bound = this.prepared.get(handle);
    if (!bound) throw new Error("foreign/forged preparation");
    const c = bound.command;
    const reject = (code: "conflict"|"authority"|"id-reuse"|"gated"|"denied"|"invalid"|"rollback"): Outcome<K> => ({status:"rejected",operation:handle.operation,code});
    // No await and no publication: this models one indivisible host transaction.
    if (!this.authorized(snapshot(c))) return reject("denied");
    if (c.tournamentId !== this.model.authority.tournamentId) return reject("denied");
    const previous = this.model.receipts[c.operationId];
    if (previous) {
      if (authorization && (!authorization.receipt() || !this.activeAuthority(c))) return reject("denied");
      const receipt = parseReceipt(previous);
      return receipt.payloadHash === bound.payloadHash ? receipt as Receipt<K> : reject("id-reuse");
    }
    if (authorization && !authorization.mutation()) return reject("denied");
    if (c.operation === "createTournament") return reject("gated");
    if (!this.activeAuthority(c)) return reject("authority");
    if (!sameRevisions(c.expected,this.model.revisions)) return reject("conflict");
    const staged = cloneModel(this.model);
    const fail = (point:Fault) => { if (fault === point) throw new Error("injected rollback"); };
    try {
      // Registry dispatch preserves the operation/result correlation at registration.
      const handler = this.domain[c.operation] as ((command:Command,raw:Readonly<Record<string,Json>>) => Decision<OperationName>) | undefined;
      if (!handler) return reject("gated");
      const decision = handler(snapshot(c),cloneModel(staged.raw));
      if (decision.status === "no-change") {
        if (c.operation !== "syncPlayoffs" || decision.result !== 0 || Object.keys(decision).sort().join(",") !== "result,status") return reject("invalid");
        // No durable id reservation: retry revalidates this exact read-set.
        return {status:"no-change",operation:"syncPlayoffs",result:0} as Outcome<K>;
      }
      if (decision.status !== "committed") return reject("invalid");
      encodeResult(c.operation,decision.result);
      if (!decision.changes.length || new Set(decision.changedMatches).size !== decision.changedMatches.length) return reject("invalid");
      const touched = new Set<string>();
      for (const change of decision.changes) {
        const key = JSON.stringify([change.entity,change.id]);
        if (touched.has(key) || canonical(staged.raw[key] ?? null) !== canonical(change.before)) return reject("conflict");
        touched.add(key);
        staged.raw[key] = snapshot(change.after);
      }
      fail("state");
      staged.revisions.tournament = nextRevision(staged.revisions.tournament);
      for (const id of decision.changedMatches) {
        if (!Object.hasOwn(c.expected.matches,id)) return reject("invalid");
        staged.revisions.matches[id] = nextRevision(c.expected.matches[id]!);
      }
      staged.authority.sequence = nextRevision(staged.authority.sequence);
      staged.authority.revision = staged.revisions.tournament;
      fail("revisions");
      const receipt = {protocolVersion:1,status:"committed",operation:c.operation,operationId:c.operationId,tournamentId:c.tournamentId,payloadHash:bound.payloadHash,authority:c.authority,sequence:staged.authority.sequence,revisions:staged.revisions,result:decision.result} as Receipt;
      const wire = receiptWire(receipt);
      staged.receipts[c.operationId] = snapshot(wire);
      fail("receipt");
      // One accepted event per command. Separate namespaces permit eventId=operationId.
      const event = {protocolVersion:1,eventId:c.operationId,command:c,receipt,changes:decision.changes} as AcceptedEvent;
      const eventRecord = eventWire(validatePreparedEvent(eventWire(event), bound));
      staged.events.push(eventRecord);
      fail("event");
      staged.outbox.push(snapshot(eventRecord));
      fail("outbox");
      const outcome = parseReceipt(wire) as Receipt<K>;
      this.model = staged;
      if (fault === "after-commit") return {status:"indeterminate",operation:handle.operation};
      return outcome;
    } catch { return reject("rollback"); }
  }
  recover<K extends OperationName>(input:Command<K>, authorizeReceipt?: () => boolean): Promise<Receipt<K>|null>;
  recover(input:unknown, authorizeReceipt?: () => boolean): Promise<Receipt|null>;
  async recover(input:unknown, authorizeReceipt?: () => boolean): Promise<Receipt|null> {
    const b = await bindCommand(input,this.crypto);
    if (!this.authorized(snapshot(b.command)) || b.command.tournamentId !== this.model.authority.tournamentId) throw new Error("denied");
    // Recheck after hashing, with no further yield before lookup and disclosure.
    if (authorizeReceipt && (!authorizeReceipt() || !this.activeAuthority(b.command))) throw new Error("authorization denied");
    const stored = this.model.receipts[b.command.operationId];
    if (!stored) return null; // Absence alone never authorizes changing an uncertain request.
    const receipt = parseReceipt(stored);
    if (receipt.payloadHash !== b.payloadHash) throw new Error("id-reuse");
    return receipt;
  }
}
