// Clips catalog and filtering domain types (see docs/modules/data-layer.md).

export type ClipEligibilityStatus =
  "pending" | "eligible" | "duplicate" | "rejected";

export type ClipCuratedState = "auto" | "approved" | "hidden";

export type ClipSortOption =
  | "views_desc"
  | "views_asc"
  | "recent_desc"
  | "recent_asc"
  | "duration_desc"
  | "duration_asc"
  | "cluster_desc";

export interface ClipItem {
  id: number;
  twitch_clip_id: string;
  url: string;
  embed_url: string;
  thumbnail_url: string;
  title: string;
  creator_id: string;
  creator_name: string;
  duration: number;
  view_count: number;
  clip_created_at: string;
  clip_year: number;
  clip_month: number;
  twitch_game_id: string | null;
  game_id: number | null;
  game_name: string | null;
  game_cover_url: string | null;
  category_name: string | null;
  video_id: string | null;
  vod_offset: number | null;
  stream_id: number | null;
  is_featured: boolean;
  cluster_size: number;
  duplicate_of_id: number | null;
  eligibility_status: ClipEligibilityStatus;
  curated_state: ClipCuratedState;
}

export interface ClipFilterYearOption {
  year: number;
  clip_count: number;
}

export interface ClipFilterMonthOption {
  month: number;
  clip_count: number;
}

export interface ClipFilterGameOption {
  id: number;
  name: string;
  clip_count: number;
}

export interface ClipFilterCategoryOption {
  id: string;
  name: string;
  clip_count: number;
}

export interface ClipFilterOptions {
  years: ClipFilterYearOption[];
  months: ClipFilterMonthOption[];
  games: ClipFilterGameOption[];
  categories: ClipFilterCategoryOption[];
}
