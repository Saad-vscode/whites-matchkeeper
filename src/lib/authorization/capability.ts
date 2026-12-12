import { canonical } from "../protocol/canonical";
import { parseCommand, sameAuthority, type Authority, type Command } from "../protocol/protocol";
import { object, str, uuid, revision, choice, list, nullable } from "../protocol/shapes";
import { authorizeMutation, authorizePrivate, authorizeReceipt, permission, type PolicyFacts } from "./policy";
import { observeOfflineTime } from "./time";

export interface Claims {
  version: 1; policyVersion: 1; iss: string; aud: "crease-local"; jti: string;
  sub: string; installationId: string; tournamentId: string;
  matches: string[] | null; permissions: string[];
  authority: Authority;
  entitlement: { local: true; cloudPublishUntil: number | null };
  iat: number; nbf: number; exp: number;
}
const authority = object({ hostId: uuid, epoch: revision, mode: choice("mobile", "desktop") });
const claimsCheck = object({ version: choice(1), policyVersion: choice(1), iss: str, aud: choice("crease-local"),
  jti: uuid, sub: uuid, installationId: uuid, tournamentId: uuid, matches: nullable(list(uuid)), permissions: list(str),
  authority, entitlement: object({local: choice(true), cloudPublishUntil: nullable(revision)}), iat: revision, nbf: revision, exp: revision });
const permissions = new Set(["score:ball", "score:undo", "score:edit", "score:state", "updateTournamentConfiguration",
  "createTeam", "updateTeam", "deleteTeam", "createGroup", "updateGroup", "deleteGroup", "createManualFixture",
  "createTournament", "readScoreSnapshot", "editScheduledFixture", "deleteScheduledFixture", "assignFixtureScorer", "saveGeneratedFixtures", "savePlayoffDraw",
  "decidePlayoffTie", "syncPlayoffs", "publishMatchAward", "setTournamentPresentation", "loadFixtureContext", "readPrivateChanges", "publishOutbox", "recoverActorDrafts"]);

/** Compact JWS ES256 only (RFC 7515/7518); no embedded JWK, remote key URL,
 * algorithm negotiation, unsigned JWT, private key or issuance API. */
export function base64url(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, b => String.fromCharCode(b)).join("")).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function decode(part: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) throw new Error("invalid base64url");
  const bytes = Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
  if (base64url(bytes) !== part) throw new Error("noncanonical base64url");
  return bytes;
}
function json(part: string): unknown {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(decode(part));
  const value: unknown = JSON.parse(text);
  // This profile requires canonical JSON, also rejecting duplicate JSON keys.
  if (canonical(value) !== text) throw new Error("noncanonical JSON");
  return value;
}
export interface TrustedKey { kid: string; issuer: string; key: CryptoKey }
export interface CurrentAuthorization {
  /** Integer UTC seconds. Host persists the high-water mark independently of
   * command acceptance; restoring untrusted time state requires reactivation. */
  now: number; highWaterTime: number;
  installationId: string; authority: Authority; authorityActive: boolean; authorityFrozen?: boolean;
  revokedCapabilities: readonly string[]; revokedKeys: readonly string[];
  facts: PolicyFacts;
}
/** Opaque identity only. A cast or deserialized lookalike is never evidence. */
export interface AuthorizationHandle { readonly kind: "offline-authorization" }
type Binding = { claims: Claims; kid: string; request: string; operation: string; purpose: "submission" | "recovery" | "access" | "checkpoint-export" | "actor-draft-recovery" };

/** Construct only in trusted host composition. Keys, policy facts and time state
 * are host inputs, not request parameters. Revalidation is synchronous so a
 * persistent adapter can use it inside the same acceptance transaction. */
export class OfflineAuthorizer {
  private readonly keys: readonly TrustedKey[];
  private readonly evidence = new WeakMap<object, Binding>();
  constructor(keys: readonly TrustedKey[], private readonly crypto: Pick<Crypto, "subtle">) {
    if (new Set(keys.map(k => k.kid)).size !== keys.length) throw new Error("duplicate key ID");
    for (const { key } of keys) {
      if (key.type !== "public" || key.algorithm.name !== "ECDSA" ||
          (key.algorithm as EcKeyAlgorithm).namedCurve !== "P-256" || !key.usages.includes("verify")) throw new Error("invalid trust key");
    }
    this.keys = keys.map(k => Object.freeze({...k}));
  }
  private async verify(token: unknown): Promise<{claims: Claims; kid: string}> {
    if (typeof token !== "string" || token.length > 32768) throw new Error("invalid credential");
    const parts = token.split(".");
    if (parts.length !== 3) throw new Error("invalid JWS");
    const [h, p, s] = parts as [string, string, string];
    const header = json(h);
    if (!object({alg: choice("ES256"), typ: choice("crease-capability+jwt"), kid: str})(header)) throw new Error("invalid protected header");
    const kid = (header as {kid: string}).kid;
    const trusted = this.keys.find(k => k.kid === kid);
    const signature = decode(s);
    if (!trusted || signature.length !== 64 || !await this.crypto.subtle.verify({name:"ECDSA", hash:"SHA-256"}, trusted.key, signature, new TextEncoder().encode(`${h}.${p}`))) throw new Error("invalid signature/key");
    const value = json(p);
    if (!claimsCheck(value)) throw new Error("invalid claims");
    const c = value as Claims;
    if (c.iss !== trusted.issuer || c.authority.epoch < 1 || c.iat > c.nbf || c.nbf >= c.exp ||
        !c.permissions.length || c.permissions.some(p => !permissions.has(p)) ||
        new Set(c.permissions).size !== c.permissions.length || (c.matches && new Set(c.matches).size !== c.matches.length)) throw new Error("invalid delegation");
    return {claims:c, kid};
  }
  private valid(b: Binding, state: CurrentAuthorization): boolean {
    const c = b.claims;
    return observeOfflineTime(state.now,state.highWaterTime).usable &&
      state.now >= c.nbf && state.now < c.exp && (state.authorityActive === true || ((b.purpose === "checkpoint-export" || b.purpose === "actor-draft-recovery") && state.authorityFrozen === true)) &&
      state.installationId === c.installationId && sameAuthority(state.authority,c.authority) &&
      state.facts.actor === c.sub && state.facts.tournament.id === c.tournamentId &&
      !state.revokedCapabilities.includes(c.jti) && !state.revokedKeys.includes(b.kid) && c.permissions.includes(b.operation);
  }
  private commandBound(b: Binding, c: Command, state: CurrentAuthorization): boolean {
    const g = b.claims;
    if (!this.valid(b,state) || canonical(c) !== b.request || c.actorSubject !== g.sub ||
        c.installationId !== g.installationId || c.capabilityId !== g.jti || c.tournamentId !== g.tournamentId ||
        !sameAuthority(c.authority,g.authority)) return false;
    if (g.matches !== null) {
      // Match-scoped grants cannot mutate tournament-wide entities/presentation.
      if (!["applyScoreOperation","publishMatchAward","editScheduledFixture","deleteScheduledFixture","assignFixtureScorer"].includes(c.operation)) return false;
      if (!g.matches.includes(c.arguments[0] as string) || !Object.keys(c.expected.matches).every(id => g.matches!.includes(id))) return false;
    }
    return true;
  }
  async prepare(input: unknown, credential: unknown, current: () => CurrentAuthorization): Promise<AuthorizationHandle> {
    return this.prepareCommand(input,credential,current,"submission",authorizeMutation);
  }
  /** An operation may already have been accepted. The host must branch on the
   * receipt inside acceptance, then run the corresponding revalidation. */
  async prepareSubmission(input: unknown, credential: unknown, current: () => CurrentAuthorization): Promise<AuthorizationHandle> {
    return this.prepareCommand(input,credential,current,"submission",authorizeReceipt);
  }
  async prepareRecovery(input: unknown, credential: unknown, current: () => CurrentAuthorization): Promise<AuthorizationHandle> {
    return this.prepareCommand(input,credential,current,"recovery",authorizeReceipt);
  }
  private async prepareCommand(input: unknown, credential: unknown, current: () => CurrentAuthorization,
    purpose: "submission" | "recovery", allowed: (command: Command, facts: PolicyFacts) => boolean): Promise<AuthorizationHandle> {
    const c = parseCommand(input); // detach before crypto yields
    const verified = await this.verify(credential);
    const b = {...verified, request:canonical(c), operation:permission(c), purpose};
    const state = current();
    if (!this.commandBound(b,c,state) || !allowed(c,state.facts)) throw new Error("authorization denied");
    const handle: AuthorizationHandle = Object.freeze({kind:"offline-authorization"});
    this.evidence.set(handle,b);
    return handle;
  }
  /** Signature evidence only: persistent hosts authorize later using the
   * authoritative transaction snapshot. The handle itself grants nothing. */
  async bindCredential(input: unknown, credential: unknown, purpose: "submission" | "recovery"): Promise<AuthorizationHandle> {
    const command = parseCommand(input);
    return this.remember({
      ...await this.verify(credential), request: canonical(command), operation: permission(command), purpose,
    });
  }
  async bindAccess(operation: "loadFixtureContext" | "readPrivateChanges" | "publishOutbox", credential: unknown): Promise<AuthorizationHandle> {
    return this.remember({...await this.verify(credential), request: operation, operation, purpose: "access"});
  }
  async bindScoreSnapshot(matchId: string, credential: unknown): Promise<AuthorizationHandle> {
    if (!uuid(matchId)) throw new Error("invalid match");
    return this.remember({ ...await this.verify(credential), request: matchId, operation: "readScoreSnapshot", purpose: "access" });
  }
  revalidateScoreSnapshot(handle: AuthorizationHandle, matchId: string, state: CurrentAuthorization): boolean {
    const b = this.evidence.get(handle);
    const facts = state.facts;
    const match = facts.matches[matchId];
    return !!b && b.purpose === "access" && b.request === matchId && b.operation === "readScoreSnapshot" &&
      this.valid(b, state) && (b.claims.matches === null || b.claims.matches.includes(matchId)) &&
      facts.active === true && facts.features.offline === true && facts.maintenance === false &&
      facts.tournament.writable === true && match?.tournamentId === facts.tournament.id && match.writable === true &&
      (match.owner === facts.actor || match.scorers.includes(facts.actor));
  }
  /** Only for an installation-enrolled, unused creation slot or its exact receipt.
   * This is separate from ordinary ownership against existing tournament records. */
  revalidateCreation(handle: AuthorizationHandle, command: Command<"createTournament">, state: CurrentAuthorization, receiptOnly: boolean): boolean {
    const b = this.evidence.get(handle);
    return !!b && (b.purpose === "submission" || receiptOnly && b.purpose === "recovery") &&
      b.operation === "createTournament" && b.claims.matches === null &&
      state.facts.active === true && state.facts.features.offline === true && state.facts.maintenance === false &&
      state.facts.tournament.owner === state.facts.actor && state.facts.tournament.writable === true &&
      command.authority.mode === "mobile" && command.authority.epoch === 1 &&
      command.authority.hostId === command.installationId && command.expected.tournament === 0 &&
      Object.keys(command.expected.matches).length === 0 && this.commandBound(b, command, state);
  }
  async bindCheckpointExport(credential: unknown): Promise<AuthorizationHandle> {
    const operation = "readPrivateChanges";
    return this.remember({...await this.verify(credential), request: operation, operation, purpose: "checkpoint-export"});
  }
  revalidateCheckpointExport(handle: AuthorizationHandle, state: CurrentAuthorization): boolean {
    const b = this.evidence.get(handle);
    return !!b && b.purpose === "checkpoint-export" && b.claims.matches === null &&
      this.valid(b,state) && authorizePrivate("readPrivateChanges",state.facts);
  }
  async bindActorDraftRecovery(credential: unknown): Promise<AuthorizationHandle> {
    const operation = "recoverActorDrafts";
    return this.remember({...await this.verify(credential), request: operation, operation, purpose: "actor-draft-recovery"});
  }
  revalidateActorDraftRecovery(handle: AuthorizationHandle, state: CurrentAuthorization): boolean {
    const b = this.evidence.get(handle);
    // Tournament-wide scope covers all of this subject's drafts, never another subject's.
    return !!b && b.purpose === "actor-draft-recovery" && b.claims.matches === null &&
      state.authorityFrozen === true && state.facts.active && state.facts.features.offline &&
      this.valid(b,state);
  }
  private remember(binding: Binding): AuthorizationHandle {
    const handle: AuthorizationHandle = Object.freeze({kind:"offline-authorization"});
    this.evidence.set(handle,binding);
    return handle;
  }
  revalidate(handle: AuthorizationHandle, input: unknown, state: CurrentAuthorization): boolean {
    return this.revalidateCommand(handle,input,state,false);
  }
  revalidateReceipt(handle: AuthorizationHandle, input: unknown, state: CurrentAuthorization): boolean {
    return this.revalidateCommand(handle,input,state,true);
  }
  private revalidateCommand(handle: AuthorizationHandle, input: unknown, state: CurrentAuthorization, receipt: boolean): boolean {
    try {
      const b = this.evidence.get(handle);
      if (!b || (b.purpose !== "submission" && !(receipt && b.purpose === "recovery"))) return false;
      const command = parseCommand(input);
      return this.commandBound(b,command,state) && (receipt ? authorizeReceipt : authorizeMutation)(command,state.facts);
    }
    catch { return false; }
  }
  async prepareAccess(operation: "loadFixtureContext" | "readPrivateChanges" | "publishOutbox", credential: unknown,
    current: () => CurrentAuthorization): Promise<AuthorizationHandle> {
    const verified = await this.verify(credential);
    const b: Binding = {...verified, request:operation, operation, purpose:"access"};
    if (!this.accessAllowed(b,operation,current())) throw new Error("authorization denied");
    const handle: AuthorizationHandle = Object.freeze({kind:"offline-authorization"}); this.evidence.set(handle,b); return handle;
  }
  private accessAllowed(b: Binding, operation: string, state: CurrentAuthorization): boolean {
    return b.purpose === "access" && b.request === operation && b.operation === operation && this.valid(b,state) && b.claims.matches === null &&
      authorizePrivate(operation,state.facts) && (operation !== "publishOutbox" ||
        (b.claims.entitlement.cloudPublishUntil !== null && state.now < b.claims.entitlement.cloudPublishUntil));
  }
  revalidateAccess(handle: AuthorizationHandle, operation: string, state: CurrentAuthorization): boolean {
    try { const b = this.evidence.get(handle); return !!b && this.accessAllowed(b,operation,state); } catch { return false; }
  }
}
