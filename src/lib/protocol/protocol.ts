import type { OperationArguments, OperationName, OperationResults } from "../authority-foundation-contracts";
import { canonical, hash, snapshot, type Json } from "./canonical";
import { argumentsChecks, object, uuid, revision, choice, str, record, parseArguments, decodeResult, encodeResult } from "./shapes";

export type Authority = { hostId: string; epoch: number; mode: "cloud" | "mobile" | "desktop" };
export type Revisions = { tournament: number; matches: Record<string, number> };
/** Legacy full-context wire commands remain readable and hash-identical. */
export type PlayoffReference = { tournamentId: string; revision: number };
export type ProtocolArguments = Omit<OperationArguments, "syncPlayoffs"> & {
  syncPlayoffs: OperationArguments["syncPlayoffs"] | [PlayoffReference];
};
export type Command<K extends OperationName = OperationName> = {
  protocolVersion: 1; domainVersion: 1; operationId: string; actorSubject: string;
  installationId: string; capabilityId: string; tournamentId: string;
  authority: Authority; expected: Revisions;
} & { [P in K]: { readonly operation: P; readonly arguments: ProtocolArguments[P] } }[K];
export type BoundCommand<K extends OperationName = OperationName> = { command: Command<K>; payloadHash: string };
export type Receipt<K extends OperationName = OperationName> = { [P in K]: {
  protocolVersion: 1; status: "committed"; operation: P; operationId: string;
  tournamentId: string; payloadHash: string; authority: Authority;
  sequence: number; revisions: Revisions; result: OperationResults[P];
} }[K];
export type Outcome<K extends OperationName = OperationName> = Receipt<K>
  | { [P in Extract<K,"syncPlayoffs">]: { status:"no-change"; operation:P; result:0 } }[Extract<K,"syncPlayoffs">]
  | { status:"rejected"; operation:K; code:"conflict"|"authority"|"id-reuse"|"gated"|"denied"|"invalid"|"rollback" }
  | { status:"rejected"; operation:K; code:"history-conflict"; detail:string }
  | { status:"indeterminate"; operation:K };
/** Private audit facts only. Trusted domain adapters must supply complete raw
 * before/after data, including deleted deliveries; never materialized totals.
 * This generic carrier does not grant unrestricted table writes. */
export type RawChange = { entity: string; id: string; before: Json; after: Json };
export type AcceptedEvent<K extends OperationName = OperationName> = { [P in K]: {
  protocolVersion:1; eventId:string; command:Command<P>; receipt:Receipt<P>; changes:RawChange[];
} }[K];
const authorityCheck = object({hostId:uuid,epoch:revision,mode:choice("cloud","mobile","desktop")});
const revisionsCheck = object({tournament:revision,matches:record(revision)});
const hashCheck = (v: unknown) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
function assertRevisions(v: Revisions) {
  if (!revisionsCheck(v) || !Object.keys(v.matches).every(uuid)) throw new Error("invalid revisions");
}
export function parseCommand(input: unknown): Command {
  const value = snapshot(input);
  const check = object({protocolVersion:choice(1),domainVersion:choice(1),operationId:uuid,actorSubject:uuid,installationId:uuid,capabilityId:uuid,tournamentId:uuid,authority:authorityCheck,expected:revisionsCheck,operation:str,arguments:Array.isArray});
  if (!check(value)) throw new Error("invalid/unsupported command envelope");
  const c = value as Command;
  if (!Object.hasOwn(argumentsChecks, c.operation)) throw new Error("unsupported operation");
  if (c.authority.epoch < 1) throw new Error("invalid epoch");
  assertRevisions(c.expected);
  parseArguments(c.operation,c.arguments);
  // Bind redundant legacy identity/revision fields. Membership is verified by
  // the trusted host, never inferred merely from these supplied contexts.
  const a = c.arguments as unknown[];
  const first = a[0] as Record<string, unknown>;
  const tournamentArgument = ["updateTournamentConfiguration","updateTeam","deleteTeam","updateGroup","deleteGroup","savePlayoffDraw","decidePlayoffTie","setTournamentPresentation"];
  if (tournamentArgument.includes(c.operation) && a[0] !== c.tournamentId) throw new Error("scope mismatch");
  if (["createTeam","createGroup","createManualFixture"].includes(c.operation) && first["tournament_id"] !== c.tournamentId) throw new Error("standalone/scope mismatch");
  if (["createTournament","createManualFixture"].includes(c.operation) && first["created_by"] !== c.actorSubject) throw new Error("actor mismatch");
  if (c.operation === "syncPlayoffs" && "tournamentId" in c.arguments[0]) {
    if (c.authority.mode !== "mobile" || c.arguments[0].tournamentId !== c.tournamentId || c.arguments[0].revision !== c.expected.tournament)
      throw new Error("playoff reference scope/revision mismatch");
  } else if (["syncPlayoffs","saveGeneratedFixtures"].includes(c.operation) && (first["tournament"] as {id:string}).id !== c.tournamentId) throw new Error("context scope mismatch");
  if (["applyScoreOperation","editScheduledFixture","publishMatchAward","deleteScheduledFixture","assignFixtureScorer"].includes(c.operation)) {
    if (!uuid(a[0]) || !Object.hasOwn(c.expected.matches,a[0] as string)) throw new Error("missing match revision");
    if (["applyScoreOperation","editScheduledFixture","publishMatchAward"].includes(c.operation) && a[1] !== c.expected.matches[a[0] as string]) throw new Error("revision binding mismatch");
  }
  if (c.operation === "applyScoreOperation" && c.arguments[2].id !== c.operationId) throw new Error("score operation identity mismatch");
  if (c.operation === "saveGeneratedFixtures" && c.arguments[4] !== c.operationId) throw new Error("fixture request identity mismatch");
  return c;
}
export function bindCommand<K extends OperationName>(input: Command<K>, crypto?: Pick<Crypto,"subtle">): Promise<BoundCommand<K>>;
export function bindCommand(input: unknown, crypto?: Pick<Crypto,"subtle">): Promise<BoundCommand>;
export async function bindCommand(input: unknown, crypto?: Pick<Crypto,"subtle">): Promise<BoundCommand> {
  const command = parseCommand(input);
  return {command,payloadHash:await hash(command,crypto)};
}
export function sameAuthority(a: Authority, b: Authority): boolean { return canonical(a) === canonical(b); }
export function sameRevisions(a: Revisions, b: Revisions): boolean {
  // Expected match revisions form a read-set, not a replacement of all matches.
  return a.tournament === b.tournament && Object.entries(a.matches).every(([id,r]) => b.matches[id] === r);
}
export function nextRevision(n: number): number {
  if (!revision(n) || n === Number.MAX_SAFE_INTEGER) throw new Error("revision/sequence exhausted");
  return n + 1;
}
/** Receipt encoding retains operation-specific decoded results; wire void=null. */
export function receiptWire(receipt: Receipt): unknown {
  return {...receipt,result:encodeResult(receipt.operation,receipt.result)};
}
export function parseReceipt(input: unknown): Receipt {
  const value = snapshot(input);
  if (!object({protocolVersion:choice(1),status:choice("committed"),operation:str,operationId:uuid,tournamentId:uuid,payloadHash:hashCheck,authority:authorityCheck,sequence:revision,revisions:revisionsCheck,result:()=>true})(value)) throw new Error("invalid receipt");
  const r = value as Receipt;
  if (!Object.hasOwn(argumentsChecks,r.operation) || r.sequence < 1 || r.authority.epoch < 1) throw new Error("invalid receipt identity");
  assertRevisions(r.revisions);
  return {...r,result:decodeResult(r.operation,r.result)} as Receipt;
}
export function eventWire(event: AcceptedEvent): unknown { return {...event,receipt:receiptWire(event.receipt)}; }
/** Transaction-safe validation against a host-owned immutable preparation.
 * The binding is private host evidence, not a caller-supplied trusted hash.
 * No crypto await or unrelated I/O occurs inside the transaction. */
export function validatePreparedEvent(input: unknown, prepared: BoundCommand): AcceptedEvent {
  const value = snapshot(input);
  if (!object({protocolVersion:choice(1),eventId:uuid,command:()=>true,receipt:()=>true,changes:Array.isArray})(value)) throw new Error("invalid event");
  const v = value as Record<string,unknown>;
  const command = parseCommand(v["command"]);
  if (canonical(command) !== canonical(prepared.command)) throw new Error("prepared command mismatch");
  const bound = prepared;
  const receipt = parseReceipt(v["receipt"]);
  const c = bound.command;
  if (v["eventId"] !== c.operationId) throw new Error("event identity mismatch");
  if (receipt.operation !== c.operation || receipt.operationId !== c.operationId || receipt.tournamentId !== c.tournamentId || receipt.payloadHash !== bound.payloadHash || !sameAuthority(receipt.authority,c.authority)) throw new Error("event binding mismatch");
  if (receipt.revisions.tournament !== nextRevision(c.expected.tournament)) throw new Error("event revision mismatch");
  for (const [id,r] of Object.entries(c.expected.matches)) {
    if (receipt.revisions.matches[id] !== r && receipt.revisions.matches[id] !== nextRevision(r)) throw new Error("event match revision mismatch");
  }
  const changes = v["changes"] as RawChange[];
  if (!changes.length || !changes.every(object({entity:str,id:str,before:()=>true,after:()=>true}))) throw new Error("missing raw audit changes");
  return {protocolVersion:1,eventId:v["eventId"] as string,command:c,receipt,changes} as AcceptedEvent;
}
export async function parseEvent(input: unknown, crypto?: Pick<Crypto,"subtle">): Promise<AcceptedEvent> {
  const value = snapshot(input) as Record<string, unknown>;
  const bound = await bindCommand(value?.["command"], crypto);
  return validatePreparedEvent(value, bound);
}
export type StreamCursor = { tournamentId:string; authority:Authority; sequence:number; revision:number };
/** Caller obtains cursor and identity ledger from the SAME durable receiver
 * transaction. Equal/late sequence requires the exact prior event hash; absent
 * retained history requires verified checkpoint recovery, never silent skipping. */
export async function classifyEvent(input: unknown, cursor: StreamCursor, priorHash: string | null, crypto?: Pick<Crypto,"subtle">): Promise<"duplicate"|"next"> {
  const event = await parseEvent(input,crypto);
  const r = event.receipt;
  if (r.tournamentId !== cursor.tournamentId || !sameAuthority(r.authority,cursor.authority)) throw new Error("wrong stream authority");
  const digest = await hash(eventWire(event),crypto);
  if (r.sequence <= cursor.sequence) {
    if (priorHash !== digest) throw new Error("conflicting duplicate/history unavailable");
    return "duplicate";
  }
  if (priorHash !== null) throw new Error("reused event identity");
  if (r.sequence !== nextRevision(cursor.sequence)) throw new Error("sequence gap");
  if (event.command.expected.tournament !== cursor.revision) throw new Error("stale event revision");
  return "next";
}
export type AuthorityState = { tournamentId:string; authority:Authority; status:"active"|"frozen"|"surrendered"; sequence:number; revision:number };
/** Pure transfer guard, not grant issuance. Trusted authority service must CAS
 * and authenticate both parties; destination remains inactive until that grant
 * is persisted. The source stays frozen/surrendered even if the response is lost. */
export function transfer(source: AuthorityState, target: Authority, checkpoint: {sequence:number;revision:number;verifiedComplete:boolean}): {source:AuthorityState;destination:AuthorityState} {
  if (source.status !== "frozen" || !checkpoint.verifiedComplete || checkpoint.sequence !== source.sequence || checkpoint.revision !== source.revision || target.epoch !== nextRevision(source.authority.epoch) || target.hostId === source.authority.hostId || !authorityCheck(target)) throw new Error("unsafe transfer");
  return {source:{...snapshot(source),status:"surrendered"},destination:{...snapshot(source),authority:snapshot(target),status:"active"}};
}
