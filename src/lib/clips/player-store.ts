import type { Alpine } from "alpinejs";

export interface ClipModalPayload {
  dbClipId?: number | null;
  curatedState?: "auto" | "approved" | "hidden" | null;
  twitchClipId: string;
  title: string;
  embedUrl: string;
  url: string;
  creatorName: string;
  viewCountLabel: string;
  durationLabel: string;
  dateLabel: string;
  gameId: number | null;
  gameName: string | null;
  categoryName?: string | null;
  streamId: number | null;
}

export interface ClipPlayerStore {
  open: boolean;
  clip: ClipModalPayload | null;
  iframeSrc: string;
  currentIndex: number;
  totalLoaded: number;
  hasMorePages: boolean;
  loadingMore: boolean;
  isFullscreen: boolean;
  controlsVisible: boolean;
  readonly hasPrev: boolean;
  readonly hasNext: boolean;
  openFromEl(el: HTMLElement): void;
  prev(): void;
  next(): void;
  toggleFullscreen(el?: HTMLElement | null): void;
  revealControls(): void;
  keepControlsVisible(): void;
  close(): void;
}

const registeredInitHandlers = new Set<string>();

/**
 * Registers the Alpine store managing the on-demand Twitch clip iframe modal.
 */
export function registerClipPlayerStore(
  AlpineInstance: Alpine,
  storeName = "clipPlayer",
): ClipPlayerStore {
  let pendingAdvance = false;
  let idleTimer: number | null = null;

  const clearIdleTimer = () => {
    if (idleTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const ensureStore = (): ClipPlayerStore => {
    const existing = AlpineInstance.store(storeName) as
      ClipPlayerStore | undefined;
    if (existing) return existing;

    const getReactiveStore = (): ClipPlayerStore | undefined =>
      AlpineInstance.store(storeName) as ClipPlayerStore | undefined;

    const getTriggers = (): HTMLElement[] => {
      if (typeof document === "undefined") return [];
      return Array.from(
        document.querySelectorAll<HTMLElement>(
          "#clips-grid [data-clip-trigger]",
        ),
      );
    };

    const hasSentinel = (): boolean => {
      if (typeof document === "undefined") return false;
      return Boolean(document.getElementById("clips-infinite-sentinel"));
    };

    const buildEmbedSrc = (embedUrl: string): string => {
      const hostname =
        typeof window !== "undefined" ? window.location.hostname : "";
      const sep = embedUrl.includes("?") ? "&" : "?";
      return `${embedUrl}${sep}parent=${encodeURIComponent(hostname)}&autoplay=true`;
    };

    const requestNextPage = (
      advanceAfter: boolean,
      fallbackStore: ClipPlayerStore,
    ) => {
      const reactiveStore = getReactiveStore() ?? fallbackStore;
      if (reactiveStore.loadingMore) {
        pendingAdvance = pendingAdvance || advanceAfter;
        return;
      }

      const sentinel =
        typeof document !== "undefined"
          ? document.getElementById("clips-infinite-sentinel")
          : null;
      if (!sentinel) {
        reactiveStore.hasMorePages = false;
        reactiveStore.loadingMore = false;
        pendingAdvance = false;
        return;
      }

      reactiveStore.loadingMore = true;
      pendingAdvance = advanceAfter;
      if (typeof window !== "undefined") {
        window.htmx?.trigger(sentinel, "loadMoreClips");
      }
    };

    const applyClipPayload = (
      payload: ClipModalPayload,
      index: number,
      total: number,
      fallbackStore: ClipPlayerStore,
    ) => {
      const reactiveStore = getReactiveStore() ?? fallbackStore;
      const moreAvailable = hasSentinel();
      reactiveStore.clip = payload;
      reactiveStore.iframeSrc = buildEmbedSrc(payload.embedUrl);
      reactiveStore.currentIndex = index;
      reactiveStore.totalLoaded = total;
      reactiveStore.hasMorePages = moreAvailable;
      reactiveStore.open = true;

      // Prefetch next page in background when approaching the end of loaded clips
      if (
        index >= 0 &&
        total - 1 - index <= 2 &&
        moreAvailable &&
        !reactiveStore.loadingMore
      ) {
        requestNextPage(false, reactiveStore);
      }
    };

    const openAtIndex = (index: number, fallbackStore: ClipPlayerStore) => {
      const triggers = getTriggers();
      if (index < 0 || index >= triggers.length) return;
      const raw = triggers[index]?.dataset?.clip;
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw) as ClipModalPayload;
        applyClipPayload(parsed, index, triggers.length, fallbackStore);
      } catch {
        // Ignore malformed payload
      }
    };

    const store: ClipPlayerStore = {
      open: false,
      clip: null,
      iframeSrc: "",
      currentIndex: -1,
      totalLoaded: 0,
      hasMorePages: false,
      loadingMore: false,
      isFullscreen: false,
      controlsVisible: true,
      get hasPrev() {
        return this.currentIndex > 0;
      },
      get hasNext() {
        return (
          this.currentIndex >= 0 &&
          (this.currentIndex < this.totalLoaded - 1 || this.hasMorePages)
        );
      },
      openFromEl(el: HTMLElement) {
        const raw = el?.dataset?.clip;
        if (!raw) return;
        try {
          const parsed = JSON.parse(raw) as ClipModalPayload;
          const triggers = getTriggers();
          const idx = triggers.findIndex(
            (t) => t.dataset.clipId === parsed.twitchClipId,
          );
          const reactiveStore = getReactiveStore() ?? this;
          reactiveStore.controlsVisible = true;
          pendingAdvance = false;
          applyClipPayload(parsed, idx, triggers.length, reactiveStore);
        } catch {
          // Ignore malformed payload
        }
      },
      prev() {
        const reactiveStore = getReactiveStore() ?? this;
        const triggers = getTriggers();
        reactiveStore.totalLoaded = triggers.length;
        reactiveStore.hasMorePages = hasSentinel();
        if (reactiveStore.currentIndex > 0) {
          openAtIndex(reactiveStore.currentIndex - 1, reactiveStore);
        }
        reactiveStore.revealControls();
      },
      next() {
        const reactiveStore = getReactiveStore() ?? this;
        const triggers = getTriggers();
        reactiveStore.totalLoaded = triggers.length;
        reactiveStore.hasMorePages = hasSentinel();
        if (
          reactiveStore.currentIndex >= 0 &&
          reactiveStore.currentIndex + 1 < triggers.length
        ) {
          openAtIndex(reactiveStore.currentIndex + 1, reactiveStore);
        } else if (reactiveStore.hasMorePages) {
          requestNextPage(true, reactiveStore);
        }
        reactiveStore.revealControls();
      },
      toggleFullscreen(el?: HTMLElement | null) {
        if (typeof document === "undefined") return;
        const reactiveStore = getReactiveStore() ?? this;
        const target = el ?? document.getElementById("clip-player-shell");
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        } else {
          target?.requestFullscreen?.().catch(() => {});
        }
        reactiveStore.revealControls();
      },
      revealControls() {
        const reactiveStore = getReactiveStore() ?? this;
        reactiveStore.controlsVisible = true;
        clearIdleTimer();
        if (reactiveStore.isFullscreen && typeof window !== "undefined") {
          idleTimer = window.setTimeout(() => {
            const current = getReactiveStore();
            if (current && current.isFullscreen) {
              current.controlsVisible = false;
            }
          }, 2200);
        }
      },
      keepControlsVisible() {
        const reactiveStore = getReactiveStore() ?? this;
        clearIdleTimer();
        reactiveStore.controlsVisible = true;
      },
      close() {
        clearIdleTimer();
        pendingAdvance = false;
        const reactiveStore = getReactiveStore() ?? this;
        if (typeof document !== "undefined" && document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        }
        if (
          !reactiveStore.open &&
          !reactiveStore.iframeSrc &&
          reactiveStore.clip === null
        ) {
          return;
        }
        reactiveStore.open = false;
        reactiveStore.iframeSrc = "";
        reactiveStore.clip = null;
        reactiveStore.currentIndex = -1;
        reactiveStore.totalLoaded = 0;
        reactiveStore.hasMorePages = false;
        reactiveStore.loadingMore = false;
        reactiveStore.isFullscreen = false;
        reactiveStore.controlsVisible = true;
      },
    };

    AlpineInstance.store(storeName, store);

    const listenerKey = `${storeName}:player-listeners`;
    if (
      typeof document !== "undefined" &&
      !registeredInitHandlers.has(listenerKey)
    ) {
      registeredInitHandlers.add(listenerKey);

      document.addEventListener("fullscreenchange", () => {
        const reactiveStore = getReactiveStore();
        if (!reactiveStore) return;
        const active = Boolean(document.fullscreenElement);
        reactiveStore.isFullscreen = active;
        if (active) {
          reactiveStore.revealControls();
        } else {
          clearIdleTimer();
          reactiveStore.controlsVisible = true;
        }
      });

      const handleSwapComplete = () => {
        setTimeout(() => {
          const reactiveStore = getReactiveStore();
          if (!reactiveStore) return;
          const triggers = getTriggers();
          const moreAvailable = hasSentinel();
          reactiveStore.totalLoaded = triggers.length;
          reactiveStore.hasMorePages = moreAvailable;

          const shouldAdvance =
            pendingAdvance &&
            reactiveStore.open &&
            reactiveStore.currentIndex >= 0 &&
            reactiveStore.currentIndex + 1 < triggers.length;

          pendingAdvance = false;
          reactiveStore.loadingMore = false;

          if (shouldAdvance) {
            openAtIndex(reactiveStore.currentIndex + 1, reactiveStore);
          }
        }, 0);
      };

      const handleSwapError = () => {
        const reactiveStore = getReactiveStore();
        pendingAdvance = false;
        if (!reactiveStore) return;
        reactiveStore.loadingMore = false;
        reactiveStore.hasMorePages = hasSentinel();
      };

      document.body?.addEventListener("htmx:afterSwap", handleSwapComplete);
      document.body?.addEventListener("htmx:responseError", handleSwapError);
      document.body?.addEventListener("htmx:sendError", handleSwapError);
    }

    return AlpineInstance.store(storeName) as ClipPlayerStore;
  };

  if (
    typeof document !== "undefined" &&
    !registeredInitHandlers.has(storeName)
  ) {
    registeredInitHandlers.add(storeName);
    document.addEventListener("alpine:init", () => {
      ensureStore();
    });
  }

  return ensureStore();
}
