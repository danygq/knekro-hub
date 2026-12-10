import type { Alpine } from "alpinejs";

export interface ClipPodiumStore {
  ranks: Record<1 | 2 | 3, number | null>;
  syncFromDom(): void;
  getRank(clipId: number | null | undefined): 1 | 2 | 3 | null;
  isRank(clipId: number | null | undefined, rank: 1 | 2 | 3): boolean;
}

const registeredInitHandlers = new Set<string>();

/**
 * Registers the reactive Alpine store tracking which clips currently occupy
 * podium slots 1 (Oro), 2 (Plata), and 3 (Bronce) on `/ranking/clips`.
 */
export function registerClipPodiumStore(
  AlpineInstance: Alpine,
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
