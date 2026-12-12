/* The release script and Workbox manifest are emitted from the same build. */
const mobilePinStore = "crease-mobile-version-pins";
const mobileShellCache = "crease-mobile-shell-" + self.creaseMobileBuild;
const mobileLaunch = new URL("/mobile", self.location.origin).href;

async function hasMobilePins() {
  return (await (await caches.open(mobilePinStore)).keys()).length > 0;
}

self.addEventListener("install", event => {
  const check = async () => {
    if (await hasMobilePins()) throw new Error("Mobile tournament is using the current app version");
  };
  event.waitUntil(self.navigator.locks
    ? self.navigator.locks.request(mobilePinStore, check)
    : check());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith("crease-mobile-shell-") && name !== mobileShellCache) await caches.delete(name);
    }
  })());
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (event.request.mode !== "navigate" || url.origin !== self.location.origin ||
      (url.pathname !== "/mobile" && url.pathname !== "/mobile/")) return;
  // Workbox continues to own Cloud navigation and precached assets. Only the
  // Mobile document needs its own version-aware NetworkFirst policy.
  event.stopImmediatePropagation();
  event.respondWith((async () => {
    const cache = await caches.open(mobileShellCache);
    const cached = () => cache.match(mobileLaunch);
    const unavailable = () => new Response("Compatible Mobile shell unavailable. Reopen once online.", { status: 503 });
    if (await hasMobilePins()) return (await cached()) ?? unavailable();
    try {
      const response = await fetch(event.request);
      if (response.ok && response.headers.get("content-type")?.includes("text/html")) {
        const html = await response.clone().text();
        const marker = '<meta name="crease-mobile-build" content="' + self.creaseMobileBuild + '"';
        if (html.includes(marker)) {
          // A pin may have been created while the network request was pending.
          if (!(await hasMobilePins())) await cache.put(mobileLaunch, response.clone());
        }
      }
      if (await hasMobilePins()) return (await cached()) ?? unavailable();
      return response;
    } catch {
      return (await cached()) ?? unavailable();
    }
  })());
});
