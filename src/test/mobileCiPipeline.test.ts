import { describe, expect, it } from "vitest";
import {
  androidRuntime, androidUpdatesDisabled, apkContentDigest, signingDigests, checkState, mobileChange, REQUIRED_CHECKS, reusableValidation, SCHEMA,
  sha256, TOOLCHAIN, validBase, type Base, type Check, type Context, type Validation,
} from "../../scripts/mobile-ci/contracts";
import { classifyMobileRelease } from "../../scripts/mobile-release/classifier";

const context: Context = {
  schema: SCHEMA, repository: "owner/repo", sha: "a".repeat(40), tree: "b".repeat(40),
  harness: "c".repeat(64), image: "20261001.1", nativeFingerprint: "d".repeat(64),
  mobileRequired: true, forceClean: false, trusted: true, releaseContractRequired: false,
};
const validation: Validation = {
  schema: SCHEMA, repository: context.repository, tree: context.tree, harness: context.harness,
  image: context.image, nativeFingerprint: context.nativeFingerprint, trusted: true,
  runId: 123, artifactName: "mobile-native-apk-1", apkFile: "base.apk", apkSha256: "e".repeat(64),
  checks: { workflows: "success", performance: "success", persistence: "success" },
};

describe("APK resource formats", () => {
  it("reads runtime identity with both plain and flagged resource headers", () => {
    expect(androidRuntime('resource 0x7f1300b3 string/expo_runtime_version\n  () "native-7"\n')).toBe("native-7");
    expect(androidRuntime('resource 0x7f1300b3 string/expo_runtime_version: flags=0x00000000\n  () (string8) "native-7"\n')).toBe("native-7");
    expect(androidRuntime('resource 0x7f1300b3 string/expo_runtime_version\n  () "native-7"\nresource 0x7f1300b4 string/next_value\n  () "contain"\n')).toBe("native-7");
    expect(androidRuntime('resource 0x123 string/another_value\n  () "native-7"\n')).toBeNull();
  });
  it("accepts explicit false metadata without reading a neighboring flag", () => {
    const prefix = 'A: name="expo.modules.updates.ENABLED" (Raw: "expo.modules.updates.ENABLED")\n';
    expect(androidUpdatesDisabled(prefix + 'A: value(0x01010024)=false\n')).toBe(true);
    expect(androidUpdatesDisabled(prefix + 'A: value(0x01010024)=(type 0x12)0x0\n')).toBe(true);
    expect(androidUpdatesDisabled(prefix + 'A: value(0x01010024)=true\nA: name="other"\nA: value=false\n')).toBe(false);
    expect(androidUpdatesDisabled('A: name="other"\nA: value=false\n')).toBe(false);
  });
  it("normalizes signer output and retains distinct certificates", () => {
    const digest = "ab".repeat(32);
    expect(signingDigests(`Signer #1 certificate SHA-256 digest: ${digest}\n`)).toEqual([digest]);
    expect(signingDigests(`V2 Signer: certificate SHA-256 digest: ${digest}\n`)).toEqual([digest]);
    expect(signingDigests(`V2 Signer: certificate SHA-256 digest: ${digest}\nSource Stamp Signer certificate SHA-256 digest: ${"cd".repeat(32)}\n`)).toEqual([digest]);
    expect(signingDigests(`Signer #1 certificate SHA-256 digest: ${digest.toUpperCase()}\nSigner #1 certificate SHA-256 digest: ${digest}\n`)).toEqual([digest]);
    expect(signingDigests(`Signer #1 certificate SHA-256 digest: ${digest}\nSigner #2 certificate SHA-256 digest: ${"cd".repeat(32)}\n`)).toHaveLength(2);
    expect(signingDigests("no signer data")).toEqual([]);
  });
});

describe("APK content identity", () => {
  const entries = [["classes.dex", "1".repeat(64)], ["assets/index.android.bundle", "2".repeat(64)]] as const;

  it("ignores entry order", () => {
    expect(apkContentDigest([...entries].reverse())).toBe(apkContentDigest(entries));
  });

  it("changes when an entry's content or name changes", () => {
    const digest = apkContentDigest(entries);
    expect(apkContentDigest([entries[0], ["assets/index.android.bundle", "3".repeat(64)]])).not.toBe(digest);
    expect(apkContentDigest([entries[0], ["assets/other.bundle", "2".repeat(64)]])).not.toBe(digest);
  });
});

describe("mobile CI routing", () => {
  it.each(["src/components/Inbox.tsx", "docs/guide.md", "packages/cli/src/list.ts", "apps/mobile/docs/notes.md", "apps/mobile/src/test/new.test.ts", "apps/mobile/vitest.config.ts", "scripts/mobile-release/classifier.ts", "scripts/mobile-release/check-pr.ts", "convex/tasks.ts", "convex/schema.ts", ".github/actions/setup-workspace/action.yml", ".github/workflows/release-please.yml"])("keeps independent changes on the fast path: %s", (path) => {
    expect(mobileChange([path])).toBe(false);
  });
  it.each(["apps/mobile/App.tsx", "convex/_generated/api.d.ts", "convex/_generated/dataModel.d.ts", "src/lib/shared.ts", "apps/mobile/e2e/workflows.yaml", "patches/expo.patch", "scripts/mobile-ci/context.ts", ".github/actions/mobile-device/action.yml", ".github/workflows/mobile-native-ci.yml", "bun.lock", "packages/new-shared/index.ts", "unknown.config.js"])("validates mobile or unknown inputs: %s", (path) => {
    expect(mobileChange([path])).toBe(true);
  });
  it("does not let independent files hide a generated-API change", () => {
    expect(mobileChange(["docs/guide.md", "convex/tasks.ts", "convex/_generated/api.d.ts"])).toBe(true);
  });
  it("allows test transport changes without shipping an app update", () => {
    expect(classifyMobileRelease({ changedFiles: ["apps/mobile/e2e/provider.js"], labels: ["mobile-no-release"] }).ok).toBe(true);
    expect(classifyMobileRelease({ changedFiles: ["apps/mobile/e2e/provider.js", "apps/mobile/App.tsx"], labels: ["mobile-no-release"] }).ok).toBe(false);
  });
});

describe("native base integrity", () => {
  const apk = new TextEncoder().encode("native APK");
  const key = new TextEncoder().encode("public test-only debug keystore");
  const base: Base = { schema: SCHEMA, toolchain: TOOLCHAIN, nativeFingerprint: context.nativeFingerprint, apkSha256: sha256(apk), keystoreSha256: sha256(key) };
  it("accepts only the matching native identity and intact bytes", () => {
    expect(validBase(base, context.nativeFingerprint, apk, key)).toBe(true);
    expect(validBase(base, "another-fingerprint", apk, key)).toBe(false);
    expect(validBase(base, context.nativeFingerprint, new Uint8Array([1]), key)).toBe(false);
    expect(validBase(base, context.nativeFingerprint, apk, new Uint8Array([2]))).toBe(false);
    expect(validBase({ ...base, toolchain: "old-tools" }, context.nativeFingerprint, apk, key)).toBe(false);
    expect(validBase(null, context.nativeFingerprint, apk, key)).toBe(false);
  });
});

describe("validated result reuse", () => {
  it("accepts an exact trusted result", () => {
    expect(reusableValidation(validation, context, 123)).toBe(true);
  });
  it.each(["tree", "harness", "image", "nativeFingerprint", "repository"] as const)("reruns when %s differs", (field) => {
    expect(reusableValidation({ ...validation, [field]: "different" }, context, 123)).toBe(false);
  });
  it("rejects fork output, forced-clean runs and failed suites", () => {
    expect(reusableValidation({ ...validation, trusted: false }, context, 123)).toBe(false);
    expect(reusableValidation(validation, { ...context, trusted: false }, 123)).toBe(false);
    expect(reusableValidation(validation, { ...context, forceClean: true }, 123)).toBe(false);
    expect(reusableValidation({ ...validation, checks: { ...validation.checks, performance: "failure" } }, context, 123)).toBe(false);
    expect(reusableValidation(validation, context, 999)).toBe(false);
  });
  it("rejects malformed artifact references and incomplete results", () => {
    for (const value of [null, {}, { ...validation, artifactName: "../../another-artifact" }, { ...validation, apkFile: "../../file" }, { ...validation, apkSha256: "" }, { ...validation, checks: undefined }]) {
      expect(reusableValidation(value, context, 123)).toBe(false);
    }
  });
});

describe("publication source gate", () => {
  const checks: Check[] = REQUIRED_CHECKS.map((name) => ({ name, status: "completed", conclusion: "success", app: { slug: "github-actions" } }));
  it("publishes only after all named checks succeed", () => {
    expect(checkState(checks)).toEqual({ pending: [], failed: [] });
    expect(checkState(checks.slice(1)).pending).toEqual(["Lint"]);
    expect(checkState([{ ...checks[0], status: "in_progress", conclusion: null }, ...checks.slice(1)]).pending).toEqual(["Lint"]);
  });
  it.each(["failure", "cancelled", "timed_out", "skipped"])("blocks publication on %s", (conclusion) => {
    expect(checkState([{ ...checks[0], conclusion }, ...checks.slice(1)]).failed).toEqual([`Lint: ${conclusion}`]);
  });
  it("does not accept another app's check with the same name", () => {
    expect(checkState([{ ...checks[0], app: { slug: "another-app" } }, ...checks.slice(1)]).pending).toEqual(["Lint"]);
  });
});
