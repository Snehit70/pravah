import { describe, expect, it } from "vitest";
import {
  candidateFromMessage,
  cleanSubject,
  decodeEntities,
  gmailExternalKey,
  isBulk,
  messageText,
  scoreMessage,
  stripHtml,
  stripQuoted,
  type GmailMessage,
} from "../../convex/gmailScanModel";

// 2030-01-10 is a Thursday.
const BASE = {
  timeZone: "Asia/Kolkata",
  today: "2030-01-10",
  messageAt: Date.parse("2030-01-10T10:00:00+05:30"),
};

function encode(text: string): string {
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function message(input: {
  subject: string;
  body?: string;
  html?: string;
  from?: string;
  to?: string;
  headers?: Record<string, string>;
}): GmailMessage {
  const headers = [
    { name: "Subject", value: input.subject },
    { name: "From", value: input.from ?? "Alice <alice@example.com>" },
    { name: "To", value: input.to ?? "me@example.com" },
    ...Object.entries(input.headers ?? {}).map(([name, value]) => ({ name, value })),
  ];
  const parts = [
    ...(input.body !== undefined ? [{ mimeType: "text/plain", body: { data: encode(input.body) } }] : []),
    ...(input.html !== undefined ? [{ mimeType: "text/html", body: { data: encode(input.html) } }] : []),
  ];
  return {
    id: "m1",
    threadId: "t1",
    snippet: "Can you send the report &amp; slides",
    internalDate: String(BASE.messageAt),
    payload: { mimeType: "multipart/alternative", headers, parts },
  };
}

const CONTEXT = { accountEmail: "me@example.com", timeZone: BASE.timeZone, today: BASE.today };

describe("scoreMessage", () => {
  it("takes a date with a deadline word right before it", () => {
    expect(
      scoreMessage({ ...BASE, subject: "Report", body: "Can you send the report by Friday?", bulk: false, sentDirectly: true })
    ).toEqual({ deadline: "2030-01-11", reasons: ['"by Friday" → Fri, Jan 11', "Sent directly to you"] });
  });

  it("keeps mailing-list mail with a date and labels it", () => {
    expect(
      scoreMessage({ ...BASE, subject: "Weekly digest", body: "Your library books are due Friday.", bulk: true, sentDirectly: false })
    ).toEqual({ deadline: "2030-01-11", reasons: ['"due Friday" → Fri, Jan 11', "From a mailing list"] });
    expect(
      scoreMessage({ ...BASE, subject: "Your invoice is ready", body: "Payment due January 15.", bulk: true, sentDirectly: false })
    ).toEqual({ deadline: "2030-01-15", reasons: ['"due January 15" → Tue, Jan 15', "From a mailing list"] });
  });

  it("reads numeric dates day-first and skips loose matches like 'the Week'", () => {
    expect(
      scoreMessage({
        ...BASE,
        subject: "Machine Learning Practice - Week 8 Deadline Reminder",
        body: "The deadline for the Week 8 Graded Assignment is 12/01/2030 23:59 Hrs.",
        bulk: true,
        sentDirectly: false,
      })
    ).toEqual({
      deadline: "2030-01-12",
      reasons: ['"12/01/2030" → Sat, Jan 12', 'Mentions "deadline"', "From a mailing list"],
    });
  });

  it("prefers a date next to a deadline word over an earlier plain date", () => {
    expect(
      scoreMessage({ ...BASE, subject: "Plans", body: "Lunch on Friday. Submit by Jan 20.", bulk: false, sentDirectly: true })
    ).toEqual({ deadline: "2030-01-20", reasons: ['"by Jan 20" → Sun, Jan 20', "Sent directly to you"] });
  });

  it("reads a deadline from the subject", () => {
    expect(
      scoreMessage({ ...BASE, subject: "RSVP by Jan 20", body: "Hope you can come.", bulk: false, sentDirectly: false })
    ).toEqual({ deadline: "2030-01-20", reasons: ['"by Jan 20" → Sun, Jan 20'] });
  });

  it("takes a direct request without a date", () => {
    expect(
      scoreMessage({ ...BASE, subject: "Contract", body: "Please sign the attached contract.", bulk: false, sentDirectly: true })
    ).toEqual({ reasons: ['Asks: "please sign"', "Sent directly to you"] });
  });

  it("takes a date without a deadline word, but skips dates too far out", () => {
    expect(
      scoreMessage({ ...BASE, subject: "Lunch", body: "See you on Friday!", bulk: false, sentDirectly: true })
    ).toEqual({ deadline: "2030-01-11", reasons: ['"on Friday" → Fri, Jan 11', "Sent directly to you"] });
    expect(
      scoreMessage({ ...BASE, subject: "Report", body: "Submit by June 30.", bulk: false, sentDirectly: true })
    ).toBeNull();
  });

  it("takes a request sent to a list too", () => {
    expect(
      scoreMessage({ ...BASE, subject: "Contract", body: "Please sign the attached contract.", bulk: false, sentDirectly: false })
    ).toEqual({ reasons: ['Asks: "please sign"'] });
  });
});

describe("message text", () => {
  it("drops quoted replies", () => {
    expect(
      stripQuoted("Thanks!\n\nOn Mon, Jan 7, 2030 at 9:00 AM Alice <a@x.com> wrote:\n> Can you send the report by Friday?")
    ).toBe("Thanks!");
    expect(stripQuoted("Sure.\n-----Original Message-----\nSubmit by Friday")).toBe("Sure.");
    expect(stripQuoted("Done\n> due Friday\nThanks")).toBe("Done\nThanks");
  });

  it("strips HTML, styles, and quoted blocks", () => {
    expect(
      stripHtml("<p>Hello&nbsp;there</p><style>x{}</style><blockquote>old by Friday</blockquote><div>Bye &amp; thanks</div>")
    ).toBe("Hello there\n\nBye & thanks\n");
  });

  it("decodes numeric entities and leaves out-of-range ones alone", () => {
    expect(decodeEntities("&#65;&#x42;&amp;")).toBe("AB&");
    expect(decodeEntities("bad &#x110000; and &#99999999999;")).toBe("bad &#x110000; and &#99999999999;");
  });

  it("prefers the plain-text part and falls back to HTML", () => {
    expect(messageText(message({ subject: "x", body: "plain", html: "<p>html</p>" }))).toBe("plain");
    expect(messageText(message({ subject: "x", html: "<p>only html</p>" })).trim()).toBe("only html");
  });

  it("cleans reply prefixes and list tags from subjects", () => {
    expect(cleanSubject("Re: Fwd: [team] Quarterly report")).toBe("Quarterly report");
    expect(cleanSubject("  ")).toBe("(No subject)");
  });

  it("detects bulk mail", () => {
    expect(isBulk(message({ subject: "x", headers: { "List-Unsubscribe": "<mailto:u@x.com>" } }))).toBe(true);
    expect(isBulk(message({ subject: "x", from: "GitHub <noreply@github.com>" }))).toBe(true);
    expect(isBulk(message({ subject: "x" }))).toBe(false);
  });
});

describe("candidateFromMessage", () => {
  it("ignores a deadline someone else wrote in a quoted reply", () => {
    const quoted = message({
      subject: "Re: Report",
      to: "team@example.com",
      body: "Thanks!\n\nOn Mon, Jan 7, 2030 at 9:00 AM Bob <b@x.com> wrote:\n> Can you send the report by Friday?",
    });
    expect(candidateFromMessage(quoted, CONTEXT)).toBeNull();
  });

  it("builds a review row with the sender, a Gmail link, and the snippet", () => {
    const candidate = candidateFromMessage(
      message({ subject: "Re: Report", body: "Can you send the report by Friday?" }),
      CONTEXT
    );
    expect(candidate).toEqual({
      title: "Report",
      deadline: "2030-01-11",
      from: "Alice <alice@example.com>",
      reasons: ['"by Friday" → Fri, Jan 11', "Sent directly to you"],
      description:
        "From Alice <alice@example.com>\nhttps://mail.google.com/mail/?authuser=me%40example.com#all/t1\n\nCan you send the report & slides",
    });
  });

  it("keys review rows by account and thread", () => {
    expect(gmailExternalKey("sub-a", "t1")).toBe("gmail:sub-a:t1");
  });
});
