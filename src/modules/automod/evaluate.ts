import { createHash } from "node:crypto";
import { RE2JS } from "re2js";
import type { Detector, Exceptions } from "./model";

export type Observation = {
  id: string;
  content: string;
  at: number;
  channelId: string;
  parentId?: string | null;
};
type WindowEntry = Omit<Observation, "content"> & { fingerprint: string };
export type MessageInput = Observation & {
  attachments: number;
  stickers: number;
  mentions?: number;
  everyone?: boolean;
};

const cache = new Map<string, RE2JS>();
function regexMatches(pattern: string, content: string) {
  let compiled = cache.get(pattern);
  if (!compiled) {
    compiled = RE2JS.compile(pattern);
    if (cache.size >= 128) cache.delete(cache.keys().next().value!);
    cache.set(pattern, compiled);
  }
  return compiled.matcher(content).find();
}

const normalize = (value: string) => value.normalize("NFKC").toLowerCase();
const identical = (value: string) =>
  normalize(value).trim().replace(/\s+/g, " ");
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const fingerprint = (value: string) => {
  const normalized = identical(value);
  return normalized && createHash("sha256").update(normalized).digest("base64");
};

const word = (value: string, term: string) => {
  const pattern = term
    .split(/(\\\*|\*+)/)
    .map((part) =>
      part === "\\*" ? "\\*" : part.startsWith("*") ? "[^\\s]*" : escape(part),
    )
    .join("");
  return regexMatches(
    `(?:^|[^\\p{L}\\p{N}_])${pattern}(?:$|[^\\p{L}\\p{N}_])`,
    value,
  );
};
const discordWord = (value: string, term: string) => {
  const pattern = normalize(term);
  const prefix = pattern.startsWith("*");
  const suffix = pattern.endsWith("*");
  const literal = pattern.slice(prefix ? 1 : 0, suffix ? -1 : undefined);
  return (
    literal.length > 0 &&
    new RegExp(
      `${prefix ? "" : "(?:^|\\s)"}${escape(literal)}${suffix ? "" : "(?=$|\\s)"}`,
      "u",
    ).test(value)
  );
};

const hostname = (url: string) => {
  try {
    return new URL(url.includes("://") ? url : `https://${url}`).hostname
      .toLowerCase()
      .replace(/\.$/, "");
  } catch {
    return "";
  }
};
const urls =
  /(?:https?:\/\/[^\s<>]+|(?<![\p{L}\p{N}_@.-])(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}]{2,63}(?=[^\p{L}\p{N}_-]|$)(?:[/:?#][^\s<>]*)?)/giu;

export function exemption(
  input: {
    userId?: string;
    roleIds: string[];
    channelId?: string;
    parentId?: string | null;
    protectedReason?: string;
  },
  ...lists: Exceptions[]
) {
  if (input.protectedReason) return input.protectedReason;
  for (const list of lists) {
    if (input.userId && list.users.includes(input.userId)) return "Exempt user";
    if (input.roleIds.some((id) => list.roles.includes(id)))
      return "Exempt role";
    if (input.channelId && list.channels.includes(input.channelId))
      return "Exempt channel";
    if (input.parentId && list.channels.includes(input.parentId))
      return "Exempt parent channel";
  }
  return null;
}

export function evaluate(
  detector: Detector,
  input: MessageInput,
  previous: (Observation | WindowEntry)[] = [],
) {
  const { content } = input;
  const normalized = normalize(content);
  switch (detector.kind) {
    case "rate":
    case "duplicate": {
      const same = detector.kind === "duplicate" ? fingerprint(content) : "";
      const count =
        1 +
        previous.filter(
          (entry) =>
            entry.id !== input.id &&
            input.at >= entry.at &&
            input.at - entry.at <= detector.seconds * 1000 &&
            (detector.scope === "server" ||
              input.channelId === entry.channelId) &&
            (detector.kind === "rate" ||
              (same &&
                ("fingerprint" in entry
                  ? entry.fingerprint
                  : fingerprint(entry.content)) === same)),
        ).length;
      return count >= detector.count
        ? `${count} ${detector.kind === "rate" ? "messages" : "matching messages"} in ${detector.seconds}s`
        : null;
    }
    case "mentions":
    case "mentionSpam": {
      const count =
        input.mentions ??
        new Set(
          [...content.matchAll(/<@([!&]?)(\d{15,22})>/g)].map(
            (match) => `${match[1] === "&" ? "&" : ""}${match[2]}`,
          ),
        ).size;
      const massMention =
        detector.kind === "mentions" &&
        (input.everyone ??
          /(^|[^\\\p{L}\p{N}_])@(everyone|here)\b/iu.test(content));
      return massMention
        ? "Mass mention"
        : (
              detector.kind === "mentions"
                ? count >= detector.count
                : count > detector.count
            )
          ? `${count} unique mentions`
          : null;
    }
    case "invite":
      return /(?:^|[^\p{L}\p{N}_.-])(?:https?:\/\/)?(?:www\.)?(?:discord\.gg\/|discord(?:app)?\.com\/invite\/)[\w-]+/iu.test(
        normalized,
      )
        ? "Discord invite link"
        : null;
    case "domainAllow":
    case "domainBlock": {
      const domains = detector.domains.map(hostname);
      for (const link of content.matchAll(urls)) {
        const host = hostname(link[0]);
        if (!host) continue;
        const listed = domains.some(
          (domain) => host === domain || host.endsWith(`.${domain}`),
        );
        if (listed === (detector.kind === "domainBlock"))
          return `Domain ${host}`;
      }
      return null;
    }
    case "words": {
      const found = detector.words.find((term) =>
        word(normalized, normalize(term)),
      );
      return found ? `Banned word or phrase: ${found}` : null;
    }
    case "keyword": {
      if (detector.allow.some((term) => discordWord(normalized, term)))
        return null;
      const found = detector.words.find((term) =>
        discordWord(normalized, term),
      );
      if (found) return `Keyword: ${found}`;
      const pattern = detector.patterns.find((pattern) =>
        regexMatches(pattern, content),
      );
      return pattern ? `Expression: ${pattern}` : null;
    }
    case "regex": {
      const pattern = detector.patterns.find((pattern) =>
        regexMatches(pattern, content),
      );
      return pattern ? `Expression: ${pattern}` : null;
    }
    case "caps": {
      const lower = (content.match(/\p{Ll}/gu) ?? []).length;
      const upper = (content.match(/[\p{Lu}\p{Lt}]/gu) ?? []).length;
      const total = lower + upper;
      return total >= detector.minimum &&
        upper * 100 >= total * detector.percent
        ? `${Math.round((upper * 100) / total)}% uppercase across ${total} letters`
        : null;
    }
    case "emoji": {
      const segmenter = new Intl.Segmenter();
      const custom = /<a?:\w+:\d{15,22}>/g;
      let count = [...content.matchAll(custom)].length;
      for (const { segment } of segmenter.segment(
        content.replace(custom, ""),
      )) {
        if (
          /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(
            segment,
          )
        )
          count++;
      }
      return count >= detector.count ? `${count} emoji` : null;
    }
    case "repeat":
    case "zalgo": {
      let run = 0;
      let prior = "";
      for (const char of detector.kind === "zalgo"
        ? content.normalize("NFD")
        : normalized) {
        run =
          detector.kind === "zalgo"
            ? /\p{M}/u.test(char)
              ? run + 1
              : 0
            : /\s/u.test(char)
              ? 0
              : char === prior
                ? run + 1
                : 1;
        if (run >= detector.count)
          return `${run} consecutive ${detector.kind === "repeat" ? "repeated characters" : "combining marks"}`;
        prior = char;
      }
      return null;
    }
    case "attachments":
    case "stickers":
      return input[detector.kind] > detector.count
        ? `${input[detector.kind]} ${detector.kind}`
        : null;
    case "discordSpam":
    case "preset":
      return null;
  }
}

export class SpamWindows {
  private readonly members = new Map<string, WindowEntry[]>();

  observe(key: string, current: Observation, edited: boolean) {
    const recent = (this.members.get(key) ?? []).filter(
      (entry) => current.at - entry.at <= 120_000,
    );
    const previous = recent.filter((entry) => entry.id !== current.id);
    const original = recent.find((entry) => entry.id === current.id);
    if (original || !edited)
      previous.push({
        id: current.id,
        channelId: current.channelId,
        parentId: current.parentId,
        fingerprint: fingerprint(current.content),
        at: original?.at ?? current.at,
      });
    this.members.delete(key);
    if (this.members.size >= 5000)
      this.members.delete(this.members.keys().next().value!);
    this.members.set(key, previous.slice(-50));
    return recent;
  }

  prune(now = Date.now()) {
    for (const [key, entries] of this.members)
      if (!entries.some((entry) => now - entry.at <= 120_000))
        this.members.delete(key);
  }
}
