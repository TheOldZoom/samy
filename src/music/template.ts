import {
  ComponentType,
  escapeMarkdown,
  type APIEmbed,
  type APISectionComponent,
  type APITextDisplayComponent,
} from "discord.js";
import { buildScriptMessage } from "@/libs/scripting";
import type { ScriptMessage } from "@/libs/scripting/buildScriptMessage";
import { CV2_LIMITS, EMBED_LIMITS } from "@/libs/scripting/common/limits";
import {
  MusicError,
  providers,
  type MusicExtra,
  type MusicItem,
  type Provider,
} from "./protocol";

const artworkVariable = "{artwork}";
const countFields = [
  "artist.plays",
  "album.plays",
  "track.plays",
  "listener.plays",
] as const;
const countFooter =
  "-# {artist.plays} artist scrobbles · {album.plays} album scrobbles · {track.plays} track scrobbles\n-# {listener.plays} total scrobbles";

function defaultMusicCard(byline: string) {
  return [
    "{cv2}",
    "$v{container: #a887ff}",
    "$v{section}",
    `$v{text: -# ${byline}}`,
    "$v{text: ### {track.link}}",
    "$v{text: {track.details}}",
    `$v{thumbnail: ${artworkVariable} && Album cover}`,
    `$v{text: ${countFooter}}`,
  ].join("");
}

export const defaultPlayingTemplate = defaultMusicCard(
  "Now playing for [{listener}]({listener.url})",
);
export const defaultLastPlayedTemplate = defaultMusicCard(
  "Last played by [{listener}]({listener.url}) · {time.full}",
);

function isDefaultMusicTemplate(template: string) {
  return (
    template === defaultPlayingTemplate ||
    template === defaultLastPlayedTemplate
  );
}

type Listener = {
  account?: string;
  name?: string;
  username?: string;
  id?: string;
  showAttribution?: boolean;
};

function plain(value: string, limit = 200) {
  return escapeMarkdown(value.replace(/[\r\n]+/g, " ")).slice(0, limit);
}

function isHttpsUrl(value: string) {
  const url = URL.parse(value);
  return (
    url?.protocol === "https:" &&
    !url.username &&
    !url.password &&
    value.length <= 2048
  );
}

function httpsUrl(value: string | undefined) {
  if (value && !isHttpsUrl(value))
    throw new MusicError(400, "Use HTTPS URLs for message images and links");
}

function scrobbleCount(count: number, label: string) {
  return `${count.toLocaleString("en-US")} ${label} ${count === 1 ? "scrobble" : "scrobbles"}`;
}

function authoredText(embed: APIEmbed) {
  return [
    embed.title,
    embed.description,
    embed.footer?.text,
    embed.author?.name,
    ...(embed.fields?.flatMap((field) => [field.name, field.value]) ?? []),
  ];
}

function embedUrls(embed: APIEmbed) {
  for (const url of [
    embed.url,
    embed.image?.url,
    embed.thumbnail?.url,
    embed.author?.url,
    embed.author?.icon_url,
    embed.footer?.icon_url,
  ])
    httpsUrl(url);
}

export function compileMusicTemplate(template: string) {
  if (!template.trim() || template.length > 16_000)
    throw new MusicError(400, "Enter a message script up to 16,000 characters");
  const compiled = buildScriptMessage(template, {
    thumbnailUrlVariable: artworkVariable,
  });
  if (!compiled.success) throw new MusicError(400, compiled.error);
  if (compiled.message.deleteMs !== undefined)
    throw new MusicError(
      400,
      "Automatic deletion is unavailable for /fm messages",
    );
  return compiled.message;
}

const variableExtras: Partial<Record<string, readonly MusicExtra[]>> = {
  "artist.plays": ["artist.plays"],
  "album.plays": ["album.plays"],
  "track.plays": ["track.plays"],
  "listener.plays": ["listener.plays"],
  "scrobbles.artist": ["artist.plays"],
  "scrobbles.album": ["album.plays"],
  "scrobbles.track": ["track.plays"],
  "scrobbles.total": ["listener.plays"],
  "scrobbles.summary": countFields,
  plays: ["track.plays"],
  album: ["album"],
  "track.details": ["album"],
  "track.link": ["track.link"],
  "track.mbid": ["track.mbid"],
  duration: ["duration"],
  "duration.seconds": ["duration"],
  "playback.details": ["track.plays", "duration"],
};

export function templateExtras(template: string): MusicExtra[] {
  const { body } = compileMusicTemplate(template);
  const extras = new Set<MusicExtra>();
  function scan(value: unknown) {
    if (typeof value !== "string") return;
    for (const [, key] of value.matchAll(/\{([\w.]+)\}/g)) {
      if (key && Object.hasOwn(variableExtras, key))
        variableExtras[key]?.forEach((field) => extras.add(field));
    }
  }
  function visit(node: unknown) {
    if (!node || typeof node !== "object") return;
    const part = node as Record<string, unknown>;
    scan(part.content);
    scan(part.label);
    scan(part.description);
    if (
      part.type === ComponentType.Thumbnail &&
      (part.media as { url?: string } | undefined)?.url === artworkVariable
    )
      extras.add("artwork");
    for (const key of ["components", "items"] as const) {
      if (Array.isArray(part[key])) part[key].forEach(visit);
    }
    visit(part.accessory);
  }
  scan(body.content);
  body.embeds?.flatMap(authoredText).forEach(scan);
  body.components?.forEach(visit);
  return [...extras];
}

function sectionArtwork(
  section: APISectionComponent,
  artwork: string | undefined,
): (APISectionComponent | APITextDisplayComponent)[] {
  const { accessory } = section;
  if (
    accessory.type !== ComponentType.Thumbnail ||
    accessory.media.url !== artworkVariable
  )
    return [section];
  if (!artwork || !isHttpsUrl(artwork)) return section.components;
  accessory.media.url = artwork;
  return [section];
}

function renderTemplate(
  template: string,
  item: MusicItem,
  provider: Provider,
  listener: Listener,
) {
  const { kind, body } = compileMusicTemplate(template);

  const status = item.playing ? "Now playing" : "Last played";
  const time = item.timestamp === undefined ? "" : `<t:${item.timestamp}:R>`;
  const timeFull =
    item.timestamp === undefined ? "" : `<t:${item.timestamp}:F>`;
  const playback = [status, timeFull].filter(Boolean).join(" · ");
  const track = plain(item.title) || "Unknown track";
  const artist = item.artist ? plain(item.artist) : "Unknown artist";
  const album = item.album ? plain(item.album) : undefined;
  const seconds = item.durationSeconds;
  const duration =
    seconds === undefined
      ? undefined
      : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  const plays = item.count?.toLocaleString("en-US");
  const recordingLink =
    item.recordingMbid &&
    `https://musicbrainz.org/recording/${item.recordingMbid}`;
  const trackUrl = item.trackUrl || recordingLink;
  const listenerName = plain(
    listener.name ??
      listener.username ??
      listener.account ??
      "Unknown listener",
    100,
  );
  const listenerUrl =
    listener.id && /^\d{17,20}$/.test(listener.id)
      ? `https://discord.com/users/${listener.id}`
      : "Unavailable";
  const listenerLink =
    listenerUrl === "Unavailable"
      ? listenerName
      : `[${listenerName}](<${listenerUrl}>)`;
  const byline = item.playing
    ? `Now playing for ${listenerLink}`
    : [`Last played by ${listenerLink}`, timeFull].filter(Boolean).join(" · ");
  const trackScrobbles = [
    [item.artistCount, "artist"],
    [item.albumCount, "album"],
    [item.count, "track"],
  ] as const;
  const singleLine = trackScrobbles
    .flatMap(([count, label]) =>
      count === undefined ? [] : [scrobbleCount(count, label)],
    )
    .join(" · ");
  const totalLine =
    item.totalCount === undefined
      ? ""
      : scrobbleCount(item.totalCount, "total");
  const countSummary =
    [singleLine, totalLine].filter(Boolean).join("\n-# ") ||
    providers[provider];
  const values: Record<string, string> = {
    track,
    "track.link": trackUrl ? `[${track}](<${trackUrl}>)` : track,
    "track.mbid": item.recordingMbid ?? "Unavailable",
    "track.details": album ? `**${artist}** · *${album}*` : `**${artist}**`,
    artist,
    album: album ?? "Unknown album",
    provider: providers[provider],
    username: listener.account ? plain(listener.account, 100) : "Unavailable",
    status,
    playback,
    "playback.byline": byline,
    "playback.details": [
      providers[provider],
      plays === undefined
        ? ""
        : `${plays} ${item.count === 1 ? "play" : "plays"}`,
      duration,
    ]
      .filter(Boolean)
      .join(" · "),
    time: time || "Time unavailable",
    "time.full": timeFull || "Time unavailable",
    timestamp: String(item.timestamp ?? "Unavailable"),
    duration: duration ?? "Unknown duration",
    "duration.seconds": String(seconds ?? "Unavailable"),
    plays: plays ?? "Unavailable",
    "artist.plays": item.artistCount?.toLocaleString("en-US") ?? "Unavailable",
    "album.plays": item.albumCount?.toLocaleString("en-US") ?? "Unavailable",
    "track.plays": plays ?? "Unavailable",
    "listener.plays": item.totalCount?.toLocaleString("en-US") ?? "Unavailable",
    "scrobbles.artist":
      item.artistCount?.toLocaleString("en-US") ?? "Unavailable",
    "scrobbles.album":
      item.albumCount?.toLocaleString("en-US") ?? "Unavailable",
    "scrobbles.track": plays ?? "Unavailable",
    "scrobbles.total":
      item.totalCount?.toLocaleString("en-US") ?? "Unavailable",
    "scrobbles.summary": countSummary,
    listener: listenerName,
    "listener.link": listenerLink,
    "listener.username": plain(listener.username ?? "Unavailable", 100),
    "listener.id": listener.id ?? "Unavailable",
    "listener.url": listenerUrl,
  };
  let hasTrack = false;
  const replace = (value: string, limit: number, visible = true) => {
    const result = value.replace(/\{([\w.]+)\}/g, (token, key: string) => {
      if (!Object.hasOwn(values, key)) return token;
      if (visible) {
        hasTrack ||= key === "track" || key === "track.link";
      }
      return values[key]!;
    });
    if (result.length > limit)
      throw new MusicError(
        400,
        "The rendered message exceeds Discord’s text limits",
      );
    return result;
  };
  const optional = (value: string | undefined, limit: number) =>
    value === undefined ? undefined : replace(value, limit);

  function header() {
    return [
      listener.showAttribution && listener.id ? `<@${listener.id}>` : "",
      hasTrack ? "" : `**${track}**${item.artist ? ` · ${values.artist}` : ""}`,
    ]
      .filter(Boolean)
      .join("\n");
  }

  if (kind === "cv2") {
    const components = (body.components ?? []).flatMap<
      NonNullable<typeof body.components>[number]
    >((component) => {
      if (component.type === ComponentType.Section)
        return sectionArtwork(component, item.artwork);
      if (component.type === ComponentType.Container)
        component.components = component.components.flatMap<
          (typeof component.components)[number]
        >((child) =>
          child.type === ComponentType.Section
            ? sectionArtwork(child, item.artwork)
            : [child],
        );
      return [component];
    });
    let textLength = 0;
    let componentCount = 0;
    function visit(node: unknown) {
      if (!node || typeof node !== "object") return;
      const part = node as Record<string, unknown>;
      if (typeof part.type === "number") componentCount++;
      if (
        part.type === ComponentType.TextDisplay &&
        typeof part.content === "string"
      ) {
        part.content =
          part.content === countFooter
            ? `-# ${countSummary}`
            : replace(part.content, CV2_LIMITS.textContent);
        textLength += String(part.content).length;
      }
      if (typeof part.url === "string") httpsUrl(part.url);
      if (typeof part.label === "string")
        part.label = replace(part.label, 80, false);
      if (typeof part.description === "string")
        part.description = replace(part.description, 1024, false);
      for (const key of ["components", "items"] as const) {
        const children = part[key];
        if (Array.isArray(children)) children.forEach(visit);
      }
      for (const key of ["media", "accessory", "file"] as const)
        visit(part[key]);
    }
    components.forEach(visit);
    const prefix = header();
    if (prefix) {
      const display = {
        type: ComponentType.TextDisplay as const,
        content: prefix,
      };
      const first = components[0];
      if (
        isDefaultMusicTemplate(template) &&
        first?.type === ComponentType.Container
      )
        first.components.unshift(display);
      else components.unshift(display);
      textLength += prefix.length;
      componentCount++;
    }
    if (
      textLength > CV2_LIMITS.textContent ||
      componentCount > CV2_LIMITS.topLevelComponents
    )
      throw new MusicError(
        400,
        "The rendered Components V2 message exceeds Discord’s limits",
      );
    return {
      kind,
      body: { components, flags: body.flags },
    } satisfies ScriptMessage;
  }

  const embeds = body.embeds?.map((embed): APIEmbed => {
    embedUrls(embed);
    return {
      ...embed,
      title: optional(embed.title, EMBED_LIMITS.title),
      description: optional(embed.description, EMBED_LIMITS.description),
      author: embed.author && {
        ...embed.author,
        name: replace(embed.author.name, EMBED_LIMITS.authorName),
      },
      footer: embed.footer && {
        ...embed.footer,
        text: replace(embed.footer.text, EMBED_LIMITS.footerText),
      },
      fields: embed.fields?.map((field) => ({
        ...field,
        name: replace(field.name, EMBED_LIMITS.fieldName),
        value: replace(field.value, EMBED_LIMITS.fieldValue),
      })),
    };
  });
  if (
    (embeds ?? [])
      .flatMap(authoredText)
      .reduce((total, part) => total + (part?.length ?? 0), 0) >
    EMBED_LIMITS.totalCharacters
  )
    throw new MusicError(
      400,
      "The rendered embeds exceed Discord’s total character limit",
    );

  const components = body.components?.map((row) => {
    if (row.type !== ComponentType.ActionRow)
      throw new MusicError(400, "Use link buttons in the embed");
    return {
      ...row,
      components: row.components.map((button) => {
        if (button.type !== ComponentType.Button || !("url" in button))
          throw new MusicError(400, "Use link buttons in the embed");
        httpsUrl(button.url);
        return {
          ...button,
          label: button.label && replace(button.label, 80, false),
        };
      }),
    };
  });
  const caption = optional(body.content, 2000);
  const content = [header(), caption].filter(Boolean).join("\n");
  if (content.length > 2000)
    throw new MusicError(
      400,
      "The rendered message exceeds Discord’s text limit",
    );
  return {
    kind,
    body: { content: content || undefined, embeds, components },
  } satisfies ScriptMessage;
}

export function previewMusicTemplate(
  template: string,
  playing: boolean,
  provider: Provider,
  track?: MusicItem | null,
  listener: Listener = {},
) {
  const example: MusicItem = {
    title: "Teardrop",
    artist: "Massive Attack",
    album: "Mezzanine",
    timestamp: Math.floor(Date.now() / 1000) - 300,
    durationSeconds: 331,
    count: 12,
    artistCount: 69,
    albumCount: 23,
    totalCount: 20809,
    artwork:
      "https://coverartarchive.org/release/fd1603b6-d6c6-43e9-9553-88032d65a942/front-250",
    trackUrl: "https://www.last.fm/music/Massive+Attack/_/Teardrop",
  };
  const item = track ?? example;
  return renderTemplate(
    template,
    {
      ...item,
      playing,
      timestamp: playing && !item.playing ? undefined : item.timestamp,
    },
    provider,
    {
      account: "moonroom",
      name: "Samy Listener",
      username: "moonroom",
      id: "123456789012345678",
      ...listener,
    },
  );
}

export function validateMusicTemplate(template: string) {
  previewMusicTemplate(template, true, "custom-listenbrainz");
  previewMusicTemplate(template, false, "custom-listenbrainz");
}

export function playbackMessage(
  template: string | null,
  item: MusicItem,
  provider: Provider,
  listener: Listener = {},
) {
  if (template) {
    try {
      return renderTemplate(template, item, provider, listener).body;
    } catch (error) {
      if (!(error instanceof MusicError)) throw error;
    }
  }
  return renderTemplate(
    item.playing ? defaultPlayingTemplate : defaultLastPlayedTemplate,
    item,
    provider,
    listener,
  ).body;
}
