import { z } from "zod";
import {
  boundedJson,
  isGnuFm,
  isSelfHosted,
  normalizeBase,
  providerTimeoutMs,
  MUSIC_RECENT_LIMIT as RECENT,
  MusicError,
  statsFmId,
  type Connection,
  type MusicExtra,
  type MusicItem,
  type MusicOperation,
  type MusicResult,
  type Ranking,
} from "./protocol";

const TOP = 10;
const MAX_JSON_BYTES = 1024 * 1024;
const RELAY_IP = "2a06:98c0:3600::103";
const text = z
  .string()
  .trim()
  .min(1)
  .transform((value) => value.slice(0, 300));
const count = z
  .union([z.number(), z.string().regex(/^\d+$/)])
  .transform(Number)
  .pipe(z.number().int().nonnegative());
const unix = count.pipe(z.number().max(253402300799));
const shortText = z
  .string()
  .transform((value) => value.trim().slice(0, 300) || undefined);
const tokenResult = z.object({
  valid: z.boolean(),
  user_name: text.optional(),
});

function read<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    console.warn(
      {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      "music provider returned an unsupported response",
    );
    throw new MusicError(422, "The provider returned an unsupported response");
  }
  return parsed.data;
}

const providerError = z.object({
  error: z.union([
    count,
    z.object({ code: count }).transform((value) => value.code),
  ]),
});
const authErrors = new Set([4, 9, 10, 26]);
const lastFmProRequired =
  "Last.fm requires a Pro subscription on the account that owns this API key";
function audioscrobblerError(data: unknown, name: string) {
  const error = providerError.safeParse(data);
  if (!error.success) return;
  if (name === "Last.fm" && error.data.error === 33) {
    console.warn(
      { provider: name, errorCode: error.data.error },
      "last.fm pro subscription required",
    );
    throw new MusicError(403, lastFmProRequired);
  }
  if (authErrors.has(error.data.error)) {
    console.warn(
      { provider: name, errorCode: error.data.error },
      "music provider rejected the API key",
    );
    throw new MusicError(403, `${name} rejected the API key`);
  }
  if (error.data.error === 29) {
    console.warn(
      { provider: name, errorCode: error.data.error },
      "music provider rate limiting",
    );
    throw new MusicError(429, `${name} is rate limiting requests`);
  }
  if (error.data.error === 6 || error.data.error === 7) {
    console.warn(
      { provider: name, errorCode: error.data.error },
      "music provider account not found",
    );
    throw new MusicError(404, `${name} could not find that account`);
  }
  if (error.data.error === 3) {
    console.warn(
      { provider: name, errorCode: error.data.error },
      "music provider does not support that list",
    );
    throw new MusicError(422, `This ${name} server does not support that list`);
  }
  console.warn(
    { provider: name, errorCode: error.data.error },
    "music provider temporarily unavailable",
  );
  throw new MusicError(502, `${name} is temporarily unavailable`);
}

type ProviderGet = (
  path: string,
  query?: Record<string, string>,
  allowMissing?: boolean,
) => Promise<unknown>;

async function optionalMetadata<T>(
  request: Promise<unknown>,
  schema: z.ZodType<T>,
): Promise<T | undefined> {
  const parsed = schema.safeParse(await request.catch(() => undefined));
  return parsed.success ? parsed.data : undefined;
}

export function relayHeaders(accept: string) {
  return new Headers({
    Accept: accept,
    "CF-Connecting-IP": RELAY_IP,
    "X-Real-IP": RELAY_IP,
    "X-Forwarded-For": RELAY_IP,
  });
}

export async function readProvider(
  connection: Connection,
  operation: MusicOperation,
  relay: boolean,
  artworkLink?: (base: string, path: string) => Promise<string | undefined>,
): Promise<MusicResult> {
  if (relay !== isSelfHosted(connection.provider))
    throw new MusicError(400, "Invalid provider route");
  const base = normalizeBase(connection.provider, connection.base);
  if (!base) throw new MusicError(400, "Invalid provider address");
  const gnu = isGnuFm(connection.provider);
  const signal = AbortSignal.timeout(providerTimeoutMs(connection.provider));
  const get = async (
    path: string,
    query?: Record<string, string>,
    allowMissing = false,
    requestSignal = signal,
  ) => {
    const url = new URL(base + path);
    url.search = new URLSearchParams(query).toString();
    const headers = relay
      ? relayHeaders("application/json")
      : new Headers({ Accept: "application/json" });
    if (connection.provider === "lastfm" || gnu) {
      if (connection.key || gnu)
        url.searchParams.set(
          "api_key",
          connection.key || "00000000000000000000000000000000",
        );
    } else if (connection.key && connection.provider !== "statsfm") {
      headers.set("Authorization", `Token ${connection.key}`);
    }
    let response: Response;
    try {
      response = await fetch(url, {
        headers,
        redirect: "manual",
        cache: "no-store",
        signal: requestSignal,
      });
    } catch {
      if (requestSignal.aborted) {
        console.warn(
          {
            provider: connection.provider,
            operation: operation.operation,
          },
          "music provider request timed out",
        );
        throw new MusicError(504, "The music provider timed out");
      }
      console.warn(
        {
          provider: connection.provider,
          operation: operation.operation,
        },
        "music provider request failed",
      );
      throw new MusicError(502, "The music provider is unavailable");
    }

    if (!response.ok || response.status === 204) {
      if (connection.provider === "lastfm" && response.status === 403) {
        const denied = providerError.safeParse(
          await boundedJson(response, 16 * 1024).catch(() => null),
        );
        if (denied.success && denied.data.error === 33)
          throw new MusicError(403, lastFmProRequired);
      }
      void response.body?.cancel().catch(() => {});
      if (
        response.status === 204 ||
        (allowMissing && [404, 501].includes(response.status))
      )
        return null;
      if (response.status === 401 || response.status === 403)
        throw new MusicError(
          403,
          "The provider denied access. Check the API key and instance permissions",
        );
      if (response.status === 404)
        throw new MusicError(
          404,
          "The account or provider endpoint was not found",
        );
      if (response.status === 429)
        throw new MusicError(429, "The provider is rate limiting requests");
      if (response.status >= 300 && response.status < 400)
        throw new MusicError(
          422,
          "The provider redirected the request. Use the final HTTPS server URL",
        );
      throw new MusicError(502, "The music provider is unavailable");
    }
    if (
      !response.headers
        .get("content-type")
        ?.toLowerCase()
        .includes("application/json")
    ) {
      void response.body?.cancel().catch(() => {});
      throw new MusicError(422, "This endpoint did not return music data");
    }
    try {
      const limit =
        connection.provider === "maloja" && operation.operation === "top"
          ? 8 * MAX_JSON_BYTES
          : MAX_JSON_BYTES;
      return await boundedJson(response, limit);
    } catch {
      if (requestSignal.aborted) {
        console.warn(
          {
            provider: connection.provider,
            operation: operation.operation,
          },
          "music provider response parse timed out",
        );
        throw new MusicError(504, "The music provider timed out");
      }
      console.warn(
        {
          provider: connection.provider,
          operation: operation.operation,
        },
        "music provider returned invalid JSON",
      );
      throw new MusicError(
        422,
        "The provider returned oversized or invalid JSON",
      );
    }
  };
  const getArtwork = async (path: string) => artworkLink?.(base, path);
  if (operation.operation === "details") {
    const detailsSignal = AbortSignal.any([signal, AbortSignal.timeout(2500)]);
    const getDetails: ProviderGet = (path, query) =>
      get(path, query, true, detailsSignal);
    const { track } = operation;
    const fields = new Set(operation.fields);
    if (connection.provider === "koito")
      return {
        items: [await koitoDetails(track, fields, getDetails, getArtwork)],
      };
    if (connection.provider === "lastfm" || gnu)
      return {
        items: [
          await audioscrobblerDetails(
            track,
            connection.account,
            fields,
            getDetails,
            base,
          ),
        ],
      };
    if (
      (connection.provider === "listenbrainz" ||
        connection.provider === "custom-listenbrainz") &&
      connection.account &&
      fields.has("listener.plays")
    ) {
      const data = await optionalMetadata(
        getDetails(
          `/1/user/${encodeURIComponent(connection.account)}/listen-count`,
        ),
        z.object({ payload: z.object({ count }) }),
      );
      return { items: [{ ...track, totalCount: data?.payload.count }] };
    }
    if (connection.provider === "maloja" && fields.has("listener.plays")) {
      const data = await optionalMetadata(
        getDetails("/apis/mlj_1/numscrobbles"),
        z.object({ status: z.literal("ok"), amount: count }),
      );
      return { items: [{ ...track, totalCount: data?.amount }] };
    }
    if (connection.provider === "statsfm") {
      return {
        items: [await statsFmDetails(track, fields, getDetails, connection)],
      };
    }
    return { items: [] };
  }

  switch (connection.provider) {
    case "lastfm":
    case "librefm":
    case "custom-librefm":
      return audioscrobbler(
        get,
        connection.account,
        operation,
        gnu ? "Libre.fm" : "Last.fm",
        base,
      );
    case "koito":
      return koito(get, connection, operation, getArtwork);
    case "maloja":
      return maloja(get, connection, operation);
    case "statsfm":
      return statsFm(get, connection, operation);
    default:
      return listenBrainz(get, connection, operation);
  }
}

function tokenAccount(data: unknown) {
  const token = read(tokenResult, data);
  if (!token.valid)
    throw new MusicError(403, "The provider rejected the API key");
  return token.user_name;
}

function recent(items: MusicItem[]) {
  return items
    .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
    .slice(0, RECENT);
}

const recordingMbid = z.uuid().optional().catch(undefined);
const duration = z
  .number()
  .nonnegative()
  .max(86_400_000)
  .optional()
  .catch(undefined);
const lbListen = z
  .object({
    listened_at: unix.optional(),
    track_metadata: z.object({
      track_name: text,
      artist_name: shortText.optional(),
      release_name: shortText.nullish(),
      additional_info: z
        .object({
          duration_ms: duration,
          duration: duration,
          recording_mbid: recordingMbid,
        })
        .optional()
        .catch(undefined),
      mbid_mapping: z
        .object({
          recording_mbid: recordingMbid,
          caa_release_mbid: recordingMbid,
          caa_id: count.optional().catch(undefined),
        })
        .optional()
        .catch(undefined),
    }),
  })
  .transform(({ listened_at, track_metadata }) => ({
    title: track_metadata.track_name,
    artist: track_metadata.artist_name,
    album: track_metadata.release_name ?? undefined,
    artwork: track_metadata.mbid_mapping?.caa_release_mbid
      ? `https://coverartarchive.org/release/${track_metadata.mbid_mapping.caa_release_mbid}/${track_metadata.mbid_mapping.caa_id ? `${track_metadata.mbid_mapping.caa_id}-250.jpg` : "front-250"}`
      : undefined,
    timestamp: listened_at,
    durationSeconds:
      track_metadata.additional_info?.duration_ms !== undefined
        ? Math.floor(track_metadata.additional_info.duration_ms / 1000)
        : track_metadata.additional_info?.duration === undefined
          ? undefined
          : Math.floor(track_metadata.additional_info.duration),
    recordingMbid:
      track_metadata.mbid_mapping?.recording_mbid ??
      track_metadata.additional_info?.recording_mbid,
  }));

const lbListens = z.object({
  payload: z.object({
    listens: z.array(lbListen),
    user_name: text.optional(),
    user_id: text.optional(),
  }),
});
const lbRankings = {
  artists: z
    .object({ artist_name: text, listen_count: count })
    .transform((row) => ({ title: row.artist_name, count: row.listen_count })),
  releases: z
    .object({
      release_name: text,
      artist_name: shortText.optional(),
      listen_count: count,
    })
    .transform((row) => ({
      title: row.release_name,
      artist: row.artist_name,
      count: row.listen_count,
    })),
  recordings: z
    .object({
      track_name: text,
      artist_name: shortText.optional(),
      listen_count: count,
    })
    .transform((row) => ({
      title: row.track_name,
      artist: row.artist_name,
      count: row.listen_count,
    })),
};

async function listenBrainz(
  get: ProviderGet,
  connection: Connection,
  operation: MusicOperation,
): Promise<MusicResult> {
  let account = connection.account;
  if (operation.operation === "validate" && connection.key) {
    const canonical = tokenAccount(await get("/1/validate-token"));
    if (
      !canonical ||
      (account && account.toLowerCase() !== canonical.toLowerCase())
    )
      throw new MusicError(
        403,
        "The token does not match the ListenBrainz account",
      );
    account = canonical;
  }
  if (!account) throw new MusicError(400, "Enter a ListenBrainz username");
  const user = encodeURIComponent(account);
  const path = `/1/user/${user}`;
  if (operation.operation === "top") {
    const kind = {
      artists: "artists",
      albums: "releases",
      tracks: "recordings",
    }[operation.ranking] as keyof typeof lbRankings;
    const data = await get(`/1/stats/user/${user}/${kind}`, {
      count: String(TOP),
      range: "all_time",
    });
    if (data === null) return { items: [], pending: true };
    const payload = read(
      z.object({ payload: z.record(z.string(), z.unknown()) }),
      data,
    ).payload;
    return {
      items: read(
        z.array(lbRankings[kind] as z.ZodType<MusicItem>),
        payload[kind],
      ).slice(0, TOP),
    };
  }
  if (operation.operation === "now") {
    const data = await get(`${path}/playing-now`, undefined, true);
    const item =
      data === null ? undefined : read(lbListens, data).payload.listens[0];
    if (item) return { items: [{ ...item, playing: true }] };
  }
  const data = await get(`${path}/listens`, {
    count: operation.operation === "recent" ? String(RECENT) : "1",
  });
  const payload = read(lbListens, data).payload;
  const items = recent(payload.listens).slice(
    0,
    operation.operation === "recent" ? RECENT : 1,
  );
  return {
    account: payload.user_name ?? payload.user_id ?? account,
    items,
  };
}

const koitoId = z.number().int().positive().optional().catch(undefined);
const koitoTrack = z.object({
  id: koitoId,
  title: text,
  artists: z.array(z.object({ name: shortText, id: koitoId })).default([]),
  album_id: koitoId,
  musicbrainz_id: recordingMbid,
  listen_count: count.optional().catch(undefined),
  duration: count.optional().catch(undefined),
  image: z
    .union([
      z.uuid().transform((id) => `/images/medium/${id}`),
      z
        .object({ medium: shortText.optional(), small: shortText.optional() })
        .transform(({ medium, small }) => medium || small),
    ])
    .optional()
    .catch(undefined),
});
type KoitoTrack = z.infer<typeof koitoTrack>;

function koitoArtistName(track: KoitoTrack) {
  return (
    track.artists
      .map(({ name }) => name)
      .filter(Boolean)
      .join(", ")
      .slice(0, 300) || undefined
  );
}

const koitoRankings = {
  artists: z
    .object({ name: text, listen_count: count })
    .transform((row) => ({ title: row.name, count: row.listen_count })),
  albums: koitoTrack.extend({ listen_count: count }).transform((row) => ({
    title: row.title,
    artist: koitoArtistName(row),
    count: row.listen_count,
  })),
  tracks: koitoTrack.extend({ listen_count: count }).transform((row) => ({
    title: row.title,
    artist: koitoArtistName(row),
    count: row.listen_count,
  })),
};
const koitoNow = z.discriminatedUnion("currently_playing", [
  z.object({ currently_playing: z.literal(false) }),
  z.object({
    currently_playing: z.literal(true),
    track: koitoTrack,
    started_at: unix.optional(),
  }),
]);
const koitoListens = z.object({
  items: z
    .array(
      z.object({
        time: z
          .string()
          .transform((value) => Math.floor(Date.parse(value) / 1000))
          .pipe(z.number().int().nonnegative().max(253402300799)),
        track: koitoTrack,
      }),
    )
    .nullable(),
});

async function koitoDetails(
  item: MusicItem,
  fields: Set<MusicExtra>,
  get: ProviderGet,
  getArtwork: (path: string) => Promise<string | undefined>,
): Promise<MusicItem> {
  const listens = z.object({ listen_count: count });
  const stats = fields.has("listener.plays")
    ? optionalMetadata(
        get("/apis/web/v1/stats", { period: "all_time" }),
        listens,
      )
    : undefined;
  const wantsArtist = fields.has("artist.plays");
  const wantsAlbum = fields.has("album") || fields.has("album.plays");
  const ids = item.koito;
  const track =
    ids?.track &&
    ((wantsArtist && !ids.artist) ||
      (wantsAlbum && !ids.album) ||
      fields.has("track.plays") ||
      fields.has("duration") ||
      fields.has("track.link") ||
      fields.has("track.mbid") ||
      fields.has("artwork"))
      ? await optionalMetadata(
          get(`/apis/web/v1/track/${ids.track}`),
          koitoTrack,
        )
      : undefined;
  const artistId =
    ids?.artist ??
    (track?.artists.length === 1 ? track.artists[0]?.id : undefined);
  const albumId = ids?.album ?? track?.album_id;
  const [artist, album, total, artwork] = await Promise.all([
    wantsArtist && artistId
      ? optionalMetadata(get(`/apis/web/v1/artist/${artistId}`), listens)
      : undefined,
    wantsAlbum && albumId
      ? optionalMetadata(
          get(`/apis/web/v1/album/${albumId}`),
          z.object({
            title: shortText.optional(),
            listen_count: count.optional().catch(undefined),
          }),
        )
      : undefined,
    stats,
    fields.has("artwork") && track?.image ? getArtwork(track.image) : undefined,
  ]);
  return {
    ...item,
    album: album?.title ?? item.album,
    recordingMbid: track?.musicbrainz_id,
    durationSeconds: track?.duration || undefined,
    count: track?.listen_count,
    artistCount: artist?.listen_count,
    albumCount: album?.listen_count,
    totalCount: total?.listen_count,
    artwork,
  };
}

async function koito(
  get: ProviderGet,
  connection: Connection,
  operation: MusicOperation,
  getArtwork: (path: string) => Promise<string | undefined>,
): Promise<MusicResult> {
  if (operation.operation === "validate" && connection.key)
    tokenAccount(await get("/apis/listenbrainz/1/validate-token"));
  if (operation.operation === "top") {
    const payload = await get(`/apis/web/v1/top/${operation.ranking}`, {
      period: "all_time",
      page: "1",
      limit: String(TOP),
    });
    const schema = z.object({
      items: z
        .array(
          z.object({
            item: koitoRankings[operation.ranking] as z.ZodType<MusicItem>,
          }),
        )
        .nullable(),
    });
    return {
      items: (read(schema, payload).items ?? [])
        .map((row) => row.item)
        .slice(0, TOP),
    };
  }
  async function readTrack(row: KoitoTrack): Promise<MusicItem> {
    return {
      title: row.title,
      artist: koitoArtistName(row),
      recordingMbid: row.musicbrainz_id,
      durationSeconds: row.duration || undefined,
      count: row.listen_count,
      artwork: row.image ? await getArtwork(row.image) : undefined,
      koito: {
        track: row.id,
        artist: row.artists.length === 1 ? row.artists[0]?.id : undefined,
        album: row.album_id,
      },
    };
  }
  if (operation.operation === "now") {
    const data = await get("/apis/web/v1/now-playing", undefined, true);
    const playing = data === null ? null : read(koitoNow, data);
    if (playing?.currently_playing)
      return {
        items: [
          {
            ...(await readTrack(playing.track)),
            playing: true,
            timestamp: playing.started_at,
          },
        ],
      };
  }
  const limit = operation.operation === "recent" ? RECENT : 1;
  const payload = read(
    koitoListens,
    await get("/apis/web/v1/listens", {
      period: "all_time",
      page: "1",
      limit: String(limit),
    }),
  );
  const listens = (payload.items ?? [])
    .sort((a, b) => b.time - a.time)
    .slice(0, limit);
  const items: MusicItem[] = listens.map(({ time, track }) => ({
    timestamp: time,
    title: track.title,
    artist: koitoArtistName(track),
  }));
  const first = listens[0];
  if (
    first &&
    (operation.operation === "now" ||
      (operation.operation === "recent" && operation.artwork))
  )
    items[0] = { ...(await readTrack(first.track)), timestamp: first.time };
  return { items };
}

const malojaArtists = z
  .array(z.string())
  .default([])
  .transform((artists) => artists.join(", ").slice(0, 300) || undefined);
const malojaAlbum = z.object({ albumtitle: text, artists: malojaArtists });
const malojaTrack = z.object({
  title: text,
  artists: malojaArtists,
  length: duration,
  album: z
    .union([shortText, malojaAlbum.transform((album) => album.albumtitle)])
    .nullish(),
});
const malojaRankings = {
  artists: z
    .object({ artist: text, scrobbles: count })
    .transform((row) => ({ title: row.artist, count: row.scrobbles })),
  albums: z
    .object({ album: malojaAlbum, scrobbles: count })
    .transform((row) => ({
      title: row.album.albumtitle,
      artist: row.album.artists,
      count: row.scrobbles,
    })),
  tracks: z
    .object({ track: malojaTrack, scrobbles: count })
    .transform((row) => ({
      title: row.track.title,
      artist: row.track.artists,
      album: row.track.album ?? undefined,
      count: row.scrobbles,
    })),
};

async function maloja(
  get: ProviderGet,
  connection: Connection,
  operation: MusicOperation,
): Promise<MusicResult> {
  if (operation.operation === "validate" && connection.key)
    tokenAccount(await get("/apis/listenbrainz/1/validate-token"));
  if (operation.operation === "top") {
    const data = await get(`/apis/mlj_1/charts/${operation.ranking}`);
    const { list } = read(
      z.object({ status: z.literal("ok"), list: z.array(z.unknown()) }),
      data,
    );
    return {
      items: read(
        z.array(malojaRankings[operation.ranking] as z.ZodType<MusicItem>),
        list.slice(0, TOP),
      ),
    };
  }
  const limit = operation.operation === "recent" ? RECENT : 1;
  const data = await get("/apis/mlj_1/scrobbles", {
    perpage: String(limit),
    page: "0",
  });
  const { list } = read(
    z.object({
      status: z.literal("ok"),
      list: z.array(z.object({ time: unix, track: malojaTrack })),
    }),
    data,
  );
  return {
    items: recent(
      list.map(({ time, track }) => ({
        timestamp: time,
        title: track.title,
        artist: track.artists,
        album: track.album ?? undefined,
        durationSeconds:
          track.length === undefined ? undefined : Math.floor(track.length),
      })),
    ).slice(0, limit),
  };
}

const statsFmResponseId = z
  .union([statsFmId, z.number().int().nonnegative()])
  .transform(String);

const statsFmTrack = z.object({
  id: statsFmResponseId,
  name: text,
  artists: z.array(z.object({ id: statsFmResponseId, name: text })).default([]),
  albums: z
    .array(
      z.object({
        id: statsFmResponseId,
        name: text,
        image: z
          .string()
          .max(2048)
          .url()
          .startsWith("https://")
          .nullish()
          .catch(undefined),
      }),
    )
    .default([]),
  durationMs: count.optional().catch(undefined),
});

const statsFmDate = z
  .string()
  .transform((value) => Math.floor(Date.parse(value) / 1000))
  .pipe(z.number().int().nonnegative().max(253402300799));

const statsFmStream = z.object({ endTime: statsFmDate, track: statsFmTrack });

const statsFmCurrent = z.object({
  item: z
    .object({
      date: statsFmDate.optional().catch(undefined),
      isPlaying: z.boolean().optional(),
      track: statsFmTrack.nullish(),
    })
    .nullish(),
});

function statsFmTrackItem(track: z.infer<typeof statsFmTrack>): MusicItem {
  return {
    title: track.name,
    artist:
      track.artists
        .map((artist) => artist.name)
        .join(", ")
        .slice(0, 300) || undefined,
    album: track.albums[0]?.name,
    artwork: track.albums[0]?.image ?? undefined,
    trackUrl: `https://stats.fm/track/${track.id}`,
    durationSeconds:
      track.durationMs === undefined
        ? undefined
        : Math.floor(track.durationMs / 1000),
    statsfm: {
      track: track.id,
      artist: track.artists.length === 1 ? track.artists[0]?.id : undefined,
      album: track.albums[0]?.id,
    },
  };
}

const statsFmStats = z.union([
  z.object({ items: z.object({ count }) }).transform(({ items }) => items),
  z.object({ item: z.object({ count }) }).transform(({ item }) => item),
  z.object({ count }),
]);

const rankedCount = z
  .union([count, z.null()])
  .transform((value) => (value === null ? undefined : value));

const statsFmRankedTrack = z
  .object({
    position: count,
    streams: rankedCount,
    playedMs: count.optional(),
    track: statsFmTrack,
  })
  .transform((row) => ({
    title: row.track.name,
    artist:
      row.track.artists
        .map((artist) => artist.name)
        .filter(Boolean)
        .join(", ") || undefined,
    album: row.track.albums[0]?.name,
    count: row.streams,
    durationSeconds:
      row.track.durationMs === undefined
        ? undefined
        : Math.floor(row.track.durationMs / 1000),
    statsfm: {
      track: row.track.id,
      artist: row.track.artists[0]?.id,
      album: row.track.albums[0]?.id,
    },
  }));

const statsFmRankedArtist = z
  .object({
    position: count,
    streams: rankedCount,
    playedMs: count.optional(),
    artist: z.object({ id: statsFmResponseId, name: text }),
  })
  .transform((row) => ({
    title: row.artist.name,
    count: row.streams,
    statsfm: { artist: row.artist.id },
  }));

const statsFmRankedAlbum = z
  .object({
    position: count,
    streams: rankedCount,
    playedMs: count.optional(),
    album: z.object({ id: statsFmResponseId, name: text }),
  })
  .transform((row) => ({
    title: row.album.name,
    count: row.streams,
    statsfm: { album: row.album.id },
  }));

const statsFmRankings: Record<Ranking, z.ZodType<MusicItem>> = {
  artists: statsFmRankedArtist,
  albums: statsFmRankedAlbum,
  tracks: statsFmRankedTrack,
};

async function statsFm(
  get: ProviderGet,
  connection: Connection,
  operation: MusicOperation,
): Promise<MusicResult> {
  const account = connection.account;
  if (!account) throw new MusicError(400, "Enter a stats.fm username");
  const user = encodeURIComponent(account);
  const basePath = `/users/${user}`;

  if (operation.operation === "now") {
    const data = await get(`${basePath}/streams/current`, undefined, true);
    const current = data === null ? undefined : read(statsFmCurrent, data).item;
    if (current?.track && current.isPlaying !== false)
      return {
        items: [
          {
            ...statsFmTrackItem(current.track),
            playing: true,
            timestamp: current.date,
          },
        ],
      };
  }

  if (operation.operation === "top") {
    const data = await get(`${basePath}/top/${operation.ranking}`, {
      range: "lifetime",
      limit: String(TOP),
      orderBy: "streams",
    });
    const rows = read(
      z.object({ items: z.array(statsFmRankings[operation.ranking]) }),
      data,
    ).items;
    return { items: rows.slice(0, TOP) };
  }

  const limit = operation.operation === "recent" ? RECENT : 1;
  const data = await get(`${basePath}/streams/recent`, {
    limit: String(limit),
  });
  const streams = read(z.object({ items: z.array(statsFmStream) }), data).items;
  return {
    items: streams.slice(0, limit).map(({ track, endTime }) => ({
      ...statsFmTrackItem(track),
      timestamp: endTime,
    })),
  };
}

async function statsFmDetails(
  item: MusicItem,
  fields: Set<MusicExtra>,
  get: ProviderGet,
  connection: Connection,
): Promise<MusicItem> {
  const statsfm = item.statsfm;
  const user = encodeURIComponent(connection.account);
  const basePath = `/users/${user}`;
  const [listener, artist, album, track] = await Promise.all([
    fields.has("listener.plays")
      ? optionalMetadata(
          get(`${basePath}/streams/stats`, { range: "lifetime" }),
          statsFmStats,
        )
      : undefined,
    fields.has("artist.plays") && statsfm?.artist
      ? optionalMetadata(
          get(`${basePath}/streams/artists/${statsfm.artist}/stats`, {
            range: "lifetime",
          }),
          statsFmStats,
        )
      : undefined,
    fields.has("album.plays") && statsfm?.album
      ? optionalMetadata(
          get(`${basePath}/streams/albums/${statsfm.album}/stats`, {
            range: "lifetime",
          }),
          statsFmStats,
        )
      : undefined,
    fields.has("track.plays") && statsfm?.track
      ? optionalMetadata(
          get(`${basePath}/streams/tracks/${statsfm.track}/stats`, {
            range: "lifetime",
          }),
          statsFmStats,
        )
      : undefined,
  ]);
  return {
    ...item,
    totalCount: listener?.count ?? item.totalCount,
    artistCount: artist?.count ?? item.artistCount,
    albumCount: album?.count ?? item.albumCount,
    count: track?.count ?? item.count,
  };
}

const lastFmArtist = z.union([
  shortText,
  z.object({ "#text": shortText }).transform((artist) => artist["#text"]),
  z.object({ name: shortText }).transform((artist) => artist.name),
]);
function audioTrackUrl(value: string | undefined, base: string) {
  if (!value || value.length > 2048 || /[\s<>]/.test(value)) return;
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.protocol !== "https:") return;
  if (base === "https://ws.audioscrobbler.com")
    return url.origin === "https://www.last.fm" &&
      url.pathname.startsWith("/music/")
      ? value
      : undefined;
  if (url.origin === new URL(base).origin && url.pathname !== "/") return value;
}

const lastFmImages = z.array(z.object({ "#text": z.string() })).optional();

function lastFmCover(images: z.infer<typeof lastFmImages>) {
  return images?.findLast(
    (image) =>
      image["#text"].length <= 2048 &&
      /^https:\/\/lastfm\.freetls\.fastly\.net\//i.test(image["#text"]),
  )?.["#text"];
}

const lastFmTrack = z
  .object({
    name: text,
    mbid: recordingMbid,
    url: z.string().optional().catch(undefined),
    artist: lastFmArtist.optional(),
    album: lastFmArtist.optional(),
    date: z.object({ uts: unix }).optional(),
    "@attr": z
      .object({
        nowplaying: z
          .union([z.enum(["true", "false"]), z.boolean()])
          .optional(),
      })
      .optional(),
    image: lastFmImages,
  })
  .transform((row) => ({
    title: row.name,
    artist: row.artist,
    album: row.album,
    timestamp: row.date?.uts,
    recordingMbid: row.mbid,
    trackUrl: row.url,
    playing:
      row["@attr"]?.nowplaying === "true" || row["@attr"]?.nowplaying === true,
    artwork: lastFmCover(row.image),
  }));
const topMethods: Record<Ranking, { method: string; item: string }> = {
  artists: { method: "topartists", item: "artist" },
  albums: { method: "topalbums", item: "album" },
  tracks: { method: "toptracks", item: "track" },
};

function audioList<T extends z.ZodType>(schema: T) {
  return z
    .union([z.array(schema), schema, z.null()])
    .optional()
    .transform((value) =>
      Array.isArray(value) ? value : value == null ? [] : [value],
    );
}

async function audioscrobblerDetails(
  item: MusicItem,
  account: string,
  fields: Set<MusicExtra>,
  get: ProviderGet,
  base: string,
): Promise<MusicItem> {
  const metadata = (method: string, query: Record<string, string> = {}) =>
    get("/2.0/", { method, format: "json", ...query });
  const wantsTrack =
    fields.has("track.plays") ||
    fields.has("duration") ||
    fields.has("track.link") ||
    fields.has("track.mbid") ||
    fields.has("artwork") ||
    (!item.album && (fields.has("album") || fields.has("album.plays")));
  const trackDetails =
    item.artist && wantsTrack
      ? optionalMetadata(
          metadata("track.getInfo", {
            track: item.title,
            artist: item.artist,
            username: account,
          }),
          z.object({
            track: z.object({
              album: z
                .object({
                  title: shortText,
                  image: lastFmImages.catch(undefined),
                })
                .optional()
                .catch(undefined),
              url: z.string().optional().catch(undefined),
              mbid: recordingMbid,
              userplaycount: count.optional().catch(undefined),
              duration: count.optional().catch(undefined),
            }),
          }),
        )
      : undefined;
  async function getAlbumCount() {
    if (!item.artist || !fields.has("album.plays")) return;
    const album = item.album ?? (await trackDetails)?.track.album?.title;
    if (!album) return;
    return optionalMetadata(
      metadata("album.getInfo", {
        album,
        artist: item.artist,
        username: account,
      }),
      z.object({ album: z.object({ userplaycount: count }) }),
    );
  }
  const [track, artist, user, albumDetails] = await Promise.all([
    trackDetails,
    item.artist && fields.has("artist.plays")
      ? optionalMetadata(
          metadata("artist.getInfo", {
            artist: item.artist,
            username: account,
          }),
          z.object({
            artist: z.object({ stats: z.object({ userplaycount: count }) }),
          }),
        )
      : undefined,
    fields.has("listener.plays")
      ? optionalMetadata(
          metadata("user.getInfo", { user: account }),
          z.object({ user: z.object({ playcount: count }) }),
        )
      : undefined,
    getAlbumCount(),
  ]);
  const album = item.album ?? track?.track.album?.title;
  const milliseconds = track?.track.duration;
  return {
    ...item,
    album,
    count: track?.track.userplaycount ?? item.count,
    artistCount: artist?.artist.stats.userplaycount,
    albumCount: albumDetails?.album.userplaycount,
    totalCount: user?.user.playcount,
    artwork: lastFmCover(track?.track.album?.image),
    trackUrl: audioTrackUrl(track?.track.url, base),
    recordingMbid: track?.track.mbid,
    durationSeconds: milliseconds
      ? Math.floor(milliseconds / 1000)
      : item.durationSeconds,
  };
}

async function audioscrobbler(
  get: ProviderGet,
  account: string,
  operation: MusicOperation,
  name: string,
  base: string,
): Promise<MusicResult> {
  const call = async (method: string, query: Record<string, string>) => {
    const data = await get("/2.0/", {
      method: `user.${method}`,
      user: account,
      format: "json",
      ...query,
    });
    audioscrobblerError(data, name);
    return data;
  };
  if (operation.operation === "top") {
    const { method, item } = topMethods[operation.ranking];
    const data = read(
      z.record(z.string(), z.unknown()),
      await call(method, { period: "overall", limit: String(TOP) }),
    );
    const payload = read(z.record(z.string(), z.unknown()), data[method]);
    const rows = read(
      audioList(
        z.object({
          name: text,
          artist: lastFmArtist.optional(),
          playcount: count,
        }),
      ),
      payload[item],
    );
    return {
      items: rows.slice(0, TOP).map((row) => ({
        title: row.name,
        artist: row.artist,
        count: row.playcount,
      })),
    };
  }
  const data = await call("getrecenttracks", {
    limit: String(operation.operation === "recent" ? RECENT : 2),
  });
  const payload = read(
    z.object({
      recenttracks: z.object({
        track: audioList(lastFmTrack),
        "@attr": z.object({ user: text.optional() }).optional(),
      }),
    }),
    data,
  ).recenttracks;
  const tracks = payload.track.map((item) => ({
    ...item,
    trackUrl: audioTrackUrl(item.trackUrl, base),
  }));
  const completed = recent(tracks.filter((item) => !item.playing));
  if (operation.operation === "recent") return { items: completed };
  const item =
    operation.operation === "validate"
      ? completed[0]
      : (tracks.find((item) => item.playing) ?? completed[0]);
  return {
    account: payload["@attr"]?.user ?? account,
    items: item ? [item] : [],
  };
}
