import { makeFunctionReference } from "convex/server";
import { internal } from "../../../../../convex/_generated/api";
import type { LocalFunctionCtx, LocalOverride } from "./localRuntime";

/**
 * Task images in local mode.
 *
 * The image records (`taskImageUploads`, `taskImages`) run through the
 * server's own `taskImages` mutations on the device. Only the provider steps
 * change: there is no Cloudinary, the bytes stay in the app's image library,
 * and an "upload" is a local copy that the coordinator makes itself. These
 * overrides replace the four actions that talk to the provider.
 *
 * - `issueUploadGrant` opens an attempt and returns a grant that names no
 *   provider, so nothing is sent anywhere.
 * - `submitUploadResult` marks the upload ready at once, with the size
 *   recorded when it was staged. There are no variants to wait for: the card
 *   and detail views read the original.
 * - `reconcileUploadAttempt` restarts any attempt the app was killed during.
 * - `resolveTaskImage` never has a remote copy to offer.
 */

/** Marks a grant as local. `uploadLocally` refuses any other grant. */
export const LOCAL_UPLOAD_URL = "local://task-images";

type StagedUpload = {
  uploadId: string;
  providerPublicId?: string;
  encodingClass: "jpeg" | "png";
  width: number;
  height: number;
  bytes: number;
  state: string;
};

type UploadAttemptContext = {
  providerPublicId?: string;
  providerAttempt: number;
  state: string;
  safeFailureCode?: string;
  failureRetryable?: boolean;
} | null;

async function owner(ctx: LocalFunctionCtx) {
  return (await ctx.auth.getUserIdentity()).tokenIdentifier;
}

function mutate(ctx: LocalFunctionCtx) {
  if (!ctx.runMutation) throw new Error("Image actions run as actions");
  return ctx.runMutation;
}

const issueUploadGrant: LocalOverride = {
  kind: "action",
  handler: async (ctx, args) => {
    const uploadId = String(args.uploadId);
    const prepared = (await mutate(ctx)(internal.taskImages.prepareUploadGrant, {
      ownerTokenIdentifier: await owner(ctx),
      uploadId,
      requestKey: String(args.requestKey),
      candidatePublicId: `local-${uploadId}`,
      issuedAt: Math.floor(Date.now() / 1000),
    })) as { publicId: string; providerAttempt: number };
    return {
      attempt: prepared.providerAttempt,
      uploadUrl: LOCAL_UPLOAD_URL,
      signature: "",
      apiKey: "",
      signedParameters: { public_id: prepared.publicId },
    };
  },
};

const completeUploadRef = makeFunctionReference<"mutation">("localTaskImages:completeUpload");

/** Device-only: marks a staged upload ready, in one transaction. */
const completeUpload: LocalOverride = {
  kind: "mutation",
  handler: async (ctx, args) => {
    if (!ctx.db || !ctx.runMutation) throw new Error("completeUpload runs as a mutation");
    const ownerTokenIdentifier = await owner(ctx);
    const upload = (await ctx.db
      .query("taskImageUploads")
      .withIndex("by_owner_upload_id", (q) =>
        q.eq("ownerTokenIdentifier", ownerTokenIdentifier).eq("uploadId", args.uploadId),
      )
      .first()) as unknown as StagedUpload | null;
    if (!upload?.providerPublicId || upload.providerPublicId !== args.publicId) {
      return { state: "failed", failure: { code: "normalization_failed", retryable: true } };
    }
    if (upload.state === "ready") return { state: "ready" };
    const size = { width: upload.width, height: upload.height, bytes: upload.bytes };
    const variant = { format: "webp", ...size };
    const applied = (await ctx.runMutation(internal.taskImages.applyUploadVerification, {
      ownerTokenIdentifier,
      uploadId: upload.uploadId,
      publicId: upload.providerPublicId,
      version: 1,
      result: {
        status: "ready",
        master: { format: upload.encodingClass === "png" ? "png" : "jpg", ...size },
        card: variant,
        detail: variant,
      },
    })) as { accepted: boolean };
    return applied.accepted
      ? { state: "ready" }
      : { state: "failed", failure: { code: "upload_failed", retryable: true } };
  },
};

const submitUploadResult: LocalOverride = {
  kind: "action",
  handler: async (ctx, args) =>
    mutate(ctx)(completeUploadRef, { uploadId: args.uploadId, publicId: args.publicId }),
};

const reconcileUploadAttempt: LocalOverride = {
  kind: "action",
  handler: async (ctx, args) => {
    const ownerTokenIdentifier = await owner(ctx);
    const uploadId = String(args.uploadId);
    const restartAttempt = args.restartAttempt === true;
    const context = (await ctx.runQuery(internal.taskImages.getUploadAttemptContext, {
      ownerTokenIdentifier,
      uploadId,
    })) as UploadAttemptContext;
    if (!context) return { status: "absent" };
    if (context.state === "ready") return { status: "ready" };
    const attempt = context.providerAttempt;
    if (context.state === "failed" && !restartAttempt) {
      return {
        status: "failed",
        attempt,
        failure: {
          code: context.safeFailureCode ?? "normalization_failed",
          retryable: context.failureRetryable ?? true,
        },
      };
    }
    if (restartAttempt && args.attempt !== attempt) return { status: "unknown" };
    // A local attempt only outlives its call when the app was killed during
    // it. The coordinator never asks about an attempt it is still running.
    if (context.providerPublicId || context.state === "failed") {
      await mutate(ctx)(internal.taskImages.resetUploadAttempt, {
        ownerTokenIdentifier,
        uploadId,
        providerAttempt: attempt,
      });
    }
    return { status: "absent", attempt };
  },
};

const resolveTaskImage: LocalOverride = {
  kind: "action",
  handler: async (ctx, args) => {
    const context = (await ctx.runQuery(internal.taskImages.getDeliveryContext, {
      ownerTokenIdentifier: await owner(ctx),
      taskImageId: args.taskImageId,
    })) as { kind: string };
    // The library on this phone is the only copy; the caller already looked.
    return context.kind === "ready" ? { kind: "not_found" } : context;
  },
};

export const localImageOverrides: Record<string, LocalOverride> = {
  "localTaskImages:completeUpload": completeUpload,
  "taskImageActions:issueUploadGrant": issueUploadGrant,
  "taskImageActions:submitUploadResult": submitUploadResult,
  "taskImageActions:reconcileUploadAttempt": reconcileUploadAttempt,
  "taskImageActions:resolveTaskImage": resolveTaskImage,
};

/**
 * The coordinator's upload step in local mode. The image is already in the
 * app's storage, so nothing moves; the coordinator copies it into the
 * library once the record is ready. Size comes from the staged record, so
 * the result carries none.
 */
export async function uploadLocally(
  _uri: string,
  grant: { uploadUrl: string; signedParameters: Record<string, string> },
) {
  const publicId = grant.signedParameters.public_id;
  if (grant.uploadUrl !== LOCAL_UPLOAD_URL || !publicId) throw new Error("upload_failed");
  return {
    publicId,
    version: 1,
    signature: "",
    resourceType: "image",
    deliveryType: "local",
    format: "",
    width: 0,
    height: 0,
    bytes: 0,
    eager: [],
  };
}
