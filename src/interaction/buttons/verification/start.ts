import { issueVerificationToken } from "@/api/services/verification";
import InteractionHandler from "@/interaction/Handler";
import { verificationResponse } from "@/utils/verification";

export default new InteractionHandler({
  feature: "verification",
  action: "start",
  async execute(_client, interaction) {
    if (!interaction.isButton() || !interaction.guildId) return;

    await interaction.defer(true);
    const result = await issueVerificationToken(
      interaction.guildId,
      interaction.user.id,
    );
    if (result.status !== 200) {
      await interaction.reply(
        verificationResponse(
          result.error?.message ?? "Could not create a verification link.",
        ),
      );
      return;
    }

    const { token, expiresAt } = result.data as {
      token: string;
      expiresAt: string;
    };
    await interaction.reply(
      verificationResponse(
        "Open the button below and complete the check. When you return to Discord, Samy will add your role.",
        { token, expiresAt },
      ),
    );
  },
});
