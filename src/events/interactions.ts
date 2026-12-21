import { Events } from "discord.js";

import Event from "@/classes/Event";
import { routeInteraction } from "@/interaction/Router";
import { recordGuildEvent } from "@/libs/Analytics";
import { isConfessionInteraction } from "@/confessions/privacy";
import { isReportInteraction } from "@/reports/privacy";

export default new Event({
  name: Events.InteractionCreate,

  execute: async (client, interaction) => {
    let success = true;
    try {
      await routeInteraction(client, interaction);
    } catch (error) {
      success = false;
      throw error;
    } finally {
      if (
        interaction.guildId &&
        "commandName" in interaction &&
        !isConfessionInteraction(interaction) &&
        !isReportInteraction(interaction)
      ) {
        await recordGuildEvent({
          guildId: interaction.guildId,
          type: "command_used",
          actorId: interaction.user.id,
          actorIsBot: interaction.user.bot,
          metadata: { command: interaction.commandName, success },
        }).catch(() => null);
      }
    }
  },
});
