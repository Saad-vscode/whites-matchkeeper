export function refuseOfflineWorker(host: string, production: boolean, framed: boolean, disabled: boolean) {
  const hostname = host.toLowerCase();
  const platform = /\.(lovable\.app|gpt-eng\.com|gptengineer\.run)$/.test(hostname);
  const label = hostname.split(".")[0] ?? "";
  return !production || framed || disabled ||
    (platform && (/^(?:id-preview|preview)(?:-[a-z0-9]+)?--.+$/.test(label) || /^project--.+-dev$/.test(label))) ||
    /(^|\.)(lovableproject\.com|lovableproject-dev\.com|beta\.lovable\.dev)$/.test(hostname);
}

export async function registerOfflineWorker(mobile = false) {
  if (!("serviceWorker" in navigator)) return;
  if (refuseOfflineWorker(window.location.hostname, import.meta.env.PROD, window.self !== window.top, new URLSearchParams(window.location.search).get("sw") === "off")) {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.filter((r) => [r.active, r.waiting, r.installing].some((w) => w && new URL(w.scriptURL).pathname === "/sw.js")).map((r) => r.unregister()));
    return;
  }
  // Let the browser defer activation while a controlled window remains open.
  // A scoring session never sends SKIP_WAITING or installs a reload listener.
  if (mobile) {
    await navigator.serviceWorker.register("/sw.js");
    return;
  }
  const { registerSW } = await import("virtual:pwa-register");
  registerSW({ immediate: true });
}

const mobilePinStore = "crease-mobile-version-pins";
const pinRequest = (tournamentId: string) =>
  new Request(new URL("/__crease/mobile-pins/" + encodeURIComponent(tournamentId), location.origin));

export type MobileWorkerSession = {
  runWrite: <T>(write: () => Promise<T>) => Promise<T>;
  close: () => void;
  release: (check: () => Promise<void>) => Promise<void>;
};

export async function pinMobileWorker(tournamentId: string): Promise<MobileWorkerSession> {
  const registration = await navigator.serviceWorker?.getRegistration();
  if (!registration || !navigator.serviceWorker.controller || !navigator.locks || !globalThis.caches)
    throw new Error("Offline launch is not ready. Open the installed Mobile app once while online before scoring.");

  const prefix = mobilePinStore + ":" + tournamentId + ":";
  const lease = prefix + crypto.randomUUID();
  const writer = prefix + "write";
  let closed = false;
  let unlock!: () => void;
  const hold = new Promise<void>(resolve => { unlock = resolve; });
  const close = () => {
    closed = true;
    // A hidden document can be parked in the back/forward cache. Release its
    // live lease synchronously; the separate writer lock still fences in-flight writes.
    window.removeEventListener("pagehide", close);
    unlock();
  };
  await navigator.locks.request(mobilePinStore, async () => {
    const shell = await caches.open("crease-mobile-shell-" + __CREASE_SHELL_BUILD__);
    if (!(await shell.match(new URL("/mobile", location.origin).href)))
      throw new Error("This app version is not available offline. Close all Crease windows and reopen Mobile online.");
    const pins = await caches.open(mobilePinStore);
    const request = pinRequest(tournamentId);
    if (!(await pins.match(request))) {
      if (registration.installing || registration.waiting)
        throw new Error("An update is ready. Close all Crease windows and reopen Mobile before scoring.");
      await pins.put(request, new Response(__CREASE_SHELL_BUILD__));
    } else if (await (await pins.match(request))?.text() !== __CREASE_SHELL_BUILD__) {
      throw new Error("A different app release is pinned for this tournament.");
    }
    await new Promise<void>((resolve, reject) => {
      void navigator.locks.request(lease, () => { resolve(); return hold; }).catch(reject);
    });
  });
  window.addEventListener("pagehide", close, { once: true });
  return {
    close,
    runWrite: async write => navigator.locks.request(writer, async () => {
      if (closed) throw new Error("This Mobile scoring session has closed. Reopen it before saving.");
      return write();
    }),
    release: async check => navigator.locks.request(mobilePinStore, () =>
      navigator.locks.request(writer, async () => {
        if (closed) throw new Error("This Mobile scoring session has closed.");
        const { held } = await navigator.locks.query();
        if (held?.some(lock => lock.name?.startsWith(prefix) && lock.name !== lease && lock.name !== writer))
          throw new Error("Close the other scoring sessions for this tournament before allowing an update.");
        await check();
        const pins = await caches.open(mobilePinStore);
        await pins.delete(pinRequest(tournamentId));
        close();
      })),
  };
}
