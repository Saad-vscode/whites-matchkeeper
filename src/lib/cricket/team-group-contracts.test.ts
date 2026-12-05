import { expect, expectTypeOf, it } from "vitest";
import ts from "typescript";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import type { Database, TablesInsert, TablesUpdate } from "@/integrations/supabase/types";
import type { TeamConfiguration, CreateTeamInput, TeamRoster, GroupConfiguration, CreateGroupInput, TournamentTeamWriter, TournamentGroupWriter } from "./team-group-contracts";
import { playerRows, validatePlayerRows } from "./team-players";

it("preserves team payloads, nullable leadership and selected-id results", () => {
  expectTypeOf<CreateTeamInput>().toExtend<TablesInsert<"tournament_teams">>();
  expectTypeOf<TeamConfiguration>().toExtend<TablesUpdate<"tournament_teams">>();
  expectTypeOf<TeamRoster["captain"]>().toEqualTypeOf<string | null>();
  expectTypeOf<TeamRoster["vice_captain"]>().toEqualTypeOf<string | null>();
  expectTypeOf<keyof TeamConfiguration>().toEqualTypeOf<"name"|"short_name"|"color"|"logo_url"|"players"|"captain"|"vice_captain">();
  expectTypeOf<Awaited<ReturnType<TournamentTeamWriter["createTeam"]>>>().toEqualTypeOf<{id:string}>();
  expectTypeOf<TournamentTeamWriter["updateTeam"]>().toEqualTypeOf<(t:string,id:string,c:TeamConfiguration)=>Promise<{id:string}>>();
  expectTypeOf<TournamentTeamWriter["deleteTeam"]>().toEqualTypeOf<(t:string,id:string)=>Promise<{id:string}>>();
});
it("preserves group input/result shapes without a generic row patch", () => {
  type Rpc = Database["public"]["Functions"]["save_tournament_group"];
  expectTypeOf<CreateGroupInput>().toExtend<TablesInsert<"tournament_groups">>();
  expectTypeOf<GroupConfiguration>().toEqualTypeOf<{name:string;team_ids:string[]}>();
  expectTypeOf<Awaited<ReturnType<TournamentGroupWriter["createGroup"]>>>().toEqualTypeOf<Rpc["Returns"]>();
  expectTypeOf<TournamentGroupWriter["updateGroup"]>().toEqualTypeOf<(t:string,id:string,c:GroupConfiguration)=>Promise<string>>();
  expectTypeOf<TournamentGroupWriter["deleteGroup"]>().toEqualTypeOf<(t:string,id:string)=>Promise<{id:string}>>();
});
it("matches the actual team editor field inventory", () => {
  const source=readFileSync(resolve("src/components/cricket/tournament-actions.tsx"),"utf8");
  const ast=ts.createSourceFile("actions.tsx",source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const fields:string[][]=[];
  function walk(n:ts.Node) {
    if(ts.isVariableDeclaration(n)&&n.name.getText(ast)==="values"&&n.initializer&&ts.isObjectLiteralExpression(n.initializer))
      fields.push(n.initializer.properties.filter(ts.isPropertyAssignment).map(p=>p.name.getText(ast)));
    ts.forEachChild(n,walk);
  }
  walk(ast);
  expect(fields).toContainEqual(["name","short_name","color","players","captain","vice_captain","logo_url"]);
});
it("retains legacy leader absence without losing ordinary players", () => {
  const roster:TeamRoster={players:["Alice","Bob"],captain:null,vice_captain:null};
  expect(playerRows(roster)).toEqual(["","","Alice","Bob"]);
});
it("retains validated roster order and trimmed leader names", () => {
  expect(validatePlayerRows([" Alice "," Bob "," Cara "])).toEqual({players:["Alice","Bob","Cara"],captain:"Alice",vice_captain:"Bob"});
});
it.each([
  [[], "Enter the captain's name."],
  [["Alice"], "Enter the vice-captain's name."],
  [[" Alice Smith ","alice   smith"], "Captain and vice-captain must be different players."],
  [["Alice","Bob",""], "Enter a name in every player row or remove empty regular player rows."],
  [["Alice","Bob"," alice "], "Each player can appear only once. Remove duplicate player names."],
] as [string[],string][])("preserves roster validation for %j", (rows,error) => {
  expect(validatePlayerRows(rows)).toEqual({error});
});
it("keeps the transitive contract graph pure and emits no runtime code", () => {
  const seen=new Set<string>();
  function visit(file:string) {
    if(seen.has(file))return;seen.add(file);
    const source=readFileSync(file,"utf8");
    expect(source).not.toMatch(/\b(window|document|localStorage|supabase)\b|import\s*\(/);
    const ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true);
    for(const n of ast.statements)if((ts.isImportDeclaration(n)||ts.isExportDeclaration(n))&&n.moduleSpecifier){
      const id=(n.moduleSpecifier as ts.StringLiteral).text;
      expect(["./tournament-types","./match-types","./engine"]).toContain(id);
      visit(resolve(dirname(file),id+".ts"));
    }
  }
  const file=resolve("src/lib/cricket/team-group-contracts.ts");visit(file);
  expect(ts.transpileModule(readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,removeComments:true}}).outputText.trim()).toBe("export {};");
});
