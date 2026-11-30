import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript";
import type { Delivery } from "./engine";
import type { MatchRow } from "./match-types";
import { matchOutcome, standings, type Outcome } from "./tournament";

const game = (patch: Partial<MatchRow> = {}): MatchRow => ({
  id: "match", created_by: "owner", created_at: "", updated_at: "", name: "Match",
  balls_per_over: 4, overs: 1, players_per_team: 3, rules: {}, live: { innings: 2 },
  status: "completed", score_revision: 0, team_a: "Lions", team_b: "Tigers",
  team_a_players: ["a", "b", "c"], team_b_players: ["x", "y", "z"],
  team_a_id: "a", team_b_id: "b", tournament_id: null, result: null,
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
  Array.from({ length: count }, (_, i) => ball({ id: innings + "-" + i, innings, seq: i + 1, runs_bat: i === 0 ? runs : 0 }));
const tied = [...over(1, 5), ...over(2, 5)];
const cases = [
  { name: "defended total", match: game(), balls: [...over(1, 5), ...over(2, 3)], winner: "A" },
  { name: "completed chase", match: game(), balls: [...over(1, 5), ...over(2, 6, 1)], winner: "B" },
  { name: "incomplete innings", match: game({ status: "live" }), balls: over(1, 5, 1), winner: null },
  { name: "missing toss", match: game({ toss_winner: null }), balls: tied, winner: null },
  { name: "regulation tie", match: game(), balls: tied, winner: "tie" },
  { name: "pending Super Over", match: game({ rules: { playoffNode: "final" } }), balls: tied, winner: null },
  { name: "Super Over winner", match: game({ rules: { playoffNode: "final" }, live: { innings: 4 } }),
    balls: [...tied, ...over(3, 3, 6), ...over(4, 4, 1)], winner: "A" },
  { name: "deciding toss winner", match: game({ rules: { playoffNode: "final" }, live: { innings: 4 }, tie_break_toss_winner: "B" }),
    balls: [...tied, ...over(3, 3, 6), ...over(4, 3, 6)], winner: "B" },
];
const teams = [{ id: "a", name: "Zulu" }, { id: "b", name: "Alpha" }, { id: "c", name: "Charlie" }];
const points = { win: 2, tie: 1, loss: 0, noResult: 3 };
const outcome = (winner: Outcome["winner"], a: number, b: number, bpo = 4): Outcome =>
  ({ winner, A: { runs: a, balls: bpo }, B: { runs: b, balls: bpo }, ballsPerOver: bpo });
const rankingResults = [
  { teamA: "a", teamB: "c", outcome: outcome("A", 2, 0) },
  { teamA: "a", teamB: "c", outcome: outcome("B", 0, 10) },
  { teamA: "b", teamB: "c", outcome: outcome("tie", 5, 5) },
  { teamA: "b", teamB: "c", outcome: outcome("tie", 5, 5) },
];
const allOut = {
  match: game({ rules: { maxWickets: 1 } }),
  balls: [ball({ runs_bat: 4, wicket: { kind: "run_out", playerOut: "a" } }), ...over(2, 6, 1)],
};
const tables: Parameters<typeof standings>[] = [
  [teams, rankingResults, points, 4],
  [teams, rankingResults, points, 4, "points_wins_nrr"],
  [teams, [], points, 4],
  [teams, [{ teamA: "a", teamB: "b", outcome: null, noResult: true }], points, 4],
  [teams, [{ teamA: "a", teamB: "b", outcome: null, noResult: true }], { win: 2, tie: 1, loss: 0 }, 4],
  [teams, [
    { teamA: "a", teamB: "b", outcome: outcome("A", 12, 4, 4) },
    { teamA: "a", teamB: "b", outcome: outcome("A", 6, 3, 6) },
  ], points, 6],
];

describe("host-independent standings", () => {
  it.each(cases)("preserves $name", ({ match, balls, winner }) => {
    expect(matchOutcome(match, balls)?.winner ?? null).toBe(winner);
  });
  it("uses the full quota for all-out NRR and actual balls for the chase", () => {
    const result = matchOutcome(allOut.match, allOut.balls)!;
    expect(result).toEqual({ A: { runs: 4, balls: 4 }, B: { runs: 6, balls: 1 }, winner: "B", ballsPerOver: 4 });
    const rows = standings(teams, [{ teamA: "a", teamB: "b", outcome: result }], points, 4);
    expect(rows.find(r => r.teamId === "a")!.nrr).toBe(-20);
  });
  it("normalizes each match using its own balls-per-over configuration", () => {
    const rows = standings(...tables[5]!);
    expect(rows.find(r => r.teamId === "a")).toMatchObject({ runsFor: 18, ballsFaced: 10, nrr: 5.5 });
  });
  it("preserves ranking priority and alphabetical fallback", () => {
    const order = (rows: ReturnType<typeof standings>) => rows.filter(r => r.teamId !== "c").map(r => r.teamId);
    expect(order(standings(...tables[0]!))).toEqual(["b", "a"]);
    expect(order(standings(...tables[1]!))).toEqual(["a", "b"]);
    expect(standings(...tables[2]!).map(r => r.teamId)).toEqual(["b", "c", "a"]);
  });
  it("awards abandoned-match points without NRR and preserves the legacy fallback", () => {
    expect(standings(...tables[3]!).find(r => r.teamId === "a")).toMatchObject({ played: 1, noResult: 1, points: 3, nrr: 0, ballsFaced: 0 });
    expect(standings(...tables[4]!).find(r => r.teamId === "a")!.points).toBe(1);
  });
  it("keeps Super Over runs out of regulation NRR", () => {
    const c = cases[6]!;
    expect(matchOutcome(c.match, c.balls)).toEqual({ A: { runs: 5, balls: 4 }, B: { runs: 5, balls: 4 }, winner: "A", ballsPerOver: 4 });
  });
  it("preserves every non-import declaration byte-for-byte against 72e7926", () => {
    const old = execFileSync("git", ["show", "72e7926:src/lib/cricket/tournament.ts"], { encoding: "utf8" });
    const declarations = (s: string) => s.replace(/\r\n/g, "\n").split("\n").filter(l => !l.startsWith("import ")).join("\n");
    expect(declarations(readFileSync(resolve("src/lib/cricket/tournament.ts"), "utf8"))).toBe(declarations(old));
  });
  it("matches checkpoint outputs and current Node/jsdom outputs for every scenario", () => {
    const matches = [...cases, allOut];
    const expected = { outcomes: matches.map(c => matchOutcome(c.match, c.balls)), tables: tables.map(args => standings(...args)) };
    const script = `
      const fs=require('fs'),ts=require('typescript'),cp=require('child_process'),assert=require('assert/strict');
      assert.equal(typeof window,'undefined');
      const input=JSON.parse(fs.readFileSync(0,'utf8'));
      function run(checkpoint) {
        const cache={};
        function load(name) {
          if(cache[name]) return cache[name].exports;
          const file='src/lib/cricket/'+name+'.ts';
          const source=checkpoint?cp.execFileSync('git',['show','72e7926:'+file],{encoding:'utf8'}):fs.readFileSync(file,'utf8');
          const mod={exports:{}};cache[name]=mod;
          const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
          new Function('require','exports',code)(spec=>{
            // The old facade re-exported these exact checkpoint derivation functions.
            // Avoid loading its unrelated React/realtime hook; no cricket function is mocked.
            if(checkpoint&&name==='tournament'&&spec==='./match') return load('match-derivation');
            assert.ok(['./engine','./match-derivation','./match-stage'].includes(spec),'Unexpected dependency: '+spec);
            return load(spec.slice(2));
          },mod.exports);
          return mod.exports;
        }
        const api=load('tournament');
        return {outcomes:input.matches.map(c=>api.matchOutcome(c.match,c.balls)),tables:input.tables.map(args=>api.standings(...args))};
      }
      process.stdout.write(JSON.stringify({current:run(false),checkpoint:run(true)}));
    `;
    const result = JSON.parse(execFileSync(process.execPath, ["-e", script], {
      input: JSON.stringify({ matches, tables }), encoding: "utf8", timeout: 20000,
    }));
    expect(result.current).toEqual(expected);
    expect(result.checkpoint).toEqual(expected);
  });
  it("has an acyclic host-independent transitive graph including type imports", () => {
    const root = resolve("src/lib/cricket");
    const allowed = new Set(["tournament", "engine", "match-types", "match-derivation", "match-stage"].map(n => resolve(root, n + ".ts")));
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
    visit(resolve(root, "tournament.ts"));
    expect(seen).toEqual(allowed);
  });
});
