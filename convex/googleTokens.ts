// Pure helpers for linked Google accounts: token encryption, OAuth state,
// PKCE, scopes. No Convex function exports, so they are unit-testable.

export const GOOGLE_SCOPES = {
  calendar: "https://www.googleapis.com/auth/calendar.readonly",
  gmail: "https://www.googleapis.com/auth/gmail.readonly",
} as const;

export type GoogleCapability = keyof typeof GOOGLE_SCOPES;

const IDENTITY_SCOPES = ["openid", "email"];
const TOKEN_VERSION = "v1";
export const LINK_SESSION_TTL_MS = 10 * 60 * 1000;
export const GOOGLE_LINK_CALLBACK_PATH = "/google/link/callback";

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomUrlSafeToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return bytesToBase64Url(new Uint8Array(digest));
}

async function importKey(keyBase64: string | undefined): Promise<CryptoKey> {
  if (!keyBase64) {
    throw new Error("GOOGLE_TOKEN_ENC_KEY is not configured");
  }
  const raw = base64ToBytes(keyBase64.trim());
  if (raw.length !== 32) {
    throw new Error("GOOGLE_TOKEN_ENC_KEY must be 32 bytes, base64 encoded");
  }
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptSecret(plain: string, keyBase64: string | undefined): Promise<string> {
  const key = await importKey(keyBase64);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plain)
  );
  return `${TOKEN_VERSION}:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(cipher))}`;
}

export async function decryptSecret(blob: string, keyBase64: string | undefined): Promise<string> {
  const [version, ivPart, cipherPart] = blob.split(":");
  if (version !== TOKEN_VERSION || !ivPart || !cipherPart) {
    throw new Error("Unsupported encrypted token format");
  }
  const key = await importKey(keyBase64);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(ivPart) },
    key,
    base64ToBytes(cipherPart)
  );
  return new TextDecoder().decode(plain);
}

export function scopesForCapabilities(capabilities: readonly GoogleCapability[]): string[] {
  const unique = Array.from(new Set(capabilities));
  return [...IDENTITY_SCOPES, ...unique.map((capability) => GOOGLE_SCOPES[capability])];
}

export function capabilitiesFromScopes(scopes: readonly string[]): GoogleCapability[] {
  const granted = new Set(scopes);
  return (Object.keys(GOOGLE_SCOPES) as GoogleCapability[]).filter((capability) =>
    granted.has(GOOGLE_SCOPES[capability])
  );
}

export function buildGoogleAuthorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scopes: readonly string[];
  loginHint?: string;
}): string {
  const params = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: input.scopes.join(" "),
    access_type: "offline",
    // Always re-consent so Google issues a refresh token, even for an
    // account that has linked before.
    prompt: "consent select_account",
    include_granted_scopes: "true",
    state: input.state,
    code_challenge: input.codeChallenge,
    code_challenge_method: "S256",
  });
  if (input.loginHint) params.set("login_hint", input.loginHint);
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

/** Reads `sub` and `email` from an id_token. The token arrives straight from
 *  Google's token endpoint over TLS, so the signature is not re-verified. */
export function decodeIdTokenClaims(idToken: string): { sub: string; email: string } {
  const payload = idToken.split(".")[1];
  if (!payload) throw new Error("Malformed id_token");
  const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const claims = JSON.parse(new TextDecoder().decode(base64ToBytes(padded))) as {
    sub?: unknown;
    email?: unknown;
  };
  if (typeof claims.sub !== "string" || typeof claims.email !== "string") {
    throw new Error("id_token is missing sub or email");
  }
  return { sub: claims.sub, email: claims.email };
}

/** Maps Google's OAuth error codes to copy for the callback page. */
export function describeGoogleLinkError(code: string | null): string {
  switch (code) {
    case "access_denied":
      return "You cancelled linking. Nothing was changed.";
    case "admin_policy_enforced":
    case "org_internal":
      return "This account's admin blocks third-party apps, so Pravah can't read it.";
    case "expired_state":
      return "This link request expired. Start linking again from Pravah.";
    case "missing_refresh_token":
      return "Google didn't grant offline access. Remove Pravah from your Google account's third-party access and link again.";
    default:
      return "Linking failed. Try again from Pravah.";
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
