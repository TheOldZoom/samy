import { z } from "zod";
import {
  boundedJson,
  isSelfHosted,
  isGnuFm,
  MusicError,
  musicResult,
  providerTimeoutMs,
  type Connection,
  type MusicExtra,
  type MusicItem,
  type MusicOperation,
  type Provider,
} from "./protocol";

import { readProvider } from "./providers";

const envelope = z.object({ data: musicResult });
const errors: Record<number, string> = {
  400: "Check your music connection settings",
  403: "The provider denied access. Check your username and API key",
  404: "The account or provider endpoint was not found",
  422: "The provider did not return supported music data. Check the server URL",
  429: "The provider is rate limiting requests. Try again later",
  502: "The music provider is unavailable",
  504: "The music provider timed out",
};

const extraProperties = {
  "artist.plays": ["artistCount"],
  "album.plays": ["albumCount"],
  "track.plays": ["count"],
  "listener.plays": ["totalCount"],
  album: ["album"],
  duration: ["durationSeconds"],
  "track.link": ["trackUrl", "recordingMbid"],
  "track.mbid": ["recordingMbid"],
  artwork: ["artwork"],
} as const satisfies Record<MusicExtra, readonly (keyof MusicItem)[]>;

export function missingExtras(
  provider: Provider,
  item: MusicItem,
  fields: MusicExtra[],
) {
  return fields.filter((field) => {
    const supported =
      provider === "koito" ||
      provider === "lastfm" ||
      isGnuFm(provider) ||
      (provider === "statsfm" &&
        (field === "listener.plays" ||
          (field === "track.plays" && item.statsfm?.track) ||
          (field === "artist.plays" && item.statsfm?.artist) ||
          (field === "album.plays" && item.statsfm?.album))) ||
      (field === "listener.plays" &&
        (provider === "listenbrainz" ||
          provider === "custom-listenbrainz" ||
          provider === "maloja"));
    return (
      supported &&
      extraProperties[field].every((key) => item[key] === undefined)
    );
  });
}

export async function enrichPlayback(
  connection: Connection,
  item: MusicItem,
  requested: MusicExtra[],
): Promise<MusicItem> {
  const fields = missingExtras(connection.provider, item, requested);
  if (!fields.length) return item;
  const { title, artist, album, koito, statsfm } = item;
  try {
    const {
      items: [details],
    } = await musicRequest(connection, {
      operation: "details",
      fields,
      track: { title, artist, album, koito, statsfm },
    });
    if (!details) return item;
    const values = fields
      .flatMap((field) => extraProperties[field])
      .filter((key) => item[key] === undefined && details[key] !== undefined)
      .map((key) => [key, details[key]]);
    return { ...item, ...Object.fromEntries(values) };
  } catch (error) {
    if (!(error instanceof MusicError)) throw error;
    return item;
  }
}

export async function musicRequest(
  connection: Connection,
  request: MusicOperation,
) {
  if (!isSelfHosted(connection.provider))
    return readProvider(connection, request, false);
  const secret = process.env.MUSIC_RELAY_SECRET;
  const unavailable = new MusicError(503, "The music relay is unavailable");
  if (!secret || secret.length < 32) throw unavailable;
  try {
    const relay = new URL(process.env.MUSIC_RELAY_URL ?? "");
    if (
      relay.protocol !== "https:" ||
      relay.username ||
      relay.password ||
      relay.search ||
      relay.hash
    )
      throw unavailable;
    const response = await fetch(new URL("/v1/music", relay), {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ connection, request }),
      signal: AbortSignal.timeout(
        providerTimeoutMs(connection.provider) + 2000,
      ),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      const error = errors[response.status];
      throw error ? new MusicError(response.status, error) : unavailable;
    }
    const result = envelope.safeParse(await boundedJson(response, 64 * 1024));
    if (!result.success) throw unavailable;
    return result.data.data;
  } catch (error) {
    throw error instanceof MusicError ? error : unavailable;
  }
}
