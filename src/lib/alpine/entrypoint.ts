import type { Alpine } from "alpinejs";
import { initDialogLightDismissFallbacks } from "./dialog-utils.ts";
import { createStreamCalendarDrawerData } from "./stream-calendar-drawer.ts";
import { createVoteOverlayData } from "./vote-overlay.ts";

/**
 * Official `@astrojs/alpinejs` entrypoint invoked before `Alpine.start()`.
 * Registers reusable `Alpine.data(...)` components and native dialog fallbacks.
 */
export default function setupAlpine(AlpineInstance: Alpine): void {
  AlpineInstance.data("voteOverlay", createVoteOverlayData);
  AlpineInstance.data("streamCalendarDrawer", createStreamCalendarDrawerData);

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener(
        "DOMContentLoaded",
        () => initDialogLightDismissFallbacks(),
        { once: true },
      );
    } else {
      initDialogLightDismissFallbacks();
    }
  }
}

/**
 * Invokes `callback` with the global `@astrojs/alpinejs` instance as soon as it is available.
 */
export function onAlpineReady(callback: (alpine: Alpine) => void): void {
  if (typeof window === "undefined") return;
  if (window.Alpine) {
    callback(window.Alpine);
    return;
  }
  if (typeof document === "undefined") return;
  document.addEventListener(
    "alpine:init",
    () => {
      if (window.Alpine) {
        callback(window.Alpine);
      }
    },
    { once: true },
  );
}
