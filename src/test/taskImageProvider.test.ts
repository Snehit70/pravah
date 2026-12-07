import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CARD_TRANSFORMATION, DETAIL_TRANSFORMATION, buildDeliveryUrl, buildEagerWebhookVerificationInput,
  buildUploadGrant, checkProviderAssetPresence, fetchProviderUsage, isCanonicalTaskImageSiteUrl,
  verifyProviderUploadMaster, verifyProviderWebhookResult, verifyWebhookSignature,
} from "../../convex/taskImageProvider";

const provider = {
  cloudName: "demo-cloud", apiKey: "public-key", apiSecret: "abcd",
  callbackUrl: "https://example.convex.site/cloudinary/task-image-callback",
};

describe("Task-image Cloudinary policy", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it("reduces usage reports and fails closed when usage fields are missing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      credits: { usage: 17.5, limit: 25, used_percent: 70 }, transformations: { usage: 3_250 },
      storage: { usage: 4_000_000 }, bandwidth: { usage: 6_000_000 }, resources: 99, plan: "Free",
    }), { status: 200 })));
    await expect(fetchProviderUsage(provider)).resolves.toEqual({
      pooledPercentage: 70, transformations: 3_250, storageBytes: 4_000_000, bandwidthBytes: 6_000_000,
    });

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ credits: { used_percent: 4 } }), { status: 200 })));
    await expect(fetchProviderUsage(provider)).rejects.toThrow("provider_usage_unavailable");
  });

  it("checks authenticated asset presence and keeps HTTP 404 indeterminate", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL) => {
      expect(String(url)).toBe("https://api.cloudinary.com/v1_1/demo-cloud/resources/image/authenticated?public_ids[]=pravah%2Fopaque");
      return new Response(JSON.stringify({ resources: [{}] }), { status: 200 });
    }));
    await expect(checkProviderAssetPresence({ provider, publicId: "pravah/opaque" })).resolves.toBe("present");

    vi.stubGlobal("fetch", vi.fn(async () => new Response("not found", { status: 404 })));
    await expect(checkProviderAssetPresence({ provider, publicId: "pravah/opaque" })).resolves.toBe("unknown");
  });

  it("builds exact SHA-256 upload grant without secrets and signs canonical delivery URLs & origin", async () => {
    const grant = await buildUploadGrant({ provider, publicId: "pravah-task-images/opaque123", timestamp: 1_776_245_400, encodingClass: "jpeg" });
    expect(grant.signature).toBe("c8e48aa409d8538ec22620dbd54b0ea12f1986997cab47fba5a17178719cd1a4");
    expect(grant.signedParameters).not.toHaveProperty("signature_algorithm");
    expect(JSON.stringify(grant)).not.toMatch(/abcd|"delete_token":|return_delete_token":"true"|CLOUDINARY_URL|secure_url/);

    vi.stubEnv("PRAVAH_TASK_IMAGE_SITE_URL", "https://actions.example.com");
    expect(isCanonicalTaskImageSiteUrl("https://actions.example.com")).toBe(true);
    expect(isCanonicalTaskImageSiteUrl("https://other.example.com")).toBe(false);

    await expect(buildDeliveryUrl({ cloudName: "demo-cloud", apiSecret: "abcd", publicId: "pravah-task-images/opaque123", version: 123, variant: "card" }))
      .resolves.toBe("https://res.cloudinary.com/demo-cloud/image/authenticated/s--E4CIRKtj--/c_limit,h_640,w_640/cs_srgb,f_webp,q_auto:eco/v123/pravah-task-images/opaque123.webp");
  });

  it("verifies signed master vs eager webhook variants without trusting client-forwarded eager metadata", async () => {
    const masterPayload = {
      publicId: "pravah-task-images/opaque123", version: 123,
      signature: "95517750580dfd59a8708e24b5fce2551cdfb655edaf9f4d2e04b0af59e0063e",
      resourceType: "image" as const, deliveryType: "authenticated" as const, format: "jpg" as const,
      width: 1600, height: 1200, bytes: 2_000_000,
      eager: [
        { transformation: CARD_TRANSFORMATION, format: "webp" as const, width: 640, height: 480, bytes: 300_000 },
        { transformation: DETAIL_TRANSFORMATION, format: "webp" as const, width: 1600, height: 1200, bytes: 1_500_000 },
      ],
    };
    const expected = { apiSecret: "abcd", expectedPublicId: "pravah-task-images/opaque123", expectedEncodingClass: "jpeg" as const };
    const verifiedMaster = await verifyProviderUploadMaster(masterPayload, expected);
    expect(verifiedMaster).toMatchObject({ ok: true, version: 123 });
    expect(verifiedMaster).not.toHaveProperty("variants");

    const webhook = buildEagerWebhookVerificationInput({ publicId: masterPayload.publicId, version: 123, master: masterPayload, eager: masterPayload.eager });
    expect(await verifyProviderWebhookResult(webhook, expected)).toMatchObject({ ok: true, version: 123 });
    expect(await verifyProviderWebhookResult({ ...webhook, eager: masterPayload.eager.slice(0, 1) }, expected)).toEqual({ ok: false, failureCode: "normalization_failed" });
    expect(await verifyProviderWebhookResult({ ...webhook, eager: [masterPayload.eager[0], { ...masterPayload.eager[1], bytes: 2 * 1024 * 1024 + 1 }] }, expected)).toEqual({ ok: false, failureCode: "variant_too_large" });
  });

  it("verifies SHA-1/SHA-256 webhook signatures and rejects whitespace tampering or stale timestamps", async () => {
    const body = '{"public_id":"pravah-task-images/opaque123"}';
    expect(await verifyWebhookSignature({ rawBody: body, timestamp: 1_776_245_400, signature: "c64109d0be657f977d035fdab7ff497a8d004086", apiSecret: "abcd", nowSeconds: 1_776_245_460 })).toBe(true);
    expect(await verifyWebhookSignature({ rawBody: `${body} `, timestamp: 1_776_245_400, signature: "c64109d0be657f977d035fdab7ff497a8d004086", apiSecret: "abcd", nowSeconds: 1_776_245_460 })).toBe(false);
    expect(await verifyWebhookSignature({ rawBody: body, timestamp: 1_776_245_400, signature: "9a3aec295ed266cb3073d56a17136ec375cc308d9de9cfaa9ff2d8d1067df994", apiSecret: "abcd", nowSeconds: 1_776_245_460 })).toBe(true);
    expect(await verifyWebhookSignature({ rawBody: body, timestamp: 1_776_245_400, signature: "9a3aec295ed266cb3073d56a17136ec375cc308d9de9cfaa9ff2d8d1067df994", apiSecret: "abcd", nowSeconds: 1_776_252_601 })).toBe(false);
  });
});
