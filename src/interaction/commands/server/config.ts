import { PermissionFlagsBits } from "discord.js";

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
import { Container, Text, v2 } from "@/utils/ui/components";
import {
  imuteConfig,
  jailConfig,
  lockdownConfig,
  rmuteConfig,
} from "@/interaction/config/moderation";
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

        await setMentionLinksEnabled(interaction.guildId, true);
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

        await setMentionLinksEnabled(interaction.guildId, false);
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
    verification,
    imuteConfig,
    rmuteConfig,
    jailConfig,
    lockdownConfig,
  ],
});
