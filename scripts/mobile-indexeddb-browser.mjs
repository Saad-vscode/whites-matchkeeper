import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { build } from "vite";

const browser = process.argv[2];
if (!browser)
  throw new Error("Usage: node scripts/mobile-indexeddb-browser.mjs <Chrome or Edge executable>");
const result = await build({
  configFile: false,
  logLevel: "error",
  build: { write: false, minify: false, rolldownOptions: { input: "src/test/mobile-browser.ts" } },
});
const bundle = result.output.find((item) => item.type === "chunk" && item.isEntry);
if (!bundle) throw new Error("No browser test bundle");

const profileRoot = resolve(tmpdir());
const profile = await mkdtemp(join(profileRoot, "crease-idb-browser-"));

let report;
let requestId = 0;
const origin = () => "http://127.0.0.1:" + server.address().port;
async function devtools() {
  const [port, browserPath] = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).trim().split(/\r?\n/);
  return "ws://127.0.0.1:" + port + browserPath;
}
async function send(socketUrl, method, params = {}) {
  const socket = new WebSocket(socketUrl);
  try {
    const id = ++requestId;
    return await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("No CDP response to " + method)), 5000);
      const request = () => socket.send(JSON.stringify({ id, method, params }));
      if (socket.readyState === WebSocket.OPEN) request();
      else socket.addEventListener("open", request, { once: true });
      socket.addEventListener("message", ({ data }) => {
        const result = JSON.parse(data);
        if (result.id !== id) return;
        clearTimeout(timeout);
        if (result.error) reject(new Error(result.error.message));
        else resolve(result.result);
      });
      socket.addEventListener("close", () => {
        clearTimeout(timeout);
        if (method === "Browser.close") resolve();
        else reject(new Error("CDP disconnected"));
      }, { once: true });
      socket.addEventListener("error", () => { clearTimeout(timeout); reject(new Error("CDP connection failed")); }, { once: true });
    });
  } finally {
    socket.close();
  }
}
const server = createServer(async (request, response) => {
  if (request.url === "/tests.js") {
    response.writeHead(200, { "Content-Type": "text/javascript" }).end(bundle.code);
  } else if (request.url === "/result" && request.method === "POST") {
    try {
      let body = "";
      for await (const chunk of request) body += chunk;
      const results = JSON.parse(body);
      response.writeHead(204).end();
      report(results);
    } catch (error) {
      response.writeHead(400).end(String(error));
    }
  } else {
    response.writeHead(200, { "Content-Type": "text/html" })
      .end('<!doctype html><script type="module" src="/tests.js"></script>');
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
async function launch(url) {
  const child = spawn(browser, [
    "--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
    "--remote-debugging-port=0", "--enable-experimental-web-platform-features", "--user-data-dir=" + profile, url,
  ], { stdio: "ignore", windowsHide: true });
  const closed = new Promise((resolve) => child.once("close", resolve));
  let timeout;
  try {
    const results = await new Promise((resolve, reject) => {
      report = resolve;
      child.once("error", reject);
      child.once("exit", (code) => reject(new Error("Browser exited before reporting results: " + code)));
      timeout = setTimeout(() => reject(new Error("No results from browser")), 60000);
    });
    console.log(results.userAgent + " | PID " + child.pid);
    for (const { name, error } of results.cases)
      console.log(error ? "FAIL " + name + "\n" + error : "PASS " + name);
    if (!results.cases.length || results.cases.some((test) => test.error)) process.exitCode = 1;
    await send(await devtools(), "Browser.close");
  } finally {
    clearTimeout(timeout);
    const kill = setTimeout(() => child.kill(), 5000);
    await closed;
    clearTimeout(kill);
  }
}
try {
  await launch(origin() + "/");
  await launch(origin() + "/?restart");
} finally {
  server.closeAllConnections();
  server.close();
  if (dirname(resolve(profile)) === profileRoot)
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
