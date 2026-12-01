/** The error data the server sends an account without cloud access
 *  (`convex/authHelpers.ts`). */
export const CLOUD_ACCESS_REQUIRED = "cloud_access_required";

/** True for a `ConvexError("cloud_access_required")`. Duck-typed, so callers
 *  need not load `convex/values` to check. */
export function isCloudAccessRequired(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { data?: unknown }).data === CLOUD_ACCESS_REQUIRED;
}

export type CloudAccessState = { state: "none" | "pending" | "approved"; enforced?: boolean };

/** Whether the server turns this account away. Unknown (still loading)
 *  reads as allowed, so the gate never delays a cloud user's startup. */
export function isCloudAccessBlocked(access: CloudAccessState | undefined | null): boolean {
  return access?.enforced === true && access.state !== "approved";
}
