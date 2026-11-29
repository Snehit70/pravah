import { v } from "convex/values";
import { action } from "./_generated/server";

// The browser-token calendar import was replaced by linked Google accounts
// (convex/googleAccounts.ts) and the preview-first import
// (convex/calendarImport.ts). These actions keep their signatures so older
// app builds get a clear error instead of a missing-function failure.
const MOVED_MESSAGE = "Google import moved. Update Pravah.";

interface GoogleApiErrorBody {
  error?: {
    code?: number;
    message?: string;
    errors?: Array<{ reason?: string; message?: string }>;
  };
}

export function buildExternalId(calendarId: string, eventId: string, isPrimaryCalendar = false): string {
  // Backward compatibility: historical primary-calendar mappings used raw event IDs.
  return calendarId === "primary" || isPrimaryCalendar ? eventId : `${calendarId}:${eventId}`;
}

/** Split items into contiguous chunks of at most `size`. Used to bound how many
 *  calendar events a single import mutation processes, keeping each transaction
 *  under Convex's per-execution document-read limit. */
export function chunkArray<T>(items: readonly T[], size: number): T[][] {
  if (size <= 0) throw new Error("chunkArray size must be positive");
  const chunks: T[][] = [];
  for (let offset = 0; offset < items.length; offset += size) {
    chunks.push(items.slice(offset, offset + size));
  }
  return chunks;
}

export function shouldRetryCalendarWithoutUpdatedMin(status: number, bodyText: string): boolean {
  if (status !== 410) return false;
  try {
    const parsed = JSON.parse(bodyText) as GoogleApiErrorBody;
    const reason = parsed.error?.errors?.[0]?.reason ?? "";
    return reason === "updatedMinTooLongAgo";
  } catch {
    return false;
  }
}

export const listGoogleCalendarsAction = action({
  args: {
    accessToken: v.string(),
  },
  handler: async (): Promise<Array<{ id?: string; summary?: string; primary?: boolean }>> => {
    throw new Error(MOVED_MESSAGE);
  },
});

export const importGoogleCalendarAction = action({
  args: {
    accessToken: v.string(),
    tokenExpiresAt: v.optional(v.number()),
    calendarId: v.optional(v.string()),
    calendarIds: v.optional(v.array(v.string())),
    fullResync: v.optional(v.boolean()),
    timeMin: v.optional(v.string()),
    timeMax: v.optional(v.string()),
  },
  handler: async (): Promise<{
    importedCount: number;
    updatedCount: number;
    skippedCount: number;
    maxUpdatedAt?: string;
  }> => {
    throw new Error(MOVED_MESSAGE);
  },
});
