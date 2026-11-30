import { describe, expect, it, expectTypeOf, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import ts from "typescript";
import { replay } from "./scoring-replay";
import type { ScoreDraft, ScoreOperation, ScoreSnapshot } from "./scoring-types";
import { replay as legacyReplay, draftKey, loadDraft, saveDraft } from "./offline";
import type { ScoreDraft as LegacyDraft } from "./offline";
import type { Delivery } from "./engine";

const ball = (id: string, runs = 1): Delivery => ({ id, innings: 1, seq: 1, striker: "a", non_striker: "b", bowler: "c", runs_bat: runs, extra_type: "none", extras: 0, wicket: null });
const base: ScoreSnapshot = {
  match: { id: "m", created_by: "u", created_at: "", updated_at: "", name: "Match",
    balls_per_over: 4, overs: 2, players_per_team: 3, rules: {}, live: { innings: 1, striker: "a" },
    status: "live", score_revision: 7, team_a: "A", team_b: "B", team_a_players: ["a", "b"], team_b_players: ["c", "d"],
    team_a_id: null, team_b_id: null, tournament_id: null, result: "old result", toss_winner: "A", toss_decision: "bat",
    tie_break_toss_winner: "B", match_date: null, scheduled_time: null, venue: null,
    platform_archived: false, platform_deleted_at: null, platform_disabled: false, platform_hidden: false },
  deliveries: [ball("one")],
};
const op = (kind: ScoreOperation["kind"], delivery: Delivery | null, patch: ScoreOperation["patch"] = {}): ScoreOperation =>
  ({ id: `op-${kind}`, kind, delivery, patch, reason: "test" });
const queues: ScoreOperation[][] = [
  [], [op("ball", ball("two"))], [op("ball", ball("one", 6))],
  [op("edit", ball("one", 4))], [op("undo", ball("one"))],
  [op("ball", ball("two")), op("edit", ball("two", 6)), op("undo", ball("one"))],
  [op("undo", ball("one")), op("ball", ball("one", 4))],
  [op("state", null, { live: { innings: 2 }, status: "completed" })],
  [op("edit", ball("missing", 4)), op("undo", null)],
  [op("state", null, { score_revision: 9 }), op("state", null, { score_revision: 8 })],
];

describe("pure scoring replay compatibility", () => {
  it("preserves facade identity and draft types", () => {
    expect(legacyReplay).toBe(replay);
    expectTypeOf<ScoreDraft>().toEqualTypeOf<LegacyDraft>();
  });
  it("is deterministic and does not mutate snapshots or operations", () => {
    const original = JSON.stringify({ base, queues });
    for (const queue of queues) expect(replay(base, queue)).toEqual(replay(base, queue));
    expect(JSON.stringify({ base, queues })).toBe(original);
    expect(replay(base, [])).toBe(base);
  });
  it("applies multiple operations in order without sorting or consuming the queue", () => {
    const queue = queues[5]!;
    expect(replay(base, queue).deliveries).toEqual([ball("two", 6)]);
    expect(queue.map(x => x.kind)).toEqual(["ball", "edit", "undo"]);
    expect(replay(base, queues[6]!).deliveries).toEqual([ball("one", 4)]);
  });
  it("deduplicates ball IDs, not operation IDs or sequence numbers", () => {
    expect(replay(base, [op("ball", ball("one", 6))]).deliveries).toEqual(base.deliveries);
    const queue = [op("ball", ball("two")), op("ball", ball("three"))];
    expect(queue[0]!.id).toBe(queue[1]!.id);
    expect(replay(base, queue).deliveries.map(d => d.id)).toEqual(["one", "two", "three"]);
  });
  it("clears deciding toss and result on undo/correction, retaining the original toss", () => {
    for (const kind of ["undo", "edit"] as const) {
      expect(replay(base, [op(kind, ball("one", 4), { tie_break_toss_winner: "A", result: "patched" })]).match)
        .toMatchObject({ result: null, tie_break_toss_winner: null, toss_winner: "A", score_revision: 7 });
    }
  });
  it("preserves state patch semantics and does not invent revision/conflict checks", () => {
    expect(replay(base, queues[7]!).match).toMatchObject({ live: { innings: 2 }, status: "completed", score_revision: 7, tie_break_toss_winner: "B", result: null });
    expect(replay(base, queues[9]!).match.score_revision).toBe(8);
    // Revision conflicts are enforced by the existing hook/backend, not speculative replay.
    expect(replay(base, [op("ball", ball("two"))]).match.score_revision).toBe(7);
  });
  it("retains absent-delivery and missing-target behavior", () => {
    expect(replay(base, queues[8]!).deliveries).toEqual(base.deliveries);
    expect(replay(base, queues[8]!).match.tie_break_toss_winner).toBeNull();
  });
  it("loads existing v1 JSON and writes the identical serialized draft without dropping pending IDs", () => {
    const key = draftKey("compat-user", "compat-match");
    const draft: ScoreDraft = { base, queue: queues[5]! };
    const json = JSON.stringify(draft);
    expect(key).toBe("crease:score:v1:compat-user:compat-match");
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (name: string) => stored.get(name) ?? null,
      setItem: (name: string, value: string) => { stored.set(name, value); },
      removeItem: (name: string) => { stored.delete(name); },
    });
    localStorage.setItem(key, json);
    try {
      const restored = loadDraft(key)!;
      expect(restored).toEqual(draft);
      expect(replay(restored.base, restored.queue)).toEqual(replay(base, draft.queue));
      saveDraft(key, restored);
      expect(localStorage.getItem(key)).toBe(json);
    } finally { vi.unstubAllGlobals(); }
  });
  it("matches checkpoint replay and produces the same snapshots in Node and jsdom", () => {
    const script = `
      const fs=require('fs'),ts=require('typescript'),assert=require('assert/strict');
      assert.equal(typeof window,'undefined');
      const {base,queues}=JSON.parse(fs.readFileSync(0,'utf8'));
      const text=fs.readFileSync('src/lib/cricket/scoring-replay.ts','utf8');
      const mod={exports:{}};
      new Function('exports',ts.transpileModule(text,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(mod.exports);
      process.stdout.write(JSON.stringify(queues.map(q=>mod.exports.replay(base,q))));
    `;
    const expected = queues.map(q => replay(base, q));
    expect(JSON.parse(execFileSync(process.execPath, ["-e", script], { input: JSON.stringify({ base, queues }), encoding: "utf8", timeout: 20000 }))).toEqual(expected);
    const checkpoint = execFileSync("git", ["show", "7553533:src/lib/cricket/offline.ts"], { encoding: "utf8" });
    const pure = checkpoint.slice(checkpoint.indexOf("/** Replay"), checkpoint.indexOf("export function draftKey"));
    const exports: { replay?: typeof replay } = {};
    new Function("exports", ts.transpileModule(pure, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(exports);
    expect(queues.map(q => exports.replay!(base, q))).toEqual(expected);
  });
  it("has an acyclic pure transitive dependency graph including type imports", () => {
    const root = resolve("src/lib/cricket");
    const allowed = new Set(["scoring-replay", "scoring-types", "match-types", "engine"].map(n => resolve(root, n + ".ts")));
    const seen = new Set<string>(), active = new Set<string>();
    const visit = (file: string) => {
      expect(allowed.has(file), file).toBe(true);
      expect(active.has(file), `cycle: ${file}`).toBe(false);
      if (seen.has(file)) return;
      active.add(file);
      const ast = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      const walk = (node: ts.Node) => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
          const spec = (node.moduleSpecifier as ts.StringLiteral).text;
          expect(spec.startsWith("./")).toBe(true);
          visit(resolve(dirname(file), spec + ".ts"));
        }
        if (ts.isIdentifier(node)) expect(["window", "document", "navigator", "localStorage", "sessionStorage", "indexedDB", "globalThis", "fetch", "XMLHttpRequest", "WebSocket", "process", "require"]).not.toContain(node.text);
        expect(node.kind).not.toBe(ts.SyntaxKind.ImportKeyword);
        ts.forEachChild(node, walk);
      };
      walk(ast); active.delete(file); seen.add(file);
    };
    visit(resolve(root, "scoring-replay.ts"));
    expect(seen).toEqual(allowed);
  });
});
