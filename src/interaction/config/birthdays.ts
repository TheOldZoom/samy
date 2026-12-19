import {
  ApplicationCommandOptionType,
  ChannelType,
  PermissionFlagsBits,
} from "discord.js";
import { SubcommandGroup, Subcommand } from "@/classes/Command";
import type { Interaction } from "@/classes/Interaction";
import prisma from "@/libs/Prisma";
import { invalidateGuildData } from "@/api/services/guild-data";
import {
  parseBirthdayChanges,
  sendBirthdayTest,
  updateBirthdaySettings,
} from "@/api/services/birthday-settings";
import { Container, Text, v2 } from "@/utils/ui/components";

function response(content: string) {
  return {
    ...v2(new Container().text(Text(content))),
    ephemeral: true,
    allowedMentions: { parse: [] },
  };
}

async function save(
  interaction: Interaction,
  changes: { enabled?: boolean; channelId?: string | null; roleId?: string | null; message?: string | null },
) {
  const guild = interaction.guild;
  if (!guild || !interaction.guildId) return false;
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply(response("Manage Server permission is required."));
    return false;
  }
  const result = await updateBirthdaySettings(guild, changes);
  if (!result.ok) {
    await interaction.reply(response(result.message));
    return false;
  }
  invalidateGuildData(guild);
  return true;
}

export default new SubcommandGroup({
  name: "birthdays",
  description: "Configure birthday announcements, channels, and roles.",
  subcommands: [
    new Subcommand({
      name: "enable",
      description: "Enable or disable birthday announcements.",
      options: [
        {
          name: "enabled",
          description: "Whether birthdays are announced in this server.",
          type: ApplicationCommandOptionType.Boolean,
          required: true,
        },
      ],
      async execute(client, interaction) {
        const enabled = interaction.getOptionValue(
          "enabled",
          ApplicationCommandOptionType.Boolean,
        );
        if (enabled === undefined) return;
        await interaction.defer(true);
        if (await save(interaction, { enabled }))
          await interaction.reply(
            response(
              `Birthday announcements are now ${enabled ? "enabled" : "disabled"}.`,
            ),
          );
      },
    }),
    new Subcommand({
      name: "channel",
      description: "Set or clear the birthday announcement channel.",
      options: [
        {
          name: "channel",
          description: "Text channel for birthday announcements; omit to clear.",
          type: ApplicationCommandOptionType.Channel,
          channel_types: [ChannelType.GuildText],
        },
      ],
      async execute(client, interaction) {
        const channelId = interaction.getOptionValue(
          "channel",
          ApplicationCommandOptionType.Channel,
        );
        await interaction.defer(true);
        if (await save(interaction, { channelId: channelId ?? null }))
          await interaction.reply(
            channelId
              ? response(`Birthday announcements will be sent in <#${channelId}>.`)
              : response("Birthday announcement channel cleared."),
          );
      },
    }),
    new Subcommand({
      name: "role",
      description: "Set or clear the birthday role.",
      options: [
        {
          name: "role",
          description: "Role given to members on their birthday; omit to clear.",
          type: ApplicationCommandOptionType.Role,
        },
      ],
      async execute(client, interaction) {
        const roleId = interaction.getOptionValue(
          "role",
          ApplicationCommandOptionType.Role,
        );
        await interaction.defer(true);
        if (await save(interaction, { roleId: roleId ?? null }))
          await interaction.reply(
            roleId
              ? response(`Birthday role set to <@&${roleId}>.`)
              : response("Birthday role cleared."),
          );
      },
    }),
    new Subcommand({
      name: "message",
      description: "Set or clear the birthday announcement message script.",
      options: [
        {
          name: "message",
          description: "Samy script for the birthday announcement; omit to clear.",
          type: ApplicationCommandOptionType.String,
          min_length: 1,
          max_length: 16000,
        },
      ],
      async execute(client, interaction) {
        const message = interaction.getOptionValue(
          "message",
          ApplicationCommandOptionType.String,
        );
        await interaction.defer(true);
        if (await save(interaction, { message: message ?? null }))
          await interaction.reply(
            message
              ? response("Birthday announcement message script set.")
              : response("Birthday announcement message cleared."),
          );
      },
    }),
    new Subcommand({
      name: "test",
      description: "Send a test birthday announcement to the configured channel.",
      options: [
        {
          name: "channel",
          description: "Channel to test in; omits to use the configured channel.",
          type: ApplicationCommandOptionType.Channel,
          channel_types: [ChannelType.GuildText],
        },
        {
          name: "script",
          description: "Script to test; omits to use the configured message.",
          type: ApplicationCommandOptionType.String,
          min_length: 1,
          max_length: 16000,
        },
      ],
      async execute(client, interaction) {
        const guild = interaction.guild;
        if (!guild || !interaction.guildId) return;
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
          await interaction.reply(response("Manage Server permission is required."));
          return;
        }
        await interaction.defer(true);

        const channelId = interaction.getOptionValue(
          "channel",
          ApplicationCommandOptionType.Channel,
        );
        const script = interaction.getOptionValue(
          "script",
          ApplicationCommandOptionType.String,
        );

        const saved = await prisma.guildConfig.findUnique({
          where: { guildId: interaction.guildId },
          select: { birthdayChannelId: true, birthdayRoleId: true, birthdayMessage: true },
        });

        const body: {
          script?: string;
          channelId?: string | null;
          roleId?: string | null;
        } = {};
        if (script !== undefined) body.script = script;
        if (channelId !== undefined) body.channelId = channelId ?? null;

        const member = await guild.members.fetch({ user: interaction.user.id, force: true });
        const result = await sendBirthdayTest(client, guild, member, body);

        if (result.status !== 200) {
          await interaction.reply(response((result as { error?: { message?: string } }).error?.message ?? "Test failed."));
          return;
        }
        await interaction.reply(response("Test birthday announcement sent."));
      },
    }),
    new Subcommand({
      name: "status",
      description: "Show birthday announcement settings.",
      async execute(client, interaction) {
        const guild = interaction.guild;
        if (!guild || !interaction.guildId) return;
        await interaction.defer(true);

        const config = await prisma.guildConfig.findUnique({
          where: { guildId: interaction.guildId },
          select: { birthdayEnabled: true, birthdayChannelId: true, birthdayRoleId: true, birthdayMessage: true },
        });
        const enabled = config?.birthdayEnabled ?? false;
        const channel = config?.birthdayChannelId ? `<#${config.birthdayChannelId}>` : "Not set";
        const role = config?.birthdayRoleId ? `<@&${config.birthdayRoleId}>` : "Not set";
        const hasMessage = config?.birthdayMessage ? "set" : "default";
        await interaction.reply(
          response(
            `Birthday announcements are **${enabled ? "enabled" : "disabled"}**.\n` +
            `Channel: ${channel}\n` +
            `Role: ${role}\n` +
            `Message: ${hasMessage}`,
          ),
        );
      },
    }),
  ],
});
