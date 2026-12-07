import { describe, expect, it, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import {
  exchangeBootstrapToken, issueBootstrapToken, listCredentials, markCredentialUsed,
  resolveAutomationCredential, revokeCredential,
} from "../../convex/automation";
import { callHandler, createAuthedCtx, createMemoryDb } from "./convexDbStub";

const makeFirstDb = (firstDoc: Record<string, unknown> | null, patchDoc?: Record<string, unknown>) => ({
  query: vi.fn().mockReturnValue({ withIndex: vi.fn().mockReturnValue({ first: vi.fn().mockResolvedValue(firstDoc) }) }),
  get: vi.fn().mockResolvedValue(firstDoc),
  patch: vi.fn(async (_id: string, p: Record<string, unknown>) => Object.assign(patchDoc ?? firstDoc ?? {}, p)),
  insert: vi.fn().mockResolvedValueOnce("cred_1").mockResolvedValueOnce("audit_1"),
});

describe("automation credential handlers", () => {
  it("issues normalized bootstrap tokens, validates labels/scopes, and omits hashes on list", async () => {
    const db = createMemoryDb();
    const ctx = createAuthedCtx(db);
    const issued = await callHandler<{ bootstrapToken: string; label: string; scopes: string[] }>(issueBootstrapToken, ctx, {
      label: "  Codex local  ", scopes: ["tasks:read", "tasks:write", "tasks:read"], ttlMinutes: 10,
    });
    expect(issued.bootstrapToken).toMatch(/^pravah_bootstrap_/);
    expect(issued).toMatchObject({ label: "Codex local", scopes: ["tasks:read", "tasks:write"] });
    expect(db.insert).toHaveBeenCalledTimes(2);

    db.insert.mockClear();
    for (const [args, msg] of [
      [{ label: "   ", scopes: ["tasks:read"] }, "Credential label is required"],
      [{ label: "Codex", scopes: [] }, "At least one automation scope is required"],
      [{ label: "x".repeat(101), scopes: ["tasks:read"] }, "Credential label must be at most 100 characters"],
    ] as const) {
      await expect(callHandler(issueBootstrapToken, ctx, args)).rejects.toThrow(msg);
    }
    expect(db.insert).not.toHaveBeenCalled();

    const listDb = createMemoryDb();
    await listDb.insert("automationCredentials", {
      ownerTokenIdentifier: "user-1", label: "Laptop", credentialHash: "secret-hash",
      credentialPreview: "pravah_cred_abcd...", scopes: ["tasks:read"], status: "active", createdAt: 10, updatedAt: 10,
    });
    const list = await callHandler<Array<Record<string, unknown>>>(listCredentials, createAuthedCtx(listDb));
    expect(list[0]).toMatchObject({ label: "Laptop", credentialPreview: "pravah_cred_abcd..." });
    expect(list[0]).not.toHaveProperty("credentialHash");
  });

  it("exchanges active bootstrap tokens without auth, marks used, and revokes owned credentials", async () => {
    const bootstrapDoc = {
      _id: "boot_1" as Id<"automationBootstrapTokens">, ownerTokenIdentifier: "user-1",
      label: "Laptop", scopes: ["tasks:read"], status: "active", expiresAt: Date.now() + 60_000,
    };
    const db = makeFirstDb(bootstrapDoc);
    const ex = await callHandler<{ credentialId: string; credential: { secret: string } }>(
      exchangeBootstrapToken,
      { db, auth: { getUserIdentity: vi.fn().mockResolvedValue(null) } },
      { bootstrapToken: "pravah_bootstrap_demo" },
    );
    expect(ex.credentialId).toBe("cred_1");
    expect(ex.credential.secret).toMatch(/^pravah_cred_/);
    expect(db.patch).toHaveBeenCalledWith("boot_1", expect.objectContaining({ status: "used", exchangedCredentialId: "cred_1" }));

    const credDb = makeFirstDb({ _id: "cred_1" as Id<"automationCredentials">, ownerTokenIdentifier: "user-1", label: "Laptop", status: "active" });
    await expect(callHandler(revokeCredential, createAuthedCtx(credDb), { credentialId: "cred_1" })).resolves.toEqual({ revoked: true });
    expect(credDb.patch).toHaveBeenCalledWith("cred_1", expect.objectContaining({ status: "revoked" }));
  });

  it("resolves credentials read-only and throttles usage timestamp updates", async () => {
    const staleDb = makeFirstDb({ _id: "cred_1", ownerTokenIdentifier: "user-1", label: "Laptop", scopes: ["tasks:read"], status: "active" });
    const ctx = createAuthedCtx(staleDb);
    const stale = await callHandler<{ lastUsedAt?: number }>(resolveAutomationCredential, ctx, { credentialSecret: "pravah_cred_demo" });
    expect(stale?.lastUsedAt).toBeUndefined();
    expect(stale).not.toHaveProperty("needsUsageWrite");

    const used = await callHandler<Record<string, unknown>>(markCredentialUsed, ctx, { credentialSecret: "pravah_cred_demo" });
    expect(used).toMatchObject({ label: "Laptop", ownerTokenIdentifier: "user-1", scopes: ["tasks:read"] });
    expect(staleDb.patch).toHaveBeenCalledWith("cred_1", expect.objectContaining({ lastUsedAt: expect.any(Number) }));

    const warmDb = makeFirstDb({ _id: "cred_1", ownerTokenIdentifier: "user-1", label: "Laptop", scopes: ["tasks:read"], status: "active", lastUsedAt: Date.now() });
    await callHandler(markCredentialUsed, createAuthedCtx(warmDb), { credentialSecret: "pravah_cred_demo" });
    expect(warmDb.patch).not.toHaveBeenCalled();
    expect(warmDb.insert).not.toHaveBeenCalled();
  });
});
