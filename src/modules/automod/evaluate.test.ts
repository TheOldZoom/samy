import { describe, expect, test } from "bun:test";
import {
  evaluate,
  exemption,
  SpamWindows,
  type MessageInput,
} from "./evaluate";
import {
  emptyExceptions,
  highestCrossed,
  rule,
  type Detector,
  type Step,
} from "./model";

const input = (
  content: string,
  overrides: Partial<MessageInput> = {},
): MessageInput => ({
  id: "current",
  at: 10_000,
  channelId: "chat",
  content,
  attachments: 0,
  stickers: 0,
  ...overrides,
});

describe("AutoMod detectors", () => {
  const cases: {
    detector: Detector;
    message: MessageInput;
    other: MessageInput;
  }[] = [
    {
      detector: { kind: "mentions", count: 2 },
      message: input("<@123456789012345> <@&123456789012345>"),
      other: input("<@123456789012345> <@!123456789012345>"),
    },
    {
      detector: { kind: "invite" },
      message: input("<https://discord.gg/example>"),
      other: input("fake-discord.gg/example"),
    },
    {
      detector: { kind: "domainAllow", domains: ["example.com"] },
      message: input("https://example.com.evil.test"),
      other: input("https://sub.example.com/path"),
    },
    {
      detector: { kind: "domainBlock", domains: ["example.com"] },
      message: input("https://sub.example.com/path"),
      other: input("https://other-example.com"),
    },
    {
      detector: { kind: "words", words: ["bad example"] },
      message: input("A BAD example!"),
      other: input("bad examples"),
    },
    {
      detector: { kind: "words", words: ["sp*m*"] },
      message: input("A spooommy post"),
      other: input("sp m"),
    },
    {
      detector: { kind: "words", words: ["sp*m*"] },
      message: input("spm"),
      other: input("aspm"),
    },
    {
      detector: { kind: "words", words: ["example\\*"] },
      message: input("example*"),
      other: input("examples"),
    },
    {
      detector: { kind: "regex", patterns: ["^a+b$"] },
      message: input("aaab"),
      other: input("aaac"),
    },
    {
      detector: { kind: "caps", percent: 75, minimum: 4 },
      message: input("ÉÉÉê 123"),
      other: input("ÉÉ ê 123"),
    },
    {
      detector: { kind: "emoji", count: 3 },
      message: input("👩‍👩‍👧‍👦 🇨🇷 <:custom:123456789012345>"),
      other: input("👩‍👩‍👧‍👦 👍🏽"),
    },
    {
      detector: { kind: "repeat", count: 4 },
      message: input("Yyyyy"),
      other: input("a   a"),
    },
    {
      detector: { kind: "zalgo", count: 3 },
      message: input("a\u0301\u0302\u0303"),
      other: input("Éa"),
    },
    {
      detector: { kind: "attachments", count: 2 },
      message: input("", { attachments: 3 }),
      other: input("", { attachments: 2 }),
    },
    {
      detector: { kind: "stickers", count: 1 },
      message: input("", { stickers: 2 }),
      other: input("", { stickers: 1 }),
    },
    {
      detector: {
        kind: "keyword",
        words: ["*ham*"],
        patterns: [],
        allow: ["champion"],
      },
      message: input("shambles"),
      other: input("champion"),
    },
    {
      detector: { kind: "mentionSpam", count: 1, raidProtection: false },
      message: input("", { mentions: 2 }),
      other: input("", { mentions: 1 }),
    },
  ];

  for (const [index, { detector, message, other }] of cases.entries()) {
    test(`${detector.kind} matches its sample and rejects a near miss (${index})`, () => {
      expect(evaluate(detector, message)).toBeString();
      expect(evaluate(detector, other)).toBeNull();
    });
  }

  test("native proprietary detectors leave the decision to Discord", () => {
    expect(evaluate({ kind: "discordSpam" }, input("sample"))).toBeNull();
    expect(
      evaluate({ kind: "preset", presets: [1], allow: [] }, input("sample")),
    ).toBeNull();
  });

  test("rate windows respect scope and expiry", () => {
    const recent = [
      input("first", { id: "previous", channelId: "other", at: 9_500 }),
    ];
    const detector = {
      kind: "rate",
      count: 2,
      seconds: 1,
      scope: "server",
    } as const;
    expect(evaluate(detector, input("current"), recent)).toBeString();
    expect(
      evaluate({ ...detector, scope: "channel" }, input("current"), recent),
    ).toBeNull();
    expect(
      evaluate(detector, input("current", { at: 10_501 }), recent),
    ).toBeNull();
  });

  test("content edits update duplicate detection without creating a new sample", () => {
    const windows = new SpamWindows();
    const first = input("initial", { id: "first", at: 9000 });
    windows.observe("server:member", first, false);
    windows.observe(
      "server:member",
      { ...first, at: 9400, content: "  test MESSAGE" },
      true,
    );
    const next = input("test message");
    const recent = windows.observe("server:member", next, false);
    expect(recent).toHaveLength(1);
    expect(
      evaluate(
        { kind: "duplicate", count: 2, seconds: 1, scope: "server" },
        next,
        recent,
      ),
    ).toBeString();
    expect(
      evaluate(
        { kind: "duplicate", count: 2, seconds: 1, scope: "server" },
        next,
        [],
      ),
    ).toBeNull();
  });

  test("global, role, user, thread-parent, and privileged exemptions are visible", () => {
    const subject = {
      userId: "member",
      roleIds: ["role"],
      channelId: "thread",
      parentId: "parent",
    };
    expect(
      exemption(subject, emptyExceptions, {
        ...emptyExceptions,
        channels: ["parent"],
      }),
    ).toBe("Exempt parent channel");
    expect(exemption(subject, { ...emptyExceptions, roles: ["role"] })).toBe(
      "Exempt role",
    );
    expect(exemption(subject, { ...emptyExceptions, users: ["member"] })).toBe(
      "Exempt user",
    );
    expect(
      exemption(
        { ...subject, protectedReason: "Server owner" },
        emptyExceptions,
      ),
    ).toBe("Server owner");
  });

  test("invalid regex and direct severe actions are rejected", () => {
    const result = rule.safeParse({
      name: "Test",
      enabled: false,
      engine: "samy",
      weight: 1,
      detector: { kind: "regex", patterns: ["(a)\\1"] },
      action: { kind: "ban" },
    });
    expect(result.success).toBe(false);
  });

  test("only the highest newly crossed eligible step applies", () => {
    const steps: Step[] = [
      { id: "warn", threshold: 3, action: { kind: "warn", dm: false } },
      {
        id: "kick",
        threshold: 5,
        action: { kind: "kick", dm: false },
        approvedBy: "admin",
      },
      { id: "ban", threshold: 7, action: { kind: "ban", dm: false } },
    ];
    expect(highestCrossed(steps, 2, 8, false)?.id).toBe("kick");
    expect(highestCrossed(steps, 2, 8, true)?.id).toBe("warn");
    expect(highestCrossed(steps, 5, 8, false)).toBeUndefined();
    expect(highestCrossed(steps, 2, 3, false)?.id).toBe("warn");
  });
});
