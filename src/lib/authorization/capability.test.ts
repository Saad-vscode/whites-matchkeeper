import { beforeAll, expect, it } from "vitest";
import { webcrypto } from "node:crypto";
import { canonical } from "../protocol/canonical";
import { OfflineAuthorizer, base64url, type Claims, type CurrentAuthorization } from "./capability";
import { authorizeMutation, authorizePublic, authorizeOfflinePlatformAdministration } from "./policy";
import { authority, command, domain, uid } from "../../test/protocol-conformance";
import { args } from "../../test/protocol-fixtures";
import { ReferenceAuthority } from "../../test/protocol-reference";
import { AuthorizedReference } from "../../test/authorized-reference";
import type { Command } from "../protocol/protocol";
import { observeOfflineTime } from "./time";
import type { OperationName } from "../authority-foundation-contracts";
const crypto = webcrypto as unknown as Crypto;
let keys: CryptoKeyPair;
beforeAll(async()=>{keys=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);});
const claims = (): Claims => ({version:1,policyVersion:1,iss:"test-issuer",aud:"crease-local",jti:uid(5),sub:uid(4),installationId:uid(2),tournamentId:uid(1),matches:null,
  permissions:["setTournamentPresentation"],authority:authority.authority,entitlement:{local:true,cloudPublishUntil:null},iat:90,nbf:100,exp:200});
function state(): CurrentAuthorization { return {now:110,highWaterTime:105,installationId:uid(2),authority:authority.authority,authorityActive:true,revokedCapabilities:[],revokedKeys:[],
  facts:{actor:uid(4),active:true,tournament:{id:uid(1),owner:uid(4),writable:true},matches:{[uid(10)]:{tournamentId:uid(1),owner:uid(4),scorers:[]}},
    teams:{[uid(11)]:uid(1),[uid(12)]:uid(1)},groups:{[uid(13)]:uid(1)},features:{offline:true,branding:true,fixtures:true,awards:true,honours:true,tv:true},maintenance:false,argumentsAllowed:true,validatedCommand:canonical(command())}}; }
const verifier = () => new OfflineAuthorizer([{kid:"test",issuer:"test-issuer",key:keys.publicKey}],crypto);
async function sign(payload: unknown = claims(), header: unknown = {alg:"ES256",typ:"crease-capability+jwt",kid:"test"}) {
  const encode=(v:unknown)=>base64url(new TextEncoder().encode(canonical(v)));
  const input=`${encode(header)}.${encode(payload)}`;
  return `${input}.${base64url(new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},keys.privateKey,new TextEncoder().encode(input))))}`;
}
it.each(["mobile","desktop"] as const)("valid disconnected %s delegation needs no cloud session",async mode=>{
  const v=verifier(), s=state(), c=command();s.authority={...s.authority,mode};c.authority=s.authority;s.facts.validatedCommand=canonical(c);
  const token=await sign({...claims(),authority:s.authority});const h=await v.prepare(c,token,()=>s);
  expect(v.revalidate(h,c,s)).toBe(true);expect(v.revalidate({...h},c,s)).toBe(false);expect(verifier().revalidate(h,c,s)).toBe(false);
});
it.each([
  {version:2},{policyVersion:2},{aud:"other"},{iss:"other"},{sub:"bad"},{jti:"bad"},{extra:true},
  {permissions:["platform:admin"]},{permissions:[]},{permissions:["setTournamentPresentation","setTournamentPresentation"]},
  {iat:201},{nbf:200},{exp:110},{nbf:111},{installationId:uid(99)},{tournamentId:uid(99)},
  {sub:uid(99)},{jti:uid(99)},{matches:[uid(10)]},{authority:{...authority.authority,epoch:2}},
  {entitlement:{local:false,cloudPublishUntil:999}},
])("rejects invalid or out-of-scope signed claims %#",async patch=>{
  await expect(verifier().prepare(command(),await sign({...claims(),...patch}),state)).rejects.toThrow();
});
it.each([{alg:"none",typ:"crease-capability+jwt",kid:"test"},{alg:"HS256",typ:"crease-capability+jwt",kid:"test"},
  {alg:"ES256",typ:"crease-capability+jwt",kid:"unknown"},{alg:"ES256",typ:"crease-capability+jwt",kid:"test",jwk:{}}])("rejects untrusted header %#",async header=>{
  await expect(verifier().prepare(command(),await sign(claims(),header),state)).rejects.toThrow();
});
it("rejects signature tampering malformed oversized and duplicate-key credentials",async()=>{
  const token=await sign(), parts=token.split(".");
  parts[1]=base64url(new TextEncoder().encode(canonical({...claims(),exp:9999})));
  for(const bad of [null,"",token+"=",parts.join("."),"x".repeat(32769),"a.b.c",token+".x"])
    await expect(verifier().prepare(command(),bad,state)).rejects.toThrow();
});
it.each(["expiry","rollback","revoked","key","account","feature","writable","authority","installation","maintenance","arguments"])("rechecks %s after preparation",async kind=>{
  const v=verifier(),s=state(),c=command();const h=await v.prepare(c,await sign(),()=>s);
  if(kind==="expiry")s.now=200;if(kind==="rollback")s.now=104;if(kind==="revoked")s.revokedCapabilities=[uid(5)];
  if(kind==="key")s.revokedKeys=["test"];if(kind==="account")s.facts.active=false;if(kind==="feature")s.facts.features.offline=false;
  if(kind==="writable")s.facts.tournament.writable=false;if(kind==="authority")s.authorityActive=false;
  if(kind==="installation")s.installationId=uid(99);if(kind==="maintenance")s.facts.maintenance=true;if(kind==="arguments")s.facts.argumentsAllowed=false;
  expect(v.revalidate(h,c,s)).toBe(false);
});
it("binds immutable exact arguments and rejects changed commands",async()=>{
  const v=verifier(),s=state(),c=command(),token=await sign();const pending=v.prepare(c,token,()=>s);c.arguments[1]=false;
  const h=await pending;expect(v.revalidate(h,c,s)).toBe(false);expect(v.revalidate(h,command(),s)).toBe(true);
  expect(v.revalidate(h,command({operationId:uid(99)}),s)).toBe(false);
});
it("keeps score kinds separate and matches locally scoped",async()=>{
  const v=verifier(),s=state();s.facts.tournament.owner=uid(99);
  const c:Command<"applyScoreOperation">={...command(),operation:"applyScoreOperation",arguments:args.applyScoreOperation,expected:{tournament:0,matches:{[uid(10)]:0}}};
  s.facts.validatedCommand=canonical(c);const token=await sign({...claims(),permissions:["score:state"],matches:[uid(10)]});
  expect(v.revalidate(await v.prepare(c,token,()=>s),c,s)).toBe(true);
  await expect(v.prepare({...c,arguments:[uid(10),0,{...c.arguments[2],kind:"undo"}]},token,()=>s)).rejects.toThrow();
  s.facts.matches[uid(10)]!.tournamentId=uid(99);await expect(v.prepare(c,token,()=>s)).rejects.toThrow();
});
it("does not infer scoring or scorer assignment from tournament ownership",()=>{
  const s=state();s.facts.matches[uid(10)]!.owner=uid(99);
  const c:Command<"applyScoreOperation">={...command(),operation:"applyScoreOperation",arguments:args.applyScoreOperation,expected:{tournament:0,matches:{[uid(10)]:0}}};
  s.facts.validatedCommand=canonical(c);expect(authorizeMutation(c,s.facts)).toBe(false);s.facts.matches[uid(10)]!.scorers=[uid(4)];expect(authorizeMutation(c,s.facts)).toBe(true);
  expect(authorizeMutation({...command(),operation:"assignFixtureScorer",arguments:args.assignFixtureScorer},s.facts)).toBe(false);
});
it("gates creation and standalone matches, separates public and platform access",async()=>{
  expect(authorizeOfflinePlatformAdministration()).toBe(false);
  expect(authorizePublic({exists:true,hidden:false,deleted:false})).toBe(true);
  expect(authorizePublic({exists:true,hidden:true,deleted:false})).toBe(false);
  expect(authorizeMutation({...command(),operation:"createTournament",arguments:args.createTournament},state().facts)).toBe(false);
  await expect(verifier().prepare({...command(),operation:"createManualFixture",arguments:[{...args.createManualFixture[0],tournament_id:null}]},await sign(),state)).rejects.toThrow();
});
it("cloud publishing expiry does not stop local scoring and private evidence cannot authorize commands",async()=>{
  const v=verifier(),s=state(), token=await sign({...claims(),permissions:["publishOutbox","readPrivateChanges","setTournamentPresentation"],entitlement:{local:true,cloudPublishUntil:111}});
  const h=await v.prepareAccess("publishOutbox",token,()=>s);expect(v.revalidateAccess(h,"publishOutbox",s)).toBe(true);
  s.now=111;expect(v.revalidateAccess(h,"publishOutbox",s)).toBe(false);
  expect(v.revalidate(h,command(),s)).toBe(false);await expect(v.prepare(command(),token,()=>s)).resolves.toBeDefined();
  const read=await v.prepareAccess("readPrivateChanges",token,()=>s);s.facts.tournament.owner=uid(99);
  expect(v.revalidateAccess(read,"readPrivateChanges",s)).toBe(false);
});
it("preserves atomic receipts and pending history when authorization changes",async()=>{
  const s=state(),v=verifier(),token=await sign();const raw=new ReferenceAuthority(authority,domain,()=>true,crypto);
  const host=new AuthorizedReference(raw,v,()=>s), c=command(),p=await host.prepare(c,token);
  expect(host.commit(p,"after-commit").status).toBe("indeterminate");const before=raw.inspect();
  expect((await host.recover(c,token))?.status).toBe("committed");expect(host.commit(p).status).toBe("committed");
  s.revokedCapabilities=[uid(5)];expect(host.commit(p)).toMatchObject({code:"denied"});
  await expect(host.recover(c,token)).rejects.toThrow();expect(raw.inspect()).toEqual(before);
  expect(()=>new AuthorizedReference(raw,v,()=>s).commit(p)).toThrow("foreign");
});
it("revocation between preparation and first commit leaves zero artifacts",async()=>{
  const s=state(),raw=new ReferenceAuthority(authority,domain,()=>true,crypto),h=new AuthorizedReference(raw,verifier(),()=>s);
  const p=await h.prepare(command(),await sign());const before=raw.inspect();s.facts.active=false;
  expect(h.commit(p)).toMatchObject({code:"denied"});expect(raw.inspect()).toEqual(before);
});

it("observes time monotonically without deleting work or granting grace",()=>{
  expect(observeOfflineTime(111,105)).toEqual({usable:true,nextHighWater:111});
  expect(observeOfflineTime(104,111)).toEqual({usable:false,nextHighWater:111});
  expect(()=>observeOfflineTime(NaN,111)).toThrow();
});
it("checks time and revocation after asynchronous signature verification",async()=>{
  const v=verifier(),s=state(),token=await sign(); const pending=v.prepare(command(),token,()=>s);
  s.revokedCapabilities=[uid(5)]; await expect(pending).rejects.toThrow();
});
it("rejects protected scoring fields even with a signed score permission",async()=>{
  const v=verifier(),s=state();const c:Command<"applyScoreOperation">={...command(),operation:"applyScoreOperation",arguments:[uid(10),0,{...args.applyScoreOperation[2],patch:{created_by:uid(99)}}],expected:{tournament:0,matches:{[uid(10)]:0}}};
  s.facts.validatedCommand=canonical(c);
  await expect(v.prepare(c,await sign({...claims(),permissions:["score:state"]}),()=>s)).rejects.toThrow();
});
it("renewal preserves capability identity for receipt recovery and cannot revive revoked IDs",async()=>{
  const s=state(),raw=new ReferenceAuthority(authority,domain,()=>true,crypto),v=verifier(),h=new AuthorizedReference(raw,v,()=>s);
  const p=await h.prepare(command(),await sign());h.commit(p);s.now=210;
  await expect(h.recover(command(),await sign())).rejects.toThrow();
  const renewed=await sign({...claims(),iat:205,nbf:205,exp:300});expect((await h.recover(command(),renewed))?.sequence).toBe(1);
  s.revokedCapabilities=[uid(5)];await expect(h.recover(command(),renewed)).rejects.toThrow();
});
it("rejects signing keys from untrusted issuers and incorrect signature bytes",async()=>{
  const other=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);
  const v=new OfflineAuthorizer([{kid:"test",issuer:"test-issuer",key:other.publicKey}],crypto);
  await expect(v.prepare(command(),await sign(),state)).rejects.toThrow("signature");
  expect(()=>new OfflineAuthorizer([{kid:"test",issuer:"test-issuer",key:keys.privateKey}],crypto)).toThrow();
});
it("refuses stale exact-argument approval for cross-tournament nested payloads",async()=>{
  const s=state(),original:Command<"updateGroup">={...command(),operation:"updateGroup",arguments:args.updateGroup};
  s.facts.validatedCommand=canonical(original);
  const altered={...original,arguments:[uid(1),uid(13),{name:"G",team_ids:[uid(999)]}]};
  await expect(verifier().prepare(altered,await sign({...claims(),permissions:["updateGroup"]}),()=>s)).rejects.toThrow();
});
it.each(Object.keys(args).filter(k=>k!=="createTournament") as OperationName[])("authorizes explicitly delegated owner operation %s",async operation=>{
  const s=state(),c={...command(),operation,arguments:args[operation],expected:{tournament:0,matches:{[uid(10)]:0}}} as Command;
  s.facts.validatedCommand=canonical(c);
  const p=operation==="applyScoreOperation"?"score:state":operation;
  await expect(verifier().prepare(c,await sign({...claims(),permissions:[p]}),()=>s)).resolves.toBeDefined();
});
it("checks nested entity membership even when the domain gate is accidentally permissive",async()=>{
  const s=state(),c:Command<"updateGroup">={...command(),operation:"updateGroup",arguments:[uid(1),uid(13),{name:"G",team_ids:[uid(999)]}]};
  s.facts.validatedCommand=canonical(c);s.facts.teams[uid(999)]=uid(99);
  await expect(verifier().prepare(c,await sign({...claims(),permissions:["updateGroup"]}),()=>s)).rejects.toThrow();
});

it.each(["revocation", "expiry", "clock rollback", "installation", "tournament", "epoch", "host freeze"] as const)(
  "rejects %s after receipt hashing has started",
  async change => {
    const s = state();
    const changed: Record<typeof change, () => void> = {
      revocation: () => { s.revokedCapabilities = [uid(5)]; },
      expiry: () => { s.now = 200; },
      "clock rollback": () => { s.now = 104; },
      installation: () => { s.installationId = uid(99); },
      tournament: () => { s.facts.tournament.id = uid(99); },
      epoch: () => { s.authority = {...s.authority,epoch:2}; },
      "host freeze": () => raw.freeze(),
    };
    let pause = false;
    let signalStarted!: () => void;
    let resume!: () => void;
    const started = new Promise<void>(resolve => { signalStarted = resolve; });
    const paused = new Promise<void>(resolve => { resume = resolve; });
    const hashing = {
      subtle: {
        async digest(...args: Parameters<SubtleCrypto["digest"]>) {
          if (pause) {
            signalStarted();
            await paused;
          }
          return crypto.subtle.digest(...args);
        },
      } as SubtleCrypto,
    };
    const raw = new ReferenceAuthority(authority,domain,()=>true,hashing);
    const host = new AuthorizedReference(raw,verifier(),()=>s);
    const token = await sign();
    expect(host.commit(await host.prepare(command(),token)).status).toBe("committed");
    const before = raw.inspect();
    pause = true;
    const recovery = host.recover(command(),token);
    await Promise.race([started,recovery]);
    changed[change]();
    resume();
    await expect(recovery).rejects.toThrow("authorization denied");
    const after = raw.inspect();
    expect(after).toEqual(change === "host freeze"
      ? {...before,authority:{...before.authority,status:"frozen"}}
      : before);
  },
);

it("recovers accepted team deletions without replaying domain validation or creating another event",async()=>{
  const s = state();
  const c: Command<"deleteTeam"> = {...command(),operation:"deleteTeam",arguments:args.deleteTeam};
  s.facts.validatedCommand = canonical(c);
  const token = await sign({...claims(),permissions:["deleteTeam"]});
  const raw = new ReferenceAuthority(authority,{
    deleteTeam: cmd => ({
      status:"committed",result:{id:cmd.arguments[1]},changedMatches:[],
      changes:[{entity:"team",id:cmd.arguments[1],before:null,after:null}],
    }),
  },()=>true,crypto);
  const host = new AuthorizedReference(raw,verifier(),()=>s);
  const prepared = await host.prepare(c,token);
  expect(host.commit(prepared,"after-commit").status).toBe("indeterminate");
  delete s.facts.teams[c.arguments[1]];
  s.facts.argumentsAllowed = false;
  const before = raw.inspect();
  const recovered = await host.recover(c,token);
  expect(recovered).toMatchObject({status:"committed",result:{id:c.arguments[1]},sequence:1});
  expect(host.commit(prepared)).toEqual(recovered);
  expect(host.commit(await host.prepare(c,token))).toEqual(recovered);

  const changed: Command<"deleteTeam"> = {...c,arguments:[uid(1),uid(12)]};
  await expect(host.recover(changed,token)).rejects.toThrow("id-reuse");
  expect(host.commit(await host.prepare(changed,token))).toMatchObject({code:"id-reuse"});

  const absent = {...c,operationId:uid(99),expected:{tournament:1,matches:{}}};
  s.facts.argumentsAllowed = true;
  s.facts.validatedCommand = canonical(absent);
  expect(await host.recover(absent,token)).toBeNull();
  expect(host.commit(await host.prepare(absent,token))).toMatchObject({code:"denied"});

  s.now = 210;
  await expect(host.recover(c,token)).rejects.toThrow("authorization denied");
  const renewed = await sign({...claims(),permissions:["deleteTeam"],iat:205,nbf:205,exp:300});
  expect(await host.recover(c,renewed)).toEqual(recovered);
  const retry = await host.prepare(c,renewed);
  s.facts.tournament.owner = uid(99);
  await expect(host.recover(c,renewed)).rejects.toThrow("authorization denied");
  expect(host.commit(retry)).toMatchObject({code:"denied"});
  expect(raw.inspect()).toEqual(before);
});

it("allows exact deleted-fixture recovery for the retained match owner only within the original scope",async()=>{
  const s = state();
  s.facts.tournament.owner = uid(99);
  const c: Command<"deleteScheduledFixture"> = {
    ...command(),operation:"deleteScheduledFixture",arguments:args.deleteScheduledFixture,
    expected:{tournament:0,matches:{[uid(10)]:0}},
  };
  s.facts.validatedCommand = canonical(c);
  const token = await sign({...claims(),matches:[uid(10)],permissions:["deleteScheduledFixture"]});
  const raw = new ReferenceAuthority(authority,{
    deleteScheduledFixture: cmd => ({
      status:"committed",result:undefined,changedMatches:[],
      changes:[{entity:"match",id:cmd.arguments[0],before:null,after:null}],
    }),
  },()=>true,crypto);
  raw.seedMatches({[uid(10)]:0});
  const host = new AuthorizedReference(raw,verifier(),()=>s);
  const original = host.commit(await host.prepare(c,token));
  expect(original.status).toBe("committed");
  const before = raw.inspect();
  delete s.facts.matches[uid(10)];
  s.facts.argumentsAllowed = false;
  await expect(host.recover(c,token)).rejects.toThrow("authorization denied");
  s.facts.deletedMatchOwners = {[uid(10)]:{tournamentId:uid(1),owner:uid(4)}};
  expect(await host.recover(c,token)).toEqual(original);
  expect(host.commit(await host.prepare(c,token))).toEqual(original);
  s.facts.deletedMatchOwners[uid(10)]!.tournamentId = uid(99);
  await expect(host.recover(c,token)).rejects.toThrow("authorization denied");
  expect(raw.inspect()).toEqual(before);
});

it("never admits recovery evidence to the mutation path, even for a valid executable command",async()=>{
  const v = verifier();
  const s = state();
  const c = command();
  const token = await sign();
  const recovery = await v.prepareRecovery(c,token,()=>s);
  expect(v.revalidateReceipt(recovery,c,s)).toBe(true);
  expect(v.revalidate(recovery,c,s)).toBe(false);
  expect(v.revalidateReceipt(recovery,command({operationId:uid(99)}),s)).toBe(false);
  expect(v.revalidateReceipt({...recovery},c,s)).toBe(false);
  expect(verifier().revalidateReceipt(recovery,c,s)).toBe(false);
});
