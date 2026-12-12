import { expect, expectTypeOf, it } from "vitest";
import ts from "typescript";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import type { TablesInsert } from "@/integrations/supabase/types";
import type { ManualFixtureInput, ManualFixtureCreator, ScheduledFixtureConfiguration, ScheduledFixtureWriter, FixtureScorerAssigner } from "./fixture-write-contracts";

it("preserves manual payload compatibility and selected-id result", () => {
  expectTypeOf<ManualFixtureInput>().toExtend<TablesInsert<"matches">>();
  expectTypeOf<ReturnType<ManualFixtureCreator["createManualFixture"]>>().toEqualTypeOf<Promise<{ id: string }>>();
  const ast = ts.createSourceFile("actions.tsx", readFileSync(resolve("src/components/cricket/tournament-actions.tsx"), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const fields: string[][] = [];
  function insertLiteral(call: ts.CallExpression): ts.Expression | undefined {
    const input = call.arguments[0];
    if (!input || !ts.isIdentifier(input)) return input;
    // The existing Cloud insert can consume the same literal as the Mobile
    // writer. Resolve a preceding block-local const but still check every key.
    let block: ts.Node | undefined = call.parent;
    while (block && !ts.isBlock(block)) block = block.parent;
    if (!block) return undefined;
    for (const statement of block.statements) {
      if (statement.pos >= call.pos) break;
      if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.name.text === input.text) return declaration.initializer;
      }
    }
    return undefined;
  }
  function visit(n: ts.Node) {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "insert") {
      const input = insertLiteral(n);
      if (input && ts.isObjectLiteralExpression(input))
        fields.push(input.properties.filter(ts.isPropertyAssignment).map(p => p.name.getText(ast)).sort());
    }
    ts.forEachChild(n, visit);
  }
  visit(ast);
  const keys = ["created_by", "tournament_id", "team_a_id", "team_b_id", "name", "team_a", "team_b", "team_a_players", "team_b_players", "players_per_team", "overs", "balls_per_over", "rules", "match_date", "scheduled_time", "venue"] as const;
  expectTypeOf<typeof keys[number]>().toEqualTypeOf<keyof ManualFixtureInput>();
  expect(fields).toContainEqual([...keys].sort());
});
it("preserves nullable scheduling and operation signatures", () => {
  expectTypeOf<ScheduledFixtureConfiguration>().toEqualTypeOf<{ match_date: string | null; scheduled_time: string | null; venue: string | null }>();
  expectTypeOf<ScheduledFixtureWriter["editScheduledFixture"]>().toEqualTypeOf<(id: string, revision: number, config: ScheduledFixtureConfiguration) => Promise<void>>();
  expectTypeOf<ScheduledFixtureWriter["deleteScheduledFixture"]>().toEqualTypeOf<(id: string) => Promise<void>>();
  expectTypeOf<FixtureScorerAssigner["assignFixtureScorer"]>().toEqualTypeOf<(id: string, email: string) => Promise<void>>();
});
it("keeps the transitive graph pure with no runtime implementation", () => {
  const seen = new Set<string>();
  function visit(file: string) {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    expect(source).not.toMatch(/\b(window|document|localStorage|supabase)\b|import\s*\(/);
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    for (const n of ast.statements) if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier) {
      const id = (n.moduleSpecifier as ts.StringLiteral).text;
      expect(["./match-types", "./engine"]).toContain(id);
      visit(resolve(dirname(file), id + ".ts"));
    }
  }
  const file = resolve("src/lib/cricket/fixture-write-contracts.ts");
  visit(file);
  expect(ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, removeComments: true } }).outputText.trim()).toBe("export {};");
});
