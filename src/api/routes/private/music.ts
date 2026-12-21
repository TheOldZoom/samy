import { z } from "zod";
import { fail, okay, snowflake, type Body } from "../../http/private-response";
import { MusicError, musicItem, providerSchema } from "@/music/protocol";
import {
  compileMusicTemplate,
  defaultLastPlayedTemplate,
  defaultPlayingTemplate,
  previewMusicTemplate,
  templateExtras,
} from "@/music/template";
import { enrichPlayback, missingExtras } from "@/music/relay";
import {
  linkMusic,
  loadConnection,
  musicSettings,
  readLivePreview,
  readMusicProfile,
  unlinkMusic,
  updateMusicPreferences,
} from "@/music/settings";

const preferences = z.strictObject({
  share: z.boolean().optional(),
  template: z.string().max(16_000).nullable().optional(),
  playingTemplate: z.string().max(16_000).nullable().optional(),
  lastPlayedTemplate: z.string().max(16_000).nullable().optional(),
});

const preview = z.object({
  script: z.string().max(16_000),
  layoutOnly: z.boolean().optional(),
  playing: z.boolean().default(false),
  provider: providerSchema.default("listenbrainz"),
  track: musicItem.nullish(),
  account: z.string().max(100).nullish(),
  listener: z
    .object({
      name: z.string().max(100).optional(),
      username: z.string().max(100).optional(),
    })
    .optional(),
});

export async function musicRoute(
  userId: string,
  method: string,
  resource: string,
  body: Body,
) {
  if (!snowflake(userId)) return fail(400, "Invalid Discord account");
  try {
    if (!resource && method === "GET")
      return okay({
        ...musicSettings(await readMusicProfile(userId)),
        defaultTemplates: {
          playing: defaultPlayingTemplate,
          lastPlayed: defaultLastPlayedTemplate,
        },
      });
    if (resource === "playback" && method === "GET")
      return okay(await readLivePreview(userId));
    if (resource === "connection" && method === "PUT")
      return okay(musicSettings(await linkMusic(userId, body)));
    if (resource === "connection" && method === "DELETE")
      return okay(musicSettings(await unlinkMusic(userId)));
    if (resource === "preferences" && method === "PATCH") {
      const changes = preferences.safeParse(body);
      if (!changes.success || Object.keys(changes.data).length === 0)
        return fail(400, "Enter valid music preferences");
      return okay(
        musicSettings(await updateMusicPreferences(userId, changes.data)),
      );
    }
    if (resource === "preview" && method === "POST") {
      const input = preview.safeParse(body);
      if (!input.success) return fail(400, "Enter a valid message script");
      if (input.data.layoutOnly)
        return okay(compileMusicTemplate(input.data.script));
      const { provider, script } = input.data;
      let track = input.data.track;
      if (track) {
        const fields = missingExtras(provider, track, templateExtras(script));
        if (fields.length) {
          const profile = await readMusicProfile(userId);
          if (
            profile?.provider === provider &&
            (profile.account ?? "") === (input.data.account ?? "")
          )
            track = await enrichPlayback(
              loadConnection(profile),
              track,
              fields,
            );
        }
      }
      return okay(
        previewMusicTemplate(script, input.data.playing, provider, track, {
          ...input.data.listener,
          account: input.data.account ?? undefined,
          id: userId,
        }),
      );
    }
    return fail(405, "Method not allowed");
  } catch (error) {
    return error instanceof MusicError
      ? fail(error.status, error.message)
      : fail(503, "Music settings are temporarily unavailable");
  }
}
