import { ApplicationCommandType, type BaseInteraction } from "discord.js";

export function isReportInteraction(interaction: BaseInteraction) {
  return (
    (interaction.isContextMenuCommand() &&
      interaction.commandType === ApplicationCommandType.Message &&
      interaction.commandName === "Report Message") ||
    ((interaction.isModalSubmit() || interaction.isMessageComponent()) &&
      interaction.customId.startsWith("message-report:"))
  );
}
