import { describe, expect, it } from "vitest";
import {
  GOOGLE_SCOPES,
  buildGoogleAuthorizeUrl,
  capabilitiesFromScopes,
  decodeIdTokenClaims,
  decryptSecret,
  encryptSecret,
  escapeHtml,
  pkceChallenge,
  scopesForCapabilities,
} from "../../convex/googleTokens";

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)));

function fakeIdToken(claims: Record<string, unknown>) {
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${encode({ alg: "none" })}.${encode(claims)}.sig`;
}

describe("google token helpers", () => {
  it("round-trips a refresh token through AES-GCM with a fresh IV each time", async () => {
    const first = await encryptSecret("refresh-123", KEY);
    const second = await encryptSecret("refresh-123", KEY);
    expect(first).toMatch(/^v1:/);
    expect(first).not.toBe(second);
    expect(first).not.toContain("refresh-123");
    expect(await decryptSecret(first, KEY)).toBe("refresh-123");
  });

  it("refuses a missing or wrong-sized key and tampered ciphertext", async () => {
    await expect(encryptSecret("x", undefined)).rejects.toThrow("not configured");
    await expect(encryptSecret("x", btoa("short"))).rejects.toThrow("32 bytes");
    const blob = await encryptSecret("refresh-123", KEY);
    const [version, iv, cipher] = blob.split(":");
    const flipped = cipher.startsWith("A") ? `B${cipher.slice(1)}` : `A${cipher.slice(1)}`;
    await expect(decryptSecret(`${version}:${iv}:${flipped}`, KEY)).rejects.toThrow();
    await expect(decryptSecret("v0:a:b", KEY)).rejects.toThrow("Unsupported");
  });

  it("maps capabilities to scopes and back", () => {
    expect(scopesForCapabilities(["gmail", "calendar", "gmail"])).toEqual([
      "openid",
      "email",
      GOOGLE_SCOPES.gmail,
      GOOGLE_SCOPES.calendar,
    ]);
    expect(
      capabilitiesFromScopes(["openid", GOOGLE_SCOPES.calendar, "https://www.googleapis.com/auth/userinfo.email"])
    ).toEqual(["calendar"]);
  });

  it("builds an offline, consent-forcing authorize URL with PKCE", async () => {
    const challenge = await pkceChallenge("verifier");
    const url = new URL(
      buildGoogleAuthorizeUrl({
        clientId: "client",
        redirectUri: "https://example.convex.site/google/link/callback",
        state: "state-1",
        codeChallenge: challenge,
        scopes: scopesForCapabilities(["calendar"]),
        loginHint: "me@example.com",
      })
    );
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toContain("consent");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBe(challenge);
    expect(url.searchParams.get("login_hint")).toBe("me@example.com");
    expect(challenge).not.toMatch(/[+/=]/);
  });

  it("reads sub and email from an id_token and rejects incomplete claims", () => {
    expect(decodeIdTokenClaims(fakeIdToken({ sub: "123", email: "a@b.com" }))).toEqual({
      sub: "123",
      email: "a@b.com",
    });
    expect(() => decodeIdTokenClaims(fakeIdToken({ sub: "123" }))).toThrow("missing");
    expect(() => decodeIdTokenClaims("garbage")).toThrow();
  });

  it("escapes HTML for the callback page", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;"
    );
  });
});
