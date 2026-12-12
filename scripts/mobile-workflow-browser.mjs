import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import { createMobileShellBuild, pwaViteOptions } from "../pwa-vite-options.ts";

const chrome = process.argv[2];
const uiOnly = process.argv.includes("--ui-only");
let workerVersion = 1;
if (!chrome) throw new Error("Usage: node scripts/mobile-workflow-browser.mjs <Chrome executable>");
const temp = resolve(tmpdir());
async function compileRelease() {
  const output = await mkdtemp(join(temp, "crease-phase6-bundle-"));
  const release = createMobileShellBuild();
  const result = await build({
    configFile: false,
    logLevel: "error",
    resolve: { alias: { "@": resolve("src") } },
    define: {
      "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://phase6-prohibited.supabase.test"),
      "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("phase6-test-placeholder"),
    },
    plugins: [react(), tailwindcss(), release.plugin, VitePWA(pwaViteOptions(output, release.fileName))],
    build: { outDir: output, rolldownOptions: { input: "src/test/mobile-workflow-browser.tsx" } },
  });
  const assets = new Map(result.output.map((item) => ["/" + item.fileName, item]));
  const entry = result.output.find((item) => item.type === "chunk" && item.isEntry);
  if (!entry) throw new Error("Missing Mobile test entry");
  const sheets = result.output
    .filter((item) => item.fileName.endsWith(".css"))
    .map((item) => '<link rel="stylesheet" href="/' + item.fileName + '">')
    .join("");
  return { output, assets, entry, sheets, release };
}
const first = await compileRelease();
const second = uiOnly ? await compileRelease() : first;
if (uiOnly && first.entry.fileName === second.entry.fileName) throw new Error("Expected distinct hashed application entries");
const originRequestLog = [];
const server = createServer(async (request, response) => {
  originRequestLog.push(request.url);
  const path = request.url.split("?")[0];
  const { output, assets, entry, sheets, release } = workerVersion === 1 ? first : second;
  const asset = assets.get(path);
  if (asset) {
    const type = path.endsWith(".css") ? "text/css" : "text/javascript";
    response
      .writeHead(200, { "Content-Type": type, "Cache-Control": "public, max-age=3600" })
      .end(asset.type === "chunk" ? asset.code : asset.source);
  } else if (/^\/(?:sw\.js|workbox-[a-f0-9]+\.js|favicon\.png|icon-(?:192|512)\.png|(?:mobile|manifest)\.webmanifest|mobile-worker-guard\.js|assets\/[\w.-]+\.js)$/.test(path)) {
    try {
      let bytes = await readFile(join(output, path.slice(1)));
      if (path === "/sw.js" && uiOnly) bytes = Buffer.concat([bytes, Buffer.from("\nself.addEventListener(\x27message\x27,e=>{if(e.data===\x27test-version\x27)e.ports[0].postMessage(" + workerVersion + ")});")]);
      response
        .writeHead(200, { "Content-Type": path.endsWith(".png") ? "image/png" : path.endsWith(".webmanifest") ? "application/manifest+json" : "text/javascript" })
        .end(bytes);
    } catch {
      response.writeHead(404).end();
    }
  } else if (path === "/mobile" || path === "/")
    response
      .writeHead(200, { "Content-Type": "text/html" })
      .end(
        '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1">' +
          '<meta name="crease-mobile-build" content="' + release.id + '">' + sheets +
          '<link rel="manifest" href="/mobile.webmanifest"><div id=app></div><script type=module src="/' +
          entry.fileName +
          '"></script>',
      );
  else response.writeHead(404).end();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const profile = await mkdtemp(join(resolve(tmpdir()), "crease-phase6-chrome-"));
const origin = "http://127.0.0.1:" + server.address().port;
const child = spawn(
  chrome,
  [
    "--headless=new",
    "--disable-background-networking",
    "--remote-debugging-port=0",
    "--user-data-dir=" + profile,
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ],
  { stdio: "ignore", windowsHide: true },
);
const closed = new Promise((resolve) => child.once("close", resolve));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let socket;
let next = 0;
let offOrigin = [];
const pending = new Map();
try {
  let port;
  for (let attempt = 0; !port && attempt < 100; attempt++) {
    try {
      [port] = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split(/\r?\n/);
    } catch {
      await pause(100);
    }
  }
  if (!port) throw new Error("Chrome did not start");
  const pages = await fetch("http://127.0.0.1:" + port + "/json").then((r) => r.json());
  const page = pages.find((item) => item.type === "page");
  if (!page) throw new Error("Chrome test tab unavailable");
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  socket.onmessage = (event) => {
    const reply = JSON.parse(event.data);
    if (reply.id) {
      const operation = pending.get(reply.id);
      if (!operation) return;
      pending.delete(reply.id);
      clearTimeout(operation.timer);
      if (reply.error) operation.reject(new Error(reply.error.message));
      else operation.resolve(reply.result);
    } else if (reply.method === "Page.javascriptDialogOpening") {
      void send("Page.handleJavaScriptDialog", { accept: true });
    } else if (reply.method === "Network.webSocketCreated" && !reply.params.url.startsWith(origin.replace("http", "ws") + "/")) {
      offOrigin.push(reply.params.url);
    } else if (
      reply.method === "Network.requestWillBeSent" &&
      /^https?:\/\//.test(reply.params.request.url) &&
      !reply.params.request.url.startsWith(origin + "/")
    ) {
      offOrigin.push(reply.params.request.url);
    }
  };
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++next;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("Timed out: " + method));
      }, 55_000);
      pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const reply = await send("Runtime.evaluate", {
      expression,
      userGesture: true,
      awaitPromise: true,
      returnByValue: true,
    });
    if (reply.exceptionDetails)
      throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    return reply.result.value;
  }
  async function ready(shellOnly = false) {
    for (let n = 0; n < 150; n++) {
      try {
        if (await evaluate(shellOnly ? "!!window.phase6ShellReady" : "!!window.phase6")) return;
      } catch (error) {
        if (!/context|navigat/i.test(String(error))) throw error;
      }
      await pause(100);
    }
    throw new Error("Browser setup failed: " + JSON.stringify(originRequestLog.slice(-25)));
  }
  function viewport(width, height) {
    return send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      mobile: true,
      deviceScaleFactor: 2,
    });
  }
  async function setOffline(offline) {
    await send("Network.emulateNetworkConditions", {
      offline,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    for (let n = 0; n < 30 && (await evaluate("navigator.onLine")) === offline; n++)
      await pause(100);
  }
  const checkWidth = async (width) => {
    const measured = await evaluate(
      "({ viewport: window.innerWidth, content: document.documentElement.scrollWidth })",
    );
    if (measured.content > width + 2 || measured.viewport > width + 2)
      throw new Error(
        "Unexpected mobile page overflow at " + width + "px: " + JSON.stringify(measured),
      );
    console.log("PASS Chrome mobile viewport " + width + "px");
  };
  await send("Network.enable");
  await send("Network.setBlockedURLs", {
    urls: ["*supabase*", "*lovable*", "*googleapis*", "*gstatic*"],
  });
  await viewport(390, 844);
  await send("Page.enable");
  await send("Page.navigate", { url: origin + "/mobile" });
  await ready(true);
  await send("Page.reload"); // Warm launch before enrolling the isolated identity.
  await ready();
  console.log(await evaluate("navigator.userAgent"));
  if (uiOnly) {
    const reload = async () => {
      await evaluate("window.phase6 = undefined");
      await send("Page.reload");
      await ready();
    };
    if (!(await evaluate("!!navigator.serviceWorker.controller"))) throw new Error("Mobile start URL is not controlled");
    const startUrl = JSON.parse(await readFile("public/mobile.webmanifest", "utf8")).start_url;
    if (startUrl !== new URL(await evaluate("location.href")).pathname) throw new Error("Wrong Mobile start URL");
    await setOffline(true);
    await reload();
    console.log("PASS " + (await evaluate("phase6.uiSetup()")));
    await checkWidth(390);
    // Allow the origin to deliver a genuine second worker; external endpoints remain blocked.
    await setOffline(false);
    workerVersion = 2;
    const installResult = "navigator.serviceWorker.ready.then(r=>new Promise((resolve,reject)=>{r.addEventListener(\x27updatefound\x27,()=>{const w=r.installing;w.addEventListener(\x27statechange\x27,()=>{if([\x27installed\x27,\x27redundant\x27].includes(w.state))resolve(w.state)})},{once:true});r.update().catch(reject)}))";
    if (await evaluate(installResult) !== "redundant") throw new Error("Pinned upgrade was not rejected during native installation");
    const controllerVersion = "new Promise(resolve=>{const c=new MessageChannel();c.port1.onmessage=e=>resolve(e.data);navigator.serviceWorker.controller?.postMessage('test-version',[c.port2])})";
    if (await evaluate(controllerVersion) !== 1) throw new Error("Pinned scoring worker was replaced");
    const checkBuild = async candidate => {
      const observed = await evaluate("({id:document.querySelector('meta[name=crease-mobile-build]').content,script:document.querySelector('script[type=module]').getAttribute('src')})");
      if (observed.id !== candidate.release.id || observed.script !== "/" + candidate.entry.fileName)
        throw new Error("Unexpected shell or hashed entry: " + JSON.stringify(observed));
    };
    await reload(); // Online server now offers only build 2 HTML and assets.
    await checkBuild(first);
    await evaluate("phase6.uiOpenExisting()");
    console.log("PASS Online reopen after deployment retained build 1 HTML and hashed entry");
    await setOffline(true);
    console.log("PASS " + (await evaluate("phase6.uiFinish()")));
    if (await evaluate(controllerVersion) !== 1) throw new Error("Worker changed mid-tournament");
    await send("Page.navigate", { url: "about:blank" });
    await send("Page.navigate", { url: origin + startUrl });
    await ready();
    await checkBuild(first);
    console.log("PASS " + (await evaluate("phase6.uiReload()")));
    if (await evaluate(controllerVersion) !== 1) throw new Error("Worker activated on mid-session reload");
    console.log("PASS Native install rejected a replacement while the tournament was pinned; closing and reopening offline retained version 1");
    await setOffline(false);
    await evaluate("window.secondSession = open('/mobile', 'crease-second'); true");
    for (let attempt = 0; attempt < 100 && !(await evaluate("!!window.secondSession?.phase6")); attempt++) await pause(100);
    if (!(await evaluate("!!window.secondSession?.phase6"))) throw new Error("Second scoring window did not open");
    await evaluate("window.secondSession.phase6.uiOpenExisting()");
    await evaluate("phase6.uiReleaseBlocked()");
    if (await evaluate(installResult) !== "redundant") throw new Error("One session removed another session's protection");
    await evaluate("window.secondSession.close(); true");
    await pause(500);
    await evaluate("phase6.checkReleaseRace()");
    console.log("PASS Release waited for a pending write and a released session could not write");
    await evaluate("phase6.uiRelease()");
    console.log("PASS Concurrent scoring window blocked release until it closed");
    if (await evaluate(installResult) !== "installed") throw new Error("Replacement did not install after explicit release");
    if (await evaluate(controllerVersion) !== 1) throw new Error("Waiting worker took over a controlled window");
    await send("Page.navigate", { url: "about:blank" });
    await pause(1000);
    await send("Page.navigate", { url: origin + startUrl });
    await ready();
    if (await evaluate(controllerVersion) !== 2) throw new Error("New worker did not activate after closing the session");
    await checkBuild(second);
    console.log("PASS New worker activated after the scoring window released it");
    if (offOrigin.length) throw new Error("Unexpected off-origin requests: " + offOrigin.join(", "));
    console.log("PASS No off-origin HTTP requests");
  } else {
  console.log("PASS " + (await evaluate("phase6.setup()")));
  await checkWidth(390);
  await setOffline(true);
  const requestCount = originRequestLog.length;
  console.log("PASS " + (await evaluate("phase6.offline()")));
  console.log("PASS " + (await evaluate("phase6.boundaries()")));
  if (originRequestLog.length !== requestCount || offOrigin.length)
    throw new Error("Unexpected requests while scoring: " + offOrigin.join(", "));
  await viewport(360, 740);
  await checkWidth(360);
  await viewport(430, 932);
  await checkWidth(430);
  await setOffline(false);
  await evaluate("window.phase6 = undefined");
  await send("Page.reload"); // Cache one controlled NetworkFirst navigation.
  await ready();
  if (!(await evaluate("!!navigator.serviceWorker.controller")))
    throw new Error("Generated worker is not controlling the test shell");
  await setOffline(true);
  await evaluate("window.phase6 = undefined");
  await send("Page.reload");
  await ready();
  console.log("PASS " + (await evaluate("phase6.restarted()")));
  if (offOrigin.length) throw new Error("Unexpected off-origin requests: " + offOrigin.join(", "));
  console.log("PASS No Supabase or other off-origin requests during the exercised Mobile workflow");
  }
} finally {
  socket?.close();
  child.kill();
  await closed;
  await new Promise((resolve) => server.close(resolve));
  const target = resolve(profile);
  for (const dir of new Set([target, resolve(first.output), resolve(second.output)])) {
    if (dirname(dir) === temp)
      await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}
