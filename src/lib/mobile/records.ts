import { validateScoreHistory } from "../cricket/scoring-history";
﻿import type { PolicyFacts } from "../authorization/policy";
import type { Delivery } from "../cricket/engine";
import type { MatchRow } from "../cricket/match-types";
import type { PlayoffRecord } from "../cricket/playoffs";
import type { TournamentGroup, TournamentRow, TournamentTeam } from "../cricket/tournament-types";
import { snapshot } from "../protocol/canonical";
import * as shape from "../protocol/shapes";
import type { AuthorityState } from "../protocol/protocol";

export type Policy = {
  generation: number;
  activeActors: string[];
  offlineActors: string[];
  scorers: Record<string, string[]>;
  scorerDirectory?: Record<string, string>;
  limits?: { teams: number | null; matches: number | null; players: number | null };
  features: Omit<PolicyFacts["features"], "offline">;
  maintenance: boolean;
};

export type MobileSeed = {
  authority: AuthorityState;
  policy: Policy;
  tournament: TournamentRow;
  teams: TournamentTeam[];
  groups: TournamentGroup[];
  matches: MatchRow[];
  deliveries: (Delivery & { match_id: string })[];
  playoff: PlayoffRecord | null;
};

type RecordValues = {
  tournament: TournamentRow;
  team: TournamentTeam;
  group: TournamentGroup;
  match: MatchRow;
  delivery: Delivery;
  playoff: PlayoffRecord;
  award: { score_revision: number; published_at: string };
  scorerAssignment: { matchId: string; actor: string };
  presentation: { playing: boolean; seconds: number };
};

export const liveCheck = shape.object(
  {},
  {
    innings: shape.choice(1, 2, 3, 4),
    striker: shape.nullable(shape.str),
    nonStriker: shape.nullable(shape.str),
    bowler: shape.nullable(shape.str),
  },
);

export type RecordRow<K extends keyof RecordValues = keyof RecordValues> = {
  [P in K]: {
    entity: P;
    id: string;
    tournamentId: string;
    value: RecordValues[P];
  } & (P extends "delivery" ? { matchId: string; innings: number; seq: number } : object);
}[K];

export function recordsOf<K extends keyof RecordValues>(
  rows: RecordRow[],
  entity: K,
): RecordRow<K>[] {
  return rows.filter((row) => row.entity === entity) as RecordRow<K>[];
}

export function writable(row: TournamentRow | MatchRow): boolean {
  return (
    row.platform_archived === false &&
    row.platform_disabled === false &&
    row.platform_deleted_at === null
  );
}

export function readPolicy(input: Policy): Policy {
  const policy = snapshot(input);
  const actors = shape.list(shape.uuid);
  const valid = shape.object({
    generation: shape.revision,
    activeActors: actors,
    offlineActors: actors,
    scorers: shape.record(actors),
    maintenance: shape.bool,
    features: shape.object({
      branding: shape.bool,
      fixtures: shape.bool,
      awards: shape.bool,
      honours: shape.bool,
      tv: shape.bool,
    }),
  }, {
    scorerDirectory: shape.record(shape.uuid),
    limits: shape.object({ teams: shape.nullable(shape.revision), matches: shape.nullable(shape.revision), players: shape.nullable(shape.revision) }),
  });
  if (!valid(policy) || !Object.keys(policy.scorers).every(shape.uuid) ||
      !Object.keys(policy.scorerDirectory ?? {}).every(email => email.length <= 254 && email === email.toLowerCase() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))
    throw new Error("invalid trusted policy");
  return policy;
}

/** Trusted, one-time starting state; not an import/restore or activation API.
 * Validate each individual record, not the aggregate size of an installation. */
export function seedRows(seed: MobileSeed, installation: string): RecordRow[] {
  const id = seed.tournament.id;
  const authority = seed.authority;
  if (
    !shape.object({ hostId: shape.uuid, mode: shape.choice("mobile"), epoch: shape.revision })(
      authority.authority,
    ) ||
    authority.tournamentId !== id ||
    authority.sequence !== 0 ||
    authority.revision !== 0 ||
    authority.status !== "active" ||
    authority.authority.mode !== "mobile" ||
    authority.authority.hostId !== installation ||
    !shape.revision(authority.authority.epoch) ||
    authority.authority.epoch < 1 ||
    !shape.tournament(seed.tournament) ||
    !shape.uuid(id) ||
    !shape.uuid(seed.tournament.created_by)
  ) {
    throw new Error("invalid starting tournament or authority");
  }
  const teams = new Set(seed.teams.map((team) => team.id));
  const matches = new Set(seed.matches.map((match) => match.id));
  if (teams.size !== seed.teams.length || matches.size !== seed.matches.length ||
      new Set(seed.groups.map((group) => group.id)).size !== seed.groups.length)
    throw new Error("duplicate entities");
  const rows: RecordRow[] = [
    { entity: "tournament", id, tournamentId: id, value: seed.tournament },
  ];
  for (const team of seed.teams) {
    if (!shape.team(team) || !shape.uuid(team.id) || team.tournament_id !== id)
      throw new Error("invalid team");
    rows.push({ entity: "team", id: team.id, tournamentId: id, value: team });
  }
  for (const group of seed.groups) {
    if (
      !shape.group(group) ||
      !shape.uuid(group.id) ||
      group.tournament_id !== id ||
      new Set(group.team_ids).size !== group.team_ids.length ||
      !group.team_ids.every((team) => teams.has(team))
    )
      throw new Error("invalid group");
    rows.push({ entity: "group", id: group.id, tournamentId: id, value: group });
  }
  for (const match of seed.matches) {
    if (
      !shape.match(match) ||
      !shape.uuid(match.id) ||
      !shape.uuid(match.created_by) ||
      match.tournament_id !== id ||
      (match.live !== null && !liveCheck(match.live)) ||
      !["scheduled", "live", "innings_break", "completed", "paused", "abandoned", "cancelled"].includes(match.status) ||
      (match.team_a_id !== null && match.team_a_id === match.team_b_id) ||
      ![match.team_a_id, match.team_b_id].every((team) => team === null || teams.has(team))
    )
      throw new Error("invalid match");
    rows.push({
      entity: "match",
      id: match.id,
      tournamentId: id,
      value: { ...match, result: null },
    });
  }
  const history = new Map<string, Delivery[]>();
  for (const { match_id, ...delivery } of seed.deliveries) {
    if (!shape.delivery(delivery) || !shape.uuid(delivery.id) || !matches.has(match_id) || !validDeliveryNumbers(delivery))
      throw new Error("invalid delivery");
    const balls = history.get(match_id) ?? [];
    balls.push(delivery);
    history.set(match_id, balls);
    rows.push({
      entity: "delivery",
      id: delivery.id,
      tournamentId: id,
      matchId: match_id,
      innings: delivery.innings,
      seq: delivery.seq,
      value: delivery,
    });
  }
  for (const match of seed.matches) {
    if (!Number.isInteger(match.overs) || match.overs < 1 || match.overs > 100 ||
        !Number.isInteger(match.balls_per_over) || match.balls_per_over < 1 || match.balls_per_over > 12 ||
        !Number.isInteger(match.players_per_team) || match.players_per_team < 1)
      throw new Error("invalid seeded score format");
    validateScoreHistory(match, history.get(match.id) ?? []);
  }
  if (seed.playoff) {
    if (!shape.playoff(seed.playoff) || seed.playoff.tournament_id !== id ||
        !seed.playoff.draw.seeds.every((team) => teams.has(team)) ||
        !Object.values(seed.playoff.draw.decisions).every((decision) => teams.has(decision.team)) ||
        !seed.playoff.draw.nodes.every((node) => [node.a, node.b].every((slot) => !slot || !("team" in slot) || teams.has(slot.team))))
      throw new Error("invalid playoff");
    rows.push({ entity: "playoff", id, tournamentId: id, value: seed.playoff });
  }
  return rows.map((row) => snapshot(row));
}

export function validDeliveryNumbers(ball: Delivery): boolean {
  return (
    shape.revision(ball.seq) &&
    ball.seq > 0 &&
    shape.revision(ball.runs_bat) &&
    shape.revision(ball.extras)
  );
}
