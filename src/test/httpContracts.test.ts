import { describe, expect, it } from "vitest";
import {
  bulkRescheduleSchema, createTaskSchema, googleCalendarImportSchema, googleTokenExchangeSchema,
  requireApiKeyAuth, reviewQueueListSchema, taskListSchema, updateTaskSchema,
} from "../../convex/httpContracts";

describe("httpContracts", () => {
  it.each([
    [undefined, 500, { error: "Server configuration error: API key not configured" }],
    ["secret-other", 401, { error: "Unauthorized" }],
    ["secret", null, null],
  ] as const)("enforces API key gate (%s)", async (envKey, status, body) => {
    const res = requireApiKeyAuth({ request: new Request("https://example.com/tasks", { headers: { "x-api-key": "secret" } }), envKey });
    if (status === null) expect(res).toBeNull();
    else {
      expect(res?.status).toBe(status);
      await expect(res?.json()).resolves.toEqual(body);
    }
  });

  it("validates task create/update/list/bulk/calendar/token/review payloads", () => {
    expect(createTaskSchema.parse({ title: "  Write docs  " })).toMatchObject({ title: "Write docs", source: "ai-agent" });
    expect(createTaskSchema.safeParse({ title: "Timed", deadline: "2026-04-09", time: "09:30" }).success).toBe(true);
    for (const bad of [{ title: "   " }, { title: "D", deadline: "2026/04/09" }, { title: "T", deadline: "2026-04-09", time: "9:30" }, { title: "NoDate", time: "09:30" }]) {
      expect(createTaskSchema.safeParse(bad).success).toBe(false);
    }

    expect(updateTaskSchema.parse({ taskId: "t1", description: null, deadline: null, time: null, estimatedMinutes: null, tags: null, priority: null }))
      .toMatchObject({ taskId: "t1", deadline: null, time: null });
    expect(updateTaskSchema.safeParse({ taskId: "t1", deadline: null, time: "09:30" }).success).toBe(false);

    expect(googleTokenExchangeSchema.safeParse({ code: "a", codeVerifier: "v", redirectUri: "bad" }).success).toBe(false);
    expect(googleTokenExchangeSchema.safeParse({ code: "a", codeVerifier: "v", redirectUri: "https://app.example.com/cb" }).success).toBe(true);
    expect(reviewQueueListSchema.parse({ limit: "25" }).limit).toBe(25);
    expect(taskListSchema.safeParse({ status: "typo" }).success).toBe(false);
    expect(bulkRescheduleSchema.safeParse({ taskIds: [], targetDate: "2026-04-09" }).success).toBe(false);
    expect(googleCalendarImportSchema.parse({ accessToken: "t", calendarIds: ["primary"], fullResync: true })).toMatchObject({ fullResync: true });
  });
});
