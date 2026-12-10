import type { GameStatusRef } from "@/types";

/** Format an average: whole numbers as integers, otherwise max 1 decimal. */
export function formatAvg(avg: number): string {
  return Number.isInteger(avg) ? String(avg) : avg.toFixed(1);
}

/**
 * Normalizes a raw `statuses` payload (JSON array or JSON string) into a
 * deduplicated, alphabetically sorted list of `GameStatusRef` entries.
 */
export function normalizeGameStatuses(raw: unknown): GameStatusRef[] {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];

  const byId = new Map<number, GameStatusRef>();
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const id = Number((item as { id?: unknown }).id);
    const name = String((item as { name?: unknown }).name ?? "").trim();
    if (!Number.isInteger(id) || id <= 0 || !name) continue;
    if (!byId.has(id)) {
      byId.set(id, { id, name });
    }
  }

  return Array.from(byId.values()).toSorted((a, b) =>
    a.name.localeCompare(b.name, "es"),
  );
}

/**
 * Flattens embedded `games_statuses(status:game_status(id, name))` join rows
 * into a deduplicated, sorted `GameStatusRef[]`.
 */
export function extractEmbeddedStatuses(
  rawGameStatuses: unknown,
): GameStatusRef[] {
  if (!Array.isArray(rawGameStatuses)) return [];
  const flattened = rawGameStatuses.flatMap((entry: any) =>
    Array.isArray(entry?.status)
      ? entry.status
      : entry?.status
        ? [entry.status]
        : [],
  );
  return normalizeGameStatuses(flattened);
}

/**
 * Parses comma-separated strings or string arrays into deduplicated positive integer IDs.
 */
export function parseIdList(
  raw: string | string[] | null | undefined,
): number[] {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const ids = list
    .flatMap((v) => v.split(","))
    .map((v) => Number(v.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  return Array.from(new Set(ids));
}

/**
 * Parses a vote value from form data or JSON (`null`, `"null"`, or integer `1..10`).
 */
export function parseVoteValue(
  raw: FormDataEntryValue | string | number | null | undefined,
): { valid: true; vote: number | null } | { valid: false } {
  if (raw === null || raw === undefined || raw === "null") {
    return { valid: true, vote: null };
  }

  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= 1 && raw <= 10
      ? { valid: true, vote: raw }
      : { valid: false };
  }

  if (typeof raw !== "string") {
    return { valid: false };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false };
  }

  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10) {
    return { valid: false };
  }

  return { valid: true, vote: parsed };
}
