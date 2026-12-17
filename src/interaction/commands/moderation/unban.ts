import { ApplicationCommandOptionType, PermissionFlagsBits } from "discord.js";
import Command from "@/classes/Command";
import prisma from "@/libs/Prisma";
import { withModerationLock } from "@/utils/moderationLocks";
import {
  createCase,
  DEFAULT_REASON,
  notify,
  response,
} from "@/utils/moderation";
import { replyWithInvokeMessage } from "@/utils/invokeResponses";

export default new Command({
  name: "unban",
  description: "Unban a user.",
  ephemeral: true,
  defaultMemberPermissions: PermissionFlagsBits.BanMembers,
  options: [
    {
      name: "user",
      description: "User to unban.",
      type: ApplicationCommandOptionType.User,
      required: true,
    },
    {
      name: "reason",
      description: "Reason for the unban.",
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
    const ban = await interaction.guild.bans
      .fetch({ user: userId, force: true })
      .catch(() => null);
    if (!ban)
      return await interaction.reply(response("That user is not banned."));

    const unbanned = await withModerationLock(
      interaction.guild.id,
      userId,
      "ban",
      async () => {
        const succeeded = await interaction
          .guild!.members.unban(userId, `${interaction.user.tag}: ${reason}`)
          .then(() => true)
          .catch(() => false);
        if (succeeded)
          await prisma.temporaryBan.deleteMany({
            where: { guildId: interaction.guild!.id, userId },
          });
        return succeeded;
      },
    );
    if (!unbanned)
      return await interaction.reply(
        response("That user is no longer banned, or I could not unban them."),
      );
    const record = await createCase({
      guildId: interaction.guild.id,
      type: "unban",
      user: ban.user,
      moderator: interaction.user,
      reason,
    });
    await notify(ban.user, interaction.guild, "unban", reason, record.number);
    await replyWithInvokeMessage(
      interaction,
      "unban",
      {
        guild: interaction.guild,
        user: ban.user,
        reason,
        caseNumber: record.number,
        action: "unban",
        moderator: interaction.user,
      },
      `Unbanned **${ban.user.tag}** · Case **#${record.number}**\nReason: ${reason}`,
    );
  },
});
