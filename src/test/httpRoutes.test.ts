import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

interface MockCtx {
  runQuery: ReturnType<typeof vi.fn>;
  runMutation: ReturnType<typeof vi.fn>;
  runAction: ReturnType<typeof vi.fn>;
}

interface RouteDef {
  path: string;
  method: string;
  handler: (ctx: MockCtx, request: Request) => Promise<Response>;
}

const routeRegistry = vi.hoisted(() => [] as RouteDef[]);
const mintOwnerConvexToken = vi.hoisted(() =>
  vi.fn(async (_args: unknown) => ({ token: "minted.jwt.token", expiresAt: 1_800_000_000_000 }))
);

vi.mock("convex/server", () => ({
  httpRouter: () => ({
    route: (def: RouteDef) => {
      routeRegistry.push(def);
    },
  }),
}));

vi.mock("../../convex/_generated/server", () => ({
  query: <T>(definition: T) => definition,
  httpAction: (
    handler: (ctx: MockCtx, request: Request) => Promise<Response>
  ) => handler,
}));

// The Google link callback has its own tests; keep its server imports out.
vi.mock("../../convex/googleAccounts", () => ({
  handleGoogleLinkCallback: vi.fn(async () => new Response(null, { status: 302 })),
}));

vi.mock("../../convex/_generated/api", () => ({
  components: {
    betterAuth: "betterAuth",
  },
  internal: {
    watchProjection: {
      prepareForOwner: "watchProjection.prepareForOwner",
    },
    automationTools: {
      listTasks: "automationTools.listTasks",
      listTasksPage: "automationTools.listTasksPage",
      getTask: "automationTools.getTask",
      listGoals: "automationTools.listGoals",
      listGoalTasks: "automationTools.listGoalTasks",
      listGoalLinks: "automationTools.listGoalLinks",
      updateGoal: "automationTools.updateGoal",
      addTask: "automationTools.addTask",
      moveTask: "automationTools.moveTask",
      updateTask: "automationTools.updateTask",
      completeTask: "automationTools.completeTask",
      reopenTask: "automationTools.reopenTask",
      unscheduleTask: "automationTools.unscheduleTask",
      getTimeline: "automationTools.getTimeline",
      getIntegrationStatus: "automationTools.getIntegrationStatus",
      listReviewQueue: "automationTools.listReviewQueue",
    },
    taskImages: {
      getUploadByProviderPublicId: "taskImages.getUploadByProviderPublicId",
      storeEagerNotification: "taskImages:storeEagerNotification",
      applyUploadVerification: "taskImages.applyUploadVerification",
    },
    taskImageOperations: {
      recordOperationalEvent: "taskImageOperations.recordOperationalEvent",
    },
  },
  api: {
    automation: {
      exchangeBootstrapToken: "automation.exchangeBootstrapToken",
      markCredentialUsed: "automation.markCredentialUsed",
      resolveAutomationCredential: "automation.resolveAutomationCredential",
    },
    tasks: {
      listTasks: "tasks.listTasks",
      addTask: "tasks.addTask",
      moveTask: "tasks.moveTask",
    },
    sync: {
      getIntegrationStatus: "sync.getIntegrationStatus",
    },
  },
}));

vi.mock("../../convex/auth", () => ({
  authComponent: {
    registerRoutes: () => undefined,
  },
  createAuth: () => ({ api: { mintOwnerConvexToken } }),
}));

import "../../convex/http";
import { api, internal } from "../../convex/_generated/api";
import { verifyWebhookSignature } from "../../convex/taskImageProvider";

const env = (
  globalThis as typeof globalThis & {
    process?: { env?: Record<string, string | undefined> };
  }
).process?.env;
const originalApiKey = env?.CONVEX_HTTP_API_KEY;
const originalHttpOwner = env?.PRAVAH_HTTP_OWNER_TOKEN_IDENTIFIER;
const originalGoogleClientId = env?.GOOGLE_OAUTH_CLIENT_ID;
const originalCloudinaryApiSecret = env?.CLOUDINARY_API_SECRET;
const originalConvexSiteUrl = env?.CONVEX_SITE_URL;

function getHandler(path: string, method: string) {
  const route = routeRegistry.find((entry) => entry.path === path && entry.method === method);
  if (!route) {
    throw new Error(`Missing route for ${method} ${path}`);
  }
  return route.handler;
}

function createCtx(): MockCtx {
  return {
    runQuery: vi.fn(),
    runMutation: vi.fn(),
    runAction: vi.fn(),
  };
}

const readCredential = {
  credentialId: "cred_1",
  label: "Laptop",
  ownerTokenIdentifier: "user-1",
  scopes: ["tasks:read"],
  lastUsedAt: Date.now() as number | undefined,
};

const writeCredential = {
  ...readCredential,
  scopes: ["tasks:write"],
};

function mockCredentialQuery(ctx: MockCtx, credential: typeof readCredential, other?: unknown) {
  ctx.runQuery.mockImplementation(async (ref: unknown) => {
    if (ref === api.automation.resolveAutomationCredential) {
      return credential;
    }
    return other;
  });
}

async function signCloudinaryCallback(rawBody: string, timestamp: number, apiSecret: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${rawBody}${timestamp}${apiSecret}`),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

beforeAll(() => {
  if (env) {
    env.CONVEX_HTTP_API_KEY = "secret";
    env.PRAVAH_HTTP_OWNER_TOKEN_IDENTIFIER = "admin-owner";
    env.GOOGLE_OAUTH_CLIENT_ID = "client-id";
    env.CLOUDINARY_API_SECRET = "abcd";
    env.CONVEX_SITE_URL = "https://combative-zebra-261.eu-west-1.convex.site";
  }
});

beforeEach(() => {
  vi.restoreAllMocks();
  if (env) {
    env.CONVEX_HTTP_API_KEY = "secret";
    env.PRAVAH_HTTP_OWNER_TOKEN_IDENTIFIER = "admin-owner";
    env.GOOGLE_OAUTH_CLIENT_ID = "client-id";
    env.CLOUDINARY_API_SECRET = "abcd";
    env.CONVEX_SITE_URL = "https://combative-zebra-261.eu-west-1.convex.site";
  }
});

afterAll(() => {
  if (env) {
    env.CONVEX_HTTP_API_KEY = originalApiKey;
    env.PRAVAH_HTTP_OWNER_TOKEN_IDENTIFIER = originalHttpOwner;
    env.GOOGLE_OAUTH_CLIENT_ID = originalGoogleClientId;
    env.CLOUDINARY_API_SECRET = originalCloudinaryApiSecret;
    env.CONVEX_SITE_URL = originalConvexSiteUrl;
  }
});

describe("http route handlers", () => {
  it("rejects provider callbacks outside the canonical Convex authority", async () => {
    const handler = getHandler("/cloudinary/task-image-callback", "POST");
    const ctx = createCtx();
    if (env) env.CONVEX_SITE_URL = "https://other-deployment.convex.site";

    const response = await handler(ctx, new Request(
      "https://example.com/cloudinary/task-image-callback",
      { method: "POST", body: "{}" }
    ));

    expect(response.status).toBe(503);
    expect(ctx.runQuery).not.toHaveBeenCalled();
    expect(ctx.runMutation).not.toHaveBeenCalled();
  });

  it("acknowledges eager failure callbacks when diagnostics are unavailable", async () => {
    const handler = getHandler("/cloudinary/task-image-callback", "POST");
    const ctx = createCtx();
    const timestamp = Math.floor(Date.now() / 1000);
    const payload = {
      notification_type: "eager",
      status: "failed",
      public_id: "pravah-task-images/opaque123",
      version: 123,
    };
    const rawBody = JSON.stringify(payload);
    const signature = await signCloudinaryCallback(rawBody, timestamp, "abcd");
    ctx.runQuery.mockResolvedValue({
      ownerTokenIdentifier: "user-1",
      uploadId: "upl_mobile_1",
      publicId: payload.public_id,
      encodingClass: "jpeg",
      providerVersion: 123,
      master: undefined,
    });
    ctx.runMutation.mockImplementation(async (reference) => {
      if (reference === internal.taskImageOperations.recordOperationalEvent) {
        throw new Error("diagnostics unavailable");
      }
      return undefined;
    });

    const response = await handler(ctx, new Request(
      "https://example.com/cloudinary/task-image-callback",
      {
        method: "POST",
        headers: {
          "x-cld-timestamp": String(timestamp),
          "x-cld-signature": signature,
        },
        body: rawBody,
      },
    ));

    expect(response.status).toBe(200);
    expect(ctx.runMutation).toHaveBeenCalledWith(
      internal.taskImages.applyUploadVerification,
      expect.objectContaining({ result: { status: "failed", failureCode: "normalization_failed" } }),
    );
  });

  it("acks an eager callback that arrives before the master without failing the upload", async () => {
    const handler = getHandler("/cloudinary/task-image-callback", "POST");
    const ctx = createCtx();
    const publicId = "pravah-task-images/opaque123";
    const timestamp = Math.floor(Date.now() / 1000);
    // Real eager notifications omit master fields; only variants are present.
    const payload = {
      notification_type: "eager",
      status: "complete",
      public_id: publicId,
      version: 123,
      eager: [
        {
          transformation: "c_limit,h_640,w_640/cs_srgb,f_webp,q_auto:eco",
          format: "webp",
          width: 640,
          height: 480,
          bytes: 300_000,
        },
        {
          transformation: "c_limit,h_1600,w_1600/cs_srgb,f_webp,q_auto:good",
          format: "webp",
          width: 1600,
          height: 1200,
          bytes: 1_500_000,
        },
      ],
    };
    const rawBody = JSON.stringify(payload);
    const signature = await signCloudinaryCallback(rawBody, timestamp, "abcd");
    ctx.runQuery.mockResolvedValue({
      ownerTokenIdentifier: "user-1",
      uploadId: "upl_mobile_1",
      publicId,
      encodingClass: "jpeg",
      providerVersion: undefined,
      master: undefined,
    });

    const response = await handler(
      ctx,
      new Request("https://example.com/cloudinary/task-image-callback", {
        method: "POST",
        headers: {
          "x-cld-timestamp": String(timestamp),
          "x-cld-signature": signature,
        },
        body: rawBody,
      }),
    );

    expect(await verifyWebhookSignature({
      rawBody,
      timestamp,
      signature,
      apiSecret: "abcd",
      nowSeconds: timestamp,
    })).toBe(true);
    expect(response.status).toBe(200);
    expect(ctx.runMutation).toHaveBeenCalledWith(
      internal.taskImages.storeEagerNotification,
      expect.objectContaining({ publicId, eager: payload.eager }),
    );
  });

  it("exchanges bootstrap token without requiring API key", async () => {
    const handler = getHandler("/automation/bootstrap/exchange", "POST");
    const ctx = createCtx();
    ctx.runMutation.mockResolvedValue({
      credential: {
        secret: "pravah_cred_demo",
        label: "Laptop",
        scopes: ["tasks:read"],
        ownerTokenIdentifier: "user-1",
      },
    });

    const response = await handler(
      ctx,
      new Request("https://example.com/automation/bootstrap/exchange", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bootstrapToken: "pravah_bootstrap_demo",
        }),
      })
    );

    expect(ctx.runMutation).toHaveBeenCalledWith(api.automation.exchangeBootstrapToken, {
      bootstrapToken: "pravah_bootstrap_demo",
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      credential: {
        secret: "pravah_cred_demo",
        label: "Laptop",
        scopes: ["tasks:read"],
        ownerTokenIdentifier: "user-1",
        siteUrl: "https://example.com",
      },
    });
  });

  it("returns 401 for protected routes without x-api-key", async () => {
    const handler = getHandler("/tasks", "GET");
    const ctx = createCtx();

    const response = await handler(ctx, new Request("https://example.com/tasks"));

    expect(response.status).toBe(401);
    expect(ctx.runQuery).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("accepts bearer automation credential for task reads", async () => {
    const handler = getHandler("/tasks", "GET");
    const ctx = createCtx();
    mockCredentialQuery(ctx, readCredential, [{ _id: "task1", title: "A" }]);

    const response = await handler(
      ctx,
      new Request("https://example.com/tasks?status=scheduled", {
        headers: { authorization: "Bearer pravah_cred_demo" },
      })
    );

    expect(ctx.runQuery).toHaveBeenCalledWith(api.automation.resolveAutomationCredential, {
      credentialSecret: "pravah_cred_demo",
    });
    expect(ctx.runMutation).not.toHaveBeenCalled();
    expect(ctx.runQuery).toHaveBeenCalledWith(internal.automationTools.listTasks, {
      ownerTokenIdentifier: "user-1",
      date: undefined,
      status: "scheduled",
    });
    expect(response.status).toBe(200);
  });

  it("uses scopes from the usage write when a concurrent update dropped tasks:write", async () => {
    const handler = getHandler("/tasks/update", "POST");
    const ctx = createCtx();
    mockCredentialQuery(ctx, { ...writeCredential, lastUsedAt: undefined });
    ctx.runMutation.mockResolvedValueOnce({
      ...writeCredential,
      scopes: ["tasks:read"],
      needsUsageWrite: false,
    });

    const response = await handler(
      ctx,
      new Request("https://example.com/tasks/update", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          authorization: "Bearer pravah_cred_demo",
          "Idempotency-Key": "task-update-stale-scope",
        },
        body: JSON.stringify({ taskId: "task_abc", priority: "p1" }),
      })
    );

    expect(ctx.runMutation).toHaveBeenCalledTimes(1);
    expect(ctx.runMutation).toHaveBeenCalledWith(api.automation.markCredentialUsed, {
      credentialSecret: "pravah_cred_demo",
    });
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "Forbidden",
      missingScopes: ["tasks:write"],
    });
  });

  it("records credential usage only when the lookup says the write window is open", async () => {
    const handler = getHandler("/tasks", "GET");
    const ctx = createCtx();
    mockCredentialQuery(ctx, { ...readCredential, lastUsedAt: undefined }, []);
    ctx.runMutation.mockResolvedValue({ ...readCredential, needsUsageWrite: false });

    const response = await handler(
      ctx,
      new Request("https://example.com/tasks", {
        headers: { authorization: "Bearer pravah_cred_demo" },
      })
    );

    expect(ctx.runMutation).toHaveBeenCalledWith(api.automation.markCredentialUsed, {
      credentialSecret: "pravah_cred_demo",
    });
    expect(response.status).toBe(200);
  });

  it("accepts bearer automation credential for goal reads", async () => {
    const handler = getHandler("/goals", "GET");
    const ctx = createCtx();
    mockCredentialQuery(ctx, readCredential, [{ id: "goal_1", text: "Planning" }]);

    const response = await handler(
      ctx,
      new Request("https://example.com/goals", {
        headers: { authorization: "Bearer pravah_cred_demo" },
      })
    );

    expect(ctx.runQuery).toHaveBeenCalledWith(api.automation.resolveAutomationCredential, {
      credentialSecret: "pravah_cred_demo",
    });
    expect(ctx.runMutation).not.toHaveBeenCalled();
    expect(ctx.runQuery).toHaveBeenCalledWith(internal.automationTools.listGoals, {
      ownerTokenIdentifier: "user-1",
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual([{ id: "goal_1", text: "Planning" }]);
  });

  it("accepts bearer automation credential for goal link reads", async () => {
    const handler = getHandler("/goal-links", "GET");
    const ctx = createCtx();
    mockCredentialQuery(ctx, readCredential, { task_1: "goal_1" });

    const response = await handler(
      ctx,
      new Request("https://example.com/goal-links", {
        headers: { authorization: "Bearer pravah_cred_demo" },
      })
    );

    expect(ctx.runQuery).toHaveBeenCalledWith(internal.automationTools.listGoalLinks, {
      ownerTokenIdentifier: "user-1",
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ task_1: "goal_1" });
  });

  it("scopes paginated goal tasks to the authorized owner and selected goal", async () => {
    const ctx = createCtx();
    mockCredentialQuery(ctx, readCredential, {tasks: [], links: {}, isDone: true, continueCursor: "end"});
    const response = await getHandler("/goals/tasks", "GET")(ctx,
      new Request("https://example.com/goals/tasks?goalId=goal-1&cursor=next", {
        headers: {authorization: "Bearer pravah_cred_demo"},
      }));
    expect(response.status).toBe(200);
    expect(ctx.runQuery).toHaveBeenCalledWith(internal.automationTools.listGoalTasks, {
      ownerTokenIdentifier: "user-1", goalClientId: "goal-1",
      paginationOpts: {cursor: "next", numItems: 100},
    });
  });

  it("rejects empty goal selections and unauthorized goal task reads", async () => {
    const handler = getHandler("/goals/tasks", "GET");
    const ctx = createCtx();
    mockCredentialQuery(ctx, readCredential);
    const response = await handler(ctx, new Request("https://example.com/goals/tasks?goalId=", {
      headers: {authorization: "Bearer pravah_cred_demo"},
    }));
    expect(response.status).toBe(400);
    expect(ctx.runQuery).not.toHaveBeenCalledWith(internal.automationTools.listGoalTasks, expect.anything());
    const unauthorized = createCtx();
    const denied = await handler(unauthorized, new Request("https://example.com/goals/tasks"));
    expect(denied.status).toBe(401);
    expect(unauthorized.runQuery).not.toHaveBeenCalled();
  });

  it("passes nullable goal clears through goal updates", async () => {
    const handler = getHandler("/goals/update", "POST");
    const ctx = createCtx();
    mockCredentialQuery(ctx, writeCredential);
    ctx.runMutation.mockResolvedValueOnce({ updated: true });

    const response = await handler(
      ctx,
      new Request("https://example.com/goals/update", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          authorization: "Bearer pravah_cred_demo",
          "Idempotency-Key": "goal-update-123",
        },
        body: JSON.stringify({
          goalId: "goal_1",
          description: null,
          deadline: null,
          priority: null,
        }),
      })
    );

    expect(ctx.runMutation).toHaveBeenCalledWith(
      internal.automationTools.updateGoal,
      {
        ownerTokenIdentifier: "user-1",
        idempotencyKey: "goal-update-123",
        goalClientId: "goal_1",
        description: null,
        deadline: null,
        priority: null,
        operationGroupId: undefined,
      }
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      updated: true,
      goalId: "goal_1",
      replayed: false,
    });
  });

  it("derives a stable goal clientId from the idempotency key when one is not supplied", async () => {
    const handler = getHandler("/goals", "POST");
    const ctx = createCtx();
    mockCredentialQuery(ctx, writeCredential);
    ctx.runMutation.mockResolvedValueOnce({
        result: { goalId: "goal_goal-create-123" },
        replayed: false,
      });

    const response = await handler(
      ctx,
      new Request("https://example.com/goals", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          authorization: "Bearer pravah_cred_demo",
          "Idempotency-Key": "goal-create-123",
        },
        body: JSON.stringify({
          text: "Ship beta",
        }),
      })
    );

    expect(ctx.runMutation).toHaveBeenCalledWith(internal.automationTools.createGoal, {
      ownerTokenIdentifier: "user-1",
      idempotencyKey: "goal-create-123",
      clientId: "goal_goal-create-123",
      text: "Ship beta",
      description: undefined,
      deadline: undefined,
      priority: undefined,
      operationGroupId: undefined,
    });
    await expect(response.json()).resolves.toEqual({
      goalId: "goal_goal-create-123",
      replayed: false,
    });
  });

  it("falls back to a generated goal clientId for API-key goal creates without idempotency", async () => {
    const handler = getHandler("/goals", "POST");
    const ctx = createCtx();
    ctx.runMutation.mockResolvedValue({
      result: { goalId: "goal_generated" },
      replayed: false,
    });

    const response = await handler(
      ctx,
      new Request("https://example.com/goals", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": "secret",
        },
        body: JSON.stringify({
          text: "Ship admin goal",
        }),
      })
    );

    expect(ctx.runMutation).toHaveBeenCalledWith(internal.automationTools.createGoal, {
      ownerTokenIdentifier: "admin-owner",
      idempotencyKey: undefined,
      clientId: expect.stringMatching(/^goal_/),
      text: "Ship admin goal",
      description: undefined,
      deadline: undefined,
      priority: undefined,
      operationGroupId: undefined,
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      goalId: "goal_generated",
      replayed: false,
    });
  });

  it("rejects ambiguous undo requests that provide both operation targets", async () => {
    const handler = getHandler("/operations/undo", "POST");
    const ctx = createCtx();
    mockCredentialQuery(ctx, writeCredential);

    const response = await handler(
      ctx,
      new Request("https://example.com/operations/undo", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          authorization: "Bearer pravah_cred_demo",
          "Idempotency-Key": "undo-123",
        },
        body: JSON.stringify({
          operationId: "op_1",
          operationGroupId: "group_1",
        }),
      })
    );

    expect(response.status).toBe(400);
    expect(ctx.runMutation).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toEqual({
      error: "Provide only one of operationId or operationGroupId",
    });
  });

  it("rejects bearer credential missing required write scope", async () => {
    const handler = getHandler("/tasks/complete", "POST");
    const ctx = createCtx();
    mockCredentialQuery(ctx, readCredential);

    const response = await handler(
      ctx,
      new Request("https://example.com/tasks/complete", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          authorization: "Bearer pravah_cred_demo",
        },
        body: JSON.stringify({
          taskId: "task_abc",
        }),
      })
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "Forbidden",
      missingScopes: ["tasks:write"],
    });
  });

  it("requires an idempotency key for bearer task writes", async () => {
    const handler = getHandler("/tasks/complete", "POST");
    const ctx = createCtx();
    mockCredentialQuery(ctx, writeCredential);

    const response = await handler(
      ctx,
      new Request("https://example.com/tasks/complete", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          authorization: "Bearer pravah_cred_demo",
        },
        body: JSON.stringify({ taskId: "task_abc" }),
      })
    );

    expect(response.status).toBe(400);
    expect(ctx.runMutation).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toEqual({
      error: "Idempotency-Key header must be between 1 and 200 characters",
    });
  });

  it("passes a bearer idempotency key to task writes", async () => {
    const handler = getHandler("/tasks/complete", "POST");
    const ctx = createCtx();
    mockCredentialQuery(ctx, writeCredential);
    ctx.runMutation.mockResolvedValueOnce({ result: { success: true }, replayed: false });

    const response = await handler(
      ctx,
      new Request("https://example.com/tasks/complete", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          authorization: "Bearer pravah_cred_demo",
          "Idempotency-Key": "complete-123",
        },
        body: JSON.stringify({ taskId: "task_abc", operationGroupId: "group_1" }),
      })
    );

    expect(ctx.runMutation).toHaveBeenCalledWith(
      internal.automationTools.completeTask,
      {
        ownerTokenIdentifier: "user-1",
        idempotencyKey: "complete-123",
        taskId: "task_abc",
        operationGroupId: "group_1",
      }
    );
    await expect(response.json()).resolves.toEqual({
      success: true,
      replayed: false,
    });
  });

  it("handles GET /tasks with query params and auth", async () => {
    const handler = getHandler("/tasks", "GET");
    const ctx = createCtx();
    ctx.runQuery.mockResolvedValue([{ _id: "task1", title: "A" }]);

    const response = await handler(
      ctx,
      new Request("https://example.com/tasks?date=2026-04-09&status=scheduled", {
        headers: { "x-api-key": "secret" },
      })
    );

    expect(ctx.runQuery).toHaveBeenCalledWith(internal.automationTools.listTasks, {
      ownerTokenIdentifier: "admin-owner",
      date: "2026-04-09",
      status: "scheduled",
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual([{ _id: "task1", title: "A" }]);
  });

  it("validates bounded task pages and preserves cursor/owner scoping", async () => {
    const handler = getHandler("/tasks/page", "GET"); const ctx = createCtx();
    ctx.runQuery.mockResolvedValue({ page: [], isDone: false, continueCursor: "next" });
    const request = (query: string) => new Request(`https://example.com/tasks/page?${query}`, { headers: { "x-api-key": "secret" } });
    expect((await handler(ctx, request("status=active&limit=50&cursor=start"))).status).toBe(200);
    expect(ctx.runQuery).toHaveBeenCalledWith(internal.automationTools.listTasksPage, expect.objectContaining({ ownerTokenIdentifier: "admin-owner", status: "active", paginationOpts: { numItems: 50, cursor: "start" } }));
    ctx.runQuery.mockClear();
    for (const query of ["limit=101", "limit=0", "limit=wat", "status=invalid", "before=not-a-date"]) {
      expect((await handler(ctx, request(query))).status).toBe(400);
    }
    expect(ctx.runQuery).not.toHaveBeenCalled();
  });

  it("bounds scoped goal links including an empty selection", async () => {
    const handler = getHandler("/goal-links", "GET"); const ctx = createCtx(); ctx.runQuery.mockResolvedValue({});
    const request = (ids: string) => new Request(`https://example.com/goal-links?taskIds=${ids}`, { headers: { "x-api-key": "secret" } });
    expect((await handler(ctx, request(""))).status).toBe(200);
    expect(ctx.runQuery).toHaveBeenCalledWith(internal.automationTools.listGoalLinks, { ownerTokenIdentifier: "admin-owner", taskIds: [] });
    ctx.runQuery.mockClear();
    expect((await handler(ctx, request(Array(101).fill("id").join(",")))).status).toBe(400);
    expect(ctx.runQuery).not.toHaveBeenCalled();
  });

  it("uses a dedicated authorized detail read for full Task-image manifests", async () => {
    const handler = getHandler("/tasks/get", "GET");
    const ctx = createCtx();
    ctx.runQuery.mockResolvedValue({
      _id: "task1",
      title: "Visual task",
      imageCollection: {
        revision: 2,
        observedAt: 1_785_730_000_000,
        active: [{ taskImageId: "image1", position: 0, state: "ready" }],
        recoverable: [],
      },
    });

    const response = await handler(
      ctx,
      new Request("https://example.com/tasks/get?taskId=task1", {
        headers: { "x-api-key": "secret" },
      })
    );

    expect(ctx.runQuery).toHaveBeenCalledWith(internal.automationTools.getTask, {
      ownerTokenIdentifier: "admin-owner",
      taskId: "task1",
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      imageCollection: { active: [{ taskImageId: "image1" }] },
    });
  });

  it("returns JSON validation failure for malformed Task detail IDs", async () => {
    const handler = getHandler("/tasks/get", "GET");
    const ctx = createCtx();
    ctx.runQuery.mockRejectedValue(new Error("ArgumentValidationError"));

    const response = await handler(
      ctx,
      new Request("https://example.com/tasks/get?taskId=not-a-convex-id", {
        headers: { "x-api-key": "secret" },
      })
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Invalid taskId",
      taskId: "not-a-convex-id",
    });
  });

  it("does not convert transient Task detail failures into validation errors", async () => {
    const handler = getHandler("/tasks/get", "GET");
    const ctx = createCtx();
    ctx.runQuery.mockRejectedValue(new Error("Convex temporarily unavailable"));

    await expect(
      handler(
        ctx,
        new Request("https://example.com/tasks/get?taskId=task1", {
          headers: { "x-api-key": "secret" },
        })
      )
    ).rejects.toThrow("Convex temporarily unavailable");
  });

  it("rejects invalid GET /tasks filters instead of returning all tasks", async () => {
    const handler = getHandler("/tasks", "GET");
    const ctx = createCtx();

    const response = await handler(
      ctx,
      new Request("https://example.com/tasks?status=typo", {
        headers: { "x-api-key": "secret" },
      })
    );

    expect(response.status).toBe(400);
    expect(ctx.runQuery).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toMatchObject({
      error: "Validation failed",
    });
  });

  it("rejects malformed JSON for CLI-supported task writes", async () => {
    const handler = getHandler("/tasks", "POST");
    const ctx = createCtx();

    const response = await handler(
      ctx,
      new Request("https://example.com/tasks", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": "secret",
        },
        body: "{broken",
      })
    );

    expect(response.status).toBe(400);
    expect(ctx.runMutation).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toEqual({
      error: "Request body must be valid JSON",
    });
  });

  it("rejects invalid payload for POST /tasks", async () => {
    const handler = getHandler("/tasks", "POST");
    const ctx = createCtx();

    const response = await handler(
      ctx,
      new Request("https://example.com/tasks", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": "secret",
        },
        body: JSON.stringify({}),
      })
    );

    expect(response.status).toBe(400);
    expect(ctx.runMutation).not.toHaveBeenCalled();
    const payload = await response.json();
    expect(payload.error).toBe("Validation failed");
  });

  it("applies defaults and calls addTask for valid POST /tasks", async () => {
    const handler = getHandler("/tasks", "POST");
    const ctx = createCtx();
    ctx.runMutation.mockResolvedValue({
      result: {
        taskId: "task_123",
        operationId: "op_task_123",
        undoAvailable: true,
      },
      replayed: false,
    });

    const response = await handler(
      ctx,
      new Request("https://example.com/tasks", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": "secret",
        },
        body: JSON.stringify({
          title: "Ship tests",
          deadline: "2026-04-09",
          time: "09:30",
        }),
      })
    );

    expect(ctx.runMutation).toHaveBeenCalledWith(internal.automationTools.addTask, {
      ownerTokenIdentifier: "admin-owner",
      idempotencyKey: undefined,
      title: "Ship tests",
      description: undefined,
      deadline: "2026-04-09",
      time: "09:30",
      source: "ai-agent",
      estimatedMinutes: undefined,
      tags: undefined,
      priority: undefined,
      operationGroupId: undefined,
    });
    await expect(response.json()).resolves.toEqual({
      taskId: "task_123",
      operationId: "op_task_123",
      undoAvailable: true,
      replayed: false,
    });
  });

  it("returns mutation error when POST /tasks/move fails", async () => {
    const handler = getHandler("/tasks/move", "POST");
    const ctx = createCtx();
    ctx.runMutation.mockRejectedValue(new Error("Cannot move task across locked date"));

    const response = await handler(
      ctx,
      new Request("https://example.com/tasks/move", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": "secret",
        },
        body: JSON.stringify({
          taskId: "task_abc",
          targetDate: "2026-04-10",
          operationGroupId: "group_1",
        }),
      })
    );

    expect(ctx.runMutation).toHaveBeenCalledWith(internal.automationTools.moveTask, {
      ownerTokenIdentifier: "admin-owner",
      idempotencyKey: undefined,
      taskId: "task_abc",
      targetDate: "2026-04-10",
      position: undefined,
      operationGroupId: "group_1",
    });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Cannot move task across locked date",
    });
  });

  it("accepts bearer automation credential for bounded task updates", async () => {
    const handler = getHandler("/tasks/update", "POST");
    const ctx = createCtx();
    mockCredentialQuery(ctx, writeCredential);
    ctx.runMutation.mockResolvedValueOnce({
        result: { success: true },
        replayed: false,
      });

    const response = await handler(
      ctx,
      new Request("https://example.com/tasks/update", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          authorization: "Bearer pravah_cred_demo",
          "Idempotency-Key": "task-update-123",
        },
        body: JSON.stringify({
          taskId: "task_abc",
          description: null,
          priority: "p1",
        }),
      })
    );

    expect(ctx.runQuery).toHaveBeenCalledWith(api.automation.resolveAutomationCredential, {
      credentialSecret: "pravah_cred_demo",
    });
    expect(ctx.runMutation).toHaveBeenCalledWith(internal.automationTools.updateTask, {
      ownerTokenIdentifier: "user-1",
      idempotencyKey: "task-update-123",
      taskId: "task_abc",
      description: null,
      priority: "p1",
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      replayed: false,
    });
  });

  it.each([
    ["/tasks", { title: "Rejected task" }],
    ["/tasks/complete", { taskId: "task_abc" }],
    ["/tasks/reopen", { taskId: "task_abc" }],
    ["/tasks/unschedule", { taskId: "task_abc" }],
  ])("returns a 400 domain error when POST %s fails", async (path, body) => {
    const handler = getHandler(path, "POST");
    const ctx = createCtx();
    ctx.runMutation.mockRejectedValue(new Error("Domain rejected request"));

    const response = await handler(
      ctx,
      new Request(`https://example.com${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": "secret",
        },
        body: JSON.stringify(body),
      })
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Domain rejected request",
    });
  });

  it("returns a 400 domain error when POST /tasks/update fails", async () => {
    const handler = getHandler("/tasks/update", "POST");
    const ctx = createCtx();
    mockCredentialQuery(ctx, writeCredential);
    ctx.runMutation.mockRejectedValueOnce(new Error("Domain rejected request"));

    const response = await handler(
      ctx,
      new Request("https://example.com/tasks/update", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          authorization: "Bearer pravah_cred_demo",
          "Idempotency-Key": "domain-error-123",
        },
        body: JSON.stringify({
          taskId: "task_abc",
          description: "Updated",
        }),
      })
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Domain rejected request",
    });
  });

  it("does not require API key for POST /google/token", async () => {
    if (env) {
      env.GOOGLE_OAUTH_CLIENT_ID = "";
    }
    const handler = getHandler("/google/token", "POST");
    const ctx = createCtx();

    const response = await handler(
      ctx,
      new Request("https://example.com/google/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: "auth-code",
          codeVerifier: "verifier",
          redirectUri: "https://app.example.com/auth/callback",
        }),
      })
    );

    expect(ctx.runQuery).not.toHaveBeenCalled();
    expect(ctx.runMutation).not.toHaveBeenCalled();
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error:
        "Google OAuth not configured (set GOOGLE_OAUTH_CLIENT_ID on Convex deployment).",
    });
  });

  describe("/google/token CORS", () => {
    const originalSiteUrl = env?.SITE_URL;
    const originalAllowed = env?.ALLOWED_CORS_ORIGINS;

    afterAll(() => {
      if (env) {
        env.SITE_URL = originalSiteUrl;
        env.ALLOWED_CORS_ORIGINS = originalAllowed;
      }
    });

    beforeEach(() => {
      if (env) {
        env.SITE_URL = "https://app.example.com";
        delete env.ALLOWED_CORS_ORIGINS;
      }
    });

    it("echoes allow-origin only for SITE_URL origin on preflight", async () => {
      const handler = getHandler("/google/token", "OPTIONS");
      const ctx = createCtx();
      const response = await handler(
        ctx,
        new Request("https://example.com/google/token", {
          method: "OPTIONS",
          headers: { origin: "https://app.example.com" },
        })
      );
      expect(response.status).toBe(204);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
        "https://app.example.com"
      );
    });

    it("omits allow-origin for disallowed origins", async () => {
      const handler = getHandler("/google/token", "OPTIONS");
      const ctx = createCtx();
      const response = await handler(
        ctx,
        new Request("https://example.com/google/token", {
          method: "OPTIONS",
          headers: { origin: "https://evil.example.com" },
        })
      );
      expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    });

    it("honours ALLOWED_CORS_ORIGINS extras", async () => {
      if (env) {
        env.ALLOWED_CORS_ORIGINS = "https://staging.example.com";
      }
      const handler = getHandler("/google/token", "OPTIONS");
      const ctx = createCtx();
      const response = await handler(
        ctx,
        new Request("https://example.com/google/token", {
          method: "OPTIONS",
          headers: { origin: "https://staging.example.com" },
        })
      );
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
        "https://staging.example.com"
      );
    });
  });

  describe("POST /automation/convex-token", () => {
    const SITE_URL = "https://combative-zebra-261.eu-west-1.convex.site";
    const post = (ctx: MockCtx) =>
      getHandler("/automation/convex-token", "POST")(
        ctx,
        new Request("https://example.com/automation/convex-token", {
          method: "POST",
          headers: { authorization: "Bearer pravah_cred_secret" },
        })
      );

    beforeEach(() => {
      mintOwnerConvexToken.mockClear();
      mintOwnerConvexToken.mockResolvedValue({
        token: "minted.jwt.token",
        expiresAt: 1_800_000_000_000,
      });
    });

    it("mints a short token for the credential's own subject", async () => {
      const ctx = createCtx();
      mockCredentialQuery(ctx, {
        ...readCredential,
        ownerTokenIdentifier: `${SITE_URL}|user_abc123`,
      });

      const response = await post(ctx);
      expect(response.status).toBe(200);
      const body = await response.json();

      expect(mintOwnerConvexToken).toHaveBeenCalledTimes(1);
      const [{ body: mintBody }] = mintOwnerConvexToken.mock.calls[0] as [
        { body: { subject: string; ttlSeconds: number } },
      ];
      expect(mintBody.subject).toBe("user_abc123");
      expect(mintBody.ttlSeconds).toBe(12 * 60 * 60);

      // The CLI needs the websocket url, not the http action url.
      expect(body).toMatchObject({
        token: "minted.jwt.token",
        convexUrl: "https://combative-zebra-261.eu-west-1.convex.cloud",
        siteUrl: SITE_URL,
        label: "Laptop",
        watchReadModel: 1,
        watchSourceParts: 1,
      });
      expect(ctx.runMutation).toHaveBeenCalledWith(internal.watchProjection.prepareForOwner, {
        owner: `${SITE_URL}|user_abc123`,
      });
      // The bearer secret must never be echoed back to the client.
      expect(JSON.stringify(body)).not.toContain("pravah_cred_secret");
    });

    it("refuses a credential whose issuer is a different deployment", async () => {
      const ctx = createCtx();
      mockCredentialQuery(ctx, {
        ...readCredential,
        ownerTokenIdentifier: "https://other-deployment.convex.site|user_abc123",
      });

      const response = await post(ctx);
      expect(response.status).toBe(409);
      expect(mintOwnerConvexToken).not.toHaveBeenCalled();
    });

    it("refuses an ownerTokenIdentifier that is not issuer|subject", async () => {
      const ctx = createCtx();
      mockCredentialQuery(ctx, readCredential);

      const response = await post(ctx);
      expect(response.status).toBe(409);
      expect(mintOwnerConvexToken).not.toHaveBeenCalled();
    });

    it("rejects an unauthenticated caller before minting", async () => {
      const ctx = createCtx();
      const response = await getHandler("/automation/convex-token", "POST")(
        ctx,
        new Request("https://example.com/automation/convex-token", { method: "POST" })
      );
      expect(response.status).toBe(401);
      expect(mintOwnerConvexToken).not.toHaveBeenCalled();
    });

    it("requires tasks:read on the credential", async () => {
      const ctx = createCtx();
      mockCredentialQuery(ctx, { ...readCredential, scopes: ["sync:read"] });

      const response = await post(ctx);
      expect(response.status).toBe(403);
      expect(mintOwnerConvexToken).not.toHaveBeenCalled();
    });
  });
});
