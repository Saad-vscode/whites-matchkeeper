import { expect, it } from "vitest";
import { webcrypto } from "node:crypto";
import { ReferenceAuthority, type Domain } from "../../test/protocol-reference";
import { acceptanceConformance, authority, command, domain, uid, type ConformanceHost } from "../../test/protocol-conformance";
import { classifyEvent, parseEvent, parseCommand, type Command, type RawChange } from "./protocol";
import { encodeResult } from "./shapes";
import { match, playoffContext } from "../../test/protocol-fixtures";
import type { Delivery } from "../cricket/engine";
import type { ScoreOperation } from "../cricket/scoring-types";
import type { PlayoffContext, PlayoffDraw } from "../cricket/playoffs";
const crypto=webcrypto as unknown as Crypto;

it.each(["extra", "entity", "bytes", "combined-bytes", "depth", "nodes", "receipt"])("rolls back invalid prospective %s completely",async kind=>{
  let after:unknown=true;
  if(kind==="bytes") after="x".repeat(1048576);
  if(kind==="combined-bytes") after="x".repeat(600000);
  if(kind==="depth") { after=null; for(let i=0;i<64;i++) after=[after]; }
  if(kind==="nodes") after=Array.from({length:51000},()=>null);
  const change={entity:"presentation",id:uid(1),before:null,after,...(kind==="extra"?{extra:true}:{}),...(kind==="entity"?{entity:2}:{})};
  // Node limit is exceeded by two individually permitted changes in one event.
  const changes=(kind==="nodes"||kind==="combined-bytes")?[change,{...change,id:uid(2)}]:[change];
  const h=new ReferenceAuthority(authority,{setTournamentPresentation:()=>({status:"committed",result:kind==="receipt"?true:undefined,changedMatches:[],changes})} as unknown as Domain,()=>true,crypto);
  const before=h.inspect(); expect(h.commit(await h.prepare(command()))).toMatchObject({status:"rejected"});
  expect(h.inspect()).toEqual(before); expect(await h.recover(command())).toBeNull();
});

it("keeps aggregate history over one MiB usable for commits recovery and replay",async()=>{
  const h=new ReferenceAuthority(authority,{setTournamentPresentation:c=>({status:"committed",result:undefined,changedMatches:[],changes:[{entity:"presentation",id:c.operationId,before:null,after:"x".repeat(400000)}]})},()=>true,crypto);
  const commands=[];
  for(let i=0;i<4;i++) {
    const c=command({operationId:uid(100+i),expected:{tournament:i,matches:{}}}); commands.push(c);
    expect(h.commit(await h.prepare(c)).status).toBe("committed");
  }
  const state=h.inspect(); expect(JSON.stringify(state).length).toBeGreaterThan(1048576);
  expect(state.events).toHaveLength(4); expect(state.outbox).toEqual(state.events);
  for(let i=0;i<4;i++) {
    expect((await h.recover(commands[i]!))?.sequence).toBe(i+1);
    expect(await classifyEvent(state.events[i],{tournamentId:uid(1),authority:authority.authority,sequence:i,revision:i},null,crypto)).toBe("next");
  }
});

// Asynchronous scheduling fixture tests harness lifecycle/barrier support only;
// the underlying synchronous model is NOT evidence of database isolation.
acceptanceConformance("asynchronous reference fixture (not database certification)",async authorized=>{
  await Promise.resolve(); const h=new ReferenceAuthority(authority,domain,authorized??(()=>true),crypto);
  let arrivals=0,needed=0,release:(()=>void)|undefined,gate:Promise<void>|undefined,closed=false;
  return {
    prepare:h.prepare.bind(h),recover:h.recover.bind(h),inspect:async()=>h.inspect(),freeze:async()=>h.freeze(),
    armConcurrentCommits:async n=>{needed=n; gate=new Promise<void>(resolve=>{release=resolve;});},
    commit:async(p,f)=>{expect(closed).toBe(false); if(gate){const waiting=gate;if(++arrivals===needed){gate=undefined;release!();}await waiting;}return h.commit(p,f);},
    close:async()=>{await Promise.resolve();closed=true;expect(gate).toBeUndefined();},
  } satisfies ConformanceHost;
});

const delivery:Delivery={id:uid(50),innings:1,seq:1,striker:"Asha",non_striker:"Bea",bowler:"Cara",runs_bat:2,extra_type:"none",extras:0,wicket:{kind:"run_out",playerOut:"Bea",fielder:"Dina",runOutType:"assisted",assistedBy:"Eva"}};
it.each(["ball","edit","undo"] as const)("round-trips realistic %s command result and event",async kind=>{
  const op:ScoreOperation={id:uid(3),kind,delivery:kind==="undo"?null:delivery,patch:{live:{innings:1,striker:"Asha",nonStriker:null,bowler:"Cara"}},reason:kind==="edit"?"Correct runs and assisted run out":""};
  const c:Command<"applyScoreOperation">={...command(),operation:"applyScoreOperation",expected:{tournament:0,matches:{[uid(10)]:0}},arguments:[uid(10),0,op]};
  const result={match:{...match,score_revision:1,team_a_players:["Asha","Bea"],team_b_players:["Cara","Dina","Eva"],live:op.patch.live!},deliveries:kind==="undo"?[]:[delivery]};
  expect(parseCommand(c).arguments).toEqual(c.arguments); expect(encodeResult("applyScoreOperation",result)).toEqual(result);
  const changes:RawChange[]=[{entity:"delivery",id:delivery.id,before:null,after:JSON.parse(JSON.stringify(delivery))}];
  const h=new ReferenceAuthority(authority,{applyScoreOperation:()=>({status:"committed",result,changes,changedMatches:[uid(10)]})},()=>true,crypto);h.seedMatches({[uid(10)]:0});
  expect(h.commit(await h.prepare(c)).status).toBe("committed");
  expect((await parseEvent(h.inspect().events[0],crypto)).receipt.result).toEqual(result);
});
it("accepts optional omitted and nullable wicket fields and nonempty playoff history",()=>{
  const history:Delivery[]=[delivery,{...delivery,id:uid(51),seq:2,wicket:{kind:"bowled",playerOut:"Asha"}},{...delivery,id:uid(52),seq:3,wicket:{kind:"caught",playerOut:"Bea",fielder:null,assistedBy:null}}];
  const draw:PlayoffDraw={format:"single",seeds:[uid(11),uid(12)],nodes:[{id:"semi",title:"Semi",round:1,a:{team:uid(11)},b:null},{id:"final",title:"Final",round:2,a:{from:"semi",result:"winner"},b:{team:uid(12)}}],decisions:{final:{team:uid(11),reason:"Drawn lots",revision:1}}};
  const context:PlayoffContext={...playoffContext,matches:[match],deliveries:history.map(d=>({...d,match_id:match.id})),playoff:{tournament_id:uid(1),draw,approved:true,revision:1},teams:[{id:uid(11),tournament_id:uid(1),created_at:"2026-01-01",name:"A",short_name:null,color:"red",logo_url:null,players:["Asha","Bea"],captain:"Asha",vice_captain:null}],groups:[{id:uid(13),tournament_id:uid(1),created_at:"2026-01-01",name:"Group A",team_ids:[uid(11),uid(12)]}]};
  expect(parseCommand({...command(),operation:"syncPlayoffs",arguments:[context]}).arguments).toEqual([context]);
  expect(parseCommand({...command(),operation:"savePlayoffDraw",arguments:[uid(1),draw,true,"token"]}).arguments).toEqual([uid(1),draw,true,"token"]);
  expect(()=>parseCommand({...command(),operation:"syncPlayoffs",arguments:[{...context,deliveries:[{...context.deliveries[0],wicket:{kind:"run_out",playerOut:"Bea",runOutType:null}}]}]})).toThrow();
});
