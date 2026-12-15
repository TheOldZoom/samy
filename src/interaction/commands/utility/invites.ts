import { ApplicationCommandOptionType, PermissionFlagsBits } from "discord.js";
import Command, { Subcommand } from "@/classes/Command";
import prisma from "@/libs/Prisma";

export default new Command({
  name: "invites",
  description: "View invite statistics.",
  subcommands: [
    new Subcommand({
      name: "stats",
      description: "View invite stats for you or another member.",
      ephemeral: true,
      options: [
        {
          name: "user",
          description: "Member to inspect.",
          type: ApplicationCommandOptionType.User,
          required: false,
        },
      ],
      async execute(_client, interaction) {
        if (!interaction.guildId) return;
        await interaction.defer(true);
        const userId =
          interaction.getOptionValue(
            "user",
            ApplicationCommandOptionType.User,
          ) ?? interaction.user.id;
        const rows = await prisma.guildInviteJoin.findMany({
          where: { guildId: interaction.guildId, inviterId: userId },
        });
        const real = rows.filter((row) => !row.fake);
        const still = real.filter((row) => !row.leftAt).length;
        const left = real.filter((row) => row.leftAt).length;
        await interaction.reply({
          content: `<@${userId}>: **${real.length}** joins · **${still}** still in server · **${left}** left`,
          ephemeral: true,
        });
      },
    }),
    new Subcommand({
      name: "leaderboard",
      description: "View the invite leaderboard.",
      async execute(_client, interaction) {
        if (!interaction.guildId) return;
        await interaction.defer(true);
        const rows = await prisma.guildInviteJoin.findMany({
          where: { guildId: interaction.guildId, fake: false },
        });
        const counts = new Map<string, number>();
        for (const row of rows)
          if (row.inviterId)
            counts.set(
              row.inviterId,
              (counts.get(row.inviterId) ?? 0) + (row.leftAt ? 0 : 1),
            );
        const top = [...counts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 10);
        await interaction.reply({
          content: top.length
            ? top
                .map(
                  ([id, count], index) =>
                    `${index + 1}. <@${id}> — ${count} in server`,
                )
                .join("\n")
            : "No invite joins recorded yet.",
          ephemeral: true,
        });
      },
    }),
  ],
});
