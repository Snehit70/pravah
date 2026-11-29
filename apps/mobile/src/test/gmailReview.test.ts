import { describe, expect, it } from "vitest";
import {
  buildApproveArgs,
  choiceDate,
  defaultChoice,
  describeApproveResult,
  describeScanResult,
  gmailAccountCount,
  lastRunLabel,
  parseReviewPayload,
  reviewChoices,
  reviewLink,
  reviewSnippet,
  scanLabel,
  senderName,
} from "../lib/gmailReview";

// Thursday, Jan 10 2030, local time.
const NOW = new Date(2030, 0, 10, 9, 0);

const DESCRIPTION =
  "From Alice <alice@example.com>\nhttps://mail.google.com/mail/?authuser=me%40example.com#all/t1\n\nCan you send the report";

describe("review payload", () => {
  it("reads the sender and reasons, and survives older rows", () => {
    expect(
      parseReviewPayload(JSON.stringify({ from: "Alice <alice@example.com>", reasons: ["Mentions \"due\"", 4] }))
    ).toEqual({ from: "Alice <alice@example.com>", reasons: ['Mentions "due"'] });
    expect(parseReviewPayload(undefined)).toEqual({ reasons: [] });
    expect(parseReviewPayload("not json")).toEqual({ reasons: [] });
  });

  it("shortens senders to a name", () => {
    expect(senderName("Alice Smith <alice@example.com>")).toBe("Alice Smith");
    expect(senderName('"Smith, Alice" <alice@example.com>')).toBe("Smith, Alice");
    expect(senderName("alice@example.com")).toBe("alice@example.com");
  });

  it("splits the description into snippet and Gmail link", () => {
    expect(reviewSnippet(DESCRIPTION)).toBe("Can you send the report");
    expect(reviewLink(DESCRIPTION)).toBe("https://mail.google.com/mail/?authuser=me%40example.com#all/t1");
    expect(reviewSnippet("Plain note from the old sync")).toBe("Plain note from the old sync");
    expect(reviewSnippet(undefined)).toBeUndefined();
  });
});

describe("date choices", () => {
  it("puts the suggested date first when no other chip covers it", () => {
    const item = { deadline: "2030-01-15" };
    expect(reviewChoices(item, NOW).map((choice) => choice.label)).toEqual([
      "Jan 15",
      "Today",
      "Tomorrow",
      "Later, Sat",
      "Inbox",
    ]);
    expect(defaultChoice(item, NOW)).toBe("suggested");
    expect(choiceDate(item, undefined, NOW)).toBe("2030-01-15");
  });

  it("selects the matching chip when the suggestion is tomorrow", () => {
    const item = { deadline: "2030-01-11" };
    expect(reviewChoices(item, NOW)).toHaveLength(4);
    expect(defaultChoice(item, NOW)).toBe("tomorrow");
  });

  it("prefers a date picked earlier over the deadline", () => {
    expect(choiceDate({ scheduledDate: "2030-01-12", deadline: "2030-01-15" }, undefined, NOW)).toBe("2030-01-12");
  });

  it("defaults to the Inbox without a suggestion", () => {
    expect(defaultChoice({}, NOW)).toBe("inbox");
    expect(choiceDate({}, undefined, NOW)).toBeNull();
    expect(choiceDate({}, "today", NOW)).toBe("2030-01-10");
  });

  it("builds one approve request from each row's chip", () => {
    const items = [
      { _id: "r1", title: "Report", deadline: "2030-01-15" },
      { _id: "r2", title: "Contract" },
    ];
    expect(buildApproveArgs(items, { r1: "inbox" }, "key", NOW)).toEqual({
      idempotencyKey: "key",
      approve: [
        { reviewId: "r1", deadline: null },
        { reviewId: "r2", deadline: null },
      ],
      reject: [],
    });
    expect(buildApproveArgs(items, {}, "key", NOW).approve[0]).toEqual({ reviewId: "r1", deadline: "2030-01-15" });
  });
});

describe("messages", () => {
  it("describes a scan", () => {
    expect(describeScanResult({ added: 2, expired: 0, accountErrors: [] })).toBe("Found 2 emails to review.");
    expect(describeScanResult({ added: 1, expired: 0, accountErrors: [] })).toBe("Found 1 email to review.");
    expect(
      describeScanResult({
        added: 0,
        expired: 1,
        accountErrors: [
          { email: "a@example.com", kind: "reconnect" },
          { email: "b@example.com", kind: "error" },
        ],
      })
    ).toBe("No new mail to review. Reconnect a@example.com. Could not read b@example.com.");
  });

  it("describes what approving added", () => {
    expect(describeApproveResult({ timelineCount: 1, inboxCount: 0 })).toBe("Added 1 task to Timeline.");
    expect(describeApproveResult({ timelineCount: 0, inboxCount: 2 })).toBe("Added 2 tasks to Inbox.");
    expect(describeApproveResult({ timelineCount: 2, inboxCount: 1 })).toBe("Added 3: 2 on Timeline, 1 in Inbox.");
    expect(describeApproveResult({ timelineCount: 0, inboxCount: 0 })).toBe("Nothing new was added.");
  });

  it("says when mail was last scanned", () => {
    const now = Date.UTC(2030, 0, 10, 12);
    expect(scanLabel(undefined, now)).toBeUndefined();
    expect(scanLabel(now - 20_000, now)).toBe("Scanned just now");
    expect(scanLabel(now - 5 * 60_000, now)).toBe("Scanned 5 min ago");
    expect(scanLabel(now - 3 * 3600_000, now)).toBe("Scanned 3 hours ago");
    expect(scanLabel(now - 2 * 86400_000, now)).toBe("Scanned 2 days ago");
  });

  it("labels the last calendar import the same way", () => {
    const now = Date.UTC(2030, 0, 10, 12);
    expect(lastRunLabel("Imported", undefined, now)).toBeUndefined();
    expect(lastRunLabel("Imported", now - 60 * 60_000, now)).toBe("Imported 1 hour ago");
  });

  it("counts active accounts with Gmail access", () => {
    expect(
      gmailAccountCount([
        { capabilities: ["gmail"], status: "active" },
        { capabilities: ["calendar"], status: "active" },
        { capabilities: ["gmail"], status: "needs_reconnect" },
      ])
    ).toBe(1);
  });
});
