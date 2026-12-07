/** @vitest-environment happy-dom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchGoogleAccountEmail, getGoogleAuthErrorMessage, resolveConvexHttpUrl } from "../lib/google/api";

describe("google api helpers", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("fetches account email via gmail profile endpoint", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ emailAddress: "user@example.com" }),
    } as Response);
    await expect(fetchGoogleAccountEmail("access")).resolves.toBe("user@example.com");
  });

  it("formats oauth error messages and resolves convex http urls", () => {
    expect(getGoogleAuthErrorMessage(new Error("PKCE missing"), "fallback")).toBe("PKCE missing");
    expect(getGoogleAuthErrorMessage("oops", "fallback")).toBe("fallback");
    expect(resolveConvexHttpUrl({ VITE_CONVEX_HTTP_URL: "https://abc.convex.site/" })).toBe("https://abc.convex.site");
    expect(resolveConvexHttpUrl({ VITE_CONVEX_URL: "https://combative-zebra-261.eu-west-1.convex.cloud" })).toBe("https://combative-zebra-261.eu-west-1.convex.site");
  });
});
