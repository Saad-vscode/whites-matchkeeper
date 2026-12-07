import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { canonical } from "./canonical";
it("matches canonical UTF-8 and SHA-256 vectors in a real Node process",()=>{
  const source=ts.transpileModule(readFileSync("src/lib/protocol/canonical.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
  const script=source+'\nconst v={z:[2,1],a:{"10":1,"2":2,b:"�"}}; console.log(JSON.stringify([canonical(v),await hash({}),await hash(v)]));';
  const [encoded,empty,digest]=JSON.parse(execFileSync(process.execPath,["--input-type=module","-e",script],{encoding:"utf8"}));
  expect(encoded).toBe(canonical({z:[2,1],a:{"10":1,"2":2,b:"�"}}));
  expect(empty).toBe("44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a");
  expect(digest).toBe(createHash("sha256").update(encoded,"utf8").digest("hex"));
});
