import { z } from "zod";

export const providers = {
  lastfm: "Last.fm",
  librefm: "Libre.fm",
  "custom-librefm": "Self-hosted Libre.fm (GNU FM)",
  listenbrainz: "ListenBrainz",
  "custom-listenbrainz": "Self-hosted ListenBrainz",
  koito: "Koito",
  maloja: "Maloja",
  statsfm: "stats.fm",
} as const;

export const providerSchema = z.enum([
  "lastfm",
  "librefm",
  "custom-librefm",
  "listenbrainz",
  "custom-listenbrainz",
  "koito",
  "maloja",
  "statsfm",
]);
export const rankingSchema = z.enum(["artists", "albums", "tracks"]);
export type Provider = z.infer<typeof providerSchema>;
export type Ranking = z.infer<typeof rankingSchema>;

const officialBases: Partial<Record<Provider, string>> = {
  lastfm: "https://ws.audioscrobbler.com",
  librefm: "https://libre.fm",
  listenbrainz: "https://api.listenbrainz.org",
  statsfm: "https://api.stats.fm/api/v1",
};

export function isSelfHosted(provider: Provider) {
  return !Object.hasOwn(officialBases, provider);
}

export function isGnuFm(provider: Provider) {
  return provider === "librefm" || provider === "custom-librefm";
}

export function providerTimeoutMs(provider: Provider) {
  return isGnuFm(provider) ? 18_000 : 8_000;
}

export function normalizeBase(provider: Provider, input: string) {
  if (officialBases[provider]) return officialBases[provider];
  try {
    const url = new URL(input);
    const labels = url.hostname.split(".");
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      labels.length < 2 ||
      !/[a-z]/i.test(labels.at(-1) ?? "") ||
      !labels.every((label) =>
        /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
      ) ||
      /\.(?:local|localhost|internal|lan|home|test|invalid|example|onion|arpa)$/i.test(
        url.hostname,
      ) ||
      !/^\/(?:[a-z0-9._~-]+\/)*[a-z0-9._~-]*$/i.test(url.pathname)
    )
      return;
    let path = url.pathname.replace(/\/$/, "");
    if (provider === "koito" || provider === "maloja") {
      path = path.replace(
        /\/apis\/(?:listenbrainz(?:\/1)?|web\/v1|mlj_1)$/,
        "",
      );
    } else if (provider === "custom-librefm") {
      path = path.replace(/\/2\.0$/, "");
    } else {
      path = path.replace(/\/1$/, "");
    }
    return url.origin + path;
  } catch {
    return;
  }
}

export const connectionInput = z
  .object({
    provider: providerSchema,
    base: z.string().trim().max(300).default(""),
    account: z
      .string()
      .trim()
      .max(100)
      .default("")
      .refine(
        (value) =>
          !/[\x00-\x1f\x7f/\\?#%]/.test(value) &&
          value !== "." &&
          value !== "..",
        "Enter a valid account name",
      ),
    key: z
      .string()
      .trim()
      .max(512)
      .default("")
      .refine((value) => /^[\x21-\x7e]*$/.test(value), "Enter a valid API key"),
  })
  .transform((input, ctx) => {
    const base = normalizeBase(input.provider, input.base);
    if (!base) {
      ctx.addIssue({
        code: "custom",
        message: "Enter a public HTTPS server URL on port 443",
      });
      return z.NEVER;
    }
    const instance = input.provider === "koito" || input.provider === "maloja";
    const account = instance ? "" : input.account;
    if (input.provider === "lastfm" && (!account || !input.key)) {
      ctx.addIssue({
        code: "custom",
        message: "Enter your Last.fm username and API key",
      });
      return z.NEVER;
    }
    if (isGnuFm(input.provider) && !account) {
      ctx.addIssue({ code: "custom", message: "Enter your Libre.fm username" });
      return z.NEVER;
    }
    if (input.provider === "statsfm" && !account) {
      ctx.addIssue({ code: "custom", message: "Enter your stats.fm username" });
      return z.NEVER;
    }
    if (!instance && !account && !input.key) {
      ctx.addIssue({
        code: "custom",
        message: "Enter a username or API token",
      });
      return z.NEVER;
    }
    return { ...input, base, account };
  });
export type Connection = z.output<typeof connectionInput>;

export const statsFmId = z.string().regex(/^\d{1,20}$/);
export const MUSIC_RECENT_LIMIT = 20;

const detailsTrack = z.object({
  title: z.string().min(1).max(300),
  artist: z.string().max(300).optional(),
  album: z.string().max(300).optional(),
  koito: z
    .object({
      track: z.number().int().positive().optional(),
      artist: z.number().int().positive().optional(),
      album: z.number().int().positive().optional(),
    })
    .optional(),
  statsfm: z
    .object({
      track: statsFmId.optional(),
      artist: statsFmId.optional(),
      album: statsFmId.optional(),
    })
    .optional(),
});

export const musicExtra = z.enum([
  "artist.plays",
  "album.plays",
  "track.plays",
  "listener.plays",
  "album",
  "duration",
  "track.link",
  "track.mbid",
  "artwork",
]);
export type MusicExtra = z.infer<typeof musicExtra>;

export const musicOperation = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("validate") }),
  z.object({ operation: z.literal("now") }),
  z.object({ operation: z.literal("recent"), artwork: z.boolean().optional() }),
  z.object({ operation: z.literal("top"), ranking: rankingSchema }),
  z.object({
    operation: z.literal("details"),
    track: detailsTrack,
    fields: z.array(musicExtra).min(1).max(musicExtra.options.length),
  }),
]);
export type MusicOperation = z.infer<typeof musicOperation>;

export const musicItem = detailsTrack.extend({
  timestamp: z.number().int().nonnegative().max(253402300799).optional(),
  count: z.number().int().nonnegative().optional(),
  artistCount: z.number().int().nonnegative().optional(),
  albumCount: z.number().int().nonnegative().optional(),
  totalCount: z.number().int().nonnegative().optional(),
  playing: z.boolean().optional(),
  artwork: z.string().max(2048).optional(),
  trackUrl: z
    .string()
    .max(2048)
    .regex(/^https:\/\/[^\s<>]+$/i)
    .optional(),
  recordingMbid: z.uuid().optional(),
  durationSeconds: z.number().int().nonnegative().optional(),
});
export type MusicItem = z.infer<typeof musicItem>;

export const musicResult = z.object({
  account: z.string().max(300).optional(),
  items: z.array(musicItem).max(MUSIC_RECENT_LIMIT),
  pending: z.boolean().optional(),
});
export type MusicResult = z.infer<typeof musicResult>;

export class MusicError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function boundedJson(message: Request | Response, limit: number) {
  if (!message.body) throw new Error("Missing JSON body");
  const reader = message.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let json = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        void reader.cancel().catch(() => {});
        throw new Error("JSON response is too large");
      }
      json += decoder.decode(value, { stream: true });
    }
    return JSON.parse(json + decoder.decode()) as unknown;
  } finally {
    reader.releaseLock();
  }
}
