import { experimental_AstroContainer as AstroContainer } from "astro/container";
import RankingClipPodium from "@/components/ranking/RankingClipPodium.astro";
import RankingPodium from "@/components/ranking/RankingPodium.astro";
import type { RankingGameItem } from "@/lib/ranking";
import type { RankingClipItem } from "@/types";

let containerPromise: Promise<AstroContainer> | null = null;

function getContainer(): Promise<AstroContainer> {
  if (!containerPromise) {
    containerPromise = AstroContainer.create();
  }
  return containerPromise;
}

/**
 * Server-renders the `RankingPodium` component to an HTML fragment string
 * using Astro's container API so both DB-backed and local guest podiums
 * produce identical markup.
 */
export async function renderRankingPodiumHtml(props: {
  categoryId: number;
  year: number;
  podiumItems: RankingGameItem[];
}): Promise<string> {
  const container = await getContainer();
  return container.renderToString(RankingPodium, { props });
}

/**
 * Server-renders `RankingClipPodium` to an HTML fragment string so DB-backed
 * and local guest clip podiums share identical markup.
 */
export async function renderRankingClipPodiumHtml(props: {
  categoryId: number;
  year: number;
  podiumItems: RankingClipItem[];
}): Promise<string> {
  const container = await getContainer();
  return container.renderToString(RankingClipPodium, { props });
}
