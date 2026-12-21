import { describe, expect, spyOn, test } from "bun:test";
import { timingSafeEqual } from "node:crypto";
import worker from "../../workers/music-relay/index";
import { readProvider as providerRead } from "./providers";
import {
  connectionInput,
  isSelfHosted,
  MUSIC_RECENT_LIMIT,
  musicResult,
  normalizeBase,
  type Connection,
  type MusicOperation,
  type Provider,
  type Ranking,
} from "./protocol";
import { enrichPlayback, musicRequest } from "./relay";
import { buildScriptMessage } from "@/libs/scripting";
import {
  compileMusicTemplate,
  defaultLastPlayedTemplate,
  defaultPlayingTemplate,
  playbackMessage,
  previewMusicTemplate,
  templateExtras,
  validateMusicTemplate,
} from "./template";

const relaySecret = "test-music-relay-secret-with-enough-bytes";
const track = {
  title: "Teardrop",
  artist: "Massive Attack",
  album: "Mezzanine",
};

function account(provider: Provider): Connection {
  return connectionInput.parse({
    provider,
    base: "https://scrobbles.example.com",
    account: "tester",
    key: provider === "lastfm" ? "user-lastfm-key" : "",
  });
}

function readProvider(connection: Connection, operation: MusicOperation) {
  return providerRead(connection, operation, isSelfHosted(connection.provider));
}

function json(data: unknown) {
  return Response.json(data);
}

function temporarilyFetch(...responses: Response[]) {
  const calls: Array<{ url: URL; init?: RequestInit }> = [];
  const fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
    url: URL,
    init?: RequestInit,
  ) => {
    calls.push({ url, init });
    const response = responses.shift();
    if (!response) throw new Error("Unexpected outbound request");
    return response;
  }) as typeof fetch);
  return { calls, restore: () => fetcher.mockRestore() };
}

describe("music relay", () => {
  test("normalizes known API prefixes and rejects non-public or credentialed URLs", () => {
    expect(
      normalizeBase(
        "koito",
        "https://koito.example.com/music/apis/listenbrainz/1",
      ),
    ).toBe("https://koito.example.com/music");
    expect(
      normalizeBase("custom-listenbrainz", "https://server.example.com/api/1/"),
    ).toBe("https://server.example.com/api");
    expect(normalizeBase("lastfm", "https://unused.example.com")).toBe(
      "https://ws.audioscrobbler.com",
    );
    for (const url of [
      "https://127.0.0.1",
      "https://[::1]",
      "http://a.example.com",
      "https://a.internal",
      "https://a.example.com:8080",
      "https://name:pass@a.example.com",
      "https://a.example.com?token=secret",
    ])
      expect(normalizeBase("koito", url)).toBeUndefined();
  });

  test("authenticates the bot and constructs fresh upstream headers", async () => {
    const subtle = crypto.subtle as SubtleCrypto & {
      timingSafeEqual?: typeof timingSafeEqual;
    };
    const needShim = subtle.timingSafeEqual === undefined;
    if (needShim) subtle.timingSafeEqual = timingSafeEqual;
    const provider = temporarilyFetch(json({ items: null }));
    const request = (secret: string) =>
      new Request("https://relay.example.com/v1/music", {
        method: "POST",
        body: JSON.stringify({
          connection: { ...account("koito"), key: "koito-token" },
          request: { operation: "recent" },
        }),
        headers: {
          Authorization: `Bearer ${secret}`,
          Cookie: "bot-session",
          "X-Forwarded-For": "192.0.2.71",
          "CF-Connecting-IP": "192.0.2.71",
        },
      });
    try {
      expect(
        (
          await worker.fetch(request("wrong"), {
            MUSIC_RELAY_SECRET: relaySecret,
          })
        ).status,
      ).toBe(401);
      expect(provider.calls).toHaveLength(0);
      const result = await worker.fetch(request(relaySecret), {
        MUSIC_RELAY_SECRET: relaySecret,
      });
      expect(await result.json()).toEqual({ data: { items: [] } });
      expect(provider.calls).toHaveLength(1);
      const [call] = provider.calls;
      const headers = new Headers(call?.init?.headers);
      expect(headers.get("authorization")).toBe("Token koito-token");
      expect(headers.get("cookie")).toBeNull();
      expect([...headers.values()].join(" ")).not.toContain("192.0.2.71");
      expect(call?.init?.redirect).toBe("manual");
    } finally {
      provider.restore();
      if (needShim) delete subtle.timingSafeEqual;
    }
  });

  test("serves Koito artwork as a Worker URL without forwarding credentials", async () => {
    const subtle = crypto.subtle as SubtleCrypto & {
      timingSafeEqual?: typeof timingSafeEqual;
    };
    const needShim = subtle.timingSafeEqual === undefined;
    if (needShim) subtle.timingSafeEqual = timingSafeEqual;
    const path = "/image/6b29fc40-ca47-466d-a7f4-30b005dfa489/300x300.webp";
    const provider = temporarilyFetch(
      json({ currently_playing: false }),
      json({
        items: [
          {
            time: "2026-12-21T13:30:00Z",
            track: { title: track.title, image: { medium: path } },
          },
        ],
      }),
      new Response("image bytes", {
        headers: { "Content-Type": "image/webp" },
      }),
    );
    try {
      const env = { MUSIC_RELAY_SECRET: relaySecret };
      const response = await worker.fetch(
        new Request("https://relay.example.com/v1/music", {
          method: "POST",
          headers: { Authorization: `Bearer ${relaySecret}` },
          body: JSON.stringify({
            connection: { ...account("koito"), key: "koito-token" },
            request: { operation: "now" },
          }),
        }),
        env,
      );
      expect(response.status).toBe(200);
      const { data } = (await response.json()) as { data: unknown };
      const item = musicResult.parse(data).items[0];
      if (!item?.artwork) throw new Error("Missing Koito cover link");
      const url = new URL(item.artwork);
      expect(url.origin).toBe("https://relay.example.com");
      expect(url.pathname).toStartWith("/v1/artwork/");
      expect(url.href).not.toContain("scrobbles.example.com");
      expect(provider.calls).toHaveLength(2);

      const image = await worker.fetch(new Request(url.href), env);
      expect(image.headers.get("content-type")).toBe("image/webp");
      expect(await image.text()).toBe("image bytes");
      expect(provider.calls[2]?.url.href).toBe(
        `https://scrobbles.example.com${path}`,
      );
      expect(provider.calls[2]?.init?.redirect).toBe("manual");
      expect(
        new Headers(provider.calls[2]?.init?.headers).get("authorization"),
      ).toBeNull();

      const wrongOrigin = new URL(url.pathname, "https://other.example.com");
      expect(
        (await worker.fetch(new Request(wrongOrigin.href), env)).status,
      ).toBe(404);
      expect(provider.calls).toHaveLength(3);
      const message = playbackMessage(null, item, "koito");
      expect(message).not.toHaveProperty("files");
      expect(message.components?.[0]).toMatchObject({
        components: [{ accessory: { media: { url: url.href } } }, { type: 10 }],
      });
    } finally {
      provider.restore();
      if (needShim) delete subtle.timingSafeEqual;
    }
  });

  test("fails closed when the relay cannot be reached", async () => {
    const saved = {
      url: process.env.MUSIC_RELAY_URL,
      secret: process.env.MUSIC_RELAY_SECRET,
    };
    process.env.MUSIC_RELAY_URL = "https://relay.example.com";
    process.env.MUSIC_RELAY_SECRET = relaySecret;
    const unavailable = spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("Offline"),
    );
    try {
      await expect(
        musicRequest(account("custom-listenbrainz"), { operation: "recent" }),
      ).rejects.toMatchObject({ status: 503 });
      expect(unavailable).toHaveBeenCalledTimes(1);
      expect(String(unavailable.mock.calls[0]?.[0])).toBe(
        "https://relay.example.com/v1/music",
      );
    } finally {
      unavailable.mockRestore();
      if (saved.url === undefined) delete process.env.MUSIC_RELAY_URL;
      else process.env.MUSIC_RELAY_URL = saved.url;
      if (saved.secret === undefined) delete process.env.MUSIC_RELAY_SECRET;
      else process.env.MUSIC_RELAY_SECRET = saved.secret;
    }
  });

  test("uses Libre.fm directly and relays only a custom GNU FM instance", async () => {
    const provider = temporarilyFetch(
      json({
        recenttracks: { track: { name: "Live tune", date: { uts: "100" } } },
      }),
      json({
        data: {
          items: Array.from({ length: MUSIC_RECENT_LIMIT }, (_, index) => ({
            title: "Self-hosted tune",
            timestamp: 100 - index,
          })),
        },
      }),
    );
    const saved = {
      url: process.env.MUSIC_RELAY_URL,
      secret: process.env.MUSIC_RELAY_SECRET,
    };
    process.env.MUSIC_RELAY_URL = "https://relay.example.com";
    process.env.MUSIC_RELAY_SECRET = relaySecret;
    try {
      expect(
        (await musicRequest(account("librefm"), { operation: "recent" }))
          .items[0]?.title,
      ).toBe("Live tune");
      expect(provider.calls[0]?.url.href).toStartWith("https://libre.fm/2.0/");
      expect(
        new Headers(provider.calls[0]?.init?.headers).has("X-Forwarded-For"),
      ).toBe(false);
      const { items } = await musicRequest(account("custom-librefm"), {
        operation: "recent",
      });
      expect(items).toHaveLength(MUSIC_RECENT_LIMIT);
      expect(items[0]?.title).toBe("Self-hosted tune");
      expect(provider.calls[1]?.url.href).toBe(
        "https://relay.example.com/v1/music",
      );
    } finally {
      provider.restore();
      if (saved.url === undefined) delete process.env.MUSIC_RELAY_URL;
      else process.env.MUSIC_RELAY_URL = saved.url;
      if (saved.secret === undefined) delete process.env.MUSIC_RELAY_SECRET;
      else process.env.MUSIC_RELAY_SECRET = saved.secret;
    }
  });

  test("rejects redirects without forwarding the key to their destination", async () => {
    const provider = temporarilyFetch(
      new Response(null, {
        status: 302,
        headers: { Location: "https://elsewhere.example.com" },
      }),
    );
    try {
      await expect(
        readProvider(
          { ...account("koito"), key: "koito-token" },
          { operation: "recent" },
        ),
      ).rejects.toMatchObject({ status: 422 });
      expect(provider.calls).toHaveLength(1);
    } finally {
      provider.restore();
    }
  });
});

describe("provider reads", () => {
  const providerPlayback = {
    lastfm: [
      {
        recenttracks: {
          track: {
            name: track.title,
            artist: track.artist,
            album: track.album,
            date: { uts: "100" },
          },
        },
      },
    ],
    librefm: [
      {
        recenttracks: {
          track: {
            name: track.title,
            artist: track.artist,
            album: track.album,
            date: { uts: "100" },
            url: "https://libre.fm/artist/Massive+Attack/track/Teardrop",
          },
        },
      },
    ],
    "custom-librefm": [
      {
        recenttracks: {
          track: {
            name: track.title,
            artist: track.artist,
            album: track.album,
            date: { uts: "100" },
          },
        },
      },
    ],
    listenbrainz: [
      { payload: { listens: [] } },
      {
        payload: {
          listens: [
            {
              listened_at: 100,
              track_metadata: {
                track_name: track.title,
                artist_name: track.artist,
                release_name: track.album,
              },
            },
          ],
        },
      },
    ],
    "custom-listenbrainz": [
      { payload: { listens: [] } },
      {
        payload: {
          listens: [
            {
              listened_at: 100,
              track_metadata: {
                track_name: track.title,
                artist_name: track.artist,
                release_name: track.album,
              },
            },
          ],
        },
      },
    ],
    koito: [
      { currently_playing: false },
      {
        items: [
          {
            time: "1970-01-01T00:01:40Z",
            track: { title: track.title, artists: [{ name: track.artist }] },
          },
        ],
      },
    ],
    maloja: [
      {
        status: "ok",
        list: [
          {
            time: 100,
            track: {
              title: track.title,
              artists: [track.artist],
              album: track.album,
            },
          },
        ],
      },
    ],
    statsfm: [
      { item: null },
      {
        items: [
          {
            endTime: "1970-01-01T00:01:40Z",
            track: {
              id: 8,
              name: track.title,
              artists: [{ id: 5, name: track.artist }],
              albums: [
                {
                  id: 6,
                  name: track.album,
                  image: "https://i.scdn.co/image/cover",
                },
              ],
            },
          },
        ],
      },
    ],
  } satisfies Record<Provider, unknown[]>;

  for (const [provider, responses] of Object.entries(providerPlayback)) {
    test(`${provider} renders its latest listen and timestamp variables`, async () => {
      const kind = provider as Provider;
      const upstream = temporarilyFetch(...responses.map(json));
      try {
        const result = musicResult.parse(
          await readProvider(account(kind), { operation: "now" }),
        );
        const item = result.items[0]!;
        expect(item).toMatchObject({
          title: track.title,
          artist: track.artist,
          timestamp: 100,
        });
        expect(
          playbackMessage(
            "{track} · {artist} · {album} · {status} · {time.full}",
            item,
            kind,
          ).content,
        ).toBe(
          `Teardrop · Massive Attack · ${kind === "koito" ? "Unknown album" : "Mezzanine"} · Last played · <t:100:F>`,
        );
        expect(upstream.calls).toHaveLength(responses.length);
        if (kind === "librefm")
          expect(item.trackUrl).toContain("https://libre.fm/");
        if (kind === "statsfm") {
          expect(item.artwork).toBe("https://i.scdn.co/image/cover");
          expect(item.trackUrl).toBe("https://stats.fm/track/8");
        }
      } finally {
        upstream.restore();
      }
    });
  }

  test("uses personal totals from GNU FM and Maloja without treating global plays as personal", async () => {
    const upstream = temporarilyFetch(
      json({ user: { playcount: "123" } }),
      json({ track: { playcount: "999" } }),
      json({ status: "ok", amount: 45 }),
    );
    try {
      const libre = await enrichPlayback(account("librefm"), track, [
        "listener.plays",
      ]);
      const gnu = await readProvider(account("custom-librefm"), {
        operation: "details",
        track,
        fields: ["track.plays"],
      });
      const maloja = await readProvider(account("maloja"), {
        operation: "details",
        track,
        fields: ["listener.plays"],
      });
      expect(libre.totalCount).toBe(123);
      expect(gnu.items[0]?.count).toBeUndefined();
      expect(maloja.items[0]?.totalCount).toBe(45);
      expect(upstream.calls[2]?.url.pathname).toBe("/apis/mlj_1/numscrobbles");
    } finally {
      upstream.restore();
    }
  });

  test("Last.fm uses the user's API key and its active track flag", async () => {
    const provider = temporarilyFetch(
      json({
        recenttracks: {
          track: [
            {
              name: track.title,
              artist: { "#text": track.artist },
              "@attr": { nowplaying: "true" },
            },
          ],
        },
      }),
      json({ error: 10, message: "ignored provider details" }),
      Response.json({ error: 33 }, { status: 403 }),
    );
    try {
      expect(
        (await readProvider(account("lastfm"), { operation: "now" })).items[0],
      ).toMatchObject({ title: track.title, playing: true });
      expect(provider.calls[0]?.url.searchParams.get("api_key")).toBe(
        "user-lastfm-key",
      );
      await expect(
        readProvider(account("lastfm"), { operation: "validate" }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        readProvider(account("lastfm"), { operation: "validate" }),
      ).rejects.toThrow("Last.fm requires a Pro subscription");
    } finally {
      provider.restore();
    }
  });

  test("ListenBrainz falls back to the latest listen and marks unavailable statistics", async () => {
    const provider = temporarilyFetch(
      json({ payload: { listens: [] } }),
      json({
        payload: {
          listens: [
            {
              listened_at: 100,
              track_metadata: {
                track_name: track.title,
                artist_name: track.artist,
                mbid_mapping: {
                  caa_release_mbid: "fd1603b6-d6c6-43e9-9553-88032d65a942",
                  caa_id: 22022121158,
                },
              },
            },
          ],
        },
      }),
      json({ payload: { count: 20809 } }),
      new Response(null, { status: 204 }),
    );
    try {
      const connection = account("listenbrainz");
      const item = (await readProvider(connection, { operation: "now" }))
        .items[0]!;
      expect(provider.calls).toHaveLength(2);
      expect(
        await enrichPlayback(connection, item, ["listener.plays"]),
      ).toMatchObject({
        title: track.title,
        timestamp: 100,
        totalCount: 20809,
        artwork:
          "https://coverartarchive.org/release/fd1603b6-d6c6-43e9-9553-88032d65a942/22022121158-250.jpg",
      });
      expect(
        await readProvider(account("custom-listenbrainz"), {
          operation: "top",
          ranking: "tracks",
        }),
      ).toEqual({ items: [], pending: true });
      expect(provider.calls[0]?.url.pathname).toBe(
        "/1/user/tester/playing-now",
      );
      expect(provider.calls[1]?.url.pathname).toBe("/1/user/tester/listens");
      expect(provider.calls[2]?.url.pathname).toBe(
        "/1/user/tester/listen-count",
      );
    } finally {
      provider.restore();
    }
  });

  test("enriches Koito’s latest listen with its track, artist, album, and account counts", async () => {
    const provider = temporarilyFetch(
      json({ currently_playing: false }),
      json({
        items: [
          {
            time: "2026-12-21T13:30:00Z",
            track: {
              id: 8,
              title: track.title,
              artists: [{ id: 5, name: track.artist }],
            },
          },
        ],
      }),
      json({ listen_count: 20809 }),
      json({
        id: 8,
        title: track.title,
        listen_count: 12,
        album_id: 6,
        artists: [{ id: 5, name: track.artist }],
      }),
      json({ listen_count: 69 }),
      json({ title: track.album, listen_count: 23 }),
    );
    try {
      const connection = account("koito");
      const playback = await readProvider(connection, {
        operation: "now",
      });
      expect(provider.calls).toHaveLength(2);
      const result = await readProvider(connection, {
        operation: "details",
        track: playback.items[0]!,
        fields: [
          "artist.plays",
          "album.plays",
          "track.plays",
          "listener.plays",
          "album",
        ],
      });
      expect(result.items[0]).toMatchObject({
        ...track,
        count: 12,
        artistCount: 69,
        albumCount: 23,
        totalCount: 20809,
      });
      expect(provider.calls.slice(2).map(({ url }) => url.pathname)).toEqual([
        "/apis/web/v1/stats",
        "/apis/web/v1/track/8",
        "/apis/web/v1/artist/5",
        "/apis/web/v1/album/6",
      ]);
    } finally {
      provider.restore();
    }
  });

  test("stats.fm enriches current stream with artist, album, track, and listener play counts", async () => {
    const provider = temporarilyFetch(
      json({
        item: {
          date: "2026-12-21T18:56:29.714Z",
          isPlaying: true,
          progressMs: 113172,
          track: {
            id: 368809515,
            name: track.title,
            artists: [{ id: 28330499, name: track.artist }],
            albums: [{ id: 70575513, name: track.album }],
            durationMs: 227547,
          },
        },
      }),
      json({ items: { count: 20809 } }),
      json({ items: { count: 69 } }),
      json({ item: { count: 23 } }),
      json({ items: { count: 12 } }),
    );
    try {
      const connection = account("statsfm");
      const playback = (
        await readProvider(connection, {
          operation: "now",
        })
      ).items[0]!;
      expect(playback).toMatchObject({
        title: track.title,
        artist: track.artist,
        album: track.album,
        playing: true,
        durationSeconds: 227,
        statsfm: {
          track: "368809515",
          artist: "28330499",
          album: "70575513",
        },
      });
      const enriched = await enrichPlayback(connection, playback, [
        "artist.plays",
        "album.plays",
        "track.plays",
        "listener.plays",
      ]);
      expect(enriched).toMatchObject({
        title: track.title,
        count: 12,
        artistCount: 69,
        albumCount: 23,
        totalCount: 20809,
      });
      expect(
        playbackMessage(
          "{track} · {artist.plays} · {album.plays} · {track.plays} · {listener.plays}",
          enriched,
          "statsfm",
        ).content,
      ).toBe("Teardrop · 69 · 23 · 12 · 20,809");
      expect(
        provider.calls
          .slice(1)
          .every(({ url }) => url.searchParams.get("range") === "lifetime"),
      ).toBe(true);
      expect(provider.calls.map(({ url }) => url.pathname)).toEqual([
        "/api/v1/users/tester/streams/current",
        "/api/v1/users/tester/streams/stats",
        "/api/v1/users/tester/streams/artists/28330499/stats",
        "/api/v1/users/tester/streams/albums/70575513/stats",
        "/api/v1/users/tester/streams/tracks/368809515/stats",
      ]);
    } finally {
      provider.restore();
    }
  });

  test("uses Last.fm’s per-user counts and renders playback when a count is unavailable", async () => {
    const provider = temporarilyFetch(
      json({
        recenttracks: {
          track: [
            {
              name: track.title,
              artist: { "#text": track.artist },
              album: { "#text": track.album },
              "@attr": { nowplaying: "true" },
            },
          ],
        },
      }),
      json({ track: { userplaycount: "0", playcount: "5000" } }),
      new Response(null, { status: 429 }),
      json({ user: { playcount: "20809" } }),
      json({ album: { userplaycount: "23" } }),
    );
    try {
      const connection = account("lastfm");
      const result = await readProvider(connection, {
        operation: "now",
      });
      expect(
        await enrichPlayback(connection, result.items[0]!, [
          "artist.plays",
          "album.plays",
          "track.plays",
          "listener.plays",
        ]),
      ).toMatchObject({
        ...track,
        count: 0,
        albumCount: 23,
        totalCount: 20809,
      });
      expect(provider.calls[1]?.url.searchParams.get("username")).toBe(
        "tester",
      );
      expect(provider.calls[3]?.url.searchParams.get("user")).toBe("tester");
    } finally {
      provider.restore();
    }
  });

  test("fetches only the referenced play counts and reuses metadata already on the listen", async () => {
    const provider = temporarilyFetch(
      json({ user: { playcount: "20809" } }),
      json({ listen_count: 69 }),
    );
    try {
      const item = { ...track, count: 12 };
      expect(
        await enrichPlayback(
          account("lastfm"),
          item,
          templateExtras("{track} · {track.plays}"),
        ),
      ).toEqual(item);
      expect(provider.calls).toHaveLength(0);
      expect(
        await enrichPlayback(
          account("lastfm"),
          item,
          templateExtras("{listener.plays}"),
        ),
      ).toMatchObject({ totalCount: 20809 });
      expect(provider.calls[0]?.url.searchParams.get("method")).toBe(
        "user.getInfo",
      );
      const result = await readProvider(account("koito"), {
        operation: "details",
        track: { ...item, koito: { track: 8, artist: 5, album: 6 } },
        fields: templateExtras("{artist.plays}"),
      });
      expect(result.items[0]?.artistCount).toBe(69);
      expect(provider.calls[1]?.url.pathname).toBe("/apis/web/v1/artist/5");
      expect(provider.calls).toHaveLength(2);
    } finally {
      provider.restore();
    }
  });

  test("Koito validates a gated link and Maloja reads the first page of completed tracks", async () => {
    const provider = temporarilyFetch(
      json({ valid: true, user_name: "admin" }),
      json({
        items: [
          {
            time: "2025-01-01T12:00:00Z",
            track: { title: track.title, artists: [{ name: track.artist }] },
          },
        ],
      }),
      json({
        status: "ok",
        list: [
          {
            time: 100,
            track: {
              title: track.title,
              artists: [track.artist],
              album: { albumtitle: track.album, artists: [track.artist] },
            },
          },
        ],
      }),
    );
    try {
      expect(
        await readProvider(
          { ...account("koito"), key: "koito-token" },
          { operation: "validate" },
        ),
      ).toMatchObject({
        items: [{ title: track.title, artist: track.artist }],
      });
      expect(provider.calls[0]?.url.pathname).toBe(
        "/apis/listenbrainz/1/validate-token",
      );
      expect(provider.calls[1]?.url.pathname).toBe("/apis/web/v1/listens");
      expect(provider.calls[1]?.url.searchParams.get("period")).toBe(
        "all_time",
      );
      expect(
        (await readProvider(account("maloja"), { operation: "now" })).items[0],
      ).toMatchObject(track);
      expect(provider.calls[2]?.url.searchParams.get("page")).toBe("0");
    } finally {
      provider.restore();
    }
  });

  test("normalizes every ranking kind across the four API formats", async () => {
    const rankings: Ranking[] = ["artists", "albums", "tracks"];
    for (const [index, kind] of rankings.entries()) {
      const lbKey = ["artists", "releases", "recordings"][index]!;
      const lastKey = ["artist", "album", "track"][index]!;
      const lbTitle = ["artist_name", "release_name", "track_name"][index]!;
      const title = [track.artist, track.album, track.title][index]!;
      const provider = temporarilyFetch(
        json({ payload: { [lbKey]: [{ [lbTitle]: title, listen_count: 7 }] } }),
        json({
          items: [
            {
              item: {
                [kind === "artists" ? "name" : "title"]: title,
                listen_count: 7,
              },
            },
          ],
        }),
        json({
          status: "ok",
          list: [
            {
              [lastKey]:
                kind === "artists"
                  ? title
                  : { [kind === "albums" ? "albumtitle" : "title"]: title },
              scrobbles: 7,
            },
          ],
        }),
        json({
          [`top${kind}`]: { [lastKey]: [{ name: title, playcount: "7" }] },
        }),
      );
      try {
        for (const mode of [
          "listenbrainz",
          "koito",
          "maloja",
          "lastfm",
        ] as const)
          expect(
            (
              await readProvider(account(mode), {
                operation: "top",
                ranking: kind,
              })
            ).items[0],
          ).toMatchObject({ title, count: 7 });
      } finally {
        provider.restore();
      }
    }
  });
});

describe("/fm templates", () => {
  const classicEmbed = "{embed}$v{title: {track}}$v{description: {artist}}";
  test("keeps saved embeds and renders custom fields, links, and playback labels", () => {
    const template =
      classicEmbed +
      "$v{field: Album && {album}}$v{image: https://images.example.com/cover.jpg}$v{button: Open && https://music.example.com/track}";
    validateMusicTemplate(template);
    const { body } = previewMusicTemplate(template, true, "lastfm");
    expect(body.content).toBeUndefined();
    expect(body.embeds?.[0]).toMatchObject({
      title: track.title,
      fields: [{ name: "Album", value: track.album }],
      image: { url: "https://images.example.com/cover.jpg" },
    });
    expect(body.components?.[0]).toMatchObject({
      components: [{ url: "https://music.example.com/track" }],
    });
  });

  test("uses CV2 by default with attribution and artwork", () => {
    const item = {
      ...track,
      playing: true,
      artwork: "https://images.example.com/cover.jpg",
      durationSeconds: 331,
      count: 12,
      artistCount: 69,
      albumCount: 23,
      totalCount: 20809,
      trackUrl: "https://www.last.fm/music/Massive+Attack/_/Teardrop",
    };
    const body = playbackMessage(null, item, "lastfm", {
      name: "Music listener",
      id: "123456789012345678",
      showAttribution: true,
    });
    expect(body.flags).toBe(32768);
    expect(body.content).toBeUndefined();
    expect(body.components?.[0]).toMatchObject({
      type: 17,
      components: [
        { type: 10, content: "<@123456789012345678>" },
        {
          type: 9,
          components: [
            {
              content:
                "-# Now playing for [Music listener](https://discord.com/users/123456789012345678)",
            },
            {
              content:
                "### [Teardrop](<https://www.last.fm/music/Massive+Attack/_/Teardrop>)",
            },
            { content: "**Massive Attack** · *Mezzanine*" },
          ],
          accessory: {
            type: 11,
            media: { url: item.artwork },
            description: "Album cover",
          },
        },
        {
          type: 10,
          content:
            "-# 69 artist scrobbles · 23 album scrobbles · 12 track scrobbles\n-# 20,809 total scrobbles",
        },
      ],
    });
    expect(
      previewMusicTemplate(defaultPlayingTemplate, true, "lastfm", item, {
        name: "Music listener",
      }).body,
    ).toEqual(
      playbackMessage(null, item, "lastfm", {
        name: "Music listener",
        id: "123456789012345678",
      }),
    );
    expect(playbackMessage("", track, "maloja").flags).toBe(32768);
    expect(
      playbackMessage("{cv2}$v{container: broken}", track, "maloja").flags,
    ).toBe(32768);
  });

  test("imports the default section and keeps dynamic artwork after edits", () => {
    const { body } = compileMusicTemplate(defaultPlayingTemplate);
    expect(body.components?.[0]).toMatchObject({
      type: 17,
      components: [
        {
          type: 9,
          components: [
            { content: "-# Now playing for [{listener}]({listener.url})" },
            { content: "### {track.link}" },
            { content: "{track.details}" },
          ],
          accessory: { type: 11, media: { url: "{artwork}" } },
        },
        {
          content:
            "-# {artist.plays} artist scrobbles · {album.plays} album scrobbles · {track.plays} track scrobbles\n-# {listener.plays} total scrobbles",
        },
      ],
    });
    expect(buildScriptMessage(defaultPlayingTemplate).success).toBe(false);
    const edited = defaultPlayingTemplate.replace(
      "### {track.link}",
      "### My pick: {track.link}",
    );
    const artwork = "https://images.example.com/cover.jpg";
    const withCover = playbackMessage(
      edited,
      { ...track, artwork, playing: true },
      "lastfm",
      { name: "Music listener", id: "123456789012345678" },
    );
    expect(withCover.components?.[0]).toMatchObject({
      components: [
        {
          components: [
            {
              content:
                "-# Now playing for [Music listener](https://discord.com/users/123456789012345678)",
            },
            { content: "### My pick: Teardrop" },
            { content: "**Massive Attack** · *Mezzanine*" },
          ],
          accessory: { media: { url: artwork } },
        },
        { content: "-# Last.fm" },
      ],
    });
    const noCover = playbackMessage(
      edited,
      { ...track, playing: true },
      "listenbrainz",
      { name: "Music listener", id: "123456789012345678" },
    );
    expect(noCover.components?.[0]).toMatchObject({
      components: [
        {
          type: 10,
          content:
            "-# Now playing for [Music listener](https://discord.com/users/123456789012345678)",
        },
        { type: 10, content: "### My pick: Teardrop" },
        { type: 10, content: "**Massive Attack** · *Mezzanine*" },
        { content: "-# ListenBrainz" },
      ],
    });
  });

  test("renders the last-played default with the listener link and time", () => {
    const body = playbackMessage(
      null,
      {
        ...track,
        timestamp: Date.parse("2026-12-21T02:31:41Z") / 1000,
      },
      "lastfm",
      {
        name: "Music listener",
        id: "123456789012345678",
      },
    );
    expect(JSON.stringify(body.components)).toContain(
      "-# Last played by [Music listener](https://discord.com/users/123456789012345678) · <t:1797820301:F>",
    );
  });

  test("renders text and custom CV2 with the new variables", () => {
    const text = previewMusicTemplate(
      "{listener} · {playback} · {track} ({duration})",
      false,
      "lastfm",
    );
    expect(text.kind).toBe("text");
    expect(text.body.content).toContain("Samy Listener · Last played");
    expect(text.body.content).toContain("Teardrop (5:31)");
    const cv2 = previewMusicTemplate(
      "{cv2}$v{container}$v{text: {track.link}}$v{button: {provider} && https://www.last.fm}",
      true,
      "lastfm",
    );
    expect(cv2.kind).toBe("cv2");
    expect(JSON.stringify(cv2.body)).toContain(
      "[Teardrop](<https://www.last.fm/",
    );
    expect(JSON.stringify(cv2.body)).toContain('"label":"Last.fm"');
    const listener = previewMusicTemplate(
      "[{listener}]({listener.url})",
      true,
      "lastfm",
    );
    expect(listener.body.content).toContain(
      "[Samy Listener](https://discord.com/users/123456789012345678)",
    );
  });

  test("uses the actual song and native Discord timestamps for last played", () => {
    const result = previewMusicTemplate(
      "Last played · {time.full} ({time})\n{track}",
      false,
      "librefm",
      {
        title: "My live track",
        timestamp: Date.parse("2026-12-21T02:31:41Z") / 1000,
      },
    );
    expect(result.body.content).toBe(
      "Last played · <t:1797820301:F> (<t:1797820301:R>)\nMy live track",
    );
  });

  test("rejects unsafe links and keeps provider metadata as text", () => {
    expect(() =>
      validateMusicTemplate(
        classicEmbed + "$v{image: http://images.example.com/cover.jpg}",
      ),
    ).toThrow("HTTPS");
    expect(() =>
      validateMusicTemplate(
        "{cv2}$v{container}$v{text: {track}}$v{button: Open && http://images.example.com}",
      ),
    ).toThrow("HTTPS");
    const body = playbackMessage(
      defaultPlayingTemplate,
      { title: "mix $v{button: fake}", playing: true },
      "listenbrainz",
    );
    expect(JSON.stringify(body.components)).toContain("button: fake");
    expect(JSON.stringify(body.components)).not.toContain('"type":2,');
    expect(
      playbackMessage("My custom message", track, "maloja").content,
    ).toContain("Teardrop");
  });
});
