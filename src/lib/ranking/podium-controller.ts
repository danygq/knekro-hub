import Sortable from "sortablejs";
import { CURRENT_RANKING_YEAR } from "./categories-config.ts";
import type {
  LocalPodiumPlacementFor,
  LocalPodiumStore,
} from "./local-podium-store.ts";

export interface PodiumContext {
  wrapper: HTMLElement | null;
  isAuthenticated: boolean;
  categoryId: number;
  year: number;
}

/**
 * Reads podium state metadata from the `#ranking-podium-wrapper` element.
 */
export function getPodiumContext(
  wrapperId = "ranking-podium-wrapper",
): PodiumContext {
  const wrapper = document.getElementById(wrapperId);
  return {
    wrapper,
    isAuthenticated: wrapper?.dataset.authenticated === "true",
    categoryId: Number(wrapper?.dataset.categoryId ?? "0"),
    year: Number(wrapper?.dataset.year ?? String(CURRENT_RANKING_YEAR)),
  };
}

export interface RankingPodiumControllerConfig<K extends string> {
  wrapperId: string;
  gridId: string;
  sortableGroupName: string;
  cardSelector: string;
  dropzoneSelector: string;
  dropzoneClassName: string;
  sortableFilter?: string;
  itemDatasetKey: string;
  podiumEndpoint: string;
  previewEndpoint: string;
  payloadIdField: K;
  assignErrorMessage: string;
  removeErrorMessage: string;
  dropHandlerName: string;
  removeHandlerName: string;
  localStore: LocalPodiumStore<K>;
  onPodiumApplied?: () => void;
  onInitialMount?: () => void;
}

/**
 * Initializes SortableJS drag-and-drop, smooth auto-scroll, guest localStorage
 * hydration, and authenticated/guest podium mutation handlers on a ranking page.
 */
export function initRankingPodiumController<K extends string>(
  config: RankingPodiumControllerConfig<K>,
): void {
  const {
    wrapperId,
    gridId,
    sortableGroupName,
    cardSelector,
    dropzoneSelector,
    dropzoneClassName,
    sortableFilter,
    itemDatasetKey,
    podiumEndpoint,
    previewEndpoint,
    payloadIdField,
    assignErrorMessage,
    removeErrorMessage,
    dropHandlerName,
    removeHandlerName,
    localStore,
    onPodiumApplied,
    onInitialMount,
  } = config;

  (window as any).Sortable = Sortable;

  let isScrollingToPodium = false;

  function applyPodiumHtml(html: string) {
    const wrapper = document.getElementById(wrapperId);
    if (wrapper) {
      wrapper.innerHTML = html;
      initPodiumSortables();
      onPodiumApplied?.();
    }
  }

  async function renderGuestPodium(
    categoryId: number,
    year: number,
    items: LocalPodiumPlacementFor<K>[],
  ): Promise<boolean> {
    const res = await fetch(previewEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ categoryId, year, items }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert(err.error ?? "Error al actualizar el podio local");
      return false;
    }

    const html = await res.text();
    applyPodiumHtml(html);
    return true;
  }

  async function hydrateGuestPodiumIfNeeded() {
    const { isAuthenticated, categoryId, year } = getPodiumContext(wrapperId);
    if (isAuthenticated || !categoryId) return;

    const items = localStore.getItems(categoryId, year);
    if (items.length === 0) return;

    try {
      await renderGuestPodium(categoryId, year, items);
    } catch (e) {
      console.error("Error hydrating guest podium from localStorage:", e);
    }
  }

  function handleAutoScrollCheck(e: MouseEvent | TouchEvent | DragEvent) {
    const clientY =
      "touches" in e && e.touches.length > 0
        ? e.touches[0].clientY
        : (e as MouseEvent).clientY;

    if (clientY === undefined || clientY === null) return;

    // 13vh threshold from the top
    const threshold = window.innerHeight * 0.13;

    if (clientY <= threshold && !isScrollingToPodium) {
      const podium = document.getElementById(wrapperId);

      // Only scroll if podium exists and is currently above the visible viewport
      if (podium && podium.getBoundingClientRect().top < -10) {
        isScrollingToPodium = true;
        podium.scrollIntoView({ behavior: "smooth", block: "start" });

        // Cooldown prevents jittery repeated calls during smooth scroll animation
        setTimeout(() => {
          isScrollingToPodium = false;
        }, 600);
      }
    }
  }

  function startDragScrollMonitor() {
    window.addEventListener("dragover", handleAutoScrollCheck, {
      passive: true,
    });
    window.addEventListener("touchmove", handleAutoScrollCheck, {
      passive: true,
    });
    window.addEventListener("pointermove", handleAutoScrollCheck, {
      passive: true,
    });
  }

  function stopDragScrollMonitor() {
    window.removeEventListener("dragover", handleAutoScrollCheck);
    window.removeEventListener("touchmove", handleAutoScrollCheck);
    window.removeEventListener("pointermove", handleAutoScrollCheck);
    isScrollingToPodium = false;
  }

  function initPodiumSortables() {
    const filterOptions = sortableFilter
      ? { filter: sortableFilter, preventOnFilter: false }
      : {};

    const grid = document.getElementById(gridId);
    if (grid) {
      const existingGridSortable = Sortable.get(grid);
      if (existingGridSortable) existingGridSortable.destroy();

      new Sortable(grid, {
        group: {
          name: sortableGroupName,
          pull: "clone",
          put: false,
        },
        sort: false,
        draggable: cardSelector,
        ...filterOptions,
        animation: 150,
        forceFallback: true,
        ghostClass: "sortable-ghost",
        chosenClass: "sortable-chosen",
        dragClass: "sortable-drag",
        onStart() {
          startDragScrollMonitor();
        },
        onEnd() {
          stopDragScrollMonitor();
        },
      });
    }

    const dropzones = document.querySelectorAll(dropzoneSelector);
    dropzones.forEach((dropzone) => {
      const dropzoneEl = dropzone as HTMLElement;
      const existing = Sortable.get(dropzoneEl);
      if (existing) existing.destroy();

      new Sortable(dropzoneEl, {
        group: {
          name: sortableGroupName,
          pull: true,
          put: true,
        },
        animation: 150,
        forceFallback: true,
        draggable: `.knk-podium-item, ${cardSelector}`,
        ...filterOptions,
        ghostClass: "sortable-ghost",
        chosenClass: "sortable-chosen",
        dragClass: "sortable-drag",
        onStart(evt) {
          startDragScrollMonitor();

          const fromDropzone = evt.from as HTMLElement;
          if (fromDropzone.classList.contains(dropzoneClassName)) {
            fromDropzone.classList.add("is-dragging-out");
          }
        },
        onEnd(evt) {
          stopDragScrollMonitor();

          const fromDropzone = evt.from as HTMLElement;
          fromDropzone.classList.remove("is-dragging-out");
        },
        onAdd(evt) {
          const itemEl = evt.item;
          const itemId = itemEl.dataset[itemDatasetKey];
          const targetRank = dropzoneEl.dataset.rank;
          const categoryId = dropzoneEl.dataset.categoryId;
          const year = dropzoneEl.dataset.year;

          Array.from(dropzoneEl.children).forEach((child) => {
            if (child !== itemEl) {
              (child as HTMLElement).style.display = "none";
            }
          });

          if (itemId && targetRank && categoryId && year) {
            (window as any)[dropHandlerName](
              Number(itemId),
              Number(targetRank),
              Number(categoryId),
              Number(year),
            );
          }
        },
      });
    });
  }

  document.body.addEventListener("htmx:afterSwap", () => {
    setTimeout(initPodiumSortables, 30);
  });

  const handleReady = () => {
    onInitialMount?.();
    setTimeout(initPodiumSortables, 50);
    void hydrateGuestPodiumIfNeeded();
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", handleReady);
  } else {
    handleReady();
  }

  async function postAuthenticatedPodium(
    payload: Record<string, unknown>,
    fallbackError: string,
  ) {
    const res = await fetch(podiumEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (res.status === 401) {
      window.location.href = "/auth/session-expired";
      return;
    }

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert(err.error ?? fallbackError);
      return;
    }

    const html = await res.text();
    applyPodiumHtml(html);
  }

  (window as any)[dropHandlerName] = async (
    itemId: number,
    rank: number,
    categoryId: number,
    year: number,
  ) => {
    const { isAuthenticated } = getPodiumContext(wrapperId);

    try {
      if (isAuthenticated) {
        await postAuthenticatedPodium(
          {
            action: "assign",
            [payloadIdField]: itemId,
            rank,
            categoryId,
            year,
          },
          assignErrorMessage,
        );
      } else {
        const items = localStore.assign(categoryId, year, itemId, rank);
        await renderGuestPodium(categoryId, year, items);
      }
    } catch (e) {
      console.error("Error updating podium:", e);
    }
  };

  (window as any)[removeHandlerName] = async (
    rank: number,
    categoryId: number,
    year: number,
  ) => {
    const { isAuthenticated } = getPodiumContext(wrapperId);

    try {
      if (isAuthenticated) {
        await postAuthenticatedPodium(
          { action: "remove", rank, categoryId, year },
          removeErrorMessage,
        );
      } else {
        const items = localStore.remove(categoryId, year, rank);
        await renderGuestPodium(categoryId, year, items);
      }
    } catch (e) {
      console.error("Error removing item from podium:", e);
    }
  };
}
