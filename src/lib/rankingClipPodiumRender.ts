import { experimental_AstroContainer as AstroContainer } from "astro/container";
import RankingClipPodium from "@/components/ranking/RankingClipPodium.astro";
import type { RankingClipItem } from "@/types";

let containerPromise: Promise<AstroContainer> | null = null;

function getContainer(): Promise<AstroContainer> {
  if (!containerPromise) {
    containerPromise = AstroContainer.create();
  }
  return containerPromise;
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
