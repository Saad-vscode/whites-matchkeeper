import { expect, expectTypeOf, it } from "vitest";
import { webcrypto, createHash } from "node:crypto";
import { canonical, hash } from "./canonical";
import { bindCommand, parseCommand, parseEvent, classifyEvent, transfer, type Command, type Receipt, type Outcome } from "./protocol";
import { ReferenceAuthority, type Domain } from "../../test/protocol-reference";
import { acceptanceConformance, command, authority, domain, uid } from "../../test/protocol-conformance";
const crypto = webcrypto as unknown as Crypto;
acceptanceConformance("in-memory acceptance model (not database certification)", authorized => new ReferenceAuthority(authority,domain,authorized ?? (()=>true),crypto));
it("canonicalizes nested keys without reordering arrays",async()=>{
  const a={z:[2,1],a:{"10":1,"2":2,b:"�"}}, b={a:{b:"�","2":2,"10":1},z:[2,1]};
  expect(canonical(a)).toBe('{"a":{"10":1,"2":2,"b":"�"},"z":[2,1]}');
  expect(await hash(a,crypto)).toBe(await hash(b,crypto));
  expect(await hash(a,crypto)).toBe(createHash("sha256").update(canonical(a),"utf8").digest("hex"));
  expect(await hash(a,crypto)).not.toBe(await hash({...a,z:[1,2]},crypto));
});
it.each([undefined,NaN,Infinity,-Infinity,-0,1n,()=>0,Symbol("x"),new Date(),new Map(),new Set(),new Uint8Array(2),"\ud800","\udc00",[,1],{a:undefined}])("rejects unsupported canonical input %#",value=>{expect(()=>canonical(value)).toThrow();});
it("rejects cycles, hidden data, accessors and symbol keys without invoking getters",()=>{
  const cycle:unknown[]=[];cycle.push(cycle);expect(()=>canonical(cycle)).toThrow();
  let read=false;const o={get a(){read=true;return 1;}};expect(()=>canonical(o)).toThrow();expect(read).toBe(false);
  expect(()=>canonical(Object.defineProperty({},"secret",{value:1}))).toThrow();expect(()=>canonical({[Symbol()]:1})).toThrow();
});
it("enforces depth and byte bounds",()=>{
  let value:unknown=null;for(let n=0;n<66;n++)value=[value];expect(()=>canonical(value)).toThrow();
  expect(()=>canonical("x".repeat(1048576))).toThrow();
});
it("uses a stable SHA-256 golden vector",async()=>{
  expect(await hash({},crypto)).toBe("44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a");
});
it.each([{protocolVersion:2},{domainVersion:2},{operation:"unknown"},{operationId:"bad"},{expected:{tournament:-1,matches:{}}},{authority:{...authority.authority,epoch:0}},{extra:true},{arguments:[uid(1),"yes",8]},{arguments:[uid(8),true,8]}])("rejects malformed/unsupported commands %#",patch=>{expect(()=>parseCommand({...command(),...patch})).toThrow();});
it("binds equivalent commands identically and detaches the source",async()=>{
  const c=command();const b=await bindCommand(c,crypto);expect(b.payloadHash).toBe((await bindCommand({...c},crypto)).payloadHash);
  c.arguments[1]=false;expect(b.command.arguments[1]).toBe(true);expect((await bindCommand(c,crypto)).payloadHash).not.toBe(b.payloadHash);
});
it("preserves typed results and no-change zero",()=>{
  expectTypeOf<Receipt<"syncPlayoffs">["result"]>().toEqualTypeOf<number>();
  expectTypeOf<Receipt<"createTournament">["result"]>().toEqualTypeOf<{id:string}>();
  function compileOnly(){
    // @ts-expect-error No-change never implies nonzero progression.
    const bad:Outcome<"syncPlayoffs">={status:"no-change",operation:"syncPlayoffs",result:1};
    // @ts-expect-error Operation-specific command tuples are correlated.
    const wrong:Command<"deleteScheduledFixture">={...command(),operation:"deleteScheduledFixture",arguments:["a",true,8]};
    return [bad,wrong];
  }
  expect(typeof compileOnly).toBe("function");
});
it("validates accepted event binding, deterministic duplicates and gaps",async()=>{
  const h=new ReferenceAuthority(authority,domain,()=>true,crypto);h.commit(await h.prepare(command()));
  const wire=h.inspect().events[0];const e=await parseEvent(wire,crypto);expect(e.receipt.result).toBeUndefined();
  const cursor={tournamentId:uid(1),authority:authority.authority,sequence:0,revision:0};
  expect(await classifyEvent(wire,cursor,null,crypto)).toBe("next");
  expect(await classifyEvent(wire,{...cursor,sequence:1,revision:1},await hash(wire,crypto),crypto)).toBe("duplicate");
  await expect(classifyEvent(wire,{...cursor,sequence:1},null,crypto)).rejects.toThrow("history");
  const bad=JSON.parse(JSON.stringify(wire));bad.receipt.sequence=2;
  await expect(classifyEvent(bad,cursor,null,crypto)).rejects.toThrow("gap");
  bad.receipt.payloadHash="0".repeat(64);await expect(parseEvent(bad,crypto)).rejects.toThrow("binding");
  await expect(classifyEvent(wire,{...cursor,authority:{...authority.authority,epoch:2}},null,crypto)).rejects.toThrow("authority");
});
it("cooperative transfer requires frozen source and exact verified cutoff",()=>{
  const target={...authority.authority,hostId:uid(9),epoch:2};const checkpoint={sequence:0,revision:0,verifiedComplete:true};
  expect(()=>transfer(authority,target,checkpoint)).toThrow();
  expect(()=>transfer({...authority,status:"frozen"},target,{...checkpoint,sequence:1})).toThrow();
  expect(()=>transfer({...authority,status:"frozen"},{...target,epoch:1},checkpoint)).toThrow();
  const result=transfer({...authority,status:"frozen"},target,checkpoint);
  expect(result.source.status).toBe("surrendered");expect(result.destination.status).toBe("active");expect(authority.status).toBe("active");
});
import { args, results, playoffContext } from "../../test/protocol-fixtures";
import { encodeResult, decodeResult } from "./shapes";
import type { OperationName } from "../authority-foundation-contracts";
it.each(Object.keys(args) as OperationName[])("round-trips %s arguments/results and rejects malformed tuples",operation=>{
  const c={...command(),operation,arguments:args[operation],expected:{tournament:0,matches:{[uid(10)]:0}}};
  expect(parseCommand(c).arguments).toEqual(args[operation]);
  expect(decodeResult(operation,encodeResult(operation,results[operation]))).toEqual(results[operation]);
  expect(()=>parseCommand({...c,arguments:[null]})).toThrow();
  expect(()=>parseCommand({...c,arguments:[...args[operation],null]})).toThrow();
});
it("rejects nested malformed payloads, missing match revisions and identity substitutions",()=>{
  expect(()=>parseCommand({...command(),operation:"syncPlayoffs",arguments:[{...playoffContext,tournament:{...playoffContext.tournament,overs:"10"}}]})).toThrow();
  const score={...command(),operation:"applyScoreOperation",arguments:args.applyScoreOperation};
  expect(()=>parseCommand(score)).toThrow("match revision");
  expect(()=>parseCommand({...score,expected:{tournament:0,matches:{[uid(10)]:1}}})).toThrow("binding");
  expect(()=>parseCommand({...score,operationId:uid(99),expected:{tournament:0,matches:{[uid(10)]:0}}})).toThrow("identity");
});
it("no-change retries produce no durable artifacts and stop at a changed revision",async()=>{
  const noop:Domain = {syncPlayoffs: () => ({status:"no-change",result:0})};
  const h=new ReferenceAuthority(authority,noop,()=>true,crypto);
  const c:Command<"syncPlayoffs">={...command(),operation:"syncPlayoffs",arguments:[playoffContext]};
  const before=h.inspect();const p=await h.prepare(c);
  expect(h.commit(p)).toEqual({status:"no-change",operation:"syncPlayoffs",result:0});
  expect(h.commit(p)).toEqual({status:"no-change",operation:"syncPlayoffs",result:0});
  expect(h.inspect()).toEqual(before);expect(await h.recover(c)).toBeNull();
  h.freeze();expect(h.commit(p)).toMatchObject({code:"authority"});
});
it("gates creation rather than silently map a cloud-generated ID",async()=>{
  const h=new ReferenceAuthority(authority,domain,()=>true,crypto);
  const c:Command<"createTournament">={...command(),operation:"createTournament",arguments:args.createTournament};
  expect(h.commit(await h.prepare(c))).toMatchObject({code:"gated"});expect(h.inspect().events).toHaveLength(0);
});
it("rejects standalone manual fixtures at the protocol boundary",()=>{
  expect(()=>parseCommand({...command(),operation:"createManualFixture",arguments:[{...args.createManualFixture[0],tournament_id:null}]})).toThrow("standalone");
});
it("replays a deterministic sequence without losing events or duplicating receipts",async()=>{
  async function run(){const h=new ReferenceAuthority(authority,domain,()=>true,crypto);for(let i=0;i<5;i++){const c=command({operationId:uid(30+i),expected:{tournament:i,matches:{}},arguments:[uid(1),i%2===0,8]});const p=await h.prepare(c);expect(h.commit(p).status).toBe("committed");h.commit(p);}return h.inspect();}
  const first=await run();expect(first).toEqual(await run());expect(first.events).toHaveLength(5);expect(first.outbox).toEqual(first.events);
  expect(Object.keys(first.receipts)).toHaveLength(5);
});
it("no-change retries cannot bypass a changed tournament read-set",async()=>{
  const h=new ReferenceAuthority(authority,{...domain,syncPlayoffs:()=>({status:"no-change",result:0})},()=>true,crypto);
  const c:Command<"syncPlayoffs">={...command(),operation:"syncPlayoffs",arguments:[playoffContext],operationId:uid(60)};
  const p=await h.prepare(c);expect(h.commit(p).status).toBe("no-change");
  h.commit(await h.prepare(command()));expect(h.commit(p)).toMatchObject({code:"conflict"});
});
it("checks match read revisions and increments only declared written matches",async()=>{
  const h=new ReferenceAuthority(authority,{editScheduledFixture:c=>({status:"committed",result:undefined,changedMatches:[c.arguments[0]],changes:[{entity:"fixture",id:c.arguments[0],before:null,after:{venue:"test"}}]})},()=>true,crypto);
  h.seedMatches({[uid(10)]:0});
  const c:Command<"editScheduledFixture">={...command(),operation:"editScheduledFixture",arguments:args.editScheduledFixture,expected:{tournament:0,matches:{[uid(10)]:0}}};
  const p=await h.prepare(c);h.seedMatches({[uid(10)]:1});expect(h.commit(p)).toMatchObject({code:"conflict"});
  h.seedMatches({[uid(10)]:0});expect(h.commit(p).status).toBe("committed");expect(h.inspect().revisions.matches[uid(10)]).toBe(1);
});
it("detaches preparation identity before hashing can yield",async()=>{
  const h=new ReferenceAuthority(authority,domain,()=>true,crypto);const c=command();const pending=h.prepare(c);
  c.arguments[1]=false;c.operationId=uid(99);
  const p=await pending;h.commit(p);expect(await h.recover(command())).not.toBeNull();
});
it("keeps rejected and uncertain outcomes free of acceptance data",()=>{
  function check(o:Outcome<"setTournamentPresentation">){if(o.status!=="committed"){
    // @ts-expect-error Non-acceptance does not expose a sequence.
    void o.sequence;
    // @ts-expect-error Non-acceptance does not expose a business result.
    void o.result;
  }}
  expect(typeof check).toBe("function");
});
it("rejects changed event contents at an already applied sequence",async()=>{
  const h=new ReferenceAuthority(authority,domain,()=>true,crypto);h.commit(await h.prepare(command()));
  const original=h.inspect().events[0];const changed=JSON.parse(JSON.stringify(original));changed.changes[0].after.seconds=10;
  await expect(classifyEvent(changed,{tournamentId:uid(1),authority:authority.authority,sequence:1,revision:1},await hash(original,crypto),crypto)).rejects.toThrow("duplicate");
});
