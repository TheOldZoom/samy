import {
  ApplicationCommandOptionType,
  ChannelType,
  PermissionFlagsBits,
} from "discord.js";
import { SubcommandGroup, Subcommand } from "@/classes/Command";
import type { Interaction } from "@/classes/Interaction";
import prisma from "@/libs/Prisma";
import { invalidateGuildData } from "@/api/services/guild-data";
import { verificationResponse } from "@/utils/verification";

type Settings = {
  verificationEnabled?: boolean;
  verificationRoleId?: string | null;
  verificationLogChannelId?: string | null;
  verificationAccountAgeEnabled?: boolean;
  verificationAccountAgeDays?: number;
  verificationJoinBurstEnabled?: boolean;
  verificationJoinBurstCount?: number;
  verificationJoinBurstWindowMinutes?: number;
};

async function save(interaction: Interaction, settings: Settings) {
  const guild = interaction.guild;
  if (!guild || !interaction.guildId) return false;
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply(
      verificationResponse("Manage Server permission is required."),
    );
    return false;
  }
  const bot = await guild.members.fetchMe({ force: true });
  if (!bot.permissions.has(PermissionFlagsBits.ManageRoles)) {
    await interaction.reply(
      verificationResponse(
        "Samy needs Manage Roles to configure verification.",
      ),
    );
    return false;
  }

  if (settings.verificationRoleId) {
    const role = await guild.roles.fetch(settings.verificationRoleId, {
      force: true,
    });
    if (!role?.editable) {
      await interaction.reply(
        verificationResponse("Choose a verification role Samy can manage."),
      );
      return false;
    }
  }
  if (settings.verificationLogChannelId) {
    const channel = await guild.channels.fetch(
      settings.verificationLogChannelId,
      { force: true },
    );
    if (
      !channel ||
      channel.type !== ChannelType.GuildText ||
      !channel
        .permissionsFor(bot)
        ?.has([
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
        ])
    ) {
      await interaction.reply(
        verificationResponse(
          "Choose a text channel where Samy can view and send messages.",
        ),
      );
      return false;
    }
  }
  const current = await prisma.guildConfig.findUnique({
    where: { guildId: interaction.guildId },
    select: { verificationRoleId: true, verificationEnabled: true },
  });
  const roleId =
    settings.verificationRoleId === undefined
      ? current?.verificationRoleId
      : settings.verificationRoleId;
  const enabled =
    settings.verificationEnabled ?? current?.verificationEnabled ?? false;
  if (enabled && !roleId) {
    await interaction.reply(
      verificationResponse(
        "Set a verification role before enabling verification.",
      ),
    );
    return false;
  }
  await prisma.guildConfig.upsert({
    where: { guildId: interaction.guildId },
    create: { guildId: interaction.guildId, ...settings },
    update: settings,
  });
  invalidateGuildData(guild);
  return true;
}

export default new SubcommandGroup({
  name: "verification",
  description: "Configure member verification and alt-risk checks.",
  subcommands: [
    new Subcommand({
      name: "enabled",
      description: "Enable or disable member verification.",
      options: [
        {
          name: "enabled",
          description: "Whether new members can use website verification.",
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
        if (await save(interaction, { verificationEnabled: enabled }))
          await interaction.reply(
            verificationResponse(
              `Website verification is now ${enabled ? "enabled" : "disabled"}.`,
            ),
          );
      },
    }),
    new Subcommand({
      name: "role",
      description: "Set or clear the role given after verification.",
      options: [
        {
          name: "role",
          description: "Role to give; omit to clear it.",
          type: ApplicationCommandOptionType.Role,
        },
      ],
      async execute(client, interaction) {
        const roleId = interaction.getOptionValue(
          "role",
          ApplicationCommandOptionType.Role,
        );
        await interaction.defer(true);
        if (
          await save(interaction, {
            verificationRoleId: roleId ?? null,
          })
        )
          await interaction.reply(
            verificationResponse(
              roleId
                ? `Verification role set to <@&${roleId}>.`
                : "Verification role cleared.",
            ),
          );
      },
    }),
    new Subcommand({
      name: "alerts",
      description: "Set or clear the private channel for risk flags.",
      options: [
        {
          name: "channel",
          description: "Private text channel; omit to clear it.",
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
        if (
          await save(interaction, {
            verificationLogChannelId: channelId ?? null,
          })
        )
          await interaction.reply(
            verificationResponse(
              channelId
                ? `Verification alerts will be sent to <#${channelId}>.`
                : "Verification alert channel cleared.",
            ),
          );
      },
    }),
    new Subcommand({
      name: "account-age",
      description: "Configure account-age risk checks.",
      options: [
        {
          name: "enabled",
          description: "Whether to flag accounts below the age threshold.",
          type: ApplicationCommandOptionType.Boolean,
          required: true,
        },
        {
          name: "minimum-days",
          description: "Flag accounts younger than this many days.",
          type: ApplicationCommandOptionType.Integer,
          min_value: 1,
          max_value: 3650,
          required: true,
        },
      ],
      async execute(client, interaction) {
        const enabled = interaction.getOptionValue(
          "enabled",
          ApplicationCommandOptionType.Boolean,
        );
        const days = interaction.getOptionValue(
          "minimum-days",
          ApplicationCommandOptionType.Integer,
        );
        if (enabled === undefined || days === undefined) return;
        await interaction.defer(true);
        if (
          await save(interaction, {
            verificationAccountAgeEnabled: enabled,
            verificationAccountAgeDays: days,
          })
        )
          await interaction.reply(
            verificationResponse(
              `Account-age checks ${enabled ? `enabled (flag under ${days} days)` : "disabled"}.`,
            ),
          );
      },
    }),
    new Subcommand({
      name: "join-burst",
      description: "Configure recent join-burst risk checks.",
      options: [
        {
          name: "enabled",
          description: "Whether to flag recent join bursts.",
          type: ApplicationCommandOptionType.Boolean,
          required: true,
        },
        {
          name: "minimum-joins",
          description: "Flag when this many non-bot members joined.",
          type: ApplicationCommandOptionType.Integer,
          min_value: 2,
          max_value: 100,
          required: true,
        },
        {
          name: "window-minutes",
          description: "Look back this many minutes.",
          type: ApplicationCommandOptionType.Integer,
          min_value: 1,
          max_value: 60,
          required: true,
        },
      ],
      async execute(client, interaction) {
        const enabled = interaction.getOptionValue(
          "enabled",
          ApplicationCommandOptionType.Boolean,
        );
        const count = interaction.getOptionValue(
          "minimum-joins",
          ApplicationCommandOptionType.Integer,
        );
        const minutes = interaction.getOptionValue(
          "window-minutes",
          ApplicationCommandOptionType.Integer,
        );
        if (
          enabled === undefined ||
          count === undefined ||
          minutes === undefined
        )
          return;
        await interaction.defer(true);
        if (
          await save(interaction, {
            verificationJoinBurstEnabled: enabled,
            verificationJoinBurstCount: count,
            verificationJoinBurstWindowMinutes: minutes,
          })
        )
          await interaction.reply(
            verificationResponse(
              `Join-burst checks ${enabled ? `enabled (${count}+ joins in ${minutes} minutes)` : "disabled"}.`,
            ),
          );
      },
    }),
  ],
});
