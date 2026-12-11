import { computeInnings, type Delivery } from "./engine";
import { derive } from "./match-derivation";
import type { Derived, LiveState, MatchRow } from "./match-types";

/** Deterministic effects of recording a ball. Selection of players remains a state operation. */
export function ballTransition(match: MatchRow, deliveries: Delivery[], ball: Delivery, before: Derived, swapAfter = false) {
  const innings = ball.innings;
  const inningsState = computeInnings(
    deliveries.filter((delivery) => delivery.innings === innings),
    before.cfg,
    before.target,
  );
  let live: LiveState = {
    innings,
    striker: inningsState.next.striker,
    nonStriker: inningsState.next.nonStriker,
    bowler: inningsState.next.overComplete ? null : ball.bowler,
  };
  if (swapAfter) live = { ...live, striker: live.nonStriker, nonStriker: live.striker };
  const patch: Partial<MatchRow> = { live: { ...live }, status: "live" };
  if (inningsState.complete) {
    if (innings === 1 || innings === 3) {
      patch.live = { innings: innings === 1 ? 2 : 4 };
      patch.status = "innings_break";
    } else {
      patch.live = { innings };
      const completed = derive({ ...match, ...patch }, deliveries);
      patch.status = completed.needsSuperOver || completed.needsDecidingToss ? "paused" : "completed";
    }
  }
  return { patch, inningsState };
}

export function undoTransition(ball: Delivery): Partial<MatchRow> {
  return {
    tie_break_toss_winner: null,
    status: "live",
    live: {
      innings: ball.innings,
      striker: ball.striker,
      nonStriker: ball.non_striker || null,
      bowler: ball.bowler,
    },
  };
}

/** Historical records can retain legacy fielder metadata, but not impossible dismissals. */
export function validDeliveryFacts(ball: Delivery): boolean {
  const { wicket, extra_type, runs_bat, extras } = ball;
  if (!ball.striker || !ball.bowler || ball.striker === ball.non_striker) return false;
  if (extra_type === "none" ? extras !== 0 : extras < 1 && !(extra_type === "penalty" && wicket?.kind === "retired_hurt"))
    return false;
  if (runs_bat && !["none", "noball"].includes(extra_type)) return false;
  if (!wicket) return true;
  const { kind, playerOut } = wicket;
  if (playerOut !== ball.striker && playerOut !== ball.non_striker) return false;
  if (!playerOut) return false;
  if (!["run_out", "obstructing", "retired_out", "retired_hurt"].includes(kind) && playerOut !== ball.striker)
    return false;
  if (extra_type === "noball" && !["run_out", "obstructing"].includes(kind)) return false;
  if (extra_type === "wide" && !["run_out", "stumped", "hit_wicket", "obstructing"].includes(kind)) return false;
  return extra_type !== "penalty" || kind === "retired_hurt";
}
