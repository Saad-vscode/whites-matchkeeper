import { describe, expect, it } from "vitest";
import ts from "typescript";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { runInNewContext } from "node:vm";
import checkpoint from "./settings-checkpoint.json";
import { defaults, resolvePresentation } from "./presentation-settings-domain";
import { resolveGlobalDefault } from "./global-settings-domain";
import { resolveAnimationSettings } from "./cricket/tv-settings-domain";
import { HIGHLIGHTS } from "./cricket/tv-highlights";

function legacy(source: string, raw: string | null, enabled = true) {
  const exports: Record<string, (...args: any[]) => any> = {};
  runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, {
    exports, localStorage: { getItem: () => raw },
    require: (id: string) => id.includes("global-settings")
      ? { globalDefault: (key: string, fallback: unknown) => key === "animations" ? enabled : fallback }
      : id.includes("tv-highlights") ? { HIGHLIGHTS } : {},
  });
  return exports;
}
const values = [null, "", "{", "null", "false", "0", "[]", "{}", '{"duration":5000,"honoursSeconds":5,"mode":"dark","celebration":false}',
  '{"duration":15000,"honoursSeconds":10,"style":"gold","honoursRuns":false}',
  '{"duration":"5000","honoursSeconds":4,"mode":"invalid"}',
  '{"duration":2500,"motion":"reduced","enabled":false,"events":{"wicket":false}}',
  '{"events":{"wicket":false,"caught":true,"stumped":true,"six":false}}',
  '{"duration":3000,"honoursSeconds":5.5,"events":{"wicket":"false"}}'];
describe("Phase 2G checkpoint compatibility", () => {
  it.each(values)("preserves normalization for %s", raw => {
    expect(resolvePresentation(raw)).toEqual(legacy(checkpoint["presentation-settings"], raw)["readPresentation"]!());
    for (const enabled of [true, false])
      expect(resolveAnimationSettings(raw, enabled)).toEqual(legacy(checkpoint["cricket/tv-settings"], raw, enabled)["readAnimationSettings"]!());
  });
  it("preserves nullish global defaults, not truthiness or coercion", () => {
    for (const value of [null, false, 0, "", "unexpected", 42])
      expect(resolveGlobalDefault({ key: value }, "key", true)).toBe(value ?? true);
    expect(resolveGlobalDefault({}, "missing", 10)).toBe(10);
  });
  it("preserves supplied base and device precedence without mutation", () => {
    const base = { ...defaults, duration: 777, celebration: false };
    expect(resolvePresentation("{}", base)).toEqual(base);
    expect(resolvePresentation('{"duration":10000,"celebration":true}', base)).toEqual({ ...base, duration: 10000, celebration: true });
    expect(base.duration).toBe(777);
    expect(resolveAnimationSettings(null).events).not.toBe(resolveAnimationSettings(null).events);
  });
  it.each(["cricket/tv-highlights", "cricket/tv-players"] as const)("keeps every event-selection declaration unchanged: %s", name => {
    const withoutImports = (s: string) => s.replace(/\r\n/g, "\n").replace(/^import .*;\n/gm, "").trim();
    expect(withoutImports(readFileSync(resolve("src/lib", name + ".ts"), "utf8"))).toBe(withoutImports(checkpoint[name]));
  });
  it("keeps the complete static domain graph host-free, including type edges", () => {
    const visited = new Set<string>();
    function visit(file: string) {
      if (visited.has(file)) return;
      visited.add(file);
      const source = readFileSync(file, "utf8");
      expect(source).not.toMatch(/\b(window|document|localStorage|supabase|useEffect|useQuery)\b/);
      const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
      for (const statement of ast.statements) {
        if ((ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier) {
          const name = (statement.moduleSpecifier as ts.StringLiteral).text;
          expect(name.startsWith(".")).toBe(true);
          visit(resolve(dirname(file), name + ".ts"));
        }
      }
      expect(source).not.toMatch(/\bimport\s*\(/);
    }
    for (const name of ["presentation-settings-domain", "global-settings-domain", "cricket/tv-settings-domain", "cricket/tournament-presentation-domain", "cricket/tv-players"])
      visit(resolve("src/lib", name + ".ts"));
    expect(visited.has(resolve("src/lib/cricket/tv-highlights.ts"))).toBe(true);
  });
});
import { execFileSync } from "node:child_process";
it("resolves identical settings in real Node and jsdom", () => {
  const script = `
    const fs=require('fs'),path=require('path'),ts=require('typescript'),vm=require('vm');
    const cache={};
    function load(file) {
      if(cache[file]) return cache[file];
      const exports=cache[file]={};
      vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{
        exports, require: id=>load(path.resolve(path.dirname(file),id+'.ts'))
      });
      return exports;
    }
    const p=load(path.resolve('src/lib/presentation-settings-domain.ts'));
    const a=load(path.resolve('src/lib/cricket/tv-settings-domain.ts'));
    const inputs=JSON.parse(process.argv[1]);
    process.stdout.write(JSON.stringify(inputs.map(raw=>[p.resolvePresentation(raw),a.resolveAnimationSettings(raw,false)])));
  `;
  const actual = JSON.parse(execFileSync(process.execPath, ["-e", script, JSON.stringify(values)], { encoding: "utf8" }));
  expect(actual).toEqual(values.map(raw => [resolvePresentation(raw), resolveAnimationSettings(raw, false)]));
});
