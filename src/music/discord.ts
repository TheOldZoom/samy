import {
  ApplicationCommandOptionType as Option,
  ComponentType,
  escapeMarkdown,
  TextInputStyle,
  type APIApplicationCommandBasicOption,
  type ChatInputCommandInteraction,
  type InteractionReplyOptions,
} from "discord.js";
import Command, { Subcommand } from "@/classes/Command";
import type { Interaction } from "@/classes/Interaction";
import {
  MusicError,
  isSelfHosted,
  providers,
  providerSchema,
  rankingSchema,
  type MusicItem,
  type MusicOperation,
} from "./protocol";
import { enrichPlayback, musicRequest } from "./relay";
import {
  linkMusic,
  loadConnection,
  readMusicProfile,
  unlinkMusic,
  updateMusicPreferences,
} from "./settings";
import {
  defaultLastPlayedTemplate,
  defaultPlayingTemplate,
  playbackMessage,
  templateExtras,
} from "./template";

const userOption: APIApplicationCommandBasicOption = {
  name: "user",
  description: "Look up someone who shares their music profile",
  type: Option.User,
};
const noMentions: InteractionReplyOptions["allowedMentions"] = { parse: [] };

function message(error: unknown) {
  return error instanceof MusicError
    ? error.message
    : "Music is temporarily unavailable. Try again later.";
}

function listRow(item: MusicItem, index: number) {
  const title = escapeMarkdown(item.title.slice(0, 85));
  const artist = item.artist && escapeMarkdown(item.artist.slice(0, 50));
  const detail =
    item.count !== undefined
      ? `${item.count.toLocaleString("en-US")} plays`
      : item.timestamp !== undefined
        ? `<t:${item.timestamp}:R>`
        : undefined;
  return [`${index + 1}. **${title}**`, artist, detail]
    .filter(Boolean)
    .join(" · ");
}

async function musicReply(
  interaction: Interaction<ChatInputCommandInteraction>,
  request: MusicOperation,
) {
  const shareResponse =
    interaction.getOptionValue("ephemeral", Option.Boolean) === false;
  await interaction.defer(true);
  let data: InteractionReplyOptions;
  try {
    const target =
      interaction.getOptionValue("user", Option.User) ?? interaction.user.id;
    const self = target === interaction.user.id;
    const profile = await readMusicProfile(target);
    if (!self && (!profile?.provider || !profile.share))
      throw new MusicError(404, "This user hasn’t shared a music profile.");
    if (!profile?.provider)
      throw new MusicError(
        404,
        "Connect your music account with `/scrobble link`.",
      );
    const connection = loadConnection(profile);
    const { items, pending } = await musicRequest(connection, request);
    const playback = items[0];
    if (!playback)
      throw new MusicError(
        404,
        pending
          ? "The provider hasn’t calculated these statistics yet."
          : request.operation === "top"
            ? "There are no rankings yet."
            : "There are no listens yet.",
      );
    if (request.operation === "now") {
      const listener = self
        ? interaction.user
        : interaction.options?.getUser("user");
      const fallback = playback.playing
        ? defaultPlayingTemplate
        : defaultLastPlayedTemplate;
      let template =
        (self
          ? playback.playing
            ? profile.playingTemplate
            : profile.lastPlayedTemplate
          : null) || fallback;
      let extras;
      try {
        extras = templateExtras(template);
      } catch (error) {
        if (!(error instanceof MusicError)) throw error;
        template = fallback;
        extras = templateExtras(template);
      }
      const item = await enrichPlayback(connection, playback, extras);
      data = playbackMessage(template, item, connection.provider, {
        account: connection.account,
        name: listener?.displayName,
        username: listener?.username,
        id: target,
        showAttribution: !self,
      });
    } else {
      const heading =
        request.operation === "top"
          ? `Top ${request.ranking} · All time`
          : "Recent listens";
      const description = items.map(listRow).join("\n");
      data = {
        embeds: [
          {
            title: heading,
            description,
            footer: { text: providers[connection.provider] },
          },
        ],
        content: self ? undefined : `<@${target}>`,
      };
    }
  } catch (error) {
    await interaction.reply({
      content: message(error),
      allowedMentions: noMentions,
    });
    return;
  }
  const reply = { ...data, allowedMentions: noMentions };
  await interaction.reply(reply);
  if (shareResponse) {
    const posted = await interaction
      .followUp({ ...reply, ephemeral: false })
      .then(
        () => true,
        () => false,
      );
    if (posted) await interaction.deleteReply().catch(() => {});
  }
}

const requiredProvider: APIApplicationCommandBasicOption = {
  name: "provider",
  description: "The service that stores your listening history",
  type: Option.String,
  required: true,
  choices: Object.entries(providers).map(([value, name]) => ({ name, value })),
};

function field(
  custom_id: string,
  label: string,
  max_length: number,
  required: boolean,
  placeholder?: string,
) {
  return {
    type: ComponentType.ActionRow as const,
    components: [
      {
        type: ComponentType.TextInput as const,
        custom_id,
        label,
        max_length,
        required,
        placeholder,
        style: TextInputStyle.Short,
      },
    ],
  };
}

export async function submitMusicLink(
  interaction: Interaction,
  provider: string | undefined,
) {
  if (!interaction.isModal()) return;
  await interaction.defer(true);
  try {
    const fieldValue = (name: string) =>
      interaction.fields.fields.has(name)
        ? interaction.getModalValue(name)
        : undefined;
    const linked = await linkMusic(interaction.user.id, {
      provider,
      base: fieldValue("base"),
      account: fieldValue("account"),
      key: fieldValue("key"),
    });
    const kind = providerSchema.parse(linked.provider);
    await interaction.reply({
      content: `Connected to **${providers[kind]}**. Try \`/fm\`.`,
      allowedMentions: noMentions,
    });
  } catch (error) {
    await interaction.reply({
      content: message(error),
      allowedMentions: noMentions,
    });
  }
}

export const fmCommand = new Command({
  name: "fm",
  description: "Show the music you’re playing or last listened to",
  category: "integrations",
  everywhere: true,
  ephemeral: true,
  options: [userOption],
  execute: (_, interaction) => musicReply(interaction, { operation: "now" }),
});

export const scrobbleCommand = new Command({
  name: "scrobble",
  description: "View your listening history and manage your music account",
  category: "integrations",
  everywhere: true,
  subcommands: [
    new Subcommand({
      name: "recent",
      description: "Show five recent listens",
      ephemeral: true,
      options: [userOption],
      execute: (_, interaction) =>
        musicReply(interaction, { operation: "recent" }),
    }),
    new Subcommand({
      name: "top",
      description: "Show all-time listening rankings",
      ephemeral: true,
      options: [
        {
          name: "type",
          description: "What to rank",
          type: Option.String,
          required: true,
          choices: rankingSchema.options.map((value) => ({
            name: value[0]!.toUpperCase() + value.slice(1),
            value,
          })),
        },
        userOption,
      ],
      async execute(_, interaction) {
        const type = rankingSchema.safeParse(
          interaction.getOptionValue("type", Option.String),
        );
        if (!type.success) return;
        await musicReply(interaction, { operation: "top", ranking: type.data });
      },
    }),
    new Subcommand({
      name: "link",
      description: "Connect or switch your music provider",
      options: [requiredProvider],
      cooldown: 5,
      async execute(_, interaction) {
        const provider = providerSchema.safeParse(
          interaction.getOptionValue("provider", Option.String),
        );
        if (!provider.success) return;
        const selected = provider.data;
        const components = [];
        if (isSelfHosted(selected))
          components.push(
            field(
              "base",
              "Server URL",
              300,
              true,
              "https://scrobbles.example.com",
            ),
          );
        if (selected !== "koito" && selected !== "maloja")
          components.push(
            field(
              "account",
              "Username",
              100,
              ["lastfm", "librefm", "custom-librefm"].includes(selected),
            ),
          );
        components.push(
          field(
            "key",
            selected === "lastfm" ? "Last.fm API key" : "API token",
            512,
            selected === "lastfm",
          ),
        );
        await interaction.showModal({
          custom_id: `music:link:${selected}`,
          title: `Connect ${providers[selected]}`,
          components,
        });
      },
    }),
    new Subcommand({
      name: "unlink",
      description: "Disconnect your listening account",
      async execute(_, interaction) {
        try {
          await unlinkMusic(interaction.user.id);
          await interaction.reply({
            content: "Music account disconnected.",
            ephemeral: true,
          });
        } catch (error) {
          await interaction.reply({ content: message(error), ephemeral: true });
        }
      },
    }),
    new Subcommand({
      name: "share",
      description: "Choose whether others can look up your listening profile",
      options: [
        {
          name: "enabled",
          description: "Allow lookups by other users",
          type: Option.Boolean,
          required: true,
        },
      ],
      async execute(_, interaction) {
        try {
          const share =
            interaction.getOptionValue("enabled", Option.Boolean) === true;
          await updateMusicPreferences(interaction.user.id, { share });
          await interaction.reply({
            content: share
              ? "Other users can now look up your listening profile."
              : "Other users can no longer look up your listening profile.",
            ephemeral: true,
          });
        } catch (error) {
          await interaction.reply({ content: message(error), ephemeral: true });
        }
      },
    }),
    new Subcommand({
      name: "settings",
      description: "Open your music settings and embed editor",
      async execute(_, interaction) {
        const url = new URL(
          "/dashboard/settings?tab=music",
          process.env.WEBSITE_URL || "https://samy.zoomhub.xyz",
        );
        await interaction.reply({
          content: `[Open music settings](${url.href})`,
          ephemeral: true,
        });
      },
    }),
  ],
});
