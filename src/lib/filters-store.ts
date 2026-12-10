import type { Alpine } from "alpinejs";
import type {
  FilterGroupStore,
  GameFiltersStore,
  GameSortOption,
} from "@/types";

export interface GameFiltersStoreConfig {
  storeName?: string;
  changeEvent?: string;
  defaultOpenDesktop?: boolean;
  initialSort?: GameSortOption;
  limit?: number;
  onSortChange?: (option: GameSortOption) => void;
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
 * Registers a self-contained Alpine store powering search, sorting,
 * status/tag include & exclude filters, and responsive drawer state.
 * Can be instantiated independently per page (e.g. "gamesFilters", "rankingFilters").
 */
export function registerGameFiltersStore(
  AlpineInstance: Alpine,
  config: GameFiltersStoreConfig = {},
): GameFiltersStore {
  const {
    storeName = "filters",
    changeEvent = "filter-changed",
    defaultOpenDesktop = true,
    initialSort = "name_asc",
    limit = 24,
    onSortChange,
  } = config;

  const ensureStore = (): GameFiltersStore => {
    const existing = AlpineInstance.store(storeName) as
      GameFiltersStore | undefined;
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

    const getReactiveStore = (): GameFiltersStore | undefined =>
      AlpineInstance.store(storeName) as GameFiltersStore | undefined;

    const createFilterGroupStore = (
      groupKey: "status" | "tag",
    ): FilterGroupStore => ({
      included: new Set<string>(),
      excluded: new Set<string>(),
      toggle(id: number | string, mode: "plus" | "minus" | string) {
        const reactiveStore = getReactiveStore();
        const group = reactiveStore?.[groupKey] ?? this;
        const key = String(id);
        const isPlus = mode === "plus";
        const target = isPlus ? group.included : group.excluded;
        const opposite = isPlus ? group.excluded : group.included;

        if (target.has(key)) {
          target.delete(key);
        } else {
          if (opposite.has(key)) {
            opposite.delete(key);
          }
          target.add(key);
        }

        // Re-assign sets so Alpine triggers reactivity cleanly
        group.included = new Set(group.included);
        group.excluded = new Set(group.excluded);
        reactiveStore?.resetOffset();
        dispatchChange();
      },
      reset(skipDispatch = false) {
        const reactiveStore = getReactiveStore();
        const group = reactiveStore?.[groupKey] ?? this;
        if (group.count === 0) return;
        group.included = new Set();
        group.excluded = new Set();
        if (!skipDispatch) {
          reactiveStore?.resetOffset();
          dispatchChange();
        }
      },
      get count() {
        return this.included.size + this.excluded.size;
      },
      isActive(id: number | string, mode: "plus" | "minus" | string) {
        const key = String(id);
        return mode === "plus"
          ? this.included.has(key)
          : this.excluded.has(key);
      },
    });

    const store: GameFiltersStore = {
      isDesktop: isDesktopViewport,
      menuOpen: isDesktopViewport ? defaultOpenDesktop : false,
      query: "",
      offset: 0,
      limit,
      sort: initialSort,
      status: createFilterGroupStore("status"),
      tag: createFilterGroupStore("tag"),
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
      setSort(option: GameSortOption) {
        const reactiveStore = getReactiveStore() ?? this;
        if (reactiveStore.sort === option) return;
        reactiveStore.sort = option;
        reactiveStore.resetOffset();
        onSortChange?.(option);
        dispatchChange();
      },
      resetOffset() {
        const reactiveStore = getReactiveStore() ?? this;
        reactiveStore.offset = 0;
      },
      resetAll() {
        const reactiveStore = getReactiveStore() ?? this;
        if (reactiveStore.totalCount === 0) return;
        reactiveStore.status.reset(true);
        reactiveStore.tag.reset(true);
        reactiveStore.resetOffset();
        dispatchChange();
      },
      get totalCount() {
        return (this.status?.count ?? 0) + (this.tag?.count ?? 0);
      },
      toQueryParams(extra: Record<string, string | number> = {}) {
        const reactiveStore = getReactiveStore() ?? this;
        return {
          q: reactiveStore.query,
          inc: Array.from(reactiveStore.status?.included ?? []).join(","),
          exc: Array.from(reactiveStore.status?.excluded ?? []).join(","),
          inc_tags: Array.from(reactiveStore.tag?.included ?? []).join(","),
          exc_tags: Array.from(reactiveStore.tag?.excluded ?? []).join(","),
          sort: reactiveStore.sort || "name_asc",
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

    return AlpineInstance.store(storeName) as GameFiltersStore;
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
