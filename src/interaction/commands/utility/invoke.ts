import {
  ApplicationCommandOptionType,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
} from "discord.js";
import Command, { Subcommand, SubcommandGroup } from "@/classes/Command";
import type { Interaction } from "@/classes/Interaction";
import {
  buildInvokeMessage,
  getInvokeMessage,
  invokeDmTypes,
  invokeGroupName,
  invokeMessageTypes,
  invokeTypeInfo,
  removeInvokeMessage,
  renderInvokeMessage,
  sampleInvokeContext,
  saveInvokeMessage,
  type InvokeTarget,
  type InvokeType,
} from "@/libs/invokeMessages";
import { icons } from "@/utils/icons";
import { Container, Text, v2 } from "@/utils/ui/components";

function invokeResponse(content: string) {
  return {
    ...v2(
      new Container().text(
        Text(`-# ${icons.message} · Invoke messages`),
        Text(content),
      ),
    ),
    allowedMentions: { parse: [] },
  };
}

function canManageGuild(interaction: Interaction<ChatInputCommandInteraction>) {
  return (
    interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false
  );
}

function targetDescription(target: InvokeTarget) {
  return target === "dm" ? "DM" : "command response";
}

function truncateScript(script: string) {
  return script.length > 3200 ? `${script.slice(0, 3200)}…` : script;
}

async function requireManageGuild(
  interaction: Interaction<ChatInputCommandInteraction>,
) {
  if (!interaction.guild) {
    await interaction.reply(
      invokeResponse("Use this command in a server to manage invoke messages."),
    );
    return false;
  }
  if (canManageGuild(interaction)) return true;
  await interaction.reply(
    invokeResponse(
      "Manage Server permission is required to change invoke messages.",
    ),
  );
  return false;
}

async function addMessage(
  interaction: Interaction<ChatInputCommandInteraction>,
  target: InvokeTarget,
  type: InvokeType,
) {
  await interaction.defer(true);
  if (!(await requireManageGuild(interaction))) return;
  const guild = interaction.guild!;
  const script = interaction
    .getOptionValue("code", ApplicationCommandOptionType.String)
    ?.trim();
  if (!script || script.length > 16000)
    return interaction.reply(
      invokeResponse("Enter a message script between 1 and 16,000 characters."),
    );

  const sample = sampleInvokeContext(guild, type, interaction.user);
  const built = buildInvokeMessage(script, sample, {
    dmFooter: target === "dm",
  });
  if (!built.success)
    return interaction.reply(
      invokeResponse(`Could not save that script: ${built.error}`),
    );

  await saveInvokeMessage(guild.id, target, type, script);
  await interaction.reply(
    invokeResponse(
      `Saved the custom **${invokeTypeInfo[type].label}** message for ${targetDescription(target)}s.`,
    ),
  );
}

async function removeMessage(
  interaction: Interaction<ChatInputCommandInteraction>,
  target: InvokeTarget,
  type: InvokeType,
) {
  await interaction.defer(true);
  if (!(await requireManageGuild(interaction))) return;
  const guild = interaction.guild!;
  await removeInvokeMessage(guild.id, target, type);
  await interaction.reply(
    invokeResponse(
      `Removed the custom **${invokeTypeInfo[type].label}** message for ${targetDescription(target)}s. The default message will be used.`,
    ),
  );
}

async function viewMessage(
  interaction: Interaction<ChatInputCommandInteraction>,
  target: InvokeTarget,
  type: InvokeType,
) {
  await interaction.defer(true);
  if (!interaction.guild) return;
  const script = await getInvokeMessage(interaction.guild.id, target, type);
  if (!script) {
    await interaction.reply(
      invokeResponse(
        `No custom **${invokeTypeInfo[type].label}** message is configured for ${targetDescription(target)}s. The default message is used.`,
      ),
    );
    return;
  }

  const footerNote =
    target === "dm"
      ? "\n\nDMs always include a disabled **Sent from** server button."
      : "";
  await interaction.reply(
    invokeResponse(
      `Configured **${invokeTypeInfo[type].label}** message for ${targetDescription(target)}s:\n\`\`\`\n${truncateScript(script)}\n\`\`\`${footerNote}`,
    ),
  );
}

async function testMessage(
  interaction: Interaction<ChatInputCommandInteraction>,
  target: InvokeTarget,
  type: InvokeType,
) {
  await interaction.defer(true);
  if (!interaction.guild) return;
  const guild = interaction.guild;
  const custom = await getInvokeMessage(guild.id, target, type).catch(
    () => null,
  );
  const context = sampleInvokeContext(guild, type, interaction.user);

  if (target === "dm") {
    const built = renderInvokeMessage(custom, type, context, {
      dmFooter: true,
    });
    if (!built.success) {
      await interaction.reply(
        invokeResponse(`Could not build that test message: ${built.error}`),
      );
      return;
    }
    try {
      await interaction.user.send({
        ...built.message.body,
        allowedMentions: { parse: [] },
      });
    } catch {
      await interaction.reply(
        invokeResponse(
          "I couldn't send you a test DM. Check that your direct messages are open.",
        ),
      );
      return;
    }
    await interaction.reply(
      invokeResponse(
        `Sent you a test **${invokeTypeInfo[type].label}** DM${custom ? "" : " using the default message"}.`,
      ),
    );
    return;
  }

  const built = renderInvokeMessage(custom, type, context);
  if (!built.success) {
    await interaction.reply(
      invokeResponse(`Could not build that test message: ${built.error}`),
    );
    return;
  }
  await interaction.reply({
    ...built.message.body,
    allowedMentions: { parse: [] },
  });
}

function createGroup(target: InvokeTarget, type: InvokeType) {
  const label = invokeTypeInfo[type].label;
  const destination = target === "dm" ? "DMs" : "command responses";
  return new SubcommandGroup({
    name: invokeGroupName(target, type),
    description: `Change the ${type === "jailchannel" ? "jail channel" : label.toLowerCase()} message for ${destination}.`,
    subcommands: [
      new Subcommand({
        name: "add",
        description: "Save a custom message script.",
        options: [
          {
            name: "code",
            description:
              "Message script (text, {embed}, {cv2}). Use {user}, {guild}, {reason}, {case}, {duration}, {action}.",
            type: ApplicationCommandOptionType.String,
            required: true,
            max_length: 6000,
          },
        ],
        async execute(_client, interaction) {
          return addMessage(interaction, target, type);
        },
      }),
      new Subcommand({
        name: "remove",
        description: "Use the default message again.",
        async execute(_client, interaction) {
          return removeMessage(interaction, target, type);
        },
      }),
      new Subcommand({
        name: "test",
        description: "Preview the message (DM tests are sent to you).",
        async execute(_client, interaction) {
          return testMessage(interaction, target, type);
        },
      }),
      new Subcommand({
        name: "view",
        description: "Show the configured script.",
        async execute(_client, interaction) {
          return viewMessage(interaction, target, type);
        },
      }),
    ],
  });
}

const dmGroups = invokeDmTypes.map((type) =>
  createGroup("dm", type as InvokeType),
);
const messageGroups = invokeMessageTypes.map((type) =>
  createGroup("message", type as InvokeType),
);

export default new Command({
  name: "invoke",
  description: "Change punishment messages for DMs or command responses.",
  defaultMemberPermissions: PermissionFlagsBits.ManageGuild,
  subcommandGroups: [...dmGroups, ...messageGroups],
});
