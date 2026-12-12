import type { CapabilityOperation } from "../authority-foundation-contracts";
import type { Command } from "../protocol/protocol";
import { canonical } from "../protocol/canonical";

/** Trusted host facts, loaded from the same policy snapshot as acceptance.
 * Never populate these from command contexts, UI flags or unsigned caches. */
export interface PolicyFacts {
  actor: string;
  active: boolean;
  tournament: { id: string; owner: string; writable: boolean };
  matches: Record<string, { tournamentId: string; owner: string; scorers: string[]; writable?: boolean }>;
  /** Trusted retained ownership of deleted fixtures, for receipt disclosure only. */
  deletedMatchOwners?: Record<string, { tournamentId: string; owner: string }>;
  teams: Record<string, string>;
  groups: Record<string, string>;
  features: { offline: boolean; branding: boolean; fixtures: boolean; awards: boolean; honours: boolean; tv: boolean };
  maintenance: boolean;
  /** Host/domain checked exact arguments, entity membership, protected patch
   * fields, limits and maintenance-drain transitions. Fail closed if absent.
   * This is not a UI permission check or a credential claim. */
  argumentsAllowed: boolean;
  /** Canonical command checked by trusted domain validation against current
   * entities. Never copy this from a request without performing those checks. */
  validatedCommand: string;
}

export function permission(c: Command): CapabilityOperation {
  return c.operation === "applyScoreOperation" ? `score:${c.arguments[2].kind}` : c.operation;
}

function membership(c: Command, f: PolicyFacts): boolean {
  const belongs = (table: Record<string,string>, id: string) => Object.hasOwn(table,id) && table[id] === c.tournamentId;
  const team = (id: string) => belongs(f.teams,id);
  const group = (id: string) => belongs(f.groups,id);
  const match = (id: string) => Object.hasOwn(f.matches,id) && f.matches[id]?.tournamentId === c.tournamentId;
  const draw = (d: import("../cricket/playoffs").PlayoffDraw) => d.seeds.every(team) &&
    Object.values(d.decisions).every(v=>team(v.team)) && d.nodes.every(n=>[n.a,n.b].every(s=>!s || !("team" in s) || team(s.team)));
  switch(c.operation) {
    case "updateTeam": case "deleteTeam": return team(c.arguments[1]);
    case "updateGroup": return group(c.arguments[1]) && c.arguments[2].team_ids.every(team);
    case "deleteGroup": return group(c.arguments[1]);
    case "createGroup": return c.arguments[0].team_ids.every(team);
    case "createManualFixture": return [c.arguments[0].team_a_id,c.arguments[0].team_b_id].every(id=>id===null || team(id));
    case "saveGeneratedFixtures": {
      const ctx=c.arguments[0];return group(ctx.group.id) && ctx.group.team_ids.every(team) && ctx.teams.every(t=>team(t.id)) &&
        ctx.matches.every(m=>match(m.id) && [m.team_a_id,m.team_b_id].every(id=>id===null || team(id))) && c.arguments[3].every(pair=>pair.every(team));
    }
    case "savePlayoffDraw": return draw(c.arguments[1]);
    case "decidePlayoffTie": return team(c.arguments[2]);
    case "syncPlayoffs": {
      const ctx=c.arguments[0];
      if ("tournamentId" in ctx) return ctx.tournamentId === c.tournamentId && ctx.revision === c.expected.tournament;
      return ctx.teams.every(t=>t.tournament_id===c.tournamentId && team(t.id)) &&
        ctx.groups.every(g=>g.tournament_id===c.tournamentId && group(g.id) && g.team_ids.every(team)) &&
        ctx.matches.every(m=>m.tournament_id===c.tournamentId && match(m.id)) && ctx.deliveries.every(d=>match(d.match_id)) &&
        (!ctx.playoff || (ctx.playoff.tournament_id===c.tournamentId && draw(ctx.playoff.draw)));
    }
    default: return true;
  }
}

/** Conservative local subset of cloud rights. Platform roles never bypass this
 * policy; an administrator needs ordinary scoped ownership/scorer delegation. */
export function authorizeMutation(c: Command, f: PolicyFacts): boolean {
  return f.argumentsAllowed === true && f.validatedCommand === canonical(c) && membership(c,f) &&
    Object.keys(c.expected.matches).every(id => !!scopedMatch(c,f,id)) &&
    (c.operation !== "applyScoreOperation" || Object.keys(c.arguments[2].patch).every(key =>
      ["live", "status", "toss_winner", "toss_decision", "overs", "balls_per_over", "tie_break_toss_winner"].includes(key))) &&
    authorizeOperation(c,f,false);
}

function scopedMatch(c: Command, f: PolicyFacts, id: string) {
  const match = Object.hasOwn(f.matches,id) ? f.matches[id] : undefined;
  return match?.tournamentId === c.tournamentId && match.writable !== false ? match : undefined;
}

/** Current access policy for an exact, already accepted request. This is not
 * proof of acceptance: the host must separately check the stored receipt hash. */
export function authorizeReceipt(c: Command, f: PolicyFacts): boolean {
  return authorizeOperation(c,f,true);
}

function authorizeOperation(c: Command, f: PolicyFacts, receipt: boolean): boolean {
  if (f.active !== true || f.actor !== c.actorSubject || f.tournament.id !== c.tournamentId ||
      f.tournament.writable !== true || f.features.offline !== true || f.maintenance !== false) return false;
  const owner = f.tournament.owner === f.actor;
  const match = (id: string) => scopedMatch(c,f,id);
  const canScore = (id: string) => { const m = match(id); return !!m && (m.owner === f.actor || m.scorers.includes(f.actor)); };
  switch (c.operation) {
    case "createTournament": return false; // No create-own authority delegation yet.
    case "applyScoreOperation": return canScore(c.arguments[0]);
    case "publishMatchAward": return f.features.awards && canScore(c.arguments[0]);
    case "assignFixtureScorer": return match(c.arguments[0])?.owner === f.actor;
    case "deleteScheduledFixture": {
      const id = c.arguments[0];
      if (receipt && !Object.hasOwn(f.matches,id)) {
        const deleted = f.deletedMatchOwners && Object.hasOwn(f.deletedMatchOwners,id) ? f.deletedMatchOwners[id] : undefined;
        return owner || (deleted?.tournamentId === c.tournamentId && deleted.owner === f.actor);
      }
      return !!match(id) && (owner || match(id)?.owner === f.actor);
    }
    case "editScheduledFixture":
      return !!match(c.arguments[0]) && (owner || match(c.arguments[0])?.owner === f.actor);
    case "setTournamentPresentation":
      return (owner || Object.keys(f.matches).some(canScore)) &&
        (!c.arguments[1] || (f.features.honours && f.features.tv));
    case "updateTournamentConfiguration":
      // Conservative until a trusted before-image branding comparison is exposed.
      return owner && f.features.branding;
    case "saveGeneratedFixtures": return owner && f.features.fixtures;
    case "createTeam": case "updateTeam": case "deleteTeam":
    case "createGroup": case "updateGroup": case "deleteGroup":
    case "createManualFixture": case "savePlayoffDraw": case "decidePlayoffTie": case "syncPlayoffs": return owner;
    default: return false;
  }
}

export function authorizePrivate(operation: string, f: PolicyFacts): boolean {
  if (f.active !== true || f.tournament.writable !== true || f.maintenance !== false || f.features.offline !== true) return false;
  if (operation === "loadFixtureContext") return f.actor === f.tournament.owner && f.features.fixtures;
  return (operation === "readPrivateChanges" || operation === "publishOutbox") && f.actor === f.tournament.owner;
}

/** Public DTO access is separate from credentials and private raw history. */
export function authorizePublic(facts: { exists: boolean; hidden: boolean; deleted: boolean }): boolean {
  return facts.exists === true && facts.hidden === false && facts.deleted === false;
}
export function authorizeOfflinePlatformAdministration(): false { return false; }
