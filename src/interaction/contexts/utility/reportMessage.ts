import {
  ApplicationCommandType,
  ApplicationIntegrationType,
  ContextMenuCommandBuilder,
  InteractionContextType,
} from "discord.js";
import { ContextCommand } from "@/classes/Command";
import { openMessageReport, reportCommandName } from "@/reports/discord";

export default new ContextCommand({
  data: new ContextMenuCommandBuilder()
    .setName(reportCommandName)
    .setType(ApplicationCommandType.Message)
    .setContexts(InteractionContextType.Guild)
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall),
  execute: (_client, interaction) => openMessageReport(interaction),
});
