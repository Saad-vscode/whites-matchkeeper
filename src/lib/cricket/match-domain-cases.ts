// Shared assertions executed in both jsdom and Node test environments.
import { describe, expect, it, expectTypeOf } from "vitest";
import type { Tables } from "@/integrations/supabase/types";
import type { MatchRow } from "./match-types";
import type { Delivery } from "./engine";
import { derive, battingSide, getLive, teamName, teamPlayers } from "./match-derivation";

const game = (patch: Partial<MatchRow> = {}): MatchRow => ({
  id: "match", created_by: "owner", created_at: "", updated_at: "", name: "Match",
  balls_per_over: 4, overs: 1, players_per_team: 3, rules: {}, live: { innings: 1 },
  status: "live", score_revision: 0, team_a: "Lions", team_b: "Tigers",
  team_a_players: ["a", "b", "c"], team_b_players: ["x", "y", "z"],
  team_a_id: null, team_b_id: null, tournament_id: null, result: null,
  toss_winner: "A", toss_decision: "bat", tie_break_toss_winner: null,
  match_date: null, scheduled_time: null, venue: null,
  platform_archived: false, platform_deleted_at: null, platform_disabled: false, platform_hidden: false,
  ...patch,
});
const ball = (patch: Partial<Delivery> = {}): Delivery => ({
  id: "ball", innings: 1, seq: 1, striker: "a", non_striker: "b", bowler: "x",
  runs_bat: 0, extra_type: "none", extras: 0, wicket: null, ...patch,
});
const over = (innings: Delivery["innings"], runs: number, count = 4) =>
  Array.from({ length: count }, (_, i) => ball({ id: `${innings}-${i}`, innings, seq: i + 1, runs_bat: i === 0 ? runs : 0 }));
const regulation = [...over(1, 5), ...over(2, 5)];
const playoff = (patch: Partial<MatchRow> = {}) => game({ rules: { playoffNode: "final" }, live: { innings: 2 }, ...patch });

export function matchDomainCases() {
  describe("pure match derivation", () => {
    it("retains exact database record structure without a domain database dependency", () => {
      expectTypeOf<MatchRow>().toEqualTypeOf<Tables<"matches">>();
      expect(game().score_revision).toBe(0);
    });
    it("derives an empty innings and preserves live selections", () => {
      const m = game({ live: { innings: 1, striker: "a" } });
      expect(getLive(m).striker).toBe("a");
      expect(derive(m, [])).toMatchObject({ innings: 1, target: null, result: null, winner: null, current: { runs: 0, wickets: 0 } });
      expect(teamName(m, "A")).toBe("Lions");
      expect(teamPlayers(m, "B")).toEqual(["x", "y", "z"]);
    });
    it("derives boundaries and completes a configurable four-ball over", () => {
      const d = derive(game(), [ball({ runs_bat: 4 }), ball({ seq: 2, runs_bat: 6 }), ball({ seq: 3, runs_bat: 1 }), ball({ seq: 4 })]);
      expect(d.current).toMatchObject({ runs: 11, wickets: 0, legalBalls: 4, complete: true });
      expect(d.cfg.ballsPerOver).toBe(4);
    });
    it("counts wide and no-ball extras without consuming legal deliveries", () => {
      const d = derive(game({ rules: { wideRuns: 2, noBallRuns: 2 } }), [ball({ extra_type: "wide", extras: 2 }), ball({ seq: 2, extra_type: "noball", extras: 2, runs_bat: 4 })]);
      expect(d.current).toMatchObject({ runs: 8, legalBalls: 0, complete: false });
    });
    it("ends an innings at the configured wicket cap", () => {
      const d = derive(game({ players_per_team: 12, rules: { maxWickets: 1 } }), [ball({ wicket: { kind: "bowled", playerOut: "a" } })]);
      expect(d.current).toMatchObject({ wickets: 1, complete: true });
    });
    it("preserves last-man rules", () => {
      const deliveries = [ball({ wicket: { kind: "bowled", playerOut: "a" } }), ball({ seq: 2, wicket: { kind: "caught", playerOut: "b" } })];
      expect(derive(game(), deliveries).current.complete).toBe(true);
      expect(derive(game({ rules: { lastManBats: true } }), deliveries).current.complete).toBe(false);
    });
    it("completes a chase and derives target and winner", () => {
      expect(derive(game({ live: { innings: 2 } }), [...over(1, 5), ball({ innings: 2, runs_bat: 6 })])).toMatchObject({ target: 6, winner: "B", result: "Tigers won by 2 wickets", current: { complete: true } });
    });
    it("derives a defended total", () => {
      expect(derive(game({ live: { innings: 2 } }), [...over(1, 5), ...over(2, 3)])).toMatchObject({ winner: "A", result: "Lions won by 2 runs" });
    });
    it("keeps regulation ties for group matches", () => {
      expect(derive(game({ live: { innings: 2 } }), regulation)).toMatchObject({ winner: "tie", result: "Match tied", needsSuperOver: false });
    });
    it("requires a Super Over for a playoff tie", () => {
      expect(derive(playoff(), regulation)).toMatchObject({ winner: null, needsSuperOver: true, result: "Match tied - Super Over required" });
    });
    it("uses six-ball Super Overs and reverses batting order", () => {
      const m = playoff({ live: { innings: 3 } });
      expect(battingSide(m, 3)).toBe("B"); expect(battingSide(m, 4)).toBe("A");
      expect(derive(m, [...regulation, ...over(3, 4, 5)])).toMatchObject({ cfg: { ballsPerOver: 6, overs: 1 }, current: { complete: false }, result: "Match tied - Super Over in progress" });
    });
    it("derives a Super Over chase win", () => {
      expect(derive(playoff({ live: { innings: 4 } }), [...regulation, ...over(3, 4, 6), ball({ innings: 4, runs_bat: 6 })])).toMatchObject({ target: 5, winner: "A", result: "Lions won the Super Over" });
    });
    it("requires and resolves a deciding toss after a tied Super Over", () => {
      const ds = [...regulation, ...over(3, 4, 6), ...over(4, 4, 6)];
      expect(derive(playoff({ live: { innings: 4 } }), ds).needsDecidingToss).toBe(true);
      expect(derive(playoff({ live: { innings: 4 }, tie_break_toss_winner: "B" }), ds)).toMatchObject({ winner: "B", needsDecidingToss: false, result: "Tigers won by deciding toss (Super Over tied)" });
    });
    it("does not require deciders for cancelled matches and handles absent toss", () => {
      expect(derive(playoff({ status: "cancelled" }), regulation).needsSuperOver).toBe(false);
      expect(battingSide(game({ toss_winner: null }), 1)).toBeNull();
      expect(battingSide(game({ toss_decision: "bowl" }), 1)).toBe("B");
    });
  });
}
