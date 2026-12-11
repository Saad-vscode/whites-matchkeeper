import type { OperationName, OperationResults } from "../authority-foundation-contracts";
import { bowlerEligibility, countsAsWicket, isLastMan } from "../cricket/engine";
import { battingSide, derive, getLive, teamPlayers } from "../cricket/match-derivation";
import { resolveDraw } from "../cricket/playoffs";
import { ballTransition, undoTransition, validDeliveryFacts } from "../cricket/scoring-transition";
import { ScoreHistoryConflict, validateScoreHistory } from "../cricket/scoring-history";
import { replay } from "../cricket/scoring-replay";
import { isFinal } from "../cricket/tournament-presentation-domain";
import { canonical } from "../protocol/canonical";
import { nextRevision, type Command } from "../protocol/protocol";
import { choice, uuid } from "../protocol/shapes";
import { liveCheck, recordsOf, validDeliveryNumbers, writable, type RecordRow } from "./records";

type Change = { before: RecordRow | null; after: RecordRow | null };
type Mutation<K extends OperationName> = {
  operation: K;
  result: OperationResults[K];
  changes: Change[];
  changedMatch?: string;
};
export type Decision =
  { [K in OperationName]: Mutation<K> }[OperationName] | "invalid" | "gated" | "no-change" | { conflict: string };

const statusAllowed: Record<string, readonly string[]> = {
  scheduled: ["scheduled", "live", "cancelled"],
  live: ["live", "innings_break", "paused", "completed", "abandoned"],
  innings_break: ["innings_break", "live", "paused", "abandoned"],
  paused: ["paused", "live", "innings_break", "completed", "abandoned"],
  completed: ["completed", "live", "paused"],
};
function decideScore(
  command: Command<"applyScoreOperation">,
  row: RecordRow<"match">,
  deliveryRows: RecordRow<"delivery">[],
  now: string,
): Decision {
  const [, revision, operation] = command.arguments;
  const { patch, kind, delivery } = operation;
  const match = row.value;
  const deliveries = deliveryRows.map((row) => row.value);
  if (
    !Object.keys(patch).every((key) =>
      [
        "live",
        "status",
        "toss_winner",
        "toss_decision",
        "overs",
        "balls_per_over",
        "tie_break_toss_winner",
      ].includes(key),
    )
  )
    return "invalid";
  if (kind === "state" ? delivery !== null || !Object.keys(patch).length : !delivery)
    return "invalid";
  if (patch.live !== undefined && !liveCheck(patch.live)) return "invalid";
  const before = derive(match, deliveries);
  const correctingToss =
    kind === "state" && match.status === "completed" && match.tie_break_toss_winner !== null &&
    patch.tie_break_toss_winner === null && patch.status === "paused" &&
    Object.keys(patch).length === 2 && operation.reason.trim().length > 0 &&
    derive({ ...match, tie_break_toss_winner: null }, deliveries).needsDecidingToss;
  if (kind === "state" && match.status === "completed" && !correctingToss) return "invalid";
  let effects = patch;
  const matchesEffects = (computed: typeof patch) =>
    Object.entries(patch).every(([key, value]) =>
      Object.hasOwn(computed, key) && canonical(value) === canonical(computed[key as keyof typeof patch]),
    );
  const oldBall = deliveryRows.find((ball) => ball.id === delivery?.id);
  const latest = deliveryRows.at(-1);
  if (delivery) {
    if (!uuid(delivery.id) || !validDeliveryNumbers(delivery)) return "invalid";
    if (kind === "ball") {
      const live = getLive(match);
      const lastInInnings = deliveries.findLast((ball) => ball.innings === before.innings);
      const out = before.current.batters
        .filter((batter) => countsAsWicket(batter.out))
        .map((batter) => batter.name);
      const lastMan = isLastMan(before.cfg, before.current.wickets);
      if (
        oldBall ||
        match.status !== "live" ||
        before.current.complete ||
        delivery.innings !== before.innings ||
        delivery.seq !== nextRevision(lastInInnings?.seq ?? 0) ||
        delivery.striker !== live.striker ||
        delivery.non_striker !== (live.nonStriker ?? "") ||
        (!delivery.non_striker && !lastMan) ||
        delivery.bowler !== live.bowler ||
        bowlerEligibility(before.current, before.cfg, delivery.bowler) ||
        [delivery.striker, delivery.non_striker, delivery.wicket?.playerOut ?? ""].some((player) =>
          out.includes(player),
        )
      )
        return "invalid";
    } else {
      if (!oldBall || delivery.innings !== oldBall.innings || delivery.seq !== oldBall.seq)
        return "invalid";
      if (kind === "undo" && oldBall !== latest) return "invalid";
      if (kind === "edit" && !operation.reason.trim()) return "invalid";
      if (kind === "edit" && latest && latest.innings >= 3 && latest.innings > delivery.innings)
        return { conflict: "Reconcile later Super Over deliveries before editing this innings" };
    }
    if (kind !== "undo") {
      if (!validDeliveryFacts(delivery)) return "invalid";
      const side = battingSide(match, delivery.innings);
      const batting = teamPlayers(match, side);
      const bowling = teamPlayers(match, side === "A" ? "B" : "A");
      if (
        !side ||
        !batting.includes(delivery.striker) ||
        (delivery.non_striker
          ? !batting.includes(delivery.non_striker) || delivery.non_striker === delivery.striker
          : !before.cfg.rules.lastManBats) ||
        !bowling.includes(delivery.bowler) ||
        (delivery.wicket &&
          (!batting.includes(delivery.wicket.playerOut) ||
            [delivery.wicket.fielder, delivery.wicket.assistedBy].some(
              (player) => player && !bowling.includes(player),
            )))
      )
        return "invalid";
    }
  }

  if (kind === "ball" && delivery) {
    effects = ballTransition(match, [...deliveries, delivery], delivery, before).patch;
    if (!matchesEffects(effects)) return "invalid";
  }
  if (kind === "undo" && oldBall) {
    if (canonical(delivery) !== canonical(oldBall.value)) return "invalid";
    effects = undoTransition(oldBall.value);
    if (!matchesEffects(effects)) return "invalid";
  }
  if (kind === "edit") {
    if (Object.keys(patch).length) return "invalid";
    if (oldBall && oldBall === latest && delivery && match.status !== "abandoned") {
      const revised = deliveries.map((ball) => ball.id === delivery.id ? delivery : ball);
      const originalInnings = { ...match, tie_break_toss_winner: null, live: { innings: delivery.innings } };
      const base = derive(originalInnings, deliveries);
      const correction = ballTransition(originalInnings, revised, delivery, base).patch;
      const manualPause = match.status === "paused" && !before.needsSuperOver && !before.needsDecidingToss;
      const preservePause = manualPause && correction.status === ballTransition(originalInnings, deliveries, oldBall.value, base).patch.status;
      effects = preservePause ? { ...correction, status: "paused" } : correction;
    }
  }

  const upperLimit = (value: number | undefined, max: number) =>
    value === undefined || (Number.isInteger(value) && value >= 1 && value <= max);
  if (!upperLimit(patch.overs, 100) || !upperLimit(patch.balls_per_over, 12)) return "invalid";
  const beforeToss =
    kind === "state" &&
    match.status === "scheduled" &&
    match.toss_winner === null &&
    !deliveries.length;
  if (
    ["overs", "balls_per_over", "toss_winner", "toss_decision"].some((key) =>
      Object.hasOwn(patch, key),
    ) &&
    !beforeToss
  )
    return "invalid";
  if (patch.toss_winner !== undefined && !choice("A", "B")(patch.toss_winner)) return "invalid";
  if (patch.toss_decision !== undefined && !choice("bat", "bowl")(patch.toss_decision))
    return "invalid";
  if (
    patch.tie_break_toss_winner != null &&
    (kind !== "state" ||
      !before.needsDecidingToss ||
      !choice("A", "B")(patch.tie_break_toss_winner))
  )
    return "invalid";
  if (
    patch.tie_break_toss_winner === null &&
    match.tie_break_toss_winner !== null &&
    kind !== "undo" &&
    kind !== "edit" &&
    !correctingToss
  )
    return "invalid";

  const next = replay({ match, deliveries }, [{ ...operation, patch: effects }]);
  if (next.match.status !== match.status && !statusAllowed[match.status]?.includes(next.match.status))
    return "invalid";
  next.match = { ...next.match, score_revision: nextRevision(revision), updated_at: now };
  try {
    validateScoreHistory(next.match, next.deliveries);
  } catch (error) {
    if (!(error instanceof ScoreHistoryConflict)) throw error;
    return kind === "edit" ? { conflict: error.message } : "invalid";
  }
  const after = derive(next.match, next.deliveries);
  if (after.innings > before.innings + 1 ||
      (after.innings < before.innings && kind !== "undo" && kind !== "edit"))
    return "invalid";
  const bowler = getLive(next.match).bowler;
  if (kind === "state" && bowler && (after.innings !== before.innings || bowler !== getLive(match).bowler) &&
      bowlerEligibility(after.current, after.cfg, bowler))
    return "invalid";

  const changes: Change[] = [{ before: row, after: { ...row, value: next.match } }];
  if (delivery) {
    changes.push({
      before: oldBall ?? null,
      after:
        kind === "undo"
          ? null
          : {
              entity: "delivery",
              id: delivery.id,
              tournamentId: row.tournamentId,
              matchId: row.id,
              seq: delivery.seq,
              innings: delivery.innings,
              value: delivery,
            },
    });
  }
  return { operation: command.operation, result: next, changes, changedMatch: row.id };
}

export function decide(command: Command, rows: RecordRow[], now: string): Decision {
  const matches = recordsOf(rows, "match");
  const deliveries = recordsOf(rows, "delivery").sort(
    (a, b) => a.innings - b.innings || a.seq - b.seq,
  );
  switch (command.operation) {
    case "applyScoreOperation":
    case "editScheduledFixture":
    case "deleteScheduledFixture": {
      const row = matches.find((row) => row.id === command.arguments[0]);
      if (!row || !writable(row.value)) return "invalid";
      const balls = deliveries.filter((ball) => ball.matchId === row.id);
      if (command.operation === "applyScoreOperation") return decideScore(command, row, balls, now);
      if (row.value.status !== "scheduled" || balls.length) return "invalid";
      if (command.operation === "deleteScheduledFixture") {
        return {
          operation: command.operation,
          result: undefined,
          changes: [{ before: row, after: null }],
          changedMatch: row.id,
        };
      }
      const patch = command.arguments[2];
      if (
        patch.match_date !== null &&
        (!/^\d{4}-\d{2}-\d{2}$/.test(patch.match_date) ||
          !Number.isFinite(Date.parse(patch.match_date)) ||
          new Date(patch.match_date).toISOString().slice(0, 10) !== patch.match_date)
      )
        return "invalid";
      if (
        patch.scheduled_time !== null &&
        !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(patch.scheduled_time)
      )
        return "invalid";
      const match = {
        ...row.value,
        ...patch,
        venue: patch.venue?.trim() || null,
        updated_at: now,
        score_revision: nextRevision(row.value.score_revision),
      };
      return {
        operation: command.operation,
        result: undefined,
        changes: [{ before: row, after: { ...row, value: match } }],
        changedMatch: row.id,
      };
    }
    case "setTournamentPresentation": {
      const [id, playing, seconds] = command.arguments;
      if (
        !Number.isInteger(seconds) ||
        seconds < 5 ||
        seconds > 10 ||
        (playing &&
          !matches.some(
            (row) => writable(row.value) && row.value.status === "completed" && isFinal(row.value),
          ))
      )
        return "invalid";
      const before = recordsOf(rows, "presentation")[0] ?? null;
      return {
        operation: command.operation,
        result: undefined,
        changes: [
          {
            before,
            after: {
              entity: "presentation",
              id,
              tournamentId: id,
              value: { playing, seconds },
            },
          },
        ],
      };
    }
    case "syncPlayoffs": {
      const context = command.arguments[0];
      const playoff = recordsOf(rows, "playoff")[0]?.value ?? null;
      const stored = {
        tournament: recordsOf(rows, "tournament")[0]?.value,
        playoff,
        teams: recordsOf(rows, "team").map((row) => row.value),
        groups: recordsOf(rows, "group").map((row) => row.value),
        matches: matches.map((row) => row.value),
        deliveries: deliveries.map((row) => ({ ...row.value, match_id: row.matchId })),
      };
      // The request's token is not trusted; compare actual facts (including
      // membership), then evaluate the durable snapshot with the shared resolver.
      const byId = <T extends { id: string }>(a: T, b: T) => a.id.localeCompare(b.id);
      for (const key of ["teams", "groups", "matches", "deliveries"] as const) {
        if (canonical([...stored[key]].sort(byId)) !== canonical([...context[key]].sort(byId)))
          return "invalid";
      }
      if (
        canonical(stored.tournament) !== canonical(context.tournament) ||
        canonical(playoff) !== canonical(context.playoff)
      )
        return "invalid";
      if (!playoff?.approved) return "no-change";
      const states = resolveDraw(playoff.draw, stored.matches, stored.deliveries);
      return states.some((state) => state.status === "ready" || state.status === "conflict")
        ? "gated"
        : "no-change";
    }
    default:
      return "gated";
  }
}
