import { PermissionFlagsBits } from "discord.js";

import Command, { Subcommand, SubcommandGroup } from "@/classes/Command";
import leaver from "@/interaction/config/leaver";
import welcomer from "@/interaction/config/welcomer";
import {
  getMentionLinksEnabled,
  setMentionLinksEnabled,
} from "@/libs/GuildConfig";
import prisma from "@/libs/Prisma";
import { Container, Text, v2 } from "@/utils/ui/components";
import {
  imuteConfig,
  jailConfig,
  lockdownConfig,
  rmuteConfig,
} from "@/interaction/config/moderation";

function response(content: string) {
  return {
    ...v2(new Container().text(Text(content))),
    ephemeral: true,
    allowedMentions: { parse: [] },
  };
}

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
        if (!interaction.guildId) return;
        await interaction.defer(true);
        await prisma.guildConfig.upsert({
          where: { guildId: interaction.guildId },
          create: { guildId: interaction.guildId, publicShowcaseEnabled: true },
          update: { publicShowcaseEnabled: true },
        });
        await interaction.reply(
          response(
            "This server is now listed on Samy's website. Its name, icon, banner, description, and member count may be shown. No invite is published.",
          ),
        );
      },
    }),
    new Subcommand({
      name: "disable",
      description: "Remove this server from Samy's website.",
      async execute(_client, interaction) {
        if (!interaction.guildId) return;
        await interaction.defer(true);
        await prisma.guildConfig.upsert({
          where: { guildId: interaction.guildId },
          create: {
            guildId: interaction.guildId,
            publicShowcaseEnabled: false,
          },
          update: { publicShowcaseEnabled: false },
        });
        await interaction.reply(
          response("This server is no longer listed on Samy's website."),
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
    imuteConfig,
    rmuteConfig,
    jailConfig,
    lockdownConfig,
  ],
});
