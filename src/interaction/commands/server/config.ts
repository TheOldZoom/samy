import { PermissionFlagsBits } from "discord.js";
import Command from "@/classes/Command";
import { ActionRow, Buttons, Container, Text, v2 } from "@/utils/ui/components";

export default new Command({
  name: "config",
  description: "Open this server’s Samy dashboard.",
  defaultMemberPermissions: PermissionFlagsBits.ManageGuild,
  async execute(_client, interaction) {
    if (!interaction.guildId) return;
    const website = (
      process.env.WEBSITE_URL || "https://samy.zoomhub.xyz"
    ).replace(/\/+$/, "");
    await interaction.reply({
      ...v2(
        new Container()
          .text(Text("Manage this server’s settings in the Samy dashboard."))
          .actionRow(
            ActionRow(
              Buttons.link(
                "Open server dashboard",
                `${website}/dashboard/${interaction.guildId}`,
              ),
            ),
          ),
      ),
      ephemeral: true,
    });
  },
});
