import { bowlerEligibility, countsAsWicket, isLastMan, type Delivery } from "./engine";
import { battingSide, derive, getLive, teamPlayers } from "./match-derivation";
import { requiresDecider } from "./match-stage";
import type { MatchRow } from "./match-types";
import { validDeliveryFacts } from "./scoring-transition";

export class ScoreHistoryConflict extends Error {}

/** Delivery order and playability can be replayed from the log. Historical
 * scorer choices (eligible players and strike swaps) are not reconstructed. */
export function validateScoreHistory(match: MatchRow, deliveries: Delivery[]): void {
  const hasToss = (match.toss_winner === "A" || match.toss_winner === "B") &&
    (match.toss_decision === "bat" || match.toss_decision === "bowl");
  const requiresToss = deliveries.length > 0 || ["live", "innings_break", "completed", "paused"].includes(match.status);
  if ((requiresToss || match.toss_winner != null || match.toss_decision != null) && !hasToss)
    throw new ScoreHistoryConflict("Set both the toss winner and decision before scoring");
  if (["scheduled", "cancelled"].includes(match.status) && deliveries.length)
    throw new ScoreHistoryConflict("Scheduled or cancelled matches cannot contain deliveries");

  const serial = [0, 0, 0, 0, 0];
  const score = derive(match, deliveries, (ball, before, cfg, ended) => {
    const inning = ball.innings;
    const side = battingSide(match, inning);
    const batters = teamPlayers(match, side);
    const bowlers = teamPlayers(match, side === "A" ? "B" : side === "B" ? "A" : null);
    const dismissed = (name: string) => before.batters.some(
      (batter) => batter.name === name && countsAsWicket(batter.out),
    );
    const participants = [ball.striker, ball.non_striker].filter(Boolean);
    if (
      ended || ball.seq !== ++serial[inning]! || !validDeliveryFacts(ball) ||
      (participants.length === 1) !== isLastMan(cfg, before.wickets) ||
      participants.some((name) => !batters.includes(name) || dismissed(name)) ||
      [before.next.striker, before.next.nonStriker].some((name) => name && !participants.includes(name)) ||
      !bowlers.includes(ball.bowler) || bowlerEligibility(before, cfg, ball.bowler) ||
      [ball.wicket?.fielder, ball.wicket?.assistedBy].some((name) => name && !bowlers.includes(name))
    ) {
      throw new ScoreHistoryConflict("Review innings " + inning + ", delivery " + ball.seq + " before applying this correction");
    }
  });

  const live = getLive(match);
  const batters = teamPlayers(match, score.battingSide);
  const bowlers = teamPlayers(match, score.bowlingSide);
  const decider = requiresDecider(match.rules) && score.first.complete && score.second.complete && score.first.runs === score.second.runs;
  const canDecideByToss = decider && score.innings === 4 &&
    score.superFirst.complete && score.superSecond.complete && score.superFirst.runs === score.superSecond.runs;
  if (
    deliveries.some((ball) => ball.innings > score.innings) ||
    (score.innings >= 2 && !score.first.complete) ||
    (score.innings >= 3 && !decider) ||
    (score.innings === 4 && !score.superFirst.complete) ||
    (match.status === "innings_break" && (score.innings === 1 || serial[score.innings] !== 0)) ||
    (match.status === "live" && score.current.complete) ||
    (match.status === "completed" && (score.innings < 2 || !score.winner || !score.current.complete)) ||
    (match.tie_break_toss_winner != null && (match.status !== "completed" || !canDecideByToss ||
      !["A", "B"].includes(match.tie_break_toss_winner)))
  ) throw new ScoreHistoryConflict("Reconcile the innings, result and toss before applying this correction");

  const lone = isLastMan(score.cfg, score.current.wickets);
  const liveBatters = new Set([live.striker, live.nonStriker, score.current.next.striker, score.current.next.nonStriker].filter(Boolean));
  if (
    (!score.current.complete && liveBatters.size > (lone ? 1 : 2)) ||
    (live.striker != null && live.striker === live.nonStriker) ||
    (live.nonStriker != null && lone) ||
    [live.striker, live.nonStriker].some((name) => name != null && (!batters.includes(name) ||
      score.current.batters.some((batter) => batter.name === name && countsAsWicket(batter.out)))) ||
    (live.bowler != null && !bowlers.includes(live.bowler))
  ) throw new ScoreHistoryConflict("Review the current batter and bowler selections before applying this correction");
}
