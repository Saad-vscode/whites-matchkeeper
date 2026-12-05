import { expect, expectTypeOf, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import ts from "typescript";
import type { TablesInsert, TablesUpdate } from "@/integrations/supabase/types";
import type { CreateTournamentInput, TournamentConfiguration, TournamentWriteResult, TournamentCreator, TournamentConfigurationUpdater } from "./tournament-write-contracts";

it("retains generated insert/update compatibility without admitting protected fields", () => {
  expectTypeOf<CreateTournamentInput>().toExtend<TablesInsert<"tournaments">>();
  expectTypeOf<TournamentConfiguration>().toExtend<TablesUpdate<"tournaments">>();
  expectTypeOf<Extract<keyof TournamentConfiguration, "id" | "created_by" | "created_at" | "platform_archived">>().toEqualTypeOf<never>();
  expectTypeOf<TournamentWriteResult>().toEqualTypeOf<{ id: string }>();
  expectTypeOf<TournamentCreator["createTournament"]>().toEqualTypeOf<(input: CreateTournamentInput) => Promise<TournamentWriteResult>>();
  expectTypeOf<TournamentConfigurationUpdater["updateTournamentConfiguration"]>().toEqualTypeOf<(id: string, configuration: TournamentConfiguration) => Promise<TournamentWriteResult>>();
});

it("matches the actual form's base and conditional detail field inventory", () => {
  const ast = ts.createSourceFile("form.tsx", readFileSync(resolve("src/components/cricket/tournament-form.tsx"), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let base: string[] = [], details: string[] = [];
  function walk(n: ts.Node) {
    if (ts.isVariableDeclaration(n) && n.name.getText(ast) === "values" && n.initializer && ts.isObjectLiteralExpression(n.initializer)) {
      base = n.initializer.properties.filter(ts.isPropertyAssignment).map(p => p.name.getText(ast));
      for (const p of n.initializer.properties) if (ts.isSpreadAssignment(p)) {
        let e = p.expression;
        if (ts.isParenthesizedExpression(e)) e = e.expression;
        if (ts.isConditionalExpression(e) && ts.isObjectLiteralExpression(e.whenTrue))
          details = e.whenTrue.properties.filter(ts.isPropertyAssignment).map(v => v.name.getText(ast));
      }
    }
    ts.forEachChild(n, walk);
  }
  walk(ast);
  const required = ["name","short_name","primary_color","accent_color","logo_url","overs","balls_per_over","players_per_team","rules","points_win","points_tie","points_loss"] as const;
  const optional = ["points_no_result","location","description","start_date","end_date","competition_format","ranking_rule"] as const;
  expect(base).toEqual([...required]);
  expect(details).toEqual([...optional]);
  expectTypeOf<keyof TournamentConfiguration>().toEqualTypeOf<typeof required[number] | typeof optional[number]>();
  expectTypeOf<TournamentConfiguration["logo_url"]>().toEqualTypeOf<string | null>();
  expectTypeOf<TournamentConfiguration["start_date"]>().toEqualTypeOf<string | null | undefined>();
});

it("has only pure type dependencies and no runtime implementation", () => {
  const seen = new Set<string>();
  const allowed = new Set(["./tournament-types", "./match-types", "./engine"]);
  function visit(file: string) {
    if(seen.has(file)) return;
    seen.add(file);
    const source=readFileSync(file,"utf8");
    const ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true);
    for(const n of ast.statements) if((ts.isImportDeclaration(n)||ts.isExportDeclaration(n))&&n.moduleSpecifier) {
      const id=(n.moduleSpecifier as ts.StringLiteral).text;
      expect(allowed.has(id)).toBe(true);
      visit(resolve(dirname(file),id+".ts"));
    }
    expect(source).not.toMatch(/\b(window|document|localStorage|supabase)\b|import\s*\(/);
  }
  const file=resolve("src/lib/cricket/tournament-write-contracts.ts");
  visit(file);
  expect(ts.transpileModule(readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,removeComments:true}}).outputText.trim()).toBe("export {};");
});
