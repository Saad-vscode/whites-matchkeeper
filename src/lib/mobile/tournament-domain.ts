import type { ManualFixtureInput } from "../cricket/fixture-write-contracts";
import {
  pairKey,
  relevantFixtures,
  validateContext,
  type FixtureContext,
} from "../cricket/fixture-generator";
import { otherMatchTypes } from "../cricket/match-stage";
import { calculateMatchAward } from "../cricket/match-award";
import type { MatchJson, MatchRow } from "../cricket/match-types";
import {
  groupRoundFinished,
  playoffNode,
  resolveDraw,
  type PlayoffContext,
  type PlayoffDraw,
} from "../cricket/playoffs";
import { validatePlayerRows } from "../cricket/team-players";
import type { TournamentRow, TournamentTeam } from "../cricket/tournament-types";
import type { TournamentConfiguration } from "../cricket/tournament-write-contracts";
import { canonical } from "../protocol/canonical";
import { nextRevision, type Command } from "../protocol/protocol";
import type { Decision } from "./domain";
import { recordsOf, writable, type RecordRow } from "./records";

const flags = {
  platform_archived: false,
  platform_disabled: false,
  platform_deleted_at: null,
  platform_hidden: false,
};
const whole = (n: unknown, min: number, max: number) =>
  typeof n === "number" && Number.isInteger(n) && n >= min && n <= max;
const object = (r: MatchJson | undefined) =>
  r && typeof r === "object" && !Array.isArray(r) ? r : {};
const nameOK = (name: string) => name.trim().length > 0 && name.length <= 120;
const imageOK = (source: string | null) =>
  source === null ||
  (source.length <= 120_000 &&
    /^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(source));
const dateOK = (value: string | null | undefined) =>
  value == null ||
  (/^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value);
export const validSchedule = (v: Pick<MatchRow, "match_date" | "scheduled_time" | "venue">) =>
  dateOK(v.match_date) &&
  (v.venue?.length ?? 0) <= 200 &&
  (v.scheduled_time === null || /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(v.scheduled_time));

function validConfig(v: TournamentConfiguration) {
  const r = object(v.rules);
  return (
    nameOK(v.name) &&
    whole(v.overs, 1, 100) &&
    whole(v.balls_per_over, 1, 12) &&
    whole(v.players_per_team, 1, 30) &&
    [v.points_win, v.points_tie, v.points_loss, v.points_no_result ?? 1].every((n) =>
      whole(n, 0, 20),
    ) &&
    dateOK(v.start_date) &&
    dateOK(v.end_date) &&
    !(v.start_date && v.end_date && v.end_date < v.start_date) &&
    ["league", "groups", "knockout"].includes(v.competition_format ?? "league") &&
    ["points_nrr_wins", "points_wins_nrr"].includes(v.ranking_rule ?? "points_nrr_wins") &&
    (r["wideRuns"] === undefined || whole(r["wideRuns"], 0, 12)) &&
    (r["noBallRuns"] === undefined || whole(r["noBallRuns"], 0, 12)) &&
    (r["lastManBats"] === undefined || typeof r["lastManBats"] === "boolean") &&
    (r["maxWickets"] == null || whole(r["maxWickets"], 1, v.players_per_team)) &&
    (r["maxOversPerBowler"] == null || whole(r["maxOversPerBowler"], 1, v.overs)) &&
    !Object.hasOwn(r, "smartFixtureRequest") &&
    !Object.hasOwn(r, "playoffNode") &&
    !Object.hasOwn(r, "tournamentStage")
  );
}

export function playoffContext(rows: RecordRow[], revision: number): PlayoffContext | null {
  const tournament = recordsOf(rows, "tournament")[0]?.value;
  if (!tournament) return null;
  return {
    tournament,
    token: String(revision),
    teams: recordsOf(rows, "team").map((r) => r.value),
    groups: recordsOf(rows, "group").map((r) => r.value),
    // The shared resolver selects the first matching node. A live replacement
    // takes precedence over retained cancelled fixtures in the local snapshot.
    matches: recordsOf(rows, "match").map((r) => r.value)
      .sort((a, b) => Number(a.status === "cancelled") - Number(b.status === "cancelled")),
    deliveries: recordsOf(rows, "delivery").map((r) => ({ ...r.value, match_id: r.matchId })),
    playoff: recordsOf(rows, "playoff")[0]?.value ?? null,
  };
}

export function fixtureContext(
  rows: RecordRow[],
  groupId: string,
  revision: number,
): FixtureContext | null {
  const ctx = playoffContext(rows, revision);
  const group = ctx?.groups.find((g) => g.id === groupId);
  if (!ctx || !group) return null;
  const { id, players_per_team } = ctx.tournament;
  return {
    token: ctx.token,
    tournament: { id, players_per_team },
    group: { id: group.id, name: group.name, team_ids: group.team_ids },
    teams: ctx.teams
      .filter((t) => group.team_ids.includes(t.id))
      .map(({ id, name, players }) => ({ id, name, players })),
    matches: ctx.matches.map(({ id, team_a_id, team_b_id, status, rules }) => ({
      id,
      team_a_id,
      team_b_id,
      status,
      rules,
    })),
  };
}

function validPairs(ctx: FixtureContext, mode: string, count: number, pairs: [string, string][]) {
  try {
    validateContext(ctx);
    const n = ctx.group.team_ids.length;
    const target = mode === "round_robin" ? n - 1 : count;
    if (n > 32 || !whole(target, 1, n - 1) || !pairs.length || pairs.length > 496) return false;
    const degree = new Map(ctx.group.team_ids.map((id) => [id, 0]));
    const seen = new Set<string>();
    for (const [a, b] of [
      ...relevantFixtures(ctx).map((m) => [m.team_a_id, m.team_b_id]),
      ...pairs,
    ]) {
      if (!a || !b || a === b || !degree.has(a) || !degree.has(b) || seen.has(pairKey(a, b)))
        return false;
      seen.add(pairKey(a, b));
      degree.set(a, degree.get(a)! + 1);
      degree.set(b, degree.get(b)! + 1);
    }
    return [...degree.values()].every((d) => d === target);
  } catch {
    return false;
  }
}

function validDraw(draw: PlayoffDraw, teams: TournamentTeam[]) {
  if (
    !whole(draw.nodes.length, 1, 31) ||
    !whole(draw.seeds.length, 2, 32) ||
    Object.keys(draw.decisions).length ||
    new Set(draw.seeds).size !== draw.seeds.length ||
    !draw.seeds.every((id) => teams.some((t) => t.id === id))
  )
    return false;
  const nodes = new Map<string, number>();
  const direct = new Set<string>();
  const edges = new Set<string>();
  let round = 0;
  for (const n of draw.nodes) {
    if (
      !/^[a-z0-9-]{1,30}$/.test(n.id) ||
      nodes.has(n.id) ||
      !whole(n.round, 1, 5) ||
      n.round < round ||
      !n.title.trim() ||
      n.title.length > 80 ||
      (!n.a && !n.b)
    )
      return false;
    for (const slot of [n.a, n.b]) {
      if (!slot) continue;
      if ("team" in slot) {
        if (direct.has(slot.team) || !draw.seeds.includes(slot.team)) return false;
        direct.add(slot.team);
      } else {
        const key = slot.from + ":" + slot.result;
        const source = nodes.get(slot.from);
        if (
          source === undefined ||
          source >= n.round ||
          edges.has(key) ||
          (draw.format === "single" && slot.result !== "winner")
        )
          return false;
        edges.add(key);
      }
    }
    round = n.round;
    nodes.set(n.id, n.round);
  }
  return (
    direct.size === draw.seeds.length &&
    draw.nodes.at(-1)?.id === "final" &&
    draw.nodes.slice(0, -1).every((n) => edges.has(n.id + ":winner"))
  );
}

function fixture(
  t: TournamentRow,
  a: TournamentTeam,
  b: TournamentTeam,
  stage: MatchJson,
  node?: string,
): ManualFixtureInput {
  return {
    created_by: t.created_by,
    tournament_id: t.id,
    team_a_id: a.id,
    team_b_id: b.id,
    name: t.short_name || t.name,
    team_a: a.name,
    team_b: b.name,
    team_a_players: a.players.slice(0, t.players_per_team),
    team_b_players: b.players.slice(0, t.players_per_team),
    overs: t.overs,
    balls_per_over: t.balls_per_over,
    players_per_team: t.players_per_team,
    rules: { ...object(t.rules), tournamentStage: stage, ...(node ? { playoffNode: node } : {}) },
    match_date: null,
    scheduled_time: null,
    venue: null,
  };
}

// Verified command digest plus a bounded ordinal. Inserts enforce uniqueness.
function generatedId(digest: string, index: number) {
  const s = digest.slice(0, 29) + index.toString(16).padStart(3, "0");
  return (
    s.slice(0, 8) +
    "-" +
    s.slice(8, 12) +
    "-8" +
    s.slice(13, 16) +
    "-8" +
    s.slice(17, 20) +
    "-" +
    s.slice(20)
  );
}

export function decideTournament(
  command: Command,
  rows: RecordRow[],
  now: string,
  digest: string,
  scorerDirectory: Readonly<Record<string, string>>,
): Decision {
  const id = command.tournamentId;
  const insertMatch = (value: ManualFixtureInput, matchId: string): RecordRow<"match"> => ({
    entity: "match",
    id: matchId,
    tournamentId: id,
    value: {
      ...value,
      ...flags,
      id: matchId,
      created_at: now,
      updated_at: now,
      status: "scheduled",
      live: null,
      result: null,
      score_revision: 0,
      toss_winner: null,
      toss_decision: null,
      tie_break_toss_winner: null,
    },
  });
  const tournament = recordsOf(rows, "tournament")[0];
  if (command.operation === "createTournament") {
    const [v] = command.arguments;
    if (tournament || !validConfig(v) || !imageOK(v.logo_url)) return "invalid";
    return {
      operation: command.operation,
      result: { id },
      changes: [
        {
          before: null,
          after: {
            entity: "tournament",
            id,
            tournamentId: id,
            value: {
              ...flags,
              competition_format: "league",
              ranking_rule: "points_nrr_wins",
              points_no_result: 1,
              start_date: null,
              end_date: null,
              location: null,
              description: null,
              ...v,
              id,
              created_at: now,
            },
          },
        },
      ],
    };
  }
  if (!tournament) return "invalid";
  const t = tournament.value;
  const teams = recordsOf(rows, "team");
  const groups = recordsOf(rows, "group");
  const matches = recordsOf(rows, "match");
  const balls = recordsOf(rows, "delivery");
  const getTeam = (team: string | null) => teams.find((row) => row.id === team)?.value;
  const untouched = (m: MatchRow) =>
    writable(m) &&
    m.status === "scheduled" &&
    m.toss_winner === null &&
    !balls.some((ball) => ball.matchId === m.id);
  switch (command.operation) {
    case "updateTournamentConfiguration": {
      const [, values] = command.arguments;
      if (!validConfig(values) || (t.logo_url !== values.logo_url && !imageOK(values.logo_url)))
        return "invalid";
      return {
        operation: command.operation,
        result: { id },
        changes: [{ before: tournament, after: { ...tournament, value: { ...t, ...values } } }],
      };
    }
    case "createTeam":
    case "updateTeam": {
      const before =
        command.operation === "updateTeam"
          ? (teams.find((r) => r.id === command.arguments[1]) ?? null)
          : null;
      if (command.operation === "updateTeam" && !before) return "invalid";
      const value =
        command.operation === "updateTeam" ? command.arguments[2] : command.arguments[0];
      if (!value.players.length) return "gated"; // Missing registered roster.
      const roster = validatePlayerRows(value.players);
      if (
        !nameOK(value.name) ||
        "error" in roster ||
        value.players.length > 60 ||
        roster.captain !== value.captain ||
        roster.vice_captain !== value.vice_captain ||
        (value.logo_url !== before?.value.logo_url && !imageOK(value.logo_url))
      )
        return "invalid";
      const teamId = before?.id ?? command.operationId;
      return {
        operation: command.operation,
        result: { id: teamId },
        changes: [
          {
            before,
            after: {
              entity: "team",
              tournamentId: id,
              id: teamId,
              value: {
                ...value,
                players: roster.players,
                captain: roster.captain!,
                vice_captain: roster.vice_captain!,
                tournament_id: id,
                id: teamId,
                created_at: before?.value.created_at ?? now,
              },
            },
          },
        ],
      };
    }
    case "deleteTeam": {
      const [, teamId] = command.arguments;
      const before = teams.find((r) => r.id === teamId);
      if (
        !before ||
        matches.some((r) => [r.value.team_a_id, r.value.team_b_id].includes(teamId)) ||
        recordsOf(rows, "playoff").some((r) => r.value.draw.seeds.includes(teamId))
      )
        return "invalid";
      return {
        operation: command.operation,
        result: { id: teamId },
        changes: [
          { before, after: null },
          ...groups
            .filter((g) => g.value.team_ids.includes(teamId))
            .map((g) => ({
              before: g,
              after: {
                ...g,
                value: {
                  ...g.value,
                  team_ids: g.value.team_ids.filter((member) => member !== teamId),
                },
              },
            })),
        ],
      };
    }
    case "createGroup":
    case "updateGroup": {
      const before =
        command.operation === "updateGroup"
          ? (groups.find((r) => r.id === command.arguments[1]) ?? null)
          : null;
      if (command.operation === "updateGroup" && !before) return "invalid";
      const input =
        command.operation === "updateGroup" ? command.arguments[2] : command.arguments[0];
      const members = new Set(input.team_ids);
      if (
        !nameOK(input.name) ||
        members.size !== input.team_ids.length ||
        input.team_ids.some((team) => !getTeam(team)) ||
        groups.some(
          (g) => g.id !== before?.id && g.value.team_ids.some((member) => members.has(member)),
        )
      )
        return "invalid";
      const groupId = before?.id ?? command.operationId;
      return {
        operation: command.operation,
        result: groupId,
        changes: [
          {
            before,
            after: {
              entity: "group",
              id: groupId,
              tournamentId: id,
              value: {
                ...input,
                name: input.name.trim(),
                id: groupId,
                tournament_id: id,
                created_at: before?.value.created_at ?? now,
              },
            },
          },
          ...(t.competition_format === "groups"
            ? []
            : [
                {
                  before: tournament,
                  after: { ...tournament, value: { ...t, competition_format: "groups" } },
                },
              ]),
        ],
      };
    }
    case "deleteGroup": {
      const [, groupId] = command.arguments;
      const before = groups.find((r) => r.id === groupId);
      if (
        !before ||
        matches.some((m) => object(object(m.value.rules)["tournamentStage"])["groupId"] === groupId)
      )
        return "invalid";
      return {
        operation: command.operation,
        result: { id: groupId },
        changes: [{ before, after: null }],
      };
    }
    case "createManualFixture": {
      const [value] = command.arguments;
      const a = getTeam(value.team_a_id),
        b = getTeam(value.team_b_id);
      const stage = object(object(value.rules)["tournamentStage"]);
      const group = groups.find((g) => g.id === stage["groupId"])?.value;
      if (
        !a ||
        !b ||
        a === b ||
        !validSchedule(value) ||
        a.players.length < t.players_per_team ||
        b.players.length < t.players_per_team ||
        !(stage["kind"] === "group"
          ? group &&
            group.name === stage["title"] &&
            [a.id, b.id].every((team) => group.team_ids.includes(team)) &&
            !matches.some(({ value: existing }) => {
              const rules = object(existing.rules);
              const stage = object(rules["tournamentStage"]);
              return existing.status !== "cancelled" && Object.hasOwn(rules, "smartFixtureRequest") &&
                stage["kind"] === "group" && stage["groupId"] === group.id &&
                existing.team_a_id !== null && existing.team_b_id !== null &&
                pairKey(existing.team_a_id, existing.team_b_id) === pairKey(a.id, b.id);
            })
          : stage["kind"] === "other" && otherMatchTypes.some((title) => title === stage["title"]))
      )
        return "invalid";
      const { match_date, scheduled_time, venue } = value;
      const expected = { ...fixture(t, a, b, stage), match_date, scheduled_time, venue };
      if (canonical(value) !== canonical(expected)) return "invalid";
      return {
        operation: command.operation,
        result: { id: command.operationId },
        changes: [{ before: null, after: insertMatch(expected, command.operationId) }],
      };
    }
    case "saveGeneratedFixtures": {
      const [supplied, mode, count, pairs] = command.arguments;
      const current = fixtureContext(rows, supplied.group.id, command.expected.tournament);
      if (
        !current ||
        canonical(supplied) !== canonical(current) ||
        !validPairs(current, mode, count, pairs)
      )
        return "invalid";
      const fixtures = pairs.map(([a, b], index) => {
        const input = fixture(t, getTeam(a)!, getTeam(b)!, {
          kind: "group", groupId: current.group.id, title: current.group.name,
        });
        return insertMatch(
          { ...input, rules: { ...object(input.rules), smartFixtureRequest: command.operationId } },
          generatedId(digest, index),
        );
      });
      return {
        operation: command.operation,
        result: fixtures.map((row) => row.id),
        changes: fixtures.map((after) => ({ before: null, after })),
      };
    }
    case "assignFixtureScorer": {
      const [matchId, address] = command.arguments;
      const email = address.trim().toLowerCase();
      const actor = Object.hasOwn(scorerDirectory, email) ? scorerDirectory[email] : undefined;
      const match = matches.find((m) => m.id === matchId)?.value;
      if (
        !actor ||
        !match ||
        !untouched(match) ||
        match.created_by === actor ||
        recordsOf(rows, "scorerAssignment").some(
          (row) => row.value.matchId === matchId && row.value.actor === actor,
        )
      )
        return "invalid";
      return {
        operation: command.operation,
        result: undefined,
        changes: [
          {
            before: null,
            after: {
              entity: "scorerAssignment",
              tournamentId: id,
              id: command.operationId,
              value: { matchId, actor },
            },
          },
        ],
      };
    }
    case "publishMatchAward": {
      const [matchId, revision] = command.arguments;
      const match = matches.find((m) => m.id === matchId)?.value;
      if (!match || match.status !== "completed" || !writable(match)) return "invalid";
      const award = calculateMatchAward(
        match,
        balls.filter((b) => b.matchId === matchId).map((b) => b.value),
      );
      if (!award.winners.length || award.uncreditedFielding) return "invalid";
      const value = { score_revision: revision, published_at: now };
      return {
        operation: command.operation,
        result: value,
        changes: [
          {
            before: recordsOf(rows, "award").find((r) => r.id === matchId) ?? null,
            after: { entity: "award", id: matchId, tournamentId: id, value },
          },
        ],
      };
    }
    case "savePlayoffDraw":
    case "decidePlayoffTie":
    case "syncPlayoffs": {
      const context = playoffContext(rows, command.expected.tournament)!;
      const before = recordsOf(rows, "playoff")[0] ?? null;
      if (command.operation === "savePlayoffDraw") {
        const [, draw, approved, token] = command.arguments;
        const fixtures = matches.filter((m) => playoffNode(m.value) && m.value.status !== "cancelled");
        if (
          token !== context.token ||
          !validDraw(draw, context.teams) ||
          (approved && t.competition_format !== "knockout" && !groupRoundFinished(context)) ||
          fixtures.some((m) => !untouched(m.value))
        )
          return "invalid";
        return {
          operation: command.operation,
          result: undefined,
          changes: [
            {
              before,
              after: {
                entity: "playoff",
                id,
                tournamentId: id,
                value: {
                  tournament_id: id,
                  draw,
                  approved,
                  revision: nextRevision(before?.value.revision ?? 0),
                },
              },
            },
            ...fixtures.map((before) => ({ before, after: null })),
          ],
        };
      }
      if (command.operation === "decidePlayoffTie") {
        const [, node, team, reason, token] = command.arguments;
        if (
          !before?.value.approved ||
          token !== context.token ||
          reason.trim().length < 5 ||
          reason.length > 500
        )
          return "invalid";
        const states = resolveDraw(before.value.draw, context.matches, context.deliveries);
        const decisions = { ...before.value.draw.decisions };
        delete decisions[node];
        const withoutDecision = { ...before.value.draw, decisions };
        const state = resolveDraw(withoutDecision, context.matches, context.deliveries).find(
          (s) => s.node.id === node,
        );
        if (
          !state?.match ||
          state.status !== "decision" ||
          !writable(state.match) ||
          ![state.a, state.b].includes(team)
        )
          return "invalid";
        const affected = new Set([node]);
        for (const s of states) {
          if (
            ![s.node.a, s.node.b].some((slot) => slot && "from" in slot && affected.has(slot.from))
          )
            continue;
          if (s.match && !untouched(s.match))
            return { conflict: "A dependent playoff has already started." };
          affected.add(s.node.id);
        }
        const draw = {
          ...before.value.draw,
          decisions: {
            ...before.value.draw.decisions,
            [node]: { team, reason: reason.trim(), revision: state.match.score_revision },
          },
        };
        return {
          operation: command.operation,
          result: undefined,
          changes: [
            {
              before,
              after: {
                ...before,
                value: {
                  ...before.value,
                  draw,
                  revision: nextRevision(before.value.revision),
                },
              },
            },
          ],
        };
      }
      const supplied = command.arguments[0];
      if (!("tournamentId" in supplied)) {
        const byId = <T extends { id: string }>(a: T, b: T) => a.id.localeCompare(b.id);
        for (const key of ["teams", "groups", "matches", "deliveries"] as const) {
          if (canonical([...context[key]].sort(byId)) !== canonical([...supplied[key]].sort(byId)))
            return "invalid";
        }
        if (
          canonical(context.tournament) !== canonical(supplied.tournament) ||
          canonical(context.playoff) !== canonical(supplied.playoff)
        )
          return "invalid";
      } else if (supplied.tournamentId !== id || supplied.revision !== command.expected.tournament) {
        return "invalid";
      }
      if (!before?.value.approved) return "no-change";
      const states = resolveDraw(before.value.draw, context.matches, context.deliveries);
      const changes: { before: RecordRow | null; after: RecordRow | null }[] = [];
      let created = 0;
      for (const state of states) {
        if (state.status !== "ready" && state.status !== "conflict") continue;
        const { a, b, node, match } = state;
        // Keep cancelled rows and their score/audit history. The shared resolver
        // selects the replacement once it exists; only an authorized sync can insert it.
        if (match && match.status !== "cancelled") {
          if (!untouched(match))
            return { conflict: "An earlier result changed after a dependent playoff started." };
          changes.push({ before: matches.find((row) => row.id === match.id)!, after: null });
        }
        if (!a || !b) continue;
        const home = getTeam(a),
          away = getTeam(b);
        if (
          !home ||
          !away ||
          a === b ||
          [home, away].some((team) => team.players.length < t.players_per_team)
        )
          return "invalid";
        changes.push({
          before: null,
          after: insertMatch(
            fixture(t, home, away, { kind: "other", title: node.title }, node.id),
            generatedId(digest, created++),
          ),
        });
      }
      if (!changes.length) return "no-change";
      if ("token" in supplied && supplied.token !== context.token) return "invalid";
      return { operation: command.operation, changes, result: created };
    }
    default:
      return "gated";
  }
}
