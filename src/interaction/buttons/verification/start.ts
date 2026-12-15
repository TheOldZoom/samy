import { issueVerificationToken } from "@/api/services/verification";
import InteractionHandler from "@/interaction/Handler";
import { verificationResponse } from "@/utils/verification";

export default new InteractionHandler({
  feature: "verification",
  action: "start",
  async execute(_client, interaction) {
    if (!interaction.isButton() || !interaction.guildId || !interaction.guild)
      return;

    await interaction.defer(true);
    const result = await issueVerificationToken(
      interaction.guild,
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

    const data = result.data as {
      token: string;
      expiresAt: string;
      alreadyVerified?: boolean;
    };
    if (data.alreadyVerified) {
      await interaction.reply(
        verificationResponse("You're already verified in this server."),
      );
      return;
    }

    await interaction.reply(
      verificationResponse(
        "Open the button below and complete the check. When you return to Discord, Samy will add your role.",
        { token: data.token, expiresAt: data.expiresAt },
      ),
    );
  },
});
