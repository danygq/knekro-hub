// Rankings domain types (yearly rankings per user; see docs/modules/rankings.md).
import type { ClipCuratedState } from "./clips";

export interface RankingCategory {
  id: number;
  name: string;
  slug: string;
  description?: string | null;
  cover_url?: string | null;
  display_order?: number;
  created_at?: string;
}

export interface RankingItem {
  id: number;
  user_id: string;
  year: number;
  category_id: number;
  game_id: number; // reference to Game.id
  rank: number; // 1 = Gold, 2 = Silver, 3 = Bronze, etc.
  created_at?: string;
}

export interface RankingClipSummary {
  id: number;
  twitch_clip_id: string;
  url: string;
  embed_url: string;
  thumbnail_url: string;
  title: string;
  creator_name: string;
  duration: number;
  view_count: number;
  clip_created_at: string;
  game_id: number | null;
  game_name: string | null;
  category_name: string | null;
  stream_id: number | null;
  curated_state?: ClipCuratedState;
  is_deleted: boolean;
}

export interface RankingClipItem {
  id: number;
  user_id: string;
  year: number;
  category_id: number;
  clip_id: number;
  rank: number; // 1 = Gold, 2 = Silver, 3 = Bronze
  clip: RankingClipSummary | null;
}
