import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript";
import type { TournamentReadResult, TournamentReader } from "./tournament-repository";
import { useTournament } from "./use-tournament";

const state = vi.hoisted(() => ({
  query: undefined as undefined | (() => Promise<TournamentReadResult>),
  results: {} as Record<string, { data: unknown; error: unknown }>,
  calls: [] as Array<[string, string, ...unknown[]]>,
}));
vi.mock("react", () => ({ useEffect: () => {} }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({}),
  useQuery: (options: { queryFn: () => Promise<TournamentReadResult> }) => {
    state.query = options.queryFn;
    return { data: undefined };
  },
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (table: string) => {
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "eq", "order", "range", "in", "maybeSingle"])
      builder[method] = (...args: unknown[]) => {
        state.calls.push([table, method, ...args]);
        return builder;
      };
    builder["then"] = (done: (result: unknown) => unknown) =>
      Promise.resolve(state.results[table] ?? { data: [], error: null }).then(done);
    return builder;
  } },
}));

async function read() {
  useTournament("t");
  if (!state.query) throw new Error("Missing query");
  return state.query();
}
beforeEach(() => {
  state.query = undefined;
  state.calls = [];
  state.results = { tournaments: { data: null, error: null } };
});
describe("tournament read contract compatibility", () => {
  it("matches the complete inferred hook result and reader signature", () => {
    expectTypeOf<TournamentReadResult>().toEqualTypeOf<NonNullable<ReturnType<typeof useTournament>["data"]>>();
    expectTypeOf<TournamentReader["readTournament"]>().toEqualTypeOf<(id: string) => Promise<TournamentReadResult>>();
  });
  it("preserves null tournament and does not query missing groups or deliveries", async () => {
    expect(await read()).toEqual({ tournament: null, teams: [], matches: [], groups: [], deliveries: [], schemaPending: true });
    expect(state.calls.some(([table]) => table === "tournament_groups" || table === "deliveries")).toBe(false);
  });
  it("preserves legacy records without manufacturing missing fields", async () => {
    const legacy = { id: "t", name: "Legacy" };
    state.results["tournaments"] = { data: legacy, error: null };
    const result = await read();
    expect(result.tournament).toBe(legacy);
    expect(result.schemaPending).toBe(true);
    expect(state.calls.some(([table]) => table === "tournament_groups")).toBe(false);
  });
  it.each(["PGRST205", "42P01"])("preserves missing groups fallback %s", async code => {
    state.results["tournaments"] = { data: { id: "t", competition_format: "league" }, error: null };
    state.results["tournament_groups"] = { data: null, error: { code } };
    expect(await read()).toMatchObject({ groups: [], schemaPending: true });
  });
  it("preserves returned record identity and requested ordering", async () => {
    const tournament = { id: "t", competition_format: "league" };
    const teams = [{ id: "a", logo_url: null }, { id: "b", logo_url: null }];
    const matches = [{ id: "m1" }, { id: "m2" }];
    const groups = [{ id: "g", name: "A" }];
    const deliveries = [{ match_id: "m1", innings: 1, seq: 1 }, { match_id: "m2", innings: 2, seq: 1 }];
    for (const [table, data] of Object.entries({ tournaments: tournament, tournament_teams: teams, matches, tournament_groups: groups, deliveries }))
      state.results[table] = { data, error: null };
    expect(await read()).toEqual({ tournament, teams, matches, groups, deliveries, schemaPending: false });
    expect(state.calls.filter(([, method]) => method === "order")).toEqual([
      ["tournament_teams", "order", "id"], ["matches", "order", "id"],
      ["tournament_groups", "order", "name"], ["deliveries", "order", "match_id"],
      ["deliveries", "order", "innings"], ["deliveries", "order", "seq"],
    ]);
    expect(state.calls).toContainEqual(["tournaments", "eq", "id", "t"]);
    expect(state.calls).toContainEqual(["deliveries", "in", "match_id", ["m1", "m2"]]);
  });
  it.each(["tournaments", "tournament_groups", "tournament_teams", "matches", "deliveries"])("rejects %s failures rather than returning partial success", async table => {
    state.results["tournaments"] = { data: { competition_format: "league" }, error: null };
    state.results["matches"] = { data: [{ id: "m" }], error: null };
    state.results[table] = { data: null, error: { message: "Denied", code: "42501" } };
    await expect(read()).rejects.toMatchObject({ message: "Denied" });
  });
  it("keeps all static dependency edges in the pure domain and emits no runtime contract", () => {
    const seen = new Set<string>();
    const allowed = new Set(["tournament-repository", "match-types", "engine", "tournament-summary", "tournament-types", "match-derivation", "tournament", "match-stage"]);
    function visit(file: string) {
      if (seen.has(file)) return;
      seen.add(file);
      const source = readFileSync(file, "utf8");
      expect(source).not.toMatch(/\b(window|document|localStorage|supabase|require)\b|\bimport\s*\(/);
      const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
      for (const statement of ast.statements) {
        if ((ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier) {
          const name = (statement.moduleSpecifier as ts.StringLiteral).text;
          expect(allowed.has(name.replace(/^\.\//, ""))).toBe(true);
          visit(resolve(dirname(file), name + ".ts"));
        }
      }
    }
    const file = resolve("src/lib/cricket/tournament-repository.ts");
    visit(file);
    expect(ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, removeComments: true },
    }).outputText.trim()).toBe("export {};");
  });
});
