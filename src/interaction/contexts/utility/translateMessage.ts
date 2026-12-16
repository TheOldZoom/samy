import {
  ApplicationCommandType,
  ApplicationIntegrationType,
  ContextMenuCommandBuilder,
  escapeMarkdown,
  InteractionContextType,
} from "discord.js";

import { ContextCommand } from "@/classes/Command";
import { icons } from "@/utils/icons";
import { preferredLanguage, translate } from "@/utils/translation";
import { Container, Text, v2 } from "@/utils/ui/components";

// MyMemory rejects queries longer than this.
const MAX_BYTES = 500;

const response = (...lines: string[]) => ({
  ...v2(new Container().text(...lines.map((line) => Text(line)))),
  allowedMentions: { parse: [] },
});

export default new ContextCommand({
  data: new ContextMenuCommandBuilder()
    .setName("Translate Message")
    .setType(ApplicationCommandType.Message)
    .setContexts(
      InteractionContextType.BotDM,
      InteractionContextType.Guild,
      InteractionContextType.PrivateChannel,
    )
    .setIntegrationTypes(
      ApplicationIntegrationType.GuildInstall,
      ApplicationIntegrationType.UserInstall,
    ),
  cooldown: 10,

  async execute(_client, interaction) {
    if (!interaction.isMessageContextMenuCommand()) return;
    await interaction.defer(true);

    const text = interaction.targetMessage.content.trim();
    if (!text || Buffer.byteLength(text) > MAX_BYTES) {
      await interaction.reply(
        response(
          `${icons.Wrong} · ${text ? "That message is too long to translate." : "That message has no text to translate."}`,
        ),
      );
      return;
    }

    // Saved language first, otherwise the one the person uses Discord in.
    const { locale } = interaction;
    const to =
      (await preferredLanguage(interaction.user.id)) ??
      (locale.startsWith("zh") ? locale : locale.split("-")[0]!);

    try {
      const translation = await translate(text, "auto", to);
      await interaction.reply(
        response(
          `-# ${icons.translate} · Translation · **${translation.from} → ${translation.to}**`,
          `> ${escapeMarkdown(translation.text).replaceAll("\n", "\n> ")}`,
        ),
      );
    } catch (error) {
      const sameLanguage =
        error instanceof Error && /distinct languages/i.test(error.message);
      await interaction.reply(
        response(
          `${icons.Wrong} · ${sameLanguage ? "That message is already in your language." : "Could not translate that message. Try again later."}`,
        ),
      );
    }
  },
});
