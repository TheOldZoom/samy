import Command from "@/classes/Command";
import { issueVerificationToken } from "@/api/services/verification";
import { verificationResponse } from "@/utils/verification";

export default new Command({
  name: "verify",
  description: "Verify your membership through Samy's website.",
  ephemeral: true,
  async execute(_client, interaction) {
    if (!interaction.guildId || !interaction.guild) {
      await interaction.reply(
        verificationResponse(
          "Use this command in the server where you need to verify.",
        ),
      );
      return;
    }

    await interaction.defer(true);
    const result = await issueVerificationToken(
      interaction.guild,
      interaction.user.id,
    );
    if (result.status !== 200) {
      await interaction.reply(
        verificationResponse(
          result.error?.message ?? "Could not prepare your verification page.",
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
