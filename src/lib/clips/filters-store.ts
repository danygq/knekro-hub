import type { Alpine } from "alpinejs";
import type { ClipSortOption } from "@/types";

export interface ClipsFiltersStoreConfig {
  storeName?: string;
  changeEvent?: string;
  defaultOpenDesktop?: boolean;
  initialYear?: number | null;
  initialMonth?: number | null;
  initialGameIds?: number[];
  initialCategoryIds?: string[];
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
  categoryIds: Set<string>;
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
  toggleCategory(id: string): void;
  isCategoryActive(id: string): boolean;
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

const DESKTOP_MEDIA_QUERY = "(min-width: 1024px)";

const registeredMediaListeners = new Set<string>();
const registeredInitHandlers = new Set<string>();

function getDesktopMediaQuery(): MediaQueryList | null {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return null;
  }
  return window.matchMedia(DESKTOP_MEDIA_QUERY);
}

/**
 * Registers the Alpine store controlling `/clips` search, filters, sorting,
 * and responsive filter drawer state.
 */
export function registerClipsFiltersStore(
  AlpineInstance: Alpine,
  config: ClipsFiltersStoreConfig = {},
): ClipsFiltersStore {
  const {
    storeName = "clipsFilters",
    changeEvent = "clips-filter-changed",
    defaultOpenDesktop = true,
    initialYear = 2026,
    initialMonth = null,
    initialGameIds = [],
    initialCategoryIds = [],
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

    const desktopMediaQuery = getDesktopMediaQuery();
    const isDesktopViewport = desktopMediaQuery
      ? desktopMediaQuery.matches
      : true;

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
      categoryIds: new Set(initialCategoryIds.map((id) => String(id))),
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
        const mql = getDesktopMediaQuery();
        if (!mql) return;
        const reactiveStore = getReactiveStore() ?? this;
        reactiveStore.isDesktop = mql.matches;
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
      toggleCategory(id: string) {
        const reactiveStore = getReactiveStore() ?? this;
        const key = String(id);
        const next = new Set(reactiveStore.categoryIds);
        if (next.has(key)) {
          next.delete(key);
        } else {
          next.add(key);
        }
        reactiveStore.categoryIds = next;
        reactiveStore.resetOffset();
        dispatchChange();
      },
      isCategoryActive(id: string) {
        return this.categoryIds.has(String(id));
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
        reactiveStore.categoryIds = new Set();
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
          (this.categoryIds?.size ?? 0) +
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
          categories: Array.from(reactiveStore.categoryIds ?? []).join(","),
          hide_dup: reactiveStore.hideDuplicates ? "1" : "0",
          ranking_only: reactiveStore.rankingOnly ? "1" : "0",
          mod_all: reactiveStore.moderationMode ? "1" : "0",
          sort: reactiveStore.sort || "views_desc",
          ...extra,
        };
      },
    };

    AlpineInstance.store(storeName, store);

    if (desktopMediaQuery && !registeredMediaListeners.has(storeName)) {
      registeredMediaListeners.add(storeName);
      desktopMediaQuery.addEventListener("change", (event) => {
        const current = getReactiveStore();
        if (current) {
          current.isDesktop = event.matches;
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
            target.id === "clips-games-facet" ||
            target.id === "clips-categories-facet")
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
