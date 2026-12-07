import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

interface MockCtx { runQuery: ReturnType<typeof vi.fn>; runMutation: ReturnType<typeof vi.fn>; runAction: ReturnType<typeof vi.fn>; }
interface RouteDef { path: string; method: string; handler: (ctx: MockCtx, request: Request) => Promise<Response>; }

const routeRegistry = vi.hoisted(() => [] as RouteDef[]);
const mintOwnerConvexToken = vi.hoisted(() => vi.fn(async () => ({ token: "minted.jwt.token", expiresAt: 1_800_000_000_000 })));

vi.mock("convex/server", () => ({ httpRouter: () => ({ route: (d: RouteDef) => { routeRegistry.push(d); } }) }));
vi.mock("../../convex/_generated/server", () => ({ query: <T>(d: T) => d, httpAction: (h: RouteDef["handler"]) => h }));
vi.mock("../../convex/googleAccounts", () => ({ handleGoogleLinkCallback: vi.fn(async () => new Response(null, { status: 302 })) }));
vi.mock("../../convex/_generated/api", () => ({
  components: { betterAuth: "betterAuth" },
  internal: {
    watchProjection: { prepareForOwner: "watchProjection.prepareForOwner" },
    automationTools: Object.fromEntries([
      "listTasks", "listTasksPage", "getTask", "listGoals", "listGoalTasks", "listGoalLinks",
      "updateGoal", "createGoal", "addTask", "moveTask", "updateTask", "completeTask", "reopenTask", "unscheduleTask",
    ].map((k) => [k, `automationTools.${k}`])),
    taskImages: {
      getUploadByProviderPublicId: "taskImages.getUploadByProviderPublicId",
      storeEagerNotification: "taskImages:storeEagerNotification",
      applyUploadVerification: "taskImages.applyUploadVerification",
    },
    taskImageOperations: { recordOperationalEvent: "taskImageOperations.recordOperationalEvent" },
  },
  api: {
    automation: {
      exchangeBootstrapToken: "automation.exchangeBootstrapToken",
      markCredentialUsed: "automation.markCredentialUsed",
      resolveAutomationCredential: "automation.resolveAutomationCredential",
    },
  },
}));
vi.mock("../../convex/auth", () => ({
  authComponent: { registerRoutes: () => undefined },
  createAuth: () => ({ api: { mintOwnerConvexToken } }),
}));

import "../../convex/http";
import { api, internal } from "../../convex/_generated/api";

const env = (globalThis as typeof globalThis & { process?: { env?: Record<string, string | undefined> } }).process?.env;
const savedEnv = { ...env };

const getHandler = (path: string, method: string) => {
  const r = routeRegistry.find((e) => e.path === path && e.method === method);
  if (!r) throw new Error(`Missing route ${method} ${path}`);
  return r.handler;
};
const createCtx = (): MockCtx => ({ runQuery: vi.fn(), runMutation: vi.fn(), runAction: vi.fn() });
const readCred = { credentialId: "cred_1", label: "Laptop", ownerTokenIdentifier: "user-1", scopes: ["tasks:read"], lastUsedAt: Date.now() as number | undefined };
const writeCred = { ...readCred, scopes: ["tasks:write"] };
const mockCred = (ctx: MockCtx, cred: typeof readCred, other?: unknown) => {
  ctx.runQuery.mockImplementation(async (ref: unknown) => (ref === api.automation.resolveAutomationCredential ? cred : other));
};
async function signCallback(rawBody: string, timestamp: number, secret: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${rawBody}${timestamp}${secret}`));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

beforeAll(() => {
  if (env) {
    env.CONVEX_HTTP_API_KEY = "secret";
    env.PRAVAH_HTTP_OWNER_TOKEN_IDENTIFIER = "admin-owner";
    env.CLOUDINARY_API_SECRET = "abcd";
    env.CONVEX_SITE_URL = "https://combative-zebra-261.eu-west-1.convex.site";
  }
});

beforeEach(() => {
  vi.clearAllMocks();
  if (env) {
    env.CONVEX_HTTP_API_KEY = "secret";
    env.PRAVAH_HTTP_OWNER_TOKEN_IDENTIFIER = "admin-owner";
    env.CONVEX_SITE_URL = "https://combative-zebra-261.eu-west-1.convex.site";
  }
});

afterAll(() => {
  if (!env) return;
  for (const k of ["CONVEX_HTTP_API_KEY", "PRAVAH_HTTP_OWNER_TOKEN_IDENTIFIER", "GOOGLE_OAUTH_CLIENT_ID", "CLOUDINARY_API_SECRET", "CONVEX_SITE_URL", "SITE_URL", "ALLOWED_CORS_ORIGINS"] as const) {
    if (savedEnv[k] === undefined) delete env[k];
    else env[k] = savedEnv[k];
  }
});

describe("http route handlers", () => {
  it("validates Cloudinary callback authority, acknowledges eager failures safely, and stores early eager payloads", async () => {
    const handler = getHandler("/cloudinary/task-image-callback", "POST");
    const ctx = createCtx();
    if (env) env.CONVEX_SITE_URL = "https://other-deployment.convex.site";
    expect((await handler(ctx, new Request("https://example.com/cloudinary/task-image-callback", { method: "POST", body: "{}" }))).status).toBe(503);

    if (env) env.CONVEX_SITE_URL = "https://combative-zebra-261.eu-west-1.convex.site";
    const ts = Math.floor(Date.now() / 1000);
    const failBody = JSON.stringify({ notification_type: "eager", status: "failed", public_id: "p/o", version: 123 });
    ctx.runQuery.mockResolvedValue({ ownerTokenIdentifier: "u1", uploadId: "u_1", publicId: "p/o", encodingClass: "jpeg", providerVersion: 123 });
    ctx.runMutation.mockImplementation(async (ref) => { if (ref === internal.taskImageOperations.recordOperationalEvent) throw new Error("down"); });
    const failRes = await handler(ctx, new Request("https://example.com/cloudinary/task-image-callback", {
      method: "POST", headers: { "x-cld-timestamp": String(ts), "x-cld-signature": await signCallback(failBody, ts, "abcd") }, body: failBody,
    }));
    expect(failRes.status).toBe(200);
    expect(ctx.runMutation).toHaveBeenCalledWith(internal.taskImages.applyUploadVerification, expect.objectContaining({ result: { status: "failed", failureCode: "normalization_failed" } }));

    ctx.runMutation.mockResolvedValue(undefined);
    const eager = [
      { transformation: "c_limit,h_640,w_640/cs_srgb,f_webp,q_auto:eco", format: "webp", width: 640, height: 480, bytes: 300_000 },
      { transformation: "c_limit,h_1600,w_1600/cs_srgb,f_webp,q_auto:good", format: "webp", width: 1600, height: 1200, bytes: 1_500_000 },
    ];
    const okBody = JSON.stringify({ notification_type: "eager", status: "complete", public_id: "p/o", version: 123, eager });
    const okRes = await handler(ctx, new Request("https://example.com/cloudinary/task-image-callback", {
      method: "POST", headers: { "x-cld-timestamp": String(ts), "x-cld-signature": await signCallback(okBody, ts, "abcd") }, body: okBody,
    }));
    expect(okRes.status).toBe(200);
    expect(ctx.runMutation).toHaveBeenCalledWith(internal.taskImages.storeEagerNotification, expect.objectContaining({ publicId: "p/o", eager }));
  });

  it("exchanges bootstrap tokens unauthenticated and enforces bearer scopes, usage windows, and idempotency keys", async () => {
    const exchangeCtx = createCtx();
    exchangeCtx.runMutation.mockResolvedValue({ credential: { secret: "pravah_cred_demo", label: "Laptop", scopes: ["tasks:read"], ownerTokenIdentifier: "user-1" } });
    const exRes = await getHandler("/automation/bootstrap/exchange", "POST")(exchangeCtx, new Request("https://example.com/automation/bootstrap/exchange", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ bootstrapToken: "pravah_bootstrap_demo" }),
    }));
    expect(exRes.status).toBe(200);
    await expect(exRes.json()).resolves.toMatchObject({ credential: { siteUrl: "https://example.com" } });

    expect((await getHandler("/tasks", "GET")(createCtx(), new Request("https://example.com/tasks"))).status).toBe(401);

    const staleCtx = createCtx();
    mockCred(staleCtx, { ...writeCred, lastUsedAt: undefined });
    staleCtx.runMutation.mockResolvedValueOnce({ ...writeCred, scopes: ["tasks:read"], needsUsageWrite: false });
    const droppedRes = await getHandler("/tasks/update", "POST")(staleCtx, new Request("https://example.com/tasks/update", {
      method: "POST", headers: { "Content-Type": "application/json", authorization: "Bearer pravah_cred_demo", "Idempotency-Key": "k1" }, body: JSON.stringify({ taskId: "t1", priority: "p1" }),
    }));
    expect(droppedRes.status).toBe(403);

    const readCtx = createCtx();
    mockCred(readCtx, readCred);
    expect((await getHandler("/tasks/complete", "POST")(readCtx, new Request("https://example.com/tasks/complete", {
      method: "POST", headers: { "Content-Type": "application/json", authorization: "Bearer pravah_cred_demo" }, body: JSON.stringify({ taskId: "t1" }),
    }))).status).toBe(403);

    const noIdemCtx = createCtx();
    mockCred(noIdemCtx, writeCred);
    expect((await getHandler("/tasks/complete", "POST")(noIdemCtx, new Request("https://example.com/tasks/complete", {
      method: "POST", headers: { "Content-Type": "application/json", authorization: "Bearer pravah_cred_demo" }, body: JSON.stringify({ taskId: "t1" }),
    }))).status).toBe(400);
  });

  it("handles bearer reads across tasks, goals, goal links, and paginated goal tasks", async () => {
    const ctx = createCtx();
    mockCred(ctx, readCred, []);
    expect((await getHandler("/tasks", "GET")(ctx, new Request("https://example.com/tasks?status=scheduled", { headers: { authorization: "Bearer pravah_cred_demo" } }))).status).toBe(200);
    expect(ctx.runQuery).toHaveBeenCalledWith(internal.automationTools.listTasks, { ownerTokenIdentifier: "user-1", date: undefined, status: "scheduled" });

    expect((await getHandler("/goals", "GET")(ctx, new Request("https://example.com/goals", { headers: { authorization: "Bearer pravah_cred_demo" } }))).status).toBe(200);
    expect((await getHandler("/goal-links", "GET")(ctx, new Request("https://example.com/goal-links", { headers: { authorization: "Bearer pravah_cred_demo" } }))).status).toBe(200);

    ctx.runQuery.mockImplementation(async (ref: unknown) => ref === api.automation.resolveAutomationCredential ? readCred : { tasks: [], links: {}, isDone: true, continueCursor: "end" });
    expect((await getHandler("/goals/tasks", "GET")(ctx, new Request("https://example.com/goals/tasks?goalId=g1&cursor=next", { headers: { authorization: "Bearer pravah_cred_demo" } }))).status).toBe(200);
    expect(ctx.runQuery).toHaveBeenCalledWith(internal.automationTools.listGoalTasks, { ownerTokenIdentifier: "user-1", goalClientId: "g1", paginationOpts: { cursor: "next", numItems: 100 } });
    expect((await getHandler("/goals/tasks", "GET")(ctx, new Request("https://example.com/goals/tasks?goalId=", { headers: { authorization: "Bearer pravah_cred_demo" } }))).status).toBe(400);
  });

  it("handles goals CRUD, nullable clears, stable vs generated clientIds, and undo ambiguity", async () => {
    const ctx = createCtx();
    mockCred(ctx, writeCred);
    ctx.runMutation.mockResolvedValueOnce({ updated: true });
    const updRes = await getHandler("/goals/update", "POST")(ctx, new Request("https://example.com/goals/update", {
      method: "POST", headers: { "Content-Type": "application/json", authorization: "Bearer pravah_cred_demo", "Idempotency-Key": "g-upd" },
      body: JSON.stringify({ goalId: "goal_1", description: null, deadline: null, priority: null }),
    }));
    expect(updRes.status).toBe(200);
    expect(ctx.runMutation).toHaveBeenCalledWith(internal.automationTools.updateGoal, expect.objectContaining({ goalClientId: "goal_1", description: null, deadline: null, priority: null }));

    ctx.runMutation.mockResolvedValueOnce({ result: { goalId: "goal_goal-c" }, replayed: false });
    await getHandler("/goals", "POST")(ctx, new Request("https://example.com/goals", {
      method: "POST", headers: { "Content-Type": "application/json", authorization: "Bearer pravah_cred_demo", "Idempotency-Key": "goal-c" }, body: JSON.stringify({ text: "Ship" }),
    }));
    expect(ctx.runMutation).toHaveBeenCalledWith(internal.automationTools.createGoal, expect.objectContaining({ clientId: "goal_goal-c" }));

    expect((await getHandler("/operations/undo", "POST")(ctx, new Request("https://example.com/operations/undo", {
      method: "POST", headers: { "Content-Type": "application/json", authorization: "Bearer pravah_cred_demo", "Idempotency-Key": "u1" }, body: JSON.stringify({ operationId: "o1", operationGroupId: "g1" }),
    }))).status).toBe(400);
  });

  it("validates query params, bounded task pages/goal links, task detail error mapping, and writes", async () => {
    const pageH = getHandler("/tasks/page", "GET");
    const ctx = createCtx();
    ctx.runQuery.mockResolvedValue({ page: [], isDone: false, continueCursor: "next" });
    expect((await pageH(ctx, new Request("https://example.com/tasks/page?status=active&limit=50&cursor=start", { headers: { "x-api-key": "secret" } }))).status).toBe(200);
    for (const q of ["limit=101", "limit=0", "limit=wat", "status=invalid", "before=bad"]) {
      expect((await pageH(ctx, new Request(`https://example.com/tasks/page?${q}`, { headers: { "x-api-key": "secret" } }))).status).toBe(400);
    }

    const linksH = getHandler("/goal-links", "GET");
    expect((await linksH(ctx, new Request("https://example.com/goal-links?taskIds=", { headers: { "x-api-key": "secret" } }))).status).toBe(200);
    expect((await linksH(ctx, new Request(`https://example.com/goal-links?taskIds=${Array(101).fill("id").join(",")}`, { headers: { "x-api-key": "secret" } }))).status).toBe(400);

    const getTaskH = getHandler("/tasks/get", "GET");
    ctx.runQuery.mockRejectedValueOnce(new Error("ArgumentValidationError"));
    expect((await getTaskH(ctx, new Request("https://example.com/tasks/get?taskId=bad", { headers: { "x-api-key": "secret" } }))).status).toBe(400);
    ctx.runQuery.mockRejectedValueOnce(new Error("Transient outage"));
    await expect(getTaskH(ctx, new Request("https://example.com/tasks/get?taskId=t1", { headers: { "x-api-key": "secret" } }))).rejects.toThrow("Transient outage");

    expect((await getHandler("/tasks", "GET")(ctx, new Request("https://example.com/tasks?status=typo", { headers: { "x-api-key": "secret" } }))).status).toBe(400);
    expect((await getHandler("/tasks", "POST")(ctx, new Request("https://example.com/tasks", { method: "POST", headers: { "Content-Type": "application/json", "x-api-key": "secret" }, body: "{broken" }))).status).toBe(400);

    ctx.runMutation.mockResolvedValue({ result: { taskId: "task_1", operationId: "op_1", undoAvailable: true }, replayed: false });
    const addRes = await getHandler("/tasks", "POST")(ctx, new Request("https://example.com/tasks", {
      method: "POST", headers: { "Content-Type": "application/json", "x-api-key": "secret" }, body: JSON.stringify({ title: "Ship tests", deadline: "2026-04-09", time: "09:30" }),
    }));
    expect(addRes.status).toBe(200);
    expect(ctx.runMutation).toHaveBeenCalledWith(internal.automationTools.addTask, expect.objectContaining({ source: "ai-agent", time: "09:30" }));
  });

  it.each([
    ["/tasks", { title: "Rejected task" }],
    ["/tasks/move", { taskId: "t1", targetDate: "2026-04-10" }],
    ["/tasks/complete", { taskId: "t1" }],
    ["/tasks/reopen", { taskId: "t1" }],
    ["/tasks/unschedule", { taskId: "t1" }],
    ["/tasks/update", { taskId: "t1", description: "Updated" }],
  ])("returns 400 domain error when POST %s fails", async (path, body) => {
    const ctx = createCtx();
    ctx.runMutation.mockRejectedValueOnce(new Error("Domain rejected request"));
    const res = await getHandler(path, "POST")(ctx, new Request(`https://example.com${path}`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-api-key": "secret" }, body: JSON.stringify(body),
    }));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Domain rejected request" });
  });

  it("handles /google/token unauthenticated config checks, CORS allowlist, and /automation/convex-token security guards", async () => {
    if (env) env.GOOGLE_OAUTH_CLIENT_ID = "";
    const tokRes = await getHandler("/google/token", "POST")(createCtx(), new Request("https://example.com/google/token", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "c", codeVerifier: "v", redirectUri: "https://app.example.com/cb" }),
    }));
    expect(tokRes.status).toBe(500);

    if (env) { env.SITE_URL = "https://app.example.com"; env.ALLOWED_CORS_ORIGINS = "https://staging.example.com"; }
    const optH = getHandler("/google/token", "OPTIONS");
    expect((await optH(createCtx(), new Request("https://example.com/google/token", { method: "OPTIONS", headers: { origin: "https://app.example.com" } }))).headers.get("Access-Control-Allow-Origin")).toBe("https://app.example.com");
    expect((await optH(createCtx(), new Request("https://example.com/google/token", { method: "OPTIONS", headers: { origin: "https://staging.example.com" } }))).headers.get("Access-Control-Allow-Origin")).toBe("https://staging.example.com");
    expect((await optH(createCtx(), new Request("https://example.com/google/token", { method: "OPTIONS", headers: { origin: "https://evil.example.com" } }))).headers.get("Access-Control-Allow-Origin")).toBeNull();

    const SITE_URL = "https://combative-zebra-261.eu-west-1.convex.site";
    const mintH = getHandler("/automation/convex-token", "POST");
    const post = (ctx: MockCtx) => mintH(ctx, new Request("https://example.com/automation/convex-token", { method: "POST", headers: { authorization: "Bearer pravah_cred_secret" } }));

    const ctxOk = createCtx();
    mockCred(ctxOk, { ...readCred, ownerTokenIdentifier: `${SITE_URL}|user_abc123` });
    const mintRes = await post(ctxOk);
    expect(mintRes.status).toBe(200);
    const body = await mintRes.json();
    expect(body).toMatchObject({ convexUrl: "https://combative-zebra-261.eu-west-1.convex.cloud", siteUrl: SITE_URL, watchReadModel: 1 });
    expect(JSON.stringify(body)).not.toContain("pravah_cred_secret");

    for (const [owner, scopes, expectedStatus] of [
      ["https://other-deployment.convex.site|u1", ["tasks:read"], 409],
      ["no-pipe-separator", ["tasks:read"], 409],
      [`${SITE_URL}|u1`, ["sync:read"], 403],
    ] as const) {
      const badCtx = createCtx();
      mockCred(badCtx, { ...readCred, ownerTokenIdentifier: owner, scopes: [...scopes] });
      expect((await post(badCtx)).status).toBe(expectedStatus);
      expect(mintOwnerConvexToken).toHaveBeenCalledTimes(1);
    }
    expect((await mintH(createCtx(), new Request("https://example.com/automation/convex-token", { method: "POST" }))).status).toBe(401);
  });
});
