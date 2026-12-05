import { expect, expectTypeOf, it } from "vitest";
import ts from "typescript";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import type { Database, Json } from "@/integrations/supabase/types";
import type { GeneratedFixtureOperations, PlayoffOperations, MatchAwardPublication, MatchAwardOperations, SharedPresentation, SharedPresentationOperations } from "./tournament-operation-contracts";
import type { AssetReader, AssetIdentity, AssetMetadata } from "../asset-contracts";
import type { loadFixtureContext, saveGeneratedFixtures } from "./fixture-generator-api";
import type { loadPlayoffs, syncPlayoffs } from "./use-playoffs";
import type { PlayoffDraw } from "./playoffs";

type Rpc = Database["public"]["Functions"];
it("matches existing generated fixture and progression service signatures exactly", () => {
  expectTypeOf<GeneratedFixtureOperations["loadFixtureContext"]>().toEqualTypeOf<typeof loadFixtureContext>();
  expectTypeOf<GeneratedFixtureOperations["saveGeneratedFixtures"]>().toEqualTypeOf<typeof saveGeneratedFixtures>();
  expectTypeOf<PlayoffOperations["loadPlayoffs"]>().toEqualTypeOf<typeof loadPlayoffs>();
  expectTypeOf<PlayoffOperations["syncPlayoffs"]>().toEqualTypeOf<typeof syncPlayoffs>();
  expectTypeOf<Awaited<ReturnType<GeneratedFixtureOperations["saveGeneratedFixtures"]>>>().toEqualTypeOf<Rpc["create_generated_fixtures"]["Returns"]>();
});
it("retains bounded playoff arguments and JSON compatibility", () => {
  expectTypeOf<PlayoffDraw>().toExtend<Json>();
  expectTypeOf<Parameters<PlayoffOperations["savePlayoffDraw"]>>().toEqualTypeOf<[string, PlayoffDraw, boolean, string]>();
  expectTypeOf<Parameters<PlayoffOperations["decidePlayoffTie"]>>().toEqualTypeOf<[string, string, string, string, string]>();
  expectTypeOf<ReturnType<PlayoffOperations["savePlayoffDraw"]>>().toEqualTypeOf<Promise<void>>();
  expectTypeOf<ReturnType<PlayoffOperations["decidePlayoffTie"]>>().toEqualTypeOf<Promise<void>>();
});
it("preserves publication intent and nullable read results without calculated totals", () => {
  expectTypeOf<MatchAwardPublication>().toExtend<Rpc["publish_match_award"]["Returns"]>();
  expectTypeOf<keyof MatchAwardPublication>().toEqualTypeOf<"score_revision" | "published_at">();
  expectTypeOf<Parameters<MatchAwardOperations["publishMatchAward"]>>().toEqualTypeOf<[string, number]>();
  expectTypeOf<ReturnType<MatchAwardOperations["readMatchAward"]>>().toEqualTypeOf<Promise<MatchAwardPublication | null>>();
});
it("allows the presentation fallback without inventing a timestamp", () => {
  const fallback: SharedPresentation = { playing: false, seconds: 8 };
  expect(fallback).toEqual({ playing: false, seconds: 8 });
  expectTypeOf<SharedPresentation>().toExtend<Json>();
  expectTypeOf<Parameters<SharedPresentationOperations["setTournamentPresentation"]>>().toEqualTypeOf<[string, boolean, number]>();
  expectTypeOf<ReturnType<SharedPresentationOperations["setTournamentPresentation"]>>().toEqualTypeOf<Promise<void>>();
});
it("keeps asset identity separate from renderer URLs and unknown metadata", () => {
  expectTypeOf<AssetIdentity>().toEqualTypeOf<{kind:"tournament-logo";tournamentId:string} | {kind:"team-logo";tournamentId:string;teamId:string} | {kind:"device-horn"}>();
  const metadata: AssetMetadata = { mediaType: null, byteLength: null, name: null };
  expect(Object.values(metadata)).toEqual([null, null, null]);
  expectTypeOf<Awaited<ReturnType<AssetReader["readAsset"]>>>().toEqualTypeOf<{metadata:AssetMetadata;bytes:Uint8Array} | null>();
});
it("emits no runtime implementation and keeps the transitive graph host-free", () => {
  const seen = new Set<string>();
  function visit(file: string) {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    expect(source).not.toMatch(/\b(window|document|localStorage|indexedDB)\b|import\s*\(/);
    for (const n of ast.statements) if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier) {
      const id = (n.moduleSpecifier as ts.StringLiteral).text;
      expect(id.startsWith(".")).toBe(true);
      expect(id).not.toMatch(/supabase|react|use-|database/);
      visit(resolve(dirname(file), id + ".ts"));
    }
  }
  for (const path of ["src/lib/cricket/tournament-operation-contracts.ts", "src/lib/asset-contracts.ts"]) {
    const file = resolve(path); visit(file);
    expect(ts.transpileModule(readFileSync(file, "utf8"), {compilerOptions:{module:ts.ModuleKind.ESNext,removeComments:true}}).outputText.trim()).toBe("export {};");
  }
});
