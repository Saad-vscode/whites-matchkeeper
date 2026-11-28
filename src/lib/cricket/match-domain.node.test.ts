// The shared Vitest setup needs window; execute the domain separately in real Node below.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
it("executes the same derivation assertions in Node without browser globals", () => {
  const script = `
    const fs = require('node:fs'), path = require('node:path');
    const assert = require('node:assert/strict'), ts = require('typescript');
    assert.equal(typeof window, 'undefined');
    const partial = (actual, expected) => {
      for (const [key, value] of Object.entries(expected)) {
        if (value && typeof value === 'object') partial(actual[key], value);
        else assert.deepEqual(actual[key], value);
      }
    };
    let count = 0;
    const vitest = {
      describe: (_, fn) => fn(), it: (_, fn) => { fn(); count++; },
      expectTypeOf: () => ({ toEqualTypeOf() {} }),
      expect: actual => ({
        toBe: expected => assert.equal(actual, expected),
        toEqual: expected => assert.deepEqual(actual, expected),
        toBeNull: () => assert.equal(actual, null),
        toMatchObject: expected => partial(actual, expected),
      }),
    };
    const cache = {};
    function load(file) {
      if (cache[file]) return cache[file].exports;
      const module = { exports: {} }; cache[file] = module;
      const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
      }).outputText;
      new Function('require', 'module', 'exports', code)(spec => {
        if (spec === 'vitest') return vitest;
        assert.ok(spec.startsWith('./'), 'Unexpected runtime dependency: ' + spec);
        return load(path.resolve(path.dirname(file), spec + '.ts'));
      }, module, module.exports);
      return module.exports;
    }
    load(path.resolve('src/lib/cricket/match-domain-cases.ts')).matchDomainCases();
    process.stdout.write(String(count));
  `;
  expect(execFileSync(process.execPath, ["-e", script], { encoding: "utf8" })).toBe("14");
});

it("keeps the complete domain import graph independent of host and transport APIs", () => {
  const root = resolve("src/lib/cricket");
  const allowed = new Set(["match-types", "match-derivation", "match-stage", "engine"].map(n => resolve(root, n + ".ts")));
  const visited = new Set<string>();
  const visit = (file: string) => {
    expect(allowed.has(file), file).toBe(true);
    if (visited.has(file)) return;
    visited.add(file);
    const source = readFileSync(file, "utf8");
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const walk = (node: ts.Node) => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
        const spec = (node.moduleSpecifier as ts.StringLiteral).text;
        expect(spec.startsWith("./"), spec).toBe(true);
        visit(resolve(dirname(file), spec + ".ts"));
      }
      if (ts.isIdentifier(node)) {
        expect(["window", "document", "navigator", "localStorage", "sessionStorage", "indexedDB", "fetch", "XMLHttpRequest", "WebSocket", "process", "require"], node.text).not.toContain(node.text);
      }
      expect(node.kind).not.toBe(ts.SyntaxKind.ImportKeyword);
      ts.forEachChild(node, walk);
    };
    walk(ast);
  };
  visit(resolve(root, "match-derivation.ts"));
  expect(visited).toEqual(allowed);
});
