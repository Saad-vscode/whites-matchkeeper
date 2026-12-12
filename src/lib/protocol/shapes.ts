import type { OperationName, OperationResults } from "../authority-foundation-contracts";
import type { ProtocolArguments } from "./protocol";
import { canonical } from "./canonical";
// Wire shape validation only. Authorization, membership, legal cricket transitions
// and allowed scoring patch fields still require trusted domain/policy validation.
export type Check = (v: unknown) => boolean;
export const str: Check = v => typeof v === "string";
export const bool: Check = v => typeof v === "boolean";
export const num: Check = v => typeof v === "number" && Number.isFinite(v);
export const revision: Check = v => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
export const uuid: Check = v => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
export const nullable = (c: Check): Check => v => v === null || c(v);
export const list = (c: Check): Check => v => Array.isArray(v) && v.every(c);
export const choice = (...values: unknown[]): Check => v => values.includes(v);
export const json: Check = v => { try { canonical(v); return true; } catch { return false; } };
export const record = (c: Check): Check => v => !!v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every(c);
export function object(required: Record<string, Check>, optional: Record<string, Check> = {}): Check {
  return v => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return false;
    const o = v as Record<string, unknown>;
    return Object.entries(required).every(([k, c]) => Object.hasOwn(o, k) && c(o[k])) &&
      Object.keys(o).every(k => Object.hasOwn(required, k) || (Object.hasOwn(optional, k) && optional[k]!(o[k])));
  };
}
const tuple = (...checks: Check[]): Check => v => Array.isArray(v) && v.length === checks.length && checks.every((c, i) => c(v[i]));
const ns = nullable(str), ids = list(str), strings = list(str);
const configuration = { name:str, short_name:ns, primary_color:str, accent_color:str, logo_url:ns, overs:num, balls_per_over:num, players_per_team:num, rules:json, points_win:num, points_tie:num, points_loss:num };
const details = { points_no_result:num, location:ns, description:ns, start_date:ns, end_date:ns, competition_format:str, ranking_rule:str };
const teamFields = { name:str, short_name:ns, color:str, logo_url:ns, players:strings, captain:ns, vice_captain:ns };
export const tournament = object({ ...configuration, ...details, id:str, created_at:str, created_by:str, platform_archived:bool, platform_deleted_at:ns, platform_disabled:bool, platform_hidden:bool });
export const team = object({ ...teamFields, id:str, tournament_id:str, created_at:str });
export const group = object({ id:str, tournament_id:str, created_at:str, name:str, team_ids:ids });
const matchFields = {
  balls_per_over:num, created_at:str, created_by:str, id:str, live:json, match_date:ns,
  name:str, overs:num, platform_archived:bool, platform_deleted_at:ns, platform_disabled:bool,
  platform_hidden:bool, players_per_team:num, result:ns, rules:json, scheduled_time:ns,
  score_revision:revision, status:str, team_a:str, team_a_id:ns, team_a_players:strings,
  team_b:str, team_b_id:ns, team_b_players:strings, tie_break_toss_winner:ns,
  toss_decision:ns, toss_winner:ns, tournament_id:ns, updated_at:str, venue:ns,
};
export const match = object(matchFields);
const wicket = object({ kind:choice("bowled","caught","lbw","stumped","hit_wicket","run_out","retired_out","retired_hurt","obstructing"), playerOut:str }, { fielder:ns, runOutType:choice("direct","assisted"), assistedBy:ns });
const deliveryFields = { id:str, innings:choice(1,2,3,4), seq:revision, striker:str, non_striker:str, bowler:str, runs_bat:num, extra_type:choice("none","wide","noball","bye","legbye","penalty"), extras:num, wicket:nullable(wicket) };
export const delivery = object(deliveryFields);
const slot: Check = v => v === null || object({team:str})(v) || object({from:str,result:choice("winner","loser")})(v);
const draw = object({ format:choice("ipl","single"), seeds:strings, nodes:list(object({id:str,title:str,round:revision,a:slot,b:slot})), decisions:record(object({team:str,reason:str,revision})) });
export const playoff = object({tournament_id:str,draw,approved:bool,revision});
const context = object({ tournament, teams:list(team), groups:list(group), matches:list(match), deliveries:list(object({...deliveryFields,match_id:str})), playoff:nullable(playoff), token:str });
const fixture = object({ token:str, group:object({id:str,name:str,team_ids:ids}), tournament:object({id:str,players_per_team:num}), teams:list(object({id:str,name:str,players:strings})), matches:list(object({id:str,team_a_id:ns,team_b_id:ns,status:str,rules:json})) });
const manual = object({ created_by:str,tournament_id:ns,team_a_id:ns,team_b_id:ns,name:str,team_a:str,team_b:str,team_a_players:strings,team_b_players:strings,players_per_team:num,overs:num,balls_per_over:num,rules:json,match_date:ns,scheduled_time:ns,venue:ns });
const score = object({id:uuid,kind:choice("ball","undo","edit","state"),delivery:nullable(delivery),patch:object({},matchFields),reason:str});
export const argumentsChecks = {
  createTournament:tuple(object({...configuration,created_by:str},details)),
  updateTournamentConfiguration:tuple(str,object(configuration,details)),
  createTeam:tuple(object({...teamFields,tournament_id:str})), updateTeam:tuple(str,str,object(teamFields)), deleteTeam:tuple(str,str),
  createGroup:tuple(object({tournament_id:str,name:str,team_ids:ids})), updateGroup:tuple(str,str,object({name:str,team_ids:ids})), deleteGroup:tuple(str,str),
  createManualFixture:tuple(manual), editScheduledFixture:tuple(str,revision,object({match_date:ns,scheduled_time:ns,venue:ns})), deleteScheduledFixture:tuple(str), assignFixtureScorer:tuple(str,str),
  saveGeneratedFixtures:tuple(fixture,choice("round_robin","equal"),num,list(tuple(str,str)),uuid),
  savePlayoffDraw:tuple(str,draw,bool,str), decidePlayoffTie:tuple(str,str,str,str,str), syncPlayoffs:(v: unknown) => tuple(object({tournamentId:uuid,revision}))(v) || tuple(context)(v),
  publishMatchAward:tuple(str,revision), setTournamentPresentation:tuple(str,bool,num), applyScoreOperation:tuple(str,revision,score),
} satisfies Record<OperationName, Check>;
const idResult = object({id:str});
// Void is encoded as null on the wire, and decoded back to undefined.
export const voidOperations = new Set<OperationName>(["editScheduledFixture","deleteScheduledFixture","assignFixtureScorer","savePlayoffDraw","decidePlayoffTie","setTournamentPresentation"]);
export const resultChecks = {
  createTournament:idResult, updateTournamentConfiguration:idResult, createTeam:idResult, updateTeam:idResult, deleteTeam:idResult,
  createGroup:str, updateGroup:str, deleteGroup:idResult, createManualFixture:idResult,
  editScheduledFixture:choice(null), deleteScheduledFixture:choice(null), assignFixtureScorer:choice(null),
  saveGeneratedFixtures:strings, savePlayoffDraw:choice(null), decidePlayoffTie:choice(null), syncPlayoffs:revision,
  publishMatchAward:nullable(object({score_revision:revision,published_at:str})), setTournamentPresentation:choice(null),
  applyScoreOperation:object({match,deliveries:list(delivery)}),
} satisfies Record<OperationName, Check>;
export function parseArguments<K extends OperationName>(operation: K, value: unknown): ProtocolArguments[K] {
  if (!argumentsChecks[operation](value)) throw new Error("invalid operation arguments");
  return value as ProtocolArguments[K];
}
export function decodeResult<K extends OperationName>(operation: K, value: unknown): OperationResults[K] {
  if (!resultChecks[operation](value)) throw new Error("invalid business result");
  return (voidOperations.has(operation) ? undefined : value) as OperationResults[K];
}
export function encodeResult<K extends OperationName>(operation: K, value: OperationResults[K]): unknown {
  if (voidOperations.has(operation) && value !== undefined) throw new Error("void result required");
  const wire = voidOperations.has(operation) ? null : value;
  decodeResult(operation, wire);
  return wire;
}
