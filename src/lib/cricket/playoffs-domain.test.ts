import { describe, expect, expectTypeOf, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { deserialize } from "node:v8";
import ts from "typescript";
import type { Tables } from "@/integrations/supabase/types";
import type { MatchRow } from "./match-types";
import type { TournamentRow, TournamentTeam, TournamentGroup } from "./tournament-types";
import type { TournamentDelivery } from "./tournament-summary";
import { groupRoundFinished, qualificationGroups, makeDraw, resolveDraw, playoffNode,
  seedPositions, separateGroupOpponents, type PlayoffContext, type PlayoffDraw, type PlayoffRecord } from "./playoffs";
import { honoursMatches } from "./honours-matches";

type Input = {
  name: string; seeds: string[]; format: PlayoffDraw["format"];
  matches: Partial<MatchRow>[]; deliveries: TournamentDelivery[];
  teams?: string[]; groups?: TournamentGroup[]; tournament?: Partial<TournamentRow>;
  decisions?: PlayoffDraw["decisions"]; noPlayoff?: boolean;
};
const root = resolve("src/lib/cricket");
// Complete outputs captured from 9de4e33 before changing production imports.
// This file never invokes Git or rewrites expectations during normal testing.
const fixture = JSON.parse(readFileSync(resolve(root, "playoffs-checkpoint.json"), "utf8")) as {
  checkpoint: string; original: string; honoursOriginal: string;
  baseMatch: MatchRow; tournament: TournamentRow; teamTemplate: TournamentTeam;
  cases: (Input & { expected: ReturnType<typeof calculate> })[];
};
function context(c: Input): PlayoffContext {
  const draw = makeDraw(c.seeds, c.format);
  draw.decisions = c.decisions ?? {};
  return {
    tournament: { ...fixture.tournament, ...c.tournament },
    teams: (c.teams ?? ["a", "b"]).map(id => ({ ...fixture.teamTemplate, id, name: id.toUpperCase() })),
    groups: c.groups ?? [], matches: c.matches.map(m => ({ ...fixture.baseMatch, ...m })),
    deliveries: c.deliveries,
    playoff: c.noPlayoff ? null : { tournament_id: "tour", draw, approved: true, revision: 1 },
    token: "test-token",
  };
}
function calculate(c: Input) {
  const ctx = context(c), draw = ctx.playoff?.draw ?? makeDraw(c.seeds, c.format);
  return {
    groups: qualificationGroups(ctx), finished: groupRoundFinished(ctx), draw,
    states: resolveDraw(draw, ctx.matches, ctx.deliveries), honours: honoursMatches(ctx),
    nodes: ctx.matches.map(playoffNode), separated: separateGroupOpponents(c.seeds, ctx.groups),
  };
}
function result(name: string) {
  const c = fixture.cases.find(c => c.name === name);
  if (!c) throw new Error(`Missing checkpoint case: ${name}`);
  return calculate(c);
}

describe("pure playoff context compatibility", () => {
  it.each(fixture.cases)("preserves complete 9de4e33 output: $name", c => {
    expect(calculate(c)).toEqual(c.expected);
  });

  it("preserves group winners, points, NRR and completion gates", () => {
    const groups = result("two group qualification");
    expect(groups.finished).toBe(true);
    expect(groups.groups.map(g => g.rows.map(r => [r.teamId, r.points, r.nrr])))
      .toEqual([[["b", 2, 1], ["a", 0, -1]], [["d", 2, 1], ["c", 0, -1]]]);
    expect(result("league qualification").finished).toBe(true);
    for (const name of ["empty context", "incomplete group", "missing context members"])
      expect(result(name).finished, name).toBe(false);
    expect(result("incomplete group").groups[0]!.rows.every(r => r.played === 0)).toBe(true);
    expect(result("alternative ranking").groups[0]!.rows.map(r => r.teamId)).toEqual(["a", "b"]);
  });

  it("keeps tied and abandoned points and ignores unplayed or missing teams", () => {
    expect(result("ties abandonment and cancellation").groups[0]!.rows).toEqual([
      expect.objectContaining({ teamId: "a", played: 2, tied: 1, noResult: 1, points: 2, nrr: 0 }),
      expect.objectContaining({ teamId: "b", played: 2, tied: 1, noResult: 1, points: 2, nrr: 0 }),
    ]);
    expect(result("missing context members").nodes).toEqual([null]);
    expect(result("IPL completed and honours").groups[0]!.rows.every(r => r.played === 0)).toBe(true);
  });

  it("preserves seed positions, top-seed byes and group separation", () => {
    expect(seedPositions(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
    const r = result("six seed byes");
    expect(r.states.filter(s => s.status === "bye").map(s => s.winner)).toEqual(["a1", "b1"]);
    expect(r.draw.nodes.map(n => n.id)).toEqual(["r1-1", "r1-2", "r1-3", "r1-4", "r2-1", "r2-2", "final"]);
    const states = resolveDraw(makeDraw(r.separated, "single"), [], []);
    for (const s of states.filter(s => s.status === "ready")) expect(s.a![0]).not.toBe(s.b![0]);
    expect(() => makeDraw(["a", "a"], "single")).toThrow("different qualifying teams");
    expect(() => makeDraw(["a", "b"], "ipl")).toThrow("exactly four teams");
  });

  it("routes IPL winners and losers without changing node order or honours", () => {
    const r = result("IPL progression");
    expect(r.states[2]).toMatchObject({ a: "a", b: "d", winner: "d", loser: "a" });
    expect(r.states[3]).toMatchObject({ a: "b", b: "d", status: "ready" });
    expect(result("IPL completed and honours").honours.map(m => m.id)).toEqual(["q1", "eliminator", "q2", "final"]);
    expect(result("single draw honours").honours.map(m => m.id)).toEqual(["r1-1", "r1-2", "final"]);
    expect(result("legacy honours without playoff").honours.map(m => m.id)).toEqual(["f", "s1", "s2"]);
  });

  it("preserves Super Over and deciding-toss progression over manual decisions", () => {
    for (const name of ["Super Over required", "deciding toss required"])
      expect(result(name).states[0]).toMatchObject({ status: "live", winner: null });
    expect(result("Super Over winner").states[0]).toMatchObject({ status: "completed", winner: "a" });
    expect(result("deciding toss winner").states[0]).toMatchObject({ status: "completed", winner: "b" });
    expect(result("normal completed final").states[0]).toMatchObject({ winner: "b", loser: "a" });
  });

  it("preserves revision checks, first-match selection and stale fixture conflicts", () => {
    expect(result("abandoned valid decision").states[0]).toMatchObject({ winner: "a", status: "completed" });
    expect(result("abandoned stale decision").states[0]).toMatchObject({ winner: null, status: "decision" });
    expect(result("first matching node wins selection").states[0]).toMatchObject({ status: "scheduled", match: { id: "first" } });
    for (const name of ["completed final", "cancelled final", "mismatched teams", "dependent fixture after undo"])
      expect(result(name).states.at(-1)?.status, name).toBe("conflict");
  });

  it("is deterministic without mutating input contexts or serialized fixtures", () => {
    const before = JSON.stringify(fixture);
    for (const c of fixture.cases) expect(calculate(c)).toEqual(calculate(c));
    expect(JSON.stringify(fixture)).toBe(before);
  });

  it("preserves all generated record fields, required properties and nullability", () => {
    // Executed by tsc, not Vitest's transpiler. Exact equality catches optionality,
    // added fields, narrowed format strings and recursive JSON shape drift.
    expectTypeOf<TournamentRow>().toEqualTypeOf<Tables<"tournaments">>();
    expectTypeOf<TournamentGroup>().toEqualTypeOf<Tables<"tournament_groups">>();
    expectTypeOf<TournamentTeam>().toEqualTypeOf<Tables<"tournament_teams">>();
    expectTypeOf<PlayoffContext>().toEqualTypeOf<{
      tournament: Tables<"tournaments">; teams: Tables<"tournament_teams">[];
      groups: Tables<"tournament_groups">[]; matches: Tables<"matches">[];
      deliveries: TournamentDelivery[]; playoff: PlayoffRecord | null; token: string;
    }>();
    expectTypeOf<Parameters<typeof qualificationGroups>>().toEqualTypeOf<[PlayoffContext]>();
  });

  it("executes current playoff and honours calculations in Node and jsdom", () => {
    expect(typeof window).toBe("object");
    const script = `
      const fs=require('fs'),ts=require('typescript'),assert=require('assert/strict'),v8=require('v8');
      assert.equal(typeof window,'undefined');assert.equal(typeof document,'undefined');
      const cache={};
      function load(name){
        if(cache[name])return cache[name].exports;
        const mod={exports:{}};cache[name]=mod;
        const code=ts.transpileModule(fs.readFileSync('src/lib/cricket/'+name+'.ts','utf8'),
          {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
        new Function('require','exports',code)(spec=>{
          assert.ok(['./playoffs','./engine','./match-derivation','./match-stage','./tournament'].includes(spec),spec);
          return load(spec.slice(2));
        },mod.exports);return mod.exports;
      }
      const p=load('playoffs'),h=load('honours-matches');
      const results=JSON.parse(fs.readFileSync(0,'utf8')).map(({ctx,seeds,format})=>{
        const draw=p.makeDraw(seeds,format);
        draw.decisions=ctx.playoff?.draw.decisions??{};
        if(ctx.playoff)ctx.playoff={...ctx.playoff,draw};
        return {groups:p.qualificationGroups(ctx),finished:p.groupRoundFinished(ctx),draw,
          states:p.resolveDraw(draw,ctx.matches,ctx.deliveries),honours:h.honoursMatches(ctx),
          nodes:ctx.matches.map(p.playoffNode),separated:p.separateGroupOpponents(seeds,ctx.groups)};
      });
      process.stdout.write(v8.serialize(results).toString('base64'));
    `;
    const output = execFileSync(process.execPath, ["-e", script], {
      input: JSON.stringify(fixture.cases.map(c => ({ ctx: context(c), seeds: c.seeds, format: c.format }))),
      encoding: "utf8", timeout: 20000, maxBuffer: 2 * 1024 * 1024,
    });
    expect(deserialize(Buffer.from(output, "base64"))).toEqual(fixture.cases.map(calculate));
  });

  it("retains every non-import declaration except the three context type aliases", () => {
    const declarations = (source: string) => {
      const ast = ts.createSourceFile("playoffs.ts", source.replace(/\r\n/g, "\n"), ts.ScriptTarget.Latest, true);
      return ast.statements.filter(s => !ts.isImportDeclaration(s)).map(s => s.getFullText(ast)).join("").trim();
    };
    const original = fixture.original.replace('Tables<"tournaments">', "TournamentRow")
      .replace('Tables<"tournament_teams">', "TournamentTeam").replace('Tables<"tournament_groups">', "TournamentGroup");
    expect(fixture.checkpoint).toBe("9de4e33");
    expect(declarations(readFileSync(resolve(root, "playoffs.ts"), "utf8"))).toBe(declarations(original));
    expect(readFileSync(resolve(root, "honours-matches.ts"), "utf8").replace(/\r\n/g, "\n"))
      .toBe(fixture.honoursOriginal.replace(/\r\n/g, "\n"));
  });

  it("has an acyclic pure transitive graph including type imports and re-exports", () => {
    const allowed = new Set(["honours-matches", "playoffs", "engine", "match-derivation", "match-types", "match-stage", "tournament-summary", "tournament-types", "tournament"].map(n => resolve(root, n + ".ts")));
    const seen = new Set<string>(), active = new Set<string>();
    const forbidden = new Set(["window", "document", "navigator", "localStorage", "sessionStorage", "indexedDB", "globalThis", "self", "fetch", "XMLHttpRequest", "WebSocket", "process", "require", "Date", "performance", "eval", "Function"]);
    const visit = (file: string) => {
      expect(active.has(file), `cycle: ${file}`).toBe(false);
      if (seen.has(file)) return;
      expect(allowed.has(file), file).toBe(true);
      active.add(file);
      const ast = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      const walk = (node: ts.Node) => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
          expect(ts.isStringLiteral(node.moduleSpecifier)).toBe(true);
          const spec = (node.moduleSpecifier as ts.StringLiteral).text;
          expect(spec.startsWith("./"), spec).toBe(true);
          visit(resolve(dirname(file), spec + ".ts"));
        }
        expect(ts.isImportEqualsDeclaration(node)).toBe(false);
        expect(node.kind).not.toBe(ts.SyntaxKind.ImportKeyword);
        if (ts.isIdentifier(node)) expect(forbidden.has(node.text), `${file}: ${node.text}`).toBe(false);
        ts.forEachChild(node, walk);
      };
      walk(ast); active.delete(file); seen.add(file);
    };
    visit(resolve(root, "honours-matches.ts"));
    expect(seen).toEqual(allowed);
  });
});
