import { describe, expect, expectTypeOf, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript";
import type { Tables } from "@/integrations/supabase/types";
import type { MatchRow } from "./match-types";
import { tournamentSummary, type TournamentDelivery, type TournamentTeam } from "./tournament-summary";

const game = (patch: Partial<MatchRow> = {}): MatchRow => ({
  id: "m", created_by: "owner", created_at: "", updated_at: "", name: "Match",
  balls_per_over: 4, overs: 1, players_per_team: 3, rules: {}, live: { innings: 2 },
  status: "completed", score_revision: 0, team_a: "Lions", team_b: "Tigers",
  team_a_players: ["Alex", "Ben", "Idle"], team_b_players: ["Alex", "Zed", "Idle"],
  team_a_id: "a", team_b_id: "b", tournament_id: null, result: null,
  toss_winner: "A", toss_decision: "bat", tie_break_toss_winner: null,
  match_date: null, scheduled_time: null, venue: null,
  platform_archived: false, platform_deleted_at: null, platform_disabled: false, platform_hidden: false,
  ...patch,
});
const ball = (patch: Partial<TournamentDelivery> = {}): TournamentDelivery => ({
  match_id: "m", id: "ball", innings: 1, seq: 1, striker: "Alex", non_striker: "Ben", bowler: "Zed",
  runs_bat: 0, extra_type: "none", extras: 0, wicket: null, ...patch,
});
const teams: TournamentTeam[] = ["a", "b"].map(id => ({
  id, name: id === "a" ? "Lions" : "Tigers", captain: null, vice_captain: null,
  color: "teal", created_at: "", logo_url: null, players: [], short_name: null, tournament_id: "t",
}));
const innings = (n: TournamentDelivery["innings"], runs: number) => Array.from({ length: 4 }, (_, i) => ball({
  id: `${n}-${i}`, innings: n, seq: i + 1, runs_bat: i === 0 ? runs : 0,
  non_striker: n === 1 ? "Ben" : "Zed", bowler: n === 1 ? "Zed" : "Ben",
}));
const regulation = [...innings(1, 4), ...innings(2, 4)];
const rich = [
  ball({ id: "1", seq: 1, runs_bat: 4 }), ball({ id: "2", seq: 2, runs_bat: 6 }),
  ball({ id: "3", seq: 3, extra_type: "wide", extras: 2 }),
  ball({ id: "4", seq: 4, extra_type: "noball", extras: 1, runs_bat: 1 }),
  ball({ id: "5", seq: 5, wicket: { kind: "caught", playerOut: "Alex", fielder: "Alex" } }),
  ball({ id: "6", seq: 6, striker: "Ben", non_striker: "Idle", wicket: { kind: "run_out", playerOut: "Ben", fielder: null } }),
  ...innings(2, 6),
];
const scenarios = [
  { name: "empty", matches: [] as MatchRow[], balls: [] as TournamentDelivery[], teams },
  { name: "identity extras fielding and aggregation", matches: [game(), game({ id: "m2", balls_per_over: 6 })], balls: [...rich, ...rich.map(d => ({ ...d, id: "copy-" + d.id, match_id: "m2" }))], teams },
  ...["completed", "live", "scheduled", "abandoned", "cancelled"].map(status => ({ name: status, matches: [game({ status })], balls: regulation, teams })),
  { name: "nullable IDs and missing teams", matches: [game({ team_a_id: null, team_b_id: null, rules: null, live: null, toss_winner: null })], balls: rich, teams: [] },
  { name: "qualifier eligibility", matches: [game(), game({ id: "q", status: "scheduled", rules: { playoffNode: "qualifier1" } })], balls: rich, teams },
  { name: "Super Over", matches: [game({ rules: { playoffNode: "final" }, live: { innings: 4 } })], balls: [...regulation, ...innings(3, 2), ...innings(4, 6)], teams },
];

describe("pure tournament summary compatibility", () => {
  it("requires an eligible stage title, including scheduled qualifiers, for series awards", () => {
    expect(tournamentSummary([game()], rich, teams).seriesPlayers).toEqual([]);
    const qualifier = game({ id: "q", status: "scheduled", rules: { tournamentStage: { kind: "other", title: "Qualifier 1" } } });
    const s = tournamentSummary([game(), qualifier], rich, teams);
    expect(s.seriesPlayers.length).toBeGreaterThan(0);
    expect(s.seriesPlayers.every(p => ["a", "b"].includes(p.teamId))).toBe(true);
    expect(tournamentSummary([game(), { ...qualifier, status: "cancelled" }], rich, teams).seriesPlayers).toEqual([]);
    // A playoffNode alone enables a match decider but did not establish series eligibility.
    expect(tournamentSummary(scenarios[8]!.matches, rich, teams).seriesPlayers).toEqual([]);
  });
  it("preserves ranking fallback, qualification and formatted values", () => {
    const s = tournamentSummary([game()], regulation, teams);
    const runs = s.leaderboards.find(b => b.id === "runs")!.rows;
    expect(runs.map(r => r.player.teamId)).toEqual(["a", "b"]);
    expect(runs.map(r => r.value)).toEqual(["4", "4"]);
    expect(s.leaderboards.find(b => b.id === "average")!.rows).toEqual([]);
    expect(s.leaderboards.find(b => b.id === "strikeRate")!.rows.map(r => r.value)).toEqual(["100.00", "100.00"]);
  });
  it("excludes Super Over deliveries from player totals and keeps incomplete outcomes null", () => {
    const c = scenarios[9]!;
    const summary = tournamentSummary(c.matches, c.balls, teams);
    expect(summary.players).toEqual(tournamentSummary(c.matches, regulation, teams).players);
    expect(tournamentSummary([game({ status: "live" })], regulation, teams).matches[0]!.outcome).toBeNull();
    expect(tournamentSummary([game({ status: "abandoned" })], regulation, teams).matches[0]!.noResult).toBe(true);
  });
  it("executes the same summary in real Node and jsdom for every scenario", async () => {
    expect(typeof window).toBe("object");
    const script = `
      const fs=require('fs'),ts=require('typescript'),assert=require('assert/strict');
      assert.equal(typeof window,'undefined');
      const cache={};
      function load(name) {
        if(cache[name]) return cache[name].exports;
        const mod={exports:{}};cache[name]=mod;
        const code=ts.transpileModule(fs.readFileSync('src/lib/cricket/'+name+'.ts','utf8'),{
          compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
        }).outputText;
        new Function('require','exports',code)(spec=>{
          assert.ok(['./engine','./match-derivation','./match-stage','./tournament'].includes(spec),spec);
          return load(spec.slice(2));
        },mod.exports);
        return mod.exports;
      }
      const api=load('tournament-summary');
      const cases=JSON.parse(fs.readFileSync(0,'utf8'));
      process.stdout.write(require('v8').serialize(cases.map(c=>api.tournamentSummary(c.matches,c.balls,c.teams))).toString('base64'));
    `;
    const encoded = execFileSync(process.execPath, ["-e", script], { input: JSON.stringify(scenarios), encoding: "utf8", timeout: 20000 });
    const { deserialize } = await import("node:v8");
    expect(deserialize(Buffer.from(encoded, "base64"))).toEqual(scenarios.map(c => tournamentSummary(c.matches, c.balls, c.teams)));
  });
  it("has a complete acyclic host-independent graph including type edges", () => {
    const root = resolve("src/lib/cricket");
    const allowed = new Set(["tournament-summary", "tournament-types", "tournament", "engine", "match-types", "match-derivation", "match-stage"].map(n => resolve(root, n + ".ts")));
    const seen = new Set<string>(), active = new Set<string>();
    const visit = (file: string) => {
      expect(allowed.has(file), file).toBe(true);
      expect(active.has(file), "cycle: " + file).toBe(false);
      if (seen.has(file)) return;
      active.add(file);
      const ast = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      const walk = (node: ts.Node) => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
          const spec = (node.moduleSpecifier as ts.StringLiteral).text;
          expect(spec.startsWith("./"), spec).toBe(true);
          visit(resolve(dirname(file), spec + ".ts"));
        }
        if (ts.isIdentifier(node)) expect(["window", "document", "navigator", "localStorage", "sessionStorage", "indexedDB", "globalThis", "fetch", "XMLHttpRequest", "WebSocket", "process", "require", "Date", "performance"]).not.toContain(node.text);
        expect(node.kind).not.toBe(ts.SyntaxKind.ImportKeyword);
        ts.forEachChild(node, walk);
      };
      walk(ast); active.delete(file); seen.add(file);
    };
    visit(resolve(root, "tournament-summary.ts"));
    expect(seen).toEqual(allowed);
  });
  // Captured before extraction from 696c454. Update only after a deliberate rule review.
  it.each(scenarios)("preserves complete checkpoint output: $name", c => {
    expect(tournamentSummary(c.matches, c.balls, c.teams)).toMatchSnapshot();
  });
  it("preserves the complete generated record contract without importing it in production", () => {
    expectTypeOf<TournamentTeam>().toEqualTypeOf<Tables<"tournament_teams">>();
    expectTypeOf<Parameters<typeof tournamentSummary>[0][number]>().toEqualTypeOf<MatchRow>();
    expectTypeOf<TournamentTeam["vice_captain"]>().toEqualTypeOf<string | null>();
    expectTypeOf<Pick<TournamentTeam, "vice_captain">>().toEqualTypeOf<{ vice_captain: string | null }>();
    expect(teams[0]!.vice_captain).toBeNull();
  });
  it("retains team-scoped identity, accumulation and missing fielding information", () => {
    const c = scenarios[1]!;
    const s = tournamentSummary(c.matches, c.balls, teams);
    expect(s.players.filter(p => p.name === "Alex")).toHaveLength(2);
    expect(s.players.find(p => p.name === "Alex" && p.teamId === "a")).toMatchObject({ runs: 22, fours: 2, sixes: 2, matches: 2, dismissals: 2 });
    expect(s.players.find(p => p.name === "Zed" && p.teamId === "b")!.wickets).toBe(2);
    expect(s.fieldingIssues).toHaveLength(2);
    expect(s.leaderboards.find(b => b.id === "average")!.rows.every(r => r.player.dismissals > 0)).toBe(true);
    expect(s.players.find(p => p.name === "Idle" && p.teamId === "a")!.runs).toBe(0);
  });
});
