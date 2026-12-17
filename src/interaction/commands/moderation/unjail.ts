import { ApplicationCommandOptionType, PermissionFlagsBits } from "discord.js";
import Command from "@/classes/Command";
import prisma from "@/libs/Prisma";
import { withModerationLock } from "@/utils/moderationLocks";
import {
  canModerate,
  createCase,
  DEFAULT_REASON,
  notify,
  response,
} from "@/utils/moderation";
import { replyWithInvokeMessage } from "@/utils/invokeResponses";

export default new Command({
  name: "unjail",
  description: "Remove the jail role from a member.",
  ephemeral: true,
  defaultMemberPermissions: PermissionFlagsBits.ModerateMembers,
  options: [
    {
      name: "user",
      description: "Member to unjail.",
      type: ApplicationCommandOptionType.User,
      required: true,
    },
    {
      name: "reason",
      description: "Reason for the unjail.",
      type: ApplicationCommandOptionType.String,
    },
  ],
  async execute(_client, interaction) {
    if (!interaction.guild) return;
    await interaction.defer();

    const userId = interaction.getOptionValue(
      "user",
      ApplicationCommandOptionType.User,
    )!;
    const reason =
      interaction.getOptionValue(
        "reason",
        ApplicationCommandOptionType.String,
      ) ?? DEFAULT_REASON;
    const config = await prisma.moderationConfig.findUnique({
      where: { guildId: interaction.guild.id },
    });
    const tracked = await prisma.jailedMember.findUnique({
      where: { guildId_userId: { guildId: interaction.guild.id, userId } },
    });
    const roleId = tracked?.roleId ?? config?.jailRoleId;
    if (!roleId)
      return await interaction.reply(
        response("The jail role is not configured."),
      );

    const member = await interaction.guild.members
      .fetch({ user: userId, force: true })
      .catch(() => null);
    const actor = await interaction.guild.members.fetch(interaction.user.id);
    if (!tracked && !member?.roles.cache.has(roleId))
      return await interaction.reply(response("That member is not jailed."));
    if (member && (!canModerate(actor, member) || !member.manageable))
      return await interaction.reply(
        response(
          "You or the bot cannot unjail that member because of role hierarchy.",
        ),
      );

    await withModerationLock(interaction.guild.id, userId, "jail", async () => {
      if (member?.roles.cache.has(roleId))
        await member.roles.remove(roleId, `${interaction.user.tag}: ${reason}`);
      await prisma.temporaryAction.deleteMany({
        where: { guildId: interaction.guild!.id, userId, type: "jail" },
      });
      await prisma.jailedMember.deleteMany({
        where: { guildId: interaction.guild!.id, userId },
      });
    });
    const user =
      member?.user ??
      (await interaction.client.users.fetch(userId).catch(() => null));
    const record = await createCase({
      guildId: interaction.guild.id,
      type: "unjail",
      user: user ?? userId,
      moderator: interaction.user,
      reason,
    });
    if (user)
      await notify(user, interaction.guild, "unjail", reason, record.number);
    const fallback = `Unjailed **${user?.tag ?? userId}** · Case **#${record.number}**\nReason: ${reason}`;
    if (user)
      await replyWithInvokeMessage(
        interaction,
        "unjail",
        {
          guild: interaction.guild,
          user,
          reason,
          caseNumber: record.number,
          action: "unjail",
          moderator: interaction.user,
        },
        fallback,
      );
    else await interaction.reply(response(fallback));
  },
});
