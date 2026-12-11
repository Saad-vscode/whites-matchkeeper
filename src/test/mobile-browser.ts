import { nativeScenarios } from "./mobile-scenarios";
import { mobileHarness } from "./mobile-harness";
import { installation, mobileOwner, scoreCommand } from "./mobile-fixtures";
import { uid } from "./protocol-ids";
import { openMobileRepository } from "../lib/mobile/repository";

const cases: { name: string; error?: string }[] = [];
async function scenario(name: string, run: () => Promise<void>) {
  try {
    await run();
    cases.push({ name });
  } catch (error) {
    cases.push({ name, error: error instanceof Error ? (error.stack ?? error.message) : String(error) });
  }
}
function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}
const marker = "crease-native-restart";
const afterRestart = new URLSearchParams(location.search).has("restart");
if (afterRestart) {
  await scenario("new browser process recovers the same accepted ball and receipt", async () => {
    const raw = localStorage.getItem(marker);
    check(raw, "missing restart fixture");
    const { name, jwk, token, kid, issuer } = JSON.parse(raw);
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const host = await openMobileRepository({
      name, actor: mobileOwner, installationId: installation, keys: [{ key, kid, issuer }], now: () => 100,
    });
    try {
      const command = scoreCommand();
      const receipt = await host.repository.recover(command, token);
      check(receipt?.sequence === 1 && receipt.result.deliveries.length === 2, "lost score or receipt");
      check((await host.repository.readOutbox(uid(1), token, null, 10)).events.length === 1, "lost outbox");
      check((await host.repository.listPendingCommands(uid(1), 10)).length === 0, "accepted proposal reappeared");
    } finally {
      host.repository.close();
    }
  });
} else {
  for (const [name, run] of Object.entries(nativeScenarios)) await scenario(name, run);
  await scenario("native quota failure does not acknowledge or partially commit a ball", async () => {
    const manager = (navigator as Navigator & { storageBuckets?: {
      open: (name: string, options: { quota: number }) => Promise<{ indexedDB: IDBFactory }>;
      delete: (name: string) => Promise<void>;
    } }).storageBuckets;
    check(manager, "Storage Buckets API required for native IndexedDB quota testing");
    const name = "crease-quota-control";
    const bucket = await manager.open(name, { quota: 128 * 1024 });
    const h = await mobileHarness(bucket.indexedDB);
    try {
      const command = scoreCommand();
      const random = new Uint8Array(192 * 1024);
      for (let offset = 0; offset < random.length; offset += 65536)
        crypto.getRandomValues(random.subarray(offset, offset + 65536));
      command.arguments[2].reason = Array.from(random, (byte) => byte.toString(16).padStart(2, "0")).join("");
      const token = await h.sign(command);
      const prepared = await h.first.repository.prepare(command, token);
      const transactions: IDBTransaction[] = [];
      h.control.transactions = transactions;
      const result = await h.first.repository.commit(prepared);
      check(transactions.some((tx) => tx.error?.name === "QuotaExceededError"), "browser did not produce native QuotaExceededError: " + JSON.stringify(result));
      check(result.status === "rejected" && result.code === "rollback", "quota write was acknowledged");
      check(await h.first.repository.recover(command, token) === null, "quota failure left a receipt");
      check((await h.submit(scoreCommand(uid(778)))).status === "committed", "compact scoring retry failed");
    } finally {
      h.close();
      await manager.delete(name);
    }
  });
  await scenario("writes restart fixture in the original browser process", async () => {
    const h = await mobileHarness();
    try {
      const command = scoreCommand();
      const token = await h.sign(command);
      await h.first.repository.enqueue(command, token);
      check((await h.submit(command)).status === "committed", "restart fixture did not commit");
      const { key, kid, issuer } = h.keys[0]!;
      localStorage.setItem(marker, JSON.stringify({
        name: h.name, kid, issuer, jwk: await crypto.subtle.exportKey("jwk", key), token,
      }));
    } finally {
      h.close();
    }
  });
}
await fetch("/result", {
  method: "POST",
  body: JSON.stringify({ userAgent: navigator.userAgent, cases }),
});
