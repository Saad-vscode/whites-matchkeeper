import { describe, expect, expectTypeOf, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { deserialize } from "node:v8";
import ts from "typescript";
import { calculateMatchAward } from "./match-award";
import type { MatchRow } from "./match-types";
import type { Delivery } from "./engine";

type Award = ReturnType<typeof calculateMatchAward>;
type Scenario = { name: string; patch: Partial<MatchRow>; deliveries: Delivery[]; expected: Award };
// Captured from a62682c BEFORE the import change. Normal tests never access Git
// or rewrite expectations. The fixture includes the original source for comparison.
const root = resolve("src/lib/cricket");
const fixture = JSON.parse(readFileSync(resolve(root, "match-award-checkpoint.json"), "utf8")) as {
  checkpoint: string; original: string; baseMatch: MatchRow; scenarios: Scenario[];
};
const input = (c: Scenario) => ({ ...fixture.baseMatch, ...c.patch });
const scenario = (name: string) => {
  const c = fixture.scenarios.find(c => c.name === name);
  if (!c) throw new Error(`Missing checkpoint scenario: ${name}`);
  return c;
};
const award = (name: string) => {
  const c = scenario(name);
  return calculateMatchAward(input(c), c.deliveries);
};

describe("pure match award checkpoint compatibility", () => {
  it.each(fixture.scenarios)("preserves complete a62682c output: $name", c => {
    expect(calculateMatchAward(input(c), c.deliveries)).toEqual(c.expected);
  });

  it("preserves contribution totals, team identity and missing fielding credit", () => {
    const result = award("contributions");
    expect(result.players.filter(p => p.name === "Alex")).toHaveLength(2);
    expect(result.players.find(p => p.name === "Alex" && p.teamId === "a")).toMatchObject({
      runs: 11, fours: 1, sixes: 1, battingPoints: 22, points: 22, matches: 1,
    });
    expect(result.players.find(p => p.name === "Lee")).toMatchObject({ wickets: 2, bowlingPoints: 20 });
    expect(result.players.find(p => p.name === "Alex" && p.teamId === "b")).toMatchObject({ runs: 0, fieldingPoints: 6 });
    expect(result.uncreditedFielding).toBe(1);
    expect(award("nullable identity").winners.map(p => p.teamId)).toEqual(["m:A", "m:B"]);
  });

  it("keeps exact ties shared and uses runs to break equal points", () => {
    expect(award("shared rankings").winners.map(p => p.name)).toEqual(["Alex", "Sam"]);
    const result = award("runs break equal points");
    expect(result.players.slice(0, 2).map(p => p.points)).toEqual([10, 10]);
    expect(result.winners.map(p => p.name)).toEqual(["Alex"]);
    expect(award("team identity and regulation tie").winners.map(p => p.teamId)).toEqual(["a", "b"]);
  });

  it("retains eligibility gates without adding engine-completion requirements", () => {
    for (const name of ["live", "scheduled", "abandoned", "cancelled", "empty", "Super Over required", "deciding toss required"])
      expect(award(name).winners, name).toEqual([]);
    // Existing status-based behavior: incomplete delivery histories may have awards
    // when marked completed, except when a required decider blocks publication.
    expect(award("shared rankings").winners).toHaveLength(2);
  });

  it("excludes Super Over contributions and preserves deciding-toss eligibility", () => {
    const regulation = award("team identity and regulation tie");
    for (const name of ["Super Over required", "Super Over won", "deciding toss required", "deciding toss resolved"])
      expect(award(name).players, name).toEqual(regulation.players);
    expect(award("Super Over won").winners).toEqual(regulation.winners);
    expect(award("deciding toss resolved").winners).toEqual(regulation.winners);
  });

  it("is deterministic and leaves caller records and deliveries unchanged", () => {
    for (const c of fixture.scenarios) {
      const m = input(c), before = JSON.stringify([m, c.deliveries]);
      const first = calculateMatchAward(m, c.deliveries);
      expect(calculateMatchAward(m, c.deliveries)).toEqual(first);
      expect(JSON.stringify([m, c.deliveries])).toBe(before);
    }
  });

  it("runs the current implementation in real Node and jsdom with identical outputs", () => {
    expect(typeof window).toBe("object");
    const script = `
      const fs=require('fs'),ts=require('typescript'),assert=require('assert/strict'),v8=require('v8');
      assert.equal(typeof window,'undefined');assert.equal(typeof document,'undefined');
      const cache={};
      function load(name){
        if(cache[name])return cache[name].exports;
        const mod={exports:{}};cache[name]=mod;
        const source=fs.readFileSync('src/lib/cricket/'+name+'.ts','utf8');
        const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
        new Function('require','exports',code)(spec=>{
          assert.ok(['./engine','./match-derivation','./match-stage','./tournament-summary','./tournament'].includes(spec),spec);
          return load(spec.slice(2));
        },mod.exports);
        return mod.exports;
      }
      const cases=JSON.parse(fs.readFileSync(0,'utf8'));
      const results=cases.map(c=>load('match-award').calculateMatchAward(c.match,c.deliveries));
      process.stdout.write(v8.serialize(results).toString('base64'));
    `;
    const output = execFileSync(process.execPath, ["-e", script], {
      input: JSON.stringify(fixture.scenarios.map(c => ({ match: input(c), deliveries: c.deliveries }))),
      encoding: "utf8", timeout: 20000, maxBuffer: 1024 * 1024,
    });
    expect(deserialize(Buffer.from(output, "base64"))).toEqual(
      fixture.scenarios.map(c => calculateMatchAward(input(c), c.deliveries)),
    );
  });

  it("retains all non-import source declarations and the public function signature", () => {
    const declarations = (source: string) => {
      const ast = ts.createSourceFile("award.ts", source.replace(/\r\n/g, "\n"), ts.ScriptTarget.Latest, true);
      return ast.statements.filter(s => !ts.isImportDeclaration(s)).map(s => s.getFullText(ast)).join("").trim();
    };
    expect(fixture.checkpoint).toBe("a62682c");
    expect(declarations(readFileSync(resolve(root, "match-award.ts"), "utf8"))).toBe(declarations(fixture.original));
    expectTypeOf<Parameters<typeof calculateMatchAward>>().toEqualTypeOf<[MatchRow, Delivery[]]>();
  });

  it("has an acyclic transitive pure graph including type imports and re-exports", () => {
    const allowed = new Set(["match-award", "engine", "match-derivation", "match-types", "match-stage", "tournament-summary", "tournament-types", "tournament"].map(n => resolve(root, n + ".ts")));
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
    visit(resolve(root, "match-award.ts"));
    expect(seen).toEqual(allowed);
  });
});
