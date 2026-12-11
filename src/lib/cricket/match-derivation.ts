import { requiresDecider } from "./match-stage";
import { computeInnings, matchResult, normalizeRules, type Delivery, type DeliveryObserver, type MatchConfig } from "./engine";
import type { MatchRow, LiveState, Derived } from "./match-types";

export const getLive = (m: MatchRow): LiveState => (m.live ?? {}) as LiveState;

export function configOf(m: MatchRow): MatchConfig {
  return {
    overs: m.overs,
    ballsPerOver: m.balls_per_over,
    playersPerTeam: m.players_per_team,
    rules: normalizeRules(m.rules),
  };
}

/** Which side ("A"|"B") bats in the given innings, based on the toss. */
export function battingSide(m: MatchRow, innings: 1 | 2 | 3 | 4): "A" | "B" | null {
  if (!m.toss_winner || !m.toss_decision) return null;
  const other = m.toss_winner === "A" ? "B" : "A";
  const first = m.toss_decision === "bat" ? m.toss_winner : other;
  return (innings === 1 || innings === 4) ? (first as "A" | "B") : first === "A" ? "B" : "A";
}

export const teamName = (m: MatchRow, side: "A" | "B" | null) =>
  side === "A" ? m.team_a : side === "B" ? m.team_b : "";
export const teamPlayers = (m: MatchRow, side: "A" | "B" | null) =>
  side === "A" ? m.team_a_players : side === "B" ? m.team_b_players : [];

export function derive(m: MatchRow, deliveries: Delivery[], observe?: DeliveryObserver): Derived {
  const regulationCfg = configOf(m);
  const innings = getLive(m).innings ?? 1;
  const superCfg: MatchConfig = { ...regulationCfg, overs: 1, ballsPerOver: 6,
    rules: { ...regulationCfg.rules, lastManBats: false, maxWickets: Math.min(2, Math.max(1, m.players_per_team - 1)), maxOversPerBowler: 1 } };
  const cfg = innings >= 3 ? superCfg : regulationCfg;
  const first = computeInnings(deliveries.filter(d => d.innings === 1), regulationCfg, null, observe);
  const target = first.complete || innings >= 2 ? first.runs + 1 : null;
  const second = computeInnings(deliveries.filter(d => d.innings === 2), regulationCfg, target, observe);
  const superDeliveries = deliveries.filter(d => d.innings >= 3);
  const superFirst = computeInnings(superDeliveries.filter(d => d.innings === 3), superCfg, null, observe);
  const superSecond = computeInnings(superDeliveries.filter(d => d.innings === 4), superCfg, superFirst.runs + 1, observe);
  const tied = first.complete && second.complete && first.runs === second.runs;
  const decider = tied && requiresDecider(m.rules) && !["abandoned", "cancelled"].includes(m.status);
  const needsSuperOver = decider && innings < 3;
  const superDone = decider && superFirst.complete && superSecond.complete;
  const needsDecidingToss = superDone && superFirst.runs === superSecond.runs && !m.tie_break_toss_winner;
  const s1 = battingSide(m, 1), s2 = battingSide(m, 2);
  let winner: Derived["winner"] = first.complete && second.complete
    ? (second.runs > first.runs ? s2 : first.runs > second.runs ? s1 : "tie") : null;
  let result = innings >= 2 ? matchResult(first, second, regulationCfg, teamName(m, s1), teamName(m, s2)) : null;
  if (decider) {
    winner = null;
    result = "Match tied - Super Over required";
    if (innings >= 3) result = "Match tied - Super Over in progress";
    if (superDone) {
      if (superFirst.runs !== superSecond.runs) {
        winner = superFirst.runs > superSecond.runs ? s2 : s1;
        result = teamName(m, winner) + " won the Super Over";
      } else {
        winner = m.tie_break_toss_winner === "A" || m.tie_break_toss_winner === "B" ? m.tie_break_toss_winner : null;
        result = winner ? teamName(m, winner) + " won by deciding toss (Super Over tied)" : "Super Over tied - deciding toss required";
      }
    }
  }
  const bs = battingSide(m, innings);
  return {
    cfg, regulationCfg, first, second, superFirst, superSecond, superDeliveries,
    needsSuperOver, needsDecidingToss, winner, innings,
    current: innings === 1 ? first : innings === 2 ? second : innings === 3 ? superFirst : superSecond,
    target: innings === 2 ? target : innings === 4 ? superFirst.runs + 1 : null,
    battingSide: bs, bowlingSide: bs ? (bs === "A" ? "B" : "A") : null, result,
  };
}

