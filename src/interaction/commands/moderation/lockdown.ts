import {
  ApplicationCommandOptionType,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
} from "discord.js";
import type Client from "@/classes/Client";
import Command, { Subcommand } from "@/classes/Command";
import type { Interaction } from "@/classes/Interaction";
import { response } from "@/utils/moderation";
import { changeLockdown } from "@/api/services/lockdown-action";
import { formatWorkProgress } from "@/utils/workProgress";
import {
  channelPermissionsFor,
  interactionCommandAccess,
} from "@/utils/moderationAccess";

async function runLockdown(
  client: Client,
  interaction: Interaction<ChatInputCommandInteraction>,
  forceState?: boolean,
) {
  const guild = interaction.guild;
  const command = client.commands.get("lockdown");
  if (!guild || !command) return;
  await interaction.defer();

  const reasonInput = interaction.getOptionValue(
    "reason",
    ApplicationCommandOptionType.String,
  );
  const startedAt = Date.now();
  let lastProgressUpdate = 0;
  const result = await changeLockdown(
    client,
    guild,
    interaction.user,
    forceState,
    reasonInput ?? null,
    async (completed, total) => {
      if (Date.now() - lastProgressUpdate < 3_000 && completed !== total)
        return;
      lastProgressUpdate = Date.now();
      try {
        await interaction.reply(
          response(
            formatWorkProgress("Lockdown", completed, total, startedAt),
            true,
          ),
        );
      } catch (error) {
        client.logger.warn(
          { err: error, guildId: guild.id },
          "Could not update lockdown progress",
        );
      }
    },
    async (channels) => {
      const member = await guild.members.fetch({
        user: interaction.user.id,
        force: true,
      });
      const targets = [];
      for (const channel of channels) {
        const permissions = await channelPermissionsFor(channel, member);
        if (!permissions)
          return "You need access to every channel affected by this lockdown.";
        targets.push({ channel, permissions });
      }
      const access = await interactionCommandAccess(
        {
          guild,
          guildId: guild.id,
          channelId: interaction.channelId,
          member,
          memberPermissions: interaction.memberPermissions,
          channel: interaction.channel,
        },
        command,
        targets,
      );
      return access.error;
    },
  );
  if (!result.ok) return interaction.reply(response(result.message, true));

  await interaction.reply(
    response(
      [
        result.changed
          ? `Server lockdown ${result.active ? "locked" : "restored"} the configured channels.`
          : `Server lockdown is already ${result.active ? "active" : "inactive"}.`,
        result.changed
          ? `${result.active ? "Locked" : "Unlocked"} **${result.updated}** channel${result.updated === 1 ? "" : "s"}.`
          : null,
        result.failed
          ? `**${result.failed}** channel${result.failed === 1 ? "" : "s"} could not be updated. Check my permissions there.`
          : null,
        result.noticesMissed
          ? `I couldn't post the notice in **${result.noticesMissed}** channel${result.noticesMissed === 1 ? "" : "s"}.`
          : null,
        result.bypassed
          ? `Other role or member-specific allows may still permit sending in **${result.bypassed}** channel${result.bypassed === 1 ? "" : "s"}.`
          : null,
        result.caseNumber
          ? `Moderation case #${result.caseNumber} recorded.`
          : null,
        `Reason: ${reasonInput ?? "No reason provided."}`,
      ]
        .filter(Boolean)
        .join("\n"),
      true,
    ),
  );
}

const reason = {
  name: "reason",
  description: "Reason for this change.",
  type: ApplicationCommandOptionType.String,
} as const;

export default new Command({
  name: "lockdown",
  description: "Enable or disable the configured lockdown.",
  ephemeral: true,
  defaultMemberPermissions: PermissionFlagsBits.ManageGuild,
  cooldown: 15,
  subcommands: [
    new Subcommand({
      name: "toggle",
      description: "Toggle lockdown.",
      options: [reason],
      execute: async (client, interaction) => runLockdown(client, interaction),
    }),
    new Subcommand({
      name: "on",
      description: "Enable lockdown.",
      options: [reason],
      execute: async (client, interaction) =>
        runLockdown(client, interaction, true),
    }),
    new Subcommand({
      name: "off",
      description: "Disable lockdown.",
      options: [reason],
      execute: async (client, interaction) =>
        runLockdown(client, interaction, false),
    }),
  ],
});
