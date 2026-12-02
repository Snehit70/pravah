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

/** The last answer that turned this account away, kept on the phone so the
 *  next launch shows the access screen before the server answers. */
export type CloudAccessHint = { userId: string; state: "none" | "pending" };

export type CloudAccessView =
  | { kind: "open" }
  | { kind: "checking" }
  | { kind: "blocked"; requested: boolean };

/**
 * What the cloud tree shows for a signed-in account. The live answer wins.
 * Until it arrives: an account last seen turned away stays on the access
 * screen; an account that signed in during this run waits for the answer;
 * any other account (a session restored at launch, perhaps offline) opens
 * the workspace at once, as it always has.
 */
export function cloudAccessView(input: {
  userId: string | null;
  access: CloudAccessState | undefined | null;
  hint: CloudAccessHint | null;
  signedInThisRun: boolean;
}): CloudAccessView {
  const { userId, access, hint, signedInThisRun } = input;
  if (!userId) return { kind: "open" };
  if (access) {
    return isCloudAccessBlocked(access) ? { kind: "blocked", requested: access.state === "pending" } : { kind: "open" };
  }
  if (hint?.userId === userId) return { kind: "blocked", requested: hint.state === "pending" };
  return signedInThisRun ? { kind: "checking" } : { kind: "open" };
}

/** The hint to keep after a live answer: the blocked state, or none. */
export function cloudAccessHintFor(userId: string, access: CloudAccessState): CloudAccessHint | null {
  if (!isCloudAccessBlocked(access)) return null;
  return { userId, state: access.state === "pending" ? "pending" : "none" };
}
