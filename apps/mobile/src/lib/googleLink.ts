// Pure helpers for linked Google accounts (Settings → Import from Google).

export type GoogleCapability = "calendar" | "gmail";

export type GoogleLinkReturn = { status: "ok" | "error" };

/** Parses the deep link the OAuth callback page sends back:
 *  `<scheme>://sync/linked?status=ok|error`. Any scheme is accepted so the
 *  e2e build (`pravah-e2e://`) works too. */
export function parseGoogleLinkReturn(url: string | null | undefined): GoogleLinkReturn | null {
  if (!url) return null;
  const match = /^[a-z][a-z0-9+.-]*:\/\/([^?#]*)(\?[^#]*)?/i.exec(url.trim());
  if (!match) return null;
  const path = match[1].split("/").filter(Boolean).join("/");
  if (path !== "sync/linked") return null;
  const status = new URLSearchParams(match[2] ?? "").get("status");
  return { status: status === "ok" ? "ok" : "error" };
}

export function capabilityLabel(capability: GoogleCapability): string {
  return capability === "calendar" ? "Calendar" : "Gmail";
}

export function missingCapabilities(granted: readonly GoogleCapability[]): GoogleCapability[] {
  return (["calendar", "gmail"] as const).filter((capability) => !granted.includes(capability));
}

function relative(ts: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - ts) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/** The muted line under an account's email. */
export function describeAccountActivity(
  account: { lastCalendarImportAt?: number; lastGmailScanAt?: number; createdAt: number },
  now: number = Date.now()
): string {
  const parts: string[] = [];
  if (account.lastCalendarImportAt) {
    parts.push(`Calendar imported ${relative(account.lastCalendarImportAt, now)}`);
  }
  if (account.lastGmailScanAt) {
    parts.push(`Mail scanned ${relative(account.lastGmailScanAt, now)}`);
  }
  return parts.length > 0 ? parts.join(" · ") : `Linked ${relative(account.createdAt, now)}`;
}

/** Toggles one id in a selection, keeping order stable. */
export function toggleId(selected: readonly string[], id: string): string[] {
  return selected.includes(id) ? selected.filter((value) => value !== id) : [...selected, id];
}

/** Whether a calendar from Google's list is in the stored selection.
 *  New accounts store the alias "primary" for the primary calendar. */
export function isCalendarSelected(
  selected: readonly string[],
  calendar: { id: string; primary: boolean }
): boolean {
  return selected.includes(calendar.id) || (calendar.primary && selected.includes("primary"));
}

/** Toggles a calendar, resolving the "primary" alias to the real id. */
export function toggleCalendar(
  selected: readonly string[],
  calendar: { id: string; primary: boolean }
): string[] {
  const resolved = selected.filter((id) => !(calendar.primary && id === "primary"));
  const wasSelected = isCalendarSelected(selected, calendar);
  const without = resolved.filter((id) => id !== calendar.id);
  return wasSelected ? without : [...without, calendar.id];
}

/** The sentence from a Convex server error, without its request metadata. */
export function serverErrorMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : "";
  const match = /Uncaught Error: ([^\n]+)/.exec(message);
  return match?.[1]?.trim() || fallback;
}
