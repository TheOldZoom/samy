import type { BaseInteraction } from "discord.js";

export function isMusicLinkInteraction(interaction: BaseInteraction) {
  return (
    interaction.isModalSubmit() &&
    interaction.customId.startsWith("music:link:")
  );
}
