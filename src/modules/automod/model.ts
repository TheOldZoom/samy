import { z } from "zod";
import { RE2JS } from "re2js";

export const snowflake = z.string().regex(/^\d{15,22}$/);
const integer = (min: number, max: number) =>
  z.number().int().min(min).max(max);
const list = (count: number, length: number) =>
  z.array(z.string().trim().min(1).max(length)).min(1).max(count);
const domainList = list(100, 253).refine(
  (items) =>
    items.every((item) => {
      try {
        const url = new URL(`https://${item}`);
        return /^[\p{L}\p{N}.-]+$/u.test(item) && url.hostname.includes(".");
      } catch {
        return false;
      }
    }),
  "Enter bare domain names",
);

const regex = z
  .string()
  .min(1)
  .max(260)
  .refine((pattern) => {
    try {
      RE2JS.compile(pattern);
      return true;
    } catch {
      return false;
    }
  }, "Use a valid RE2 expression");

export const maxRules = 50;

export const nativeKinds = [
  "keyword",
  "discordSpam",
  "preset",
  "mentionSpam",
] as const;
export const detector = z.discriminatedUnion("kind", [
  z.object({
    kind: z.enum(["rate", "duplicate"]),
    count: integer(2, 50),
    seconds: integer(1, 120),
    scope: z.enum(["server", "channel"]),
  }),
  z.object({ kind: z.literal("mentions"), count: integer(1, 100) }),
  z.object({ kind: z.literal("invite") }),
  z.object({
    kind: z.enum(["domainAllow", "domainBlock"]),
    domains: domainList,
  }),
  z.object({
    kind: z.literal("words"),
    words: list(100, 100).refine(
      (words) => words.every((word) => !/^\*+$/.test(word)),
      "A wildcard needs a word or phrase",
    ),
  }),
  z.object({
    kind: z.literal("regex"),
    patterns: z.array(regex).min(1).max(10),
  }),
  z.object({
    kind: z.literal("caps"),
    percent: integer(1, 100),
    minimum: integer(1, 2000),
  }),
  z.object({
    kind: z.enum(["emoji", "repeat", "zalgo"]),
    count: integer(1, 2000),
  }),
  z.object({
    kind: z.enum(["attachments", "stickers"]),
    count: integer(0, 20),
  }),
  z
    .object({
      kind: z.literal("keyword"),
      words: z.array(z.string().trim().min(1).max(60)).max(1000),
      patterns: z.array(regex).max(10),
      allow: z.array(z.string().trim().min(1).max(60)).max(100),
    })
    .refine(
      (value) => value.words.length + value.patterns.length > 0,
      "Add a keyword or regex",
    ),
  z.object({ kind: z.literal("discordSpam") }),
  z.object({
    kind: z.literal("preset"),
    presets: z.array(integer(1, 3)).min(1).max(3),
    allow: z.array(z.string().trim().min(1).max(60)).max(1000),
  }),
  z.object({
    kind: z.literal("mentionSpam"),
    count: integer(1, 50),
    raidProtection: z.boolean(),
  }),
]);

export const action = z
  .object({
    kind: z.enum(["log", "delete", "warn", "timeout", "kick", "ban", "jail"]),
    seconds: integer(1, 2419200).optional(),
    dm: z.boolean().default(false),
  })
  .refine(
    (value) => value.kind !== "timeout" || value.seconds !== undefined,
    "Enter a timeout duration",
  );

export const exceptions = z.object({
  users: z.array(snowflake).max(100).default([]),
  roles: z.array(snowflake).max(100).default([]),
  channels: z.array(snowflake).max(100).default([]),
});
export const emptyExceptions = { users: [], roles: [], channels: [] };

export const rule = z
  .object({
    name: z.string().trim().min(1).max(100),
    enabled: z.boolean(),
    engine: z.enum(["samy", "discord"]),
    detector,
    action,
    weight: integer(0, 100),
    native: z
      .object({
        block: z.boolean(),
        blockMessage: z.string().max(150).default(""),
        timeoutSeconds: integer(1, 2419200).optional(),
      })
      .optional(),
  })
  .superRefine((value, ctx) => {
    if (severe(value.action))
      ctx.addIssue({
        code: "custom",
        message:
          "Configure automatic kick, ban, and jail as administrator-approved escalation steps",
      });
    const native = nativeKinds.some((kind) => kind === value.detector.kind);
    if (native !== (value.engine === "discord"))
      ctx.addIssue({
        code: "custom",
        message: "Choose a detector supported by the selected engine",
      });
    if (
      value.engine === "discord" &&
      !value.native?.block &&
      !value.native?.timeoutSeconds
    )
      ctx.addIssue({
        code: "custom",
        message: "Select a Discord block or timeout",
      });
    if (
      value.native?.timeoutSeconds &&
      !["keyword", "mentionSpam"].includes(value.detector.kind)
    )
      ctx.addIssue({
        code: "custom",
        message: "This Discord detector cannot time out members",
      });
  });

export const escalation = z.object({
  id: z.uuid(),
  threshold: integer(1, 10000),
  action,
});

export const sample = z.object({
  content: z.string().max(4000),
  userId: snowflake.optional(),
  channelId: snowflake.optional(),
  attachments: integer(0, 20).default(0),
  stickers: integer(0, 20).default(0),
  previous: z
    .array(
      z.object({ content: z.string().max(4000), secondsAgo: integer(0, 120) }),
    )
    .max(49)
    .default([]),
});

export type Detector = z.infer<typeof detector>;
export type Action = z.infer<typeof action>;
export type Exceptions = z.infer<typeof exceptions>;
export type Rule = z.infer<typeof rule>;
export type Step = z.infer<typeof escalation> & {
  approvedBy?: string;
  approvedAt?: string;
};
export type Sample = z.infer<typeof sample>;
export type Match = {
  ruleId: string;
  name: string;
  reason: string;
  weight: number;
  action: Action;
  engine: "samy" | "discord" | "external";
  revision?: number;
};
export type NativeAction = {
  ruleId: string;
  kind: "block" | "alert" | "timeout" | "interaction-block";
  seconds?: number;
};
export const severe = (action: Action) =>
  ["kick", "ban", "jail"].includes(action.kind);
export const severity: Record<Action["kind"], number> = {
  log: 0,
  delete: 1,
  warn: 2,
  timeout: 3,
  jail: 4,
  kick: 5,
  ban: 6,
};
export const retentionMs = 90 * 24 * 60 * 60 * 1000;
export const observationMs = 3000;
export const dayMs = 86400000;

export function highestCrossed(
  steps: Step[],
  before: number,
  after: number,
  ambiguous: boolean,
) {
  return steps
    .filter(
      (step) =>
        step.threshold > before &&
        step.threshold <= after &&
        (!severe(step.action) || (step.approvedBy && !ambiguous)),
    )
    .sort((a, b) => b.threshold - a.threshold)[0];
}
