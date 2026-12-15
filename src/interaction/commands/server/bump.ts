import Command from "@/classes/Command";
import { bumpShowcase } from "@/api/services/showcase";
import { invalidateGuildData } from "@/api/services/guild-data";
import { Container, Text, v2 } from "@/utils/ui/components";

export default new Command({
  name: "bump",
  description: "Move your server up in the public showcase.",
  ephemeral: true,
  async execute(_client, interaction) {
    const guild = interaction.guild;
    if (!guild) return;
    await interaction.defer(true);

    const result = await bumpShowcase(guild.id);
    if (result.kind === "bumped") invalidateGuildData(guild);
    const content =
      result.kind === "bumped"
        ? "This server will move up in the showcase when the directory refreshes."
        : result.kind === "cooldown"
          ? `This server can bump again <t:${Math.ceil(result.nextBumpAt.getTime() / 1000)}:R>.`
          : "Enable this server’s public listing in the Showcase dashboard before bumping.";
    await interaction.reply({
      ...v2(new Container().text(Text(content))),
      allowedMentions: { parse: [] },
    });
  },
});
