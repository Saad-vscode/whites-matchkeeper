import { randomUUID } from "node:crypto";
import type { Plugin } from "vite";
import type { VitePWAOptions } from "vite-plugin-pwa";

// Use the same generated shell and navigation strategy for the application and
// isolated Chrome qualification. Only the output directory differs.
export function createMobileShellBuild() {
  const id = randomUUID();
  const fileName = "assets/mobile-release-" + id + ".js";
  const plugin: Plugin = {
    name: "crease-mobile-release",
    config: () => ({ define: { __CREASE_SHELL_BUILD__: JSON.stringify(id) } }),
    generateBundle() {
      this.emitFile({ type: "asset", fileName, source: "self.creaseMobileBuild = " + JSON.stringify(id) + ";" });
    },
  };
  return { id, fileName, plugin };
}

export function pwaViteOptions(outDir: string, releaseFile: string): Partial<VitePWAOptions> {
  return {
    strategies: "generateSW",
    filename: "sw.js",
    injectRegister: null,
    // Nitro deploys this directory, not Vite's default dist directory.
    outDir,
    registerType: "prompt",
    devOptions: { enabled: false },
    manifest: false,
    workbox: {
      globDirectory: outDir,
      // HTML is runtime NetworkFirst, not precached.
      globPatterns: ["**/*.{js,css,png,jpg,svg,woff2,webmanifest}"],
      navigateFallback: null,
      skipWaiting: false,
      clientsClaim: false,
      cleanupOutdatedCaches: false,
      importScripts: [releaseFile, "mobile-worker-guard.js"],
      runtimeCaching: [
        {
          urlPattern: ({ request, url }) =>
            request.mode === "navigate" && /^\/(?:admin|accept-invite)(?:\/|$)/.test(url.pathname),
          handler: "NetworkOnly",
        },
        {
          urlPattern: ({ request, url }) =>
            request.mode === "navigate" && !url.pathname.startsWith("/~oauth"),
          handler: "NetworkFirst",
          options: {
            cacheName: "crease-navigation",
            networkTimeoutSeconds: 5,
            expiration: { maxEntries: 30 },
          },
        },
        {
          urlPattern: ({ url }) =>
            url.origin === self.location.origin &&
            /\/assets\/.*-[\w-]+\.(js|css|png|jpg|woff2)$/.test(url.pathname),
          handler: "CacheFirst",
          options: { cacheName: "crease-assets", expiration: { maxEntries: 100 } },
        },
      ],
    },
  };
}
