import type { BaseInteraction } from "discord.js";

export function isConfessionInteraction(interaction: BaseInteraction) {
  return (
    (interaction.isChatInputCommand() &&
      interaction.commandName === "confess") ||
    ((interaction.isModalSubmit() || interaction.isMessageComponent()) &&
      interaction.customId.startsWith("confession:"))
  );
}
