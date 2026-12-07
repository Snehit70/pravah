import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { parseArgs } from "../../packages/cli/src/args";
import { resolveCliHttpUrl, resolveStoredCredentialSiteUrl } from "../../packages/cli/src/liveClient";

const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const entry = resolve(repoRoot, "packages/cli/src/pravah.ts");
const testHome = mkdtempSync(join(tmpdir(), "pravah-cli-home-"));
afterAll(() => rmSync(testHome, { recursive: true, force: true }));

function run(args: string[]) {
  return spawnSync("bun", ["run", entry, ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, HOME: testHome, XDG_CONFIG_HOME: join(testHome, ".config"), XDG_STATE_HOME: join(testHome, ".local", "state"), PRAVAH_CLI_MOCK: "1" },
  });
}

describe("Pravah CLI", () => {
  it("parses positional args after -- and resolves HTTP endpoints", () => {
    expect(parseArgs(["tasks", "add", "--deadline", "2026-08-29", "--json", "--", "--review notes"])).toEqual({
      positionals: ["tasks", "add", "--review notes"],
      options: { deadline: "2026-08-29", json: true },
    });
    expect(resolveCliHttpUrl({ CONVEX_SELF_HOSTED_SITE_URL: "https://actions.example.com/" })).toBe("https://actions.example.com");
    expect(resolveCliHttpUrl({})).toBe("https://combative-zebra-261.eu-west-1.convex.site");
    expect(resolveStoredCredentialSiteUrl("https://befitting-swan-125.eu-west-1.convex.site")).toBe("https://combative-zebra-261.eu-west-1.convex.site");
  });

  it("emits human output by default and structured JSON envelopes/errors with --json", () => {
    const human = run(["tasks", "list"]);
    expect(human.status).toBe(0);
    expect(human.stdout).toContain("Overdue");
    expect(human.stdout).not.toContain('"ok"');

    const missing = run(["tasks", "show", "missing", "--json"]);
    expect(missing.status).toBe(1);
    expect(JSON.parse(missing.stdout).error.code).toBe("not_found");

    const invalidUndo = run(["operations", "undo", "op_1", "--group", "batch", "--json"]);
    expect(invalidUndo.status).toBe(1);
    expect(JSON.parse(invalidUndo.stdout).error.code).toBe("invalid_option");
  });

  it("supports confirm-gated removal, goal linking dry-run, and compact agent context", () => {
    expect(run(["tasks", "remove", "Draft CLI contract", "--json"]).status).toBe(1);
    const removed = run(["tasks", "remove", "Draft CLI contract", "--confirm"]);
    expect(removed.status).toBe(0);
    expect(removed.stdout).toContain("Undo: pravah operations undo");

    const linked = JSON.parse(run(["tasks", "link", "Draft CLI contract", "--goal", "Planning", "--dry-run", "--json"]).stdout);
    expect(linked).toMatchObject({ ok: true, data: { action: "tasks.link", goal: { id: "goal_1" } } });

    const ctx = JSON.parse(run(["agent", "context", "--json"]).stdout).data;
    expect(ctx).toMatchObject({ overdue: { tasks: expect.any(Array) }, todayTasks: { tasks: expect.any(Array) }, inbox: { count: expect.any(Number) } });
    expect(ctx.reviewQueueSummary).toBeUndefined();
  });

  it("publishes v2 capabilities without legacy sync commands and logs out locally", () => {
    const commands = JSON.parse(run(["capabilities", "--json"]).stdout).data.commands.map((c: { command: string }) => c.command);
    expect(commands).toEqual(expect.arrayContaining(["tasks show", "tasks link", "goals remove", "operations undo", "doctor"]));
    expect(commands).not.toContain("sync status");
    expect(JSON.parse(run(["auth", "logout", "--json"]).stdout).data).toEqual({ loggedOut: true, localOnly: true });
  });
});
