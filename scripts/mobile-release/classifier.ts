export const MOBILE_RELEASE_CLASSIFICATIONS = [
  "mobile-ota",
  "mobile-native",
  "mobile-no-release",
] as const;

export type MobileReleaseClassification =
  (typeof MOBILE_RELEASE_CLASSIFICATIONS)[number];

export type ClassificationInput = {
  changedFiles: readonly string[];
  labels: readonly string[];
  sourceFingerprint?: string;
  supportedFingerprint?: string;
  fingerprintError?: string;
  pullRequestBody?: string;
};

export type ClassificationResult = {
  ok: boolean;
  classification: MobileReleaseClassification | null;
  reasons: string[];
};

const nativeCriticalPaths = [
  "apps/mobile/app.config.ts",
  "apps/mobile/app.json",
  "apps/mobile/package.json",
  "apps/mobile/eas.json",
] as const;

// The mobile app calls Convex functions directly. These files implement the
// separate HTTP adapter used by the web and CLI clients, so changing them does
// not alter a shipped mobile bundle's behavior. `ownerConvexToken.ts` is a
// server-only auth endpoint that mints automation watcher tokens; only the
// HTTP adapter calls it. `watchProjection.ts` serves only the CLI watcher's
// read model, and `automationCredentialUsage.ts` only throttles automation
// credential bookkeeping on the HTTP auth path.
const mobileIndependentConvexPaths = [
  "convex/http.ts",
  "convex/httpContracts.ts",
  "convex/httpResponses.ts",
  "convex/automationHttpAuth.ts",
  "convex/automationScopes.ts",
  "convex/ownerConvexToken.ts",
  "convex/watchProjection.ts",
  "convex/automationCredentialUsage.ts",
] as const;

function isMobileAffecting(path: string): boolean {
  return (
    path.startsWith("apps/mobile/") ||
    (path.startsWith("convex/") &&
      !mobileIndependentConvexPaths.includes(
        path as (typeof mobileIndependentConvexPaths)[number],
      )) ||
    path === "bun.lock"
  );
}

function isNonShipping(path: string): boolean {
  return (
    path.startsWith("docs/") ||
    path === "CONTEXT.md" ||
    path.startsWith("apps/mobile/docs/") ||
    path.startsWith("apps/mobile/src/test/") ||
    path.startsWith("apps/mobile/e2e/") ||
    path === "apps/mobile/vitest.config.ts" ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path) ||
    path.startsWith("scripts/mobile-release/") ||
    path.startsWith(".github/")
  );
}

function isReleaseFoundation(path: string): boolean {
  return (
    path === "convex/mobileReleases.ts" ||
    path === "convex/_generated/api.d.ts" ||
    path === "convex/schema.ts"
  );
}

// App-level assets are compiled into the native binary by the Expo config
// plugins in `app.config.ts` — the app icon, the adaptive icon, the splash
// images and the notification icon are all read at prebuild time and emitted
// as Android drawables / iOS asset-catalog entries. None of them are imported
// from JS, so an OTA update that ships only the JS bundle would silently fail
// to deliver them. `assets/sounds/` is the exception: those `.wav` files are
// imported in `src/lib/sound.ts` and ride along in the bundle, so they stay
// OTA-safe.
//
// `favicon.png` also lives here but is only referenced from the `web` block of
// the Expo config, so blocking it is a harmless false positive — it changes
// far less often than the icons.
const nativeCriticalAssetPrefix = "apps/mobile/assets/";
const nativeCriticalAssetExceptions = ["apps/mobile/assets/sounds/"];

function isNativeCriticalAsset(path: string): boolean {
  return (
    path.startsWith(nativeCriticalAssetPrefix) &&
    !nativeCriticalAssetExceptions.some((prefix) => path.startsWith(prefix))
  );
}

function isNativeCritical(path: string): boolean {
  return (
    nativeCriticalPaths.includes(
      path as (typeof nativeCriticalPaths)[number],
    ) ||
    path.startsWith("apps/mobile/plugins/") ||
    path.startsWith("apps/mobile/modules/") ||
    path.startsWith("apps/mobile/android/") ||
    path.startsWith("apps/mobile/ios/") ||
    isNativeCriticalAsset(path)
  );
}

export function classifyMobileRelease(
  input: ClassificationInput,
): ClassificationResult {
  const changedFiles = [...new Set(input.changedFiles)];
  const affectsMobile = changedFiles.some(isMobileAffecting);
  const classifications = MOBILE_RELEASE_CLASSIFICATIONS.filter((label) =>
    input.labels.includes(label),
  );
  const classification =
    classifications.length === 1 ? classifications[0] : null;
  const reasons: string[] = [];

  if (!affectsMobile) {
    if (classifications.length > 1) {
      reasons.push("Pull requests cannot have multiple mobile release classifications");
    }
    return { ok: reasons.length === 0, classification, reasons };
  }

  if (classifications.length !== 1) {
    reasons.push(
      "Mobile-affecting pull requests require exactly one release classification",
    );
    return { ok: false, classification: null, reasons };
  }

  if (classification === "mobile-no-release") {
    const mobileFiles = changedFiles.filter(isMobileAffecting);
    const releaseFoundationOnly =
      mobileFiles.length > 0 && mobileFiles.every(isReleaseFoundation);
    if (
      !releaseFoundationOnly &&
      mobileFiles.some((path) => !isNonShipping(path))
    ) {
      reasons.push(
        "mobile-no-release cannot include shipped mobile or backend behavior",
      );
    }
    return { ok: reasons.length === 0, classification, reasons };
  }

  if (classification === "mobile-ota") {
    if (!/^## Mobile release notes\s*\n+\S/im.test(input.pullRequestBody ?? "")) {
      reasons.push("mobile-ota requires a non-empty Mobile release notes section");
    }
    if (input.fingerprintError) {
      reasons.push(`Native fingerprint generation failed: ${input.fingerprintError}`);
    } else if (!input.sourceFingerprint || !input.supportedFingerprint) {
      reasons.push("OTA classification requires both native fingerprints");
    } else if (input.sourceFingerprint !== input.supportedFingerprint) {
      reasons.push(
        "Release source fingerprint does not match the supported native runtime",
      );
    }
    // A lockfile change alone is compatible when the installed native runtime
    // fingerprint matches. Native code/config/assets remain independently blocked.
    const critical = changedFiles.filter(isNativeCritical);
    if (critical.length > 0) {
      reasons.push(`OTA includes native-critical paths: ${critical.join(", ")}`);
    }
  }

  return { ok: reasons.length === 0, classification, reasons };
}
