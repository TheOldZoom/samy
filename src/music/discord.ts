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
import type Client from "@/classes/Client";
import type { Interaction } from "@/classes/Interaction";
import { Container, Text, v2 } from "@/utils/ui/components";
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
  client: Client,
  interaction: Interaction<ChatInputCommandInteraction>,
  request: MusicOperation,
) {
  const ephemeral =
    interaction.getOptionValue("ephemeral", Option.Boolean) === true;
  await interaction.defer(ephemeral);
  let data: InteractionReplyOptions;
  try {
    const target =
      interaction.getOptionValue("user", Option.User) ?? interaction.user.id;
    const self = target === interaction.user.id;
    const profile = await readMusicProfile(target);
    if (!self && (!profile?.provider || !profile.share)) {
      client.logger.info(
        { user: interaction.user.id, target },
        "music profile not shared",
      );
      throw new MusicError(404, "This user hasn’t shared a music profile.");
    }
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
      const description = (
        request.operation === "recent" ? items.slice(0, 5) : items
      )
        .map(listRow)
        .join("\n");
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
    client.logger.info(
      {
        user: interaction.user.id,
        provider: connection.provider,
        operation: request.operation,
      },
      "music reply sent",
    );
  } catch (error) {
    client.logger.warn(
      {
        user: interaction.user.id,
        error: error instanceof Error ? error.message : String(error),
      },
      "music reply failed",
    );
    await interaction.reply({
      ...v2(new Container().text(Text(message(error)))),
      ephemeral,
      allowedMentions: noMentions,
    });
    return;
  }
  await interaction.reply({ ...data, allowedMentions: noMentions, ephemeral });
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
  client: Client,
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
    client.logger.info(
      { user: interaction.user.id, provider: linked.provider },
      "music account linked",
    );
    await interaction.reply({
      ...v2(
        new Container().text(
          Text(`Connected to **${providers[kind]}**. Try \`/fm\`.`),
        ),
      ),
      allowedMentions: noMentions,
    });
  } catch (error) {
    client.logger.warn(
      {
        user: interaction.user.id,
        error: error instanceof Error ? error.message : String(error),
      },
      "music link failed",
    );
    await interaction.reply({
      ...v2(new Container().text(Text(message(error)))),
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
  execute: (client, interaction) =>
    musicReply(client, interaction, { operation: "now" }),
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
      execute: (client, interaction) =>
        musicReply(client, interaction, { operation: "recent" }),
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
      async execute(client, interaction) {
        const type = rankingSchema.safeParse(
          interaction.getOptionValue("type", Option.String),
        );
        if (!type.success) return;
        await musicReply(client, interaction, {
          operation: "top",
          ranking: type.data,
        });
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
              ["lastfm", "librefm", "custom-librefm", "statsfm"].includes(
                selected,
              ),
            ),
          );
        const keyRequired = selected === "lastfm";
        if (selected !== "statsfm" && selected !== "librefm")
          components.push(
            field(
              "key",
              keyRequired ? "Last.fm API key" : "API token (optional)",
              512,
              keyRequired,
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
      async execute(client, interaction) {
        try {
          await unlinkMusic(interaction.user.id);
          client.logger.info(
            { user: interaction.user.id },
            "music account unlinked",
          );
          await interaction.reply({
            ...v2(new Container().text(Text("Music account disconnected."))),
            ephemeral: true,
            allowedMentions: noMentions,
          });
        } catch (error) {
          client.logger.warn(
            {
              user: interaction.user.id,
              error: error instanceof Error ? error.message : String(error),
            },
            "music unlink failed",
          );
          await interaction.reply({
            ...v2(new Container().text(Text(message(error)))),
            ephemeral: true,
            allowedMentions: noMentions,
          });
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
      async execute(client, interaction) {
        try {
          const share =
            interaction.getOptionValue("enabled", Option.Boolean) === true;
          await updateMusicPreferences(interaction.user.id, { share });
          client.logger.info(
            { user: interaction.user.id, share },
            "music share preference updated",
          );
          await interaction.reply({
            ...v2(
              new Container().text(
                Text(
                  share
                    ? "Other users can now look up your listening profile."
                    : "Other users can no longer look up your listening profile.",
                ),
              ),
            ),
            ephemeral: true,
            allowedMentions: noMentions,
          });
        } catch (error) {
          client.logger.warn(
            {
              user: interaction.user.id,
              error: error instanceof Error ? error.message : String(error),
            },
            "music share failed",
          );
          await interaction.reply({
            ...v2(new Container().text(Text(message(error)))),
            ephemeral: true,
            allowedMentions: noMentions,
          });
        }
      },
    }),
    new Subcommand({
      name: "settings",
      description: "Open your music settings and embed editor",
      async execute(client, interaction) {
        const url = new URL(
          "/dashboard/settings?tab=music",
          process.env.WEBSITE_URL || "https://samy.zoomhub.xyz",
        );
        client.logger.info(
          { user: interaction.user.id },
          "music settings opened",
        );
        await interaction.reply({
          ...v2(
            new Container().text(Text(`[Open music settings](${url.href})`)),
          ),
          ephemeral: true,
          allowedMentions: noMentions,
        });
      },
    }),
  ],
});
