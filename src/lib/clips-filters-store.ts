import type Alpine from "alpinejs";
import type { ClipSortOption } from "@/types";

export interface ClipsFiltersStoreConfig {
  storeName?: string;
  changeEvent?: string;
  defaultOpenDesktop?: boolean;
  initialYear?: number | null;
  initialMonth?: number | null;
  initialGameIds?: number[];
  initialQuery?: string;
  initialSort?: ClipSortOption;
  initialHideDuplicates?: boolean;
  initialRankingOnly?: boolean;
  initialModerationMode?: boolean;
  extraParams?: Record<string, string | number>;
  limit?: number;
}

export interface ClipsFiltersStore {
  isDesktop: boolean;
  menuOpen: boolean;
  query: string;
  year: number | null;
  month: number | null;
  gameIds: Set<string>;
  hideDuplicates: boolean;
  rankingOnly: boolean;
  moderationMode: boolean;
  sort: ClipSortOption;
  offset: number;
  limit: number;
  toggleMenu(): void;
  closeMenu(): void;
  syncViewport(): void;
  setYear(year: number | null): void;
  toggleMonth(month: number): void;
  toggleGame(id: number | string): void;
  isGameActive(id: number | string): boolean;
  toggleHideDuplicates(): void;
  toggleRankingOnly(): void;
  toggleModerationMode(): void;
  setSort(option: ClipSortOption): void;
  resetOffset(): void;
  resetAll(): void;
  readonly totalCount: number;
  toQueryParams(
    extra?: Record<string, string | number>,
  ): Record<string, string | number>;
}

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
  streamId: number | null;
}

export interface ClipPodiumStore {
  ranks: Record<1 | 2 | 3, number | null>;
  syncFromDom(): void;
  getRank(clipId: number | null | undefined): 1 | 2 | 3 | null;
  isRank(clipId: number | null | undefined, rank: 1 | 2 | 3): boolean;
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

const registeredResizeListeners = new Set<string>();
const registeredInitHandlers = new Set<string>();

/**
 * Registers the Alpine store controlling `/clips` search, filters, sorting,
 * and responsive filter drawer state.
 */
export function registerClipsFiltersStore(
  AlpineInstance: typeof Alpine,
  config: ClipsFiltersStoreConfig = {},
): ClipsFiltersStore {
  const {
    storeName = "clipsFilters",
    changeEvent = "clips-filter-changed",
    defaultOpenDesktop = true,
    initialYear = 2026,
    initialMonth = null,
    initialGameIds = [],
    initialQuery = "",
    initialSort = "views_desc",
    initialHideDuplicates = true,
    initialRankingOnly = false,
    initialModerationMode = false,
    extraParams = {},
    limit = 24,
  } = config;

  const ensureStore = (): ClipsFiltersStore => {
    const existing = AlpineInstance.store(storeName) as
      ClipsFiltersStore | undefined;
    if (existing) {
      return existing;
    }

    const isDesktopViewport =
      typeof window !== "undefined" ? window.innerWidth >= 1024 : true;

    const dispatchChange = () => {
      if (typeof window !== "undefined" && window.document?.body) {
        window.document.body.dispatchEvent(new CustomEvent(changeEvent));
      }
    };

    const getReactiveStore = (): ClipsFiltersStore | undefined =>
      AlpineInstance.store(storeName) as ClipsFiltersStore | undefined;

    const store: ClipsFiltersStore = {
      isDesktop: isDesktopViewport,
      menuOpen: isDesktopViewport ? defaultOpenDesktop : false,
      query: initialQuery,
      year: initialYear,
      month: initialMonth,
      gameIds: new Set(initialGameIds.map((id) => String(id))),
      hideDuplicates: initialHideDuplicates,
      rankingOnly: initialRankingOnly,
      moderationMode: initialModerationMode,
      sort: initialSort,
      offset: 0,
      limit,
      toggleMenu() {
        const reactiveStore = getReactiveStore() ?? this;
        reactiveStore.menuOpen = !reactiveStore.menuOpen;
      },
      closeMenu() {
        const reactiveStore = getReactiveStore() ?? this;
        reactiveStore.menuOpen = false;
      },
      syncViewport() {
        if (typeof window === "undefined") return;
        const reactiveStore = getReactiveStore() ?? this;
        reactiveStore.isDesktop = window.innerWidth >= 1024;
      },
      setYear(nextYear: number | null) {
        const reactiveStore = getReactiveStore() ?? this;
        if (reactiveStore.year === nextYear) return;
        reactiveStore.year = nextYear;
        reactiveStore.month = null;
        reactiveStore.resetOffset();
        dispatchChange();
      },
      toggleMonth(m: number) {
        const reactiveStore = getReactiveStore() ?? this;
        reactiveStore.month = reactiveStore.month === m ? null : m;
        reactiveStore.resetOffset();
        dispatchChange();
      },
      toggleGame(id: number | string) {
        const reactiveStore = getReactiveStore() ?? this;
        const key = String(id);
        const next = new Set(reactiveStore.gameIds);
        if (next.has(key)) {
          next.delete(key);
        } else {
          next.add(key);
        }
        reactiveStore.gameIds = next;
        reactiveStore.resetOffset();
        dispatchChange();
      },
      isGameActive(id: number | string) {
        return this.gameIds.has(String(id));
      },
      toggleHideDuplicates() {
        const reactiveStore = getReactiveStore() ?? this;
        reactiveStore.hideDuplicates = !reactiveStore.hideDuplicates;
        reactiveStore.resetOffset();
        dispatchChange();
      },
      toggleRankingOnly() {
        const reactiveStore = getReactiveStore() ?? this;
        reactiveStore.rankingOnly = !reactiveStore.rankingOnly;
        reactiveStore.resetOffset();
        dispatchChange();
      },
      toggleModerationMode() {
        const reactiveStore = getReactiveStore() ?? this;
        reactiveStore.moderationMode = !reactiveStore.moderationMode;
        reactiveStore.resetOffset();
        dispatchChange();
      },
      setSort(option: ClipSortOption) {
        const reactiveStore = getReactiveStore() ?? this;
        if (reactiveStore.sort === option) return;
        reactiveStore.sort = option;
        reactiveStore.resetOffset();
        dispatchChange();
      },
      resetOffset() {
        const reactiveStore = getReactiveStore() ?? this;
        reactiveStore.offset = 0;
      },
      resetAll() {
        const reactiveStore = getReactiveStore() ?? this;
        if (reactiveStore.totalCount === 0) return;
        reactiveStore.year = initialYear;
        reactiveStore.month = null;
        reactiveStore.gameIds = new Set();
        reactiveStore.rankingOnly = false;
        reactiveStore.hideDuplicates = true;
        reactiveStore.moderationMode = false;
        reactiveStore.resetOffset();
        dispatchChange();
      },
      get totalCount() {
        return (
          (this.year !== initialYear ? 1 : 0) +
          (this.month !== null ? 1 : 0) +
          (this.gameIds?.size ?? 0) +
          (this.rankingOnly ? 1 : 0) +
          (!this.hideDuplicates ? 1 : 0) +
          (this.moderationMode ? 1 : 0)
        );
      },
      toQueryParams(extra: Record<string, string | number> = {}) {
        const reactiveStore = getReactiveStore() ?? this;
        return {
          ...extraParams,
          q: reactiveStore.query,
          year: reactiveStore.year != null ? String(reactiveStore.year) : "",
          month: reactiveStore.month != null ? String(reactiveStore.month) : "",
          games: Array.from(reactiveStore.gameIds ?? []).join(","),
          hide_dup: reactiveStore.hideDuplicates ? "1" : "0",
          ranking_only: reactiveStore.rankingOnly ? "1" : "0",
          mod_all: reactiveStore.moderationMode ? "1" : "0",
          sort: reactiveStore.sort || "views_desc",
          ...extra,
        };
      },
    };

    AlpineInstance.store(storeName, store);

    if (
      typeof window !== "undefined" &&
      !registeredResizeListeners.has(storeName)
    ) {
      registeredResizeListeners.add(storeName);
      window.addEventListener("resize", () => {
        const current = getReactiveStore();
        if (current) {
          current.isDesktop = window.innerWidth >= 1024;
        }
      });
    }

    const oobListenerKey = `${storeName}:oob-init`;
    if (
      typeof document !== "undefined" &&
      !registeredInitHandlers.has(oobListenerKey)
    ) {
      registeredInitHandlers.add(oobListenerKey);
      document.body?.addEventListener("htmx:oobAfterSwap", (event: Event) => {
        const target = (event as CustomEvent)?.detail?.target as
          HTMLElement | undefined;
        if (
          target &&
          (target.id === "clips-months-facet" ||
            target.id === "clips-games-facet")
        ) {
          AlpineInstance.initTree(target);
        }
      });
    }

    return AlpineInstance.store(storeName) as ClipsFiltersStore;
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

/**
 * Registers the Alpine store managing the on-demand Twitch clip iframe modal.
 */
export function registerClipPlayerStore(
  AlpineInstance: typeof Alpine,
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
      (window as any).htmx?.trigger?.(sentinel, "loadMoreClips");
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
      if (typeof document !== "undefined") {
        document.body.style.overflow = "hidden";
      }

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
        reactiveStore.open = false;
        reactiveStore.iframeSrc = "";
        reactiveStore.clip = null;
        reactiveStore.currentIndex = -1;
        reactiveStore.totalLoaded = 0;
        reactiveStore.hasMorePages = false;
        reactiveStore.loadingMore = false;
        reactiveStore.isFullscreen = false;
        reactiveStore.controlsVisible = true;
        if (typeof document !== "undefined") {
          document.body.style.overflow = "";
        }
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

/**
 * Registers the reactive Alpine store tracking which clips currently occupy
 * podium slots 1 (Oro), 2 (Plata), and 3 (Bronce) on `/ranking/clips`.
 */
export function registerClipPodiumStore(
  AlpineInstance: typeof Alpine,
  storeName = "clipPodium",
): ClipPodiumStore {
  const ensureStore = (): ClipPodiumStore => {
    const existing = AlpineInstance.store(storeName) as
      ClipPodiumStore | undefined;
    if (existing) return existing;

    const getReactiveStore = (): ClipPodiumStore | undefined =>
      AlpineInstance.store(storeName) as ClipPodiumStore | undefined;

    const store: ClipPodiumStore = {
      ranks: { 1: null, 2: null, 3: null },
      syncFromDom() {
        const reactiveStore = getReactiveStore() ?? this;
        if (typeof document === "undefined") return;
        const next: Record<1 | 2 | 3, number | null> = {
          1: null,
          2: null,
          3: null,
        };
        const items = document.querySelectorAll<HTMLElement>(
          "#ranking-podium-wrapper .knk-podium-item",
        );
        items.forEach((el) => {
          const rank = Number(el.dataset.rank);
          const clipId = Number(el.dataset.dbClipId);
          if (
            (rank === 1 || rank === 2 || rank === 3) &&
            Number.isInteger(clipId) &&
            clipId > 0
          ) {
            next[rank] = clipId;
          }
        });
        reactiveStore.ranks = next;
      },
      getRank(clipId: number | null | undefined): 1 | 2 | 3 | null {
        if (!clipId) return null;
        if (this.ranks[1] === clipId) return 1;
        if (this.ranks[2] === clipId) return 2;
        if (this.ranks[3] === clipId) return 3;
        return null;
      },
      isRank(clipId: number | null | undefined, rank: 1 | 2 | 3): boolean {
        if (!clipId) return false;
        return this.ranks[rank] === clipId;
      },
    };

    AlpineInstance.store(storeName, store);
    return AlpineInstance.store(storeName) as ClipPodiumStore;
  };

  if (
    typeof document !== "undefined" &&
    !registeredInitHandlers.has(`${storeName}:init`)
  ) {
    registeredInitHandlers.add(`${storeName}:init`);
    document.addEventListener("alpine:init", () => {
      ensureStore().syncFromDom();
    });
  }

  return ensureStore();
}
