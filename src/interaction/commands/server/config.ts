import { ApplicationCommandOptionType, PermissionFlagsBits } from "discord.js";

import Command, { Subcommand, SubcommandGroup } from "@/classes/Command";
import leaver from "@/interaction/config/leaver";
import welcomer from "@/interaction/config/welcomer";
import {
  getMentionLinksEnabled,
  setMentionLinksEnabled,
} from "@/libs/GuildConfig";
import prisma from "@/libs/Prisma";
import { updateShowcase } from "@/api/services/showcase";
import { invalidateGuildData } from "@/api/services/guild-data";
import { setupGuildLogChannels } from "@/api/services/guild-logs-analytics";
import { Container, Text, v2 } from "@/utils/ui/components";
import {
  imuteConfig,
  jailConfig,
  lockdownConfig,
  rmuteConfig,
} from "@/interaction/config/moderation";
import birthdays from "@/interaction/config/birthdays";
import verification from "@/interaction/config/verification";

function response(content: string) {
  return {
    ...v2(new Container().text(Text(content))),
    ephemeral: true,
    allowedMentions: { parse: [] },
  };
}

const showcaseDashboard = (guildId: string) =>
  `${(process.env.WEBSITE_URL || "https://samy.zoomhub.xyz").replace(/\/$/, "")}/dashboard/${guildId}/showcase`;

const mentionLinks = new SubcommandGroup({
  name: "mention-links",
  description: "Configure link previews triggered by mentioning the bot.",
  subcommands: [
    new Subcommand({
      name: "enable",
      description: "Enable mention-triggered link previews.",
      async execute(_client, interaction) {
        if (!interaction.guildId) return;
        await interaction.defer(true);

        await setMentionLinksEnabled(
          interaction.guildId,
          true,
          interaction.user.id,
        );
        await interaction.reply(
          response("Mention-triggered link previews are now enabled."),
        );
      },
    }),
    new Subcommand({
      name: "disable",
      description: "Disable mention-triggered link previews.",
      async execute(_client, interaction) {
        if (!interaction.guildId) return;
        await interaction.defer(true);

        await setMentionLinksEnabled(
          interaction.guildId,
          false,
          interaction.user.id,
        );
        await interaction.reply(
          response("Mention-triggered link previews are now disabled."),
        );
      },
    }),
    new Subcommand({
      name: "status",
      description: "Show whether mention-triggered link previews are enabled.",
      async execute(_client, interaction) {
        if (!interaction.guildId) return;
        await interaction.defer(true);

        const enabled = await getMentionLinksEnabled(interaction.guildId);

        await interaction.reply(
          response(
            `Mention-triggered link previews are currently **${enabled ? "enabled" : "disabled"}**.`,
          ),
        );
      },
    }),
  ],
});

const logs = new SubcommandGroup({
  name: "logs",
  description: "Configure server log channels.",
  subcommands: [
    new Subcommand({
      name: "setup",
      description: "Create or finish setting up all server log channels.",
      async execute(_client, interaction) {
        const guild = interaction.guild;
        if (!guild) return;
        await interaction.defer(true);
        const member = await guild.members.fetch({
          user: interaction.user.id,
          force: true,
        });
        if (
          !member.permissions.has([
            PermissionFlagsBits.ManageGuild,
            PermissionFlagsBits.ManageChannels,
          ])
        ) {
          await interaction.reply(
            response(
              "Manage Server and Manage Channels permissions are required.",
            ),
          );
          return;
        }

        const result = await setupGuildLogChannels(
          guild,
          `Server log setup by ${member.user.tag}`,
        );
        const webhookNote = result.ok
          ? result.webhooksFailed
            ? ` ${result.webhooksFailed} webhook${result.webhooksFailed === 1 ? "" : "s"} could not be created; those channels will use bot messages until Manage Webhooks is available.`
            : ` Webhooks are ready for ${result.webhooksCreated + result.webhooksReused} log channel${result.webhooksCreated + result.webhooksReused === 1 ? "" : "s"}.`
          : "";
        await interaction.reply(
          response(
            result.ok
              ? `All eight log types are routed in <#${result.categoryId}>. Created ${result.channelsCreated} channel${result.channelsCreated === 1 ? "" : "s"} and reused ${result.channelsReused}.${webhookNote} Check the category's visibility before logging sensitive activity.`
              : result.message,
          ),
        );
      },
    }),
    new Subcommand({
      name: "status",
      description: "Show server log settings.",
      async execute(_client, interaction) {
        if (!interaction.guildId) return;
        await interaction.defer(true);
        const [config, webhookCount] = await Promise.all([
          prisma.guildConfig.findUnique({
            where: { guildId: interaction.guildId },
          }),
          prisma.guildLogWebhook.count({
            where: { guildId: interaction.guildId },
          }),
        ]);
        await interaction.reply(
          response(
            `Default log channel: ${config?.logDefaultChannelId ? `<#${config.logDefaultChannelId}>` : "Not set"}\nBot messages: ${config?.logBotsEnabled ? "logged" : "ignored"}\nWebhooks: ${webhookCount ? `${webhookCount} configured` : "not configured yet"}`,
          ),
        );
      },
    }),
    new Subcommand({
      name: "channel",
      description: "Set the default server log channel.",
      options: [
        {
          name: "channel",
          description: "Log channel.",
          type: ApplicationCommandOptionType.Channel,
          required: true,
        },
      ],
      async execute(_client, interaction) {
        if (!interaction.guildId) return;
        await interaction.defer(true);
        const channelId = interaction.getOptionValue(
          "channel",
          ApplicationCommandOptionType.Channel,
        )!;
        await prisma.guildConfig.upsert({
          where: { guildId: interaction.guildId },
          create: {
            guildId: interaction.guildId,
            logDefaultChannelId: channelId,
          },
          update: { logDefaultChannelId: channelId },
        });
        await interaction.reply(
          response(`Default log channel set to <#${channelId}>.`),
        );
      },
    }),
  ],
});

const analytics = new SubcommandGroup({
  name: "analytics",
  description: "Configure analytics collection.",
  subcommands: [
    new Subcommand({
      name: "enable",
      description: "Enable analytics collection.",
      async execute(_client, interaction) {
        if (!interaction.guildId) return;
        await interaction.defer(true);
        await prisma.guildConfig.upsert({
          where: { guildId: interaction.guildId },
          create: { guildId: interaction.guildId, analyticsEnabled: true },
          update: { analyticsEnabled: true },
        });
        await interaction.reply(response("Analytics are now enabled."));
      },
    }),
    new Subcommand({
      name: "disable",
      description: "Disable analytics collection.",
      async execute(_client, interaction) {
        if (!interaction.guildId) return;
        await interaction.defer(true);
        await prisma.guildConfig.upsert({
          where: { guildId: interaction.guildId },
          create: { guildId: interaction.guildId, analyticsEnabled: false },
          update: { analyticsEnabled: false },
        });
        await interaction.reply(response("Analytics are now disabled."));
      },
    }),
  ],
});

const showcase = new SubcommandGroup({
  name: "showcase",
  description: "Control whether this server appears on Samy's website.",
  subcommands: [
    new Subcommand({
      name: "enable",
      description: "List this server publicly on Samy's website.",
      async execute(_client, interaction) {
        const guild = interaction.guild;
        if (!guild) return;
        if (
          !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)
        ) {
          await interaction.reply(
            response("Manage Server permission is required."),
          );
          return;
        }
        await interaction.defer(true);
        const member = await guild.members.fetch({
          user: interaction.user.id,
          force: true,
        });
        if (!member.permissions.has(PermissionFlagsBits.ManageGuild)) {
          await interaction.reply(
            response("Manage Server permission is required."),
          );
          return;
        }
        const result = await updateShowcase(guild, member, { enabled: true });
        invalidateGuildData(guild);
        await interaction.reply(
          response(
            result.status === 200
              ? "This server is listed on Samy's website. Members can use `/bump` to move it up."
              : `${result.error?.message ?? "Could not enable the showcase."} [Open Showcase](${showcaseDashboard(guild.id)})`,
          ),
        );
      },
    }),
    new Subcommand({
      name: "disable",
      description: "Remove this server from Samy's website.",
      async execute(_client, interaction) {
        const guild = interaction.guild;
        if (!guild) return;
        if (
          !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)
        ) {
          await interaction.reply(
            response("Manage Server permission is required."),
          );
          return;
        }
        await interaction.defer(true);
        const member = await guild.members.fetch({
          user: interaction.user.id,
          force: true,
        });
        if (!member.permissions.has(PermissionFlagsBits.ManageGuild)) {
          await interaction.reply(
            response("Manage Server permission is required."),
          );
          return;
        }
        const result = await updateShowcase(guild, member, { enabled: false });
        invalidateGuildData(guild);
        const pending = (
          result.data as { cleanupPending?: boolean } | undefined
        )?.cleanupPending;
        await interaction.reply(
          response(
            result.error?.message ??
              (pending
                ? `This server is no longer listed. Discord could not revoke a previous invite. [Retry in Showcase](${showcaseDashboard(guild.id)})`
                : "This server is no longer listed on Samy's website."),
          ),
        );
      },
    }),
    new Subcommand({
      name: "status",
      description: "Check this server's public listing setting.",
      async execute(_client, interaction) {
        if (!interaction.guildId) return;
        await interaction.defer(true);
        const config = await prisma.guildConfig.findUnique({
          where: { guildId: interaction.guildId },
          select: { publicShowcaseEnabled: true },
        });
        await interaction.reply(
          response(
            `Website listing is **${config?.publicShowcaseEnabled ? "enabled" : "disabled"}**.`,
          ),
        );
      },
    }),
  ],
});

export default new Command({
  name: "config",
  description: "Configure this server.",
  defaultMemberPermissions: PermissionFlagsBits.ManageGuild,
  subcommandGroups: [
    new SubcommandGroup({
      name: "welcomer",
      description: "Configure welcome messages.",
      subcommands: [...welcomer.subcommands.values()],
    }),
    new SubcommandGroup({
      name: "leaver",
      description: "Configure leave messages.",
      subcommands: [...leaver.subcommands.values()],
    }),
    mentionLinks,
    showcase,
    logs,
    analytics,
    verification,
    imuteConfig,
    rmuteConfig,
    jailConfig,
    lockdownConfig,
    birthdays,
  ],
});
