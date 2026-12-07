import { describe, expect, it } from "vitest";
import { classifyMobileRelease } from "../../scripts/mobile-release/classifier";

const otaBase = {
  sourceFingerprint: "fp-1",
  supportedFingerprint: "fp-1",
  labels: ["mobile-ota"],
  pullRequestBody: "## Mobile release notes\n\nFix bug.",
};

describe("mobile release classification", () => {
  it("allows lockfiles, sounds, and SVG icons under OTA with matching fingerprint + release notes", () => {
    expect(classifyMobileRelease({ ...otaBase, changedFiles: ["bun.lock"] }).ok).toBe(true);
    expect(classifyMobileRelease({ ...otaBase, changedFiles: ["apps/mobile/src/lib/sound.ts", "apps/mobile/assets/sounds/pravah-capture.wav"] }).ok).toBe(true);
    expect(classifyMobileRelease({ ...otaBase, changedFiles: ["apps/mobile/src/components/SettingsSheet.tsx", "apps/mobile/src/assets/icons/settings-quiet-hours.svg"] }).ok).toBe(true);
  });

  it.each([
    ["fingerprint mismatch", { ...otaBase, changedFiles: ["apps/mobile/src/components/TaskCard.tsx"], sourceFingerprint: "fp-2" }, "Release source fingerprint does not match the supported native runtime"],
    ["missing fingerprint", { ...otaBase, changedFiles: ["bun.lock"], supportedFingerprint: undefined }, undefined],
    ["fingerprint error", { ...otaBase, changedFiles: ["bun.lock"], fingerprintError: "failed" }, undefined],
    ["missing notes", { ...otaBase, changedFiles: ["apps/mobile/src/components/TaskCard.tsx"], pullRequestBody: "" }, "mobile-ota requires a non-empty Mobile release notes section"],
    ["native module path", { ...otaBase, changedFiles: ["apps/mobile/modules/pravah-image-input/android/src/main/java/PravahImageInputModule.kt"] }, "OTA includes native-critical paths: apps/mobile/modules/pravah-image-input/android/src/main/java/PravahImageInputModule.kt"],
    ["prebuild asset", { ...otaBase, changedFiles: ["apps/mobile/assets/notification-icon.png"] }, "OTA includes native-critical paths: apps/mobile/assets/notification-icon.png"],
    ["missing classification", { ...otaBase, labels: [], changedFiles: ["apps/mobile/src/components/TaskCard.tsx"] }, "Mobile-affecting pull requests require exactly one release classification"],
    ["shipping in no-release", { ...otaBase, labels: ["mobile-no-release"], changedFiles: ["apps/mobile/src/components/TaskCard.tsx"] }, "mobile-no-release cannot include shipped mobile or backend behavior"],
  ] as const)("blocks %s", (_name, input, expectedReason) => {
    const res = classifyMobileRelease(input);
    expect(res.ok).toBe(false);
    if (expectedReason) expect(res.reasons).toContain(expectedReason);
  });

  it("allows CLI/HTTP-only changes unlabelled and non-shipping or release-foundation under mobile-no-release", () => {
    expect(classifyMobileRelease({ changedFiles: ["packages/cli/src/commands.ts", "convex/http.ts"], labels: [] })).toEqual({ ok: true, classification: null, reasons: [] });
    expect(classifyMobileRelease({ ...otaBase, labels: ["mobile-no-release"], changedFiles: ["apps/mobile/src/test/taskCard.test.tsx", "apps/mobile/vitest.config.ts"] })).toMatchObject({ ok: true, classification: "mobile-no-release" });
    expect(classifyMobileRelease({ changedFiles: ["convex/mobileReleases.ts", "convex/schema.ts"], labels: ["mobile-no-release"] })).toMatchObject({ ok: true, classification: "mobile-no-release" });
  });
});
