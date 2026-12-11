import { afterEach, describe, expect, it } from "vitest";
import { parseEvent, type Command, type AuthorityState } from "../lib/protocol/protocol";
import type { ReferenceAuthority, Domain, Fault, Prepared } from "./protocol-reference";
import { uid } from "./protocol-ids";
export { uid } from "./protocol-ids";
export const authority:AuthorityState = {tournamentId:uid(1),authority:{hostId:uid(2),epoch:1,mode:"mobile"},status:"active",sequence:0,revision:0};
export const command = (overrides:Partial<Command<"setTournamentPresentation">> = {}):Command<"setTournamentPresentation"> => ({protocolVersion:1,domainVersion:1,operationId:uid(3),actorSubject:uid(4),installationId:uid(2),capabilityId:uid(5),tournamentId:uid(1),authority:authority.authority,expected:{tournament:0,matches:{}},operation:"setTournamentPresentation",arguments:[uid(1),true,8],...overrides});
// Synthetic raw setting only; deliberately no parallel cricket implementation.
export const domain:Domain = { setTournamentPresentation: (c, raw) => ({
  status:"committed",result:undefined,changedMatches:[],changes:[{entity:"presentation",id:c.tournamentId,before:raw[JSON.stringify(["presentation",c.tournamentId])] ?? null,after:{playing:c.arguments[1],seconds:c.arguments[2]}}],
}) };
export type ConformanceHost = {
  prepare: (command: Command) => Promise<Prepared<Command["operation"]>>;
  recover: (command: Command) => ReturnType<ReferenceAuthority["recover"]>;
  commit: (...args:Parameters<ReferenceAuthority["commit"]>) => ReturnType<ReferenceAuthority["commit"]> | Promise<ReturnType<ReferenceAuthority["commit"]>>;
  inspect: () => ReturnType<ReferenceAuthority["inspect"]> | Promise<ReturnType<ReferenceAuthority["inspect"]>>;
  freeze: () => void | Promise<void>;
  close?: () => void | Promise<void>;
  // Release when both requests arrive before acceptance/locking, not while
  // holding a database lock. Real adapters own the transaction scheduling.
  armConcurrentCommits?: (participants:number) => void | Promise<void>;
};
/** Reusable acceptance obligations. A future adapter test fixture must implement
 * the fault points with real transactions, not substitute this model. */
export function acceptanceConformance(name:string, factory:(authorized?:(c:Command)=>boolean)=>ConformanceHost | Promise<ConformanceHost>,
  options: {sessionBound?: boolean} = {}) {
  describe(name,()=>{
    const hosts:ConformanceHost[]=[];
    async function create(authorized?:(c:Command)=>boolean) {
      const h=await factory(authorized); hosts.push(h); return h;
    }
    afterEach(async()=>{await Promise.all(hosts.splice(0).map(h=>h.close?.()));});
    it("commits state, receipt, event and outbox together without a publisher",async()=>{
      const h=await create(); const result=await h.commit(await h.prepare(command()));
      expect(result.status).toBe("committed"); const s=await h.inspect();
      expect(s.events).toEqual(s.outbox); expect(s.events).toHaveLength(1);
      expect(Object.keys(s.receipts)).toHaveLength(1); expect(Object.keys(s.raw)).toHaveLength(1);
      expect(s.revisions.tournament).toBe(1);
      await expect(parseEvent(s.events[0])).resolves.toMatchObject({receipt:{sequence:1}});
    });
    it("returns the original accepted receipt on identical retries",async()=>{
      const h=await create(); const first=await h.commit(await h.prepare(command())); const before=await h.inspect();
      expect(await h.commit(await h.prepare(command()))).toEqual(first); expect(await h.inspect()).toEqual(before);
    });
    it.each(["actorSubject","installationId","capabilityId"] as const)("binds retries to %s",async field=>{
      const h=await create(); await h.commit(await h.prepare(command()));
      const result=await h.commit(await h.prepare(command({[field]:uid(99)})));
      expect(result).toMatchObject({status:"rejected",code:options.sessionBound && field !== "capabilityId" ? "denied" : "id-reuse"});
    });
    it("rejects changed payload under the same ID",async()=>{
      const h=await create(); await h.commit(await h.prepare(command()));
      expect(await h.commit(await h.prepare(command({arguments:[uid(1),false,9]})))).toMatchObject({code:"id-reuse"});
    });
    it("allows only one competing base revision",async()=>{
      const h=await create(); const [a,b]=await Promise.all([h.prepare(command()),h.prepare(command({operationId:uid(9)}))]);
      expect((await h.commit(a)).status).toBe("committed"); expect(await h.commit(b)).toMatchObject({code:"conflict"});
      expect((await h.inspect()).events).toHaveLength(1);
    });
    it("accepts exactly one overlapping commit with no partial artifacts",async()=>{
      const h=await create(); const commands=[command(),command({operationId:uid(9)})];
      const prepared=await Promise.all(commands.map(c=>h.prepare(c)));
      await h.armConcurrentCommits?.(2);
      const outcomes=await Promise.all(prepared.map(p=>Promise.resolve().then(()=>h.commit(p))));
      expect(outcomes.filter(o=>o.status==="committed")).toHaveLength(1);
      expect(outcomes.filter(o=>o.status==="rejected")).toEqual([expect.objectContaining({code:"conflict"})]);
      const s=await h.inspect(); expect(s.events).toHaveLength(1); expect(s.outbox).toEqual(s.events);
      expect(Object.keys(s.receipts)).toHaveLength(1); expect(Object.keys(s.raw)).toHaveLength(1);
      expect(s.revisions.tournament).toBe(1); expect(s.authority.sequence).toBe(1);
      await expect(parseEvent(s.events[0])).resolves.toMatchObject({receipt:{sequence:1}});
      for(let i=0;i<2;i++) expect(await h.recover(commands[i]!)).toEqual(outcomes[i]!.status==="committed"?outcomes[i]:null);
    });
    it.each(["state","revisions","receipt","event","outbox"] as Fault[])("rolls back at %s",async fault=>{
      const h=await create(); const before=await h.inspect(); const p=await h.prepare(command());
      expect(await h.commit(p,fault)).toMatchObject({status:"rejected",code:"rollback"});
      expect(await h.inspect()).toEqual(before); expect(await h.recover(command())).toBeNull();
      expect((await h.commit(p)).status).toBe("committed");
    });
    it("recovers an unknown completion without accepting twice",async()=>{
      const h=await create(); const p=await h.prepare(command());
      expect(await h.commit(p,"after-commit")).toEqual({status:"indeterminate",operation:"setTournamentPresentation"});
      const original=await h.recover(command()); expect(original?.status).toBe("committed");
      expect(await h.commit(p)).toEqual(original); expect((await h.inspect()).outbox).toHaveLength(1);
    });
    it("rechecks policy after preparation and before recovery",async()=>{
      let allowed=true; const h=await create(()=>allowed); const p=await h.prepare(command()); allowed=false;
      expect(await h.commit(p)).toMatchObject({code:"denied"}); expect((await h.inspect()).events).toHaveLength(0);
      await expect(h.recover(command())).rejects.toThrow("denied");
    });
    it("rejects foreign preparation handles",async()=>{
      const a=await create(),b=await create();
      await expect(Promise.resolve().then(()=>b.commit({operation:"setTournamentPresentation"}))).rejects.toThrow();
      const p=await a.prepare(command()); await expect(Promise.resolve().then(()=>b.commit(p))).rejects.toThrow("foreign");
    });
    it("binds immutable input and detached recovery output",async()=>{
      const h=await create(); const c=command(); const p=await h.prepare(c); c.arguments[1]=false;
      expect((await h.commit(p)).status).toBe("committed");
      const r=await h.recover(command()); if(r)r.revisions.tournament=99;
      expect((await h.recover(command()))?.revisions.tournament).toBe(1);
    });
    it("rejects wrong authority and a freeze after preparation",async()=>{
      const h=await create(); const p=await h.prepare(command()); await h.freeze(); expect(await h.commit(p)).toMatchObject({code:"authority"});
      const other=await create(); expect(await other.commit(await other.prepare(command({authority:{...authority.authority,epoch:2}})))).toMatchObject({code:"authority"});
    });
  });
}
