import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ComponentType,
  DiscordAPIError,
  MessageFlags,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  TextInputStyle,
  type Guild,
  type Message,
  type TextChannel,
} from "discord.js";
import type Client from "@/classes/Client";
import type { Interaction } from "@/classes/Interaction";
import type { Confession } from "@/libs/prisma/client";
import { commandAccess } from "@/modules/settings";
import { hasModerationPermission } from "@/utils/moderationAccess";
import { botCanSendConfession, readConfessionSettings } from "./settings";
import {
  admitConfession,
  confessionDigest,
  confessionSecret,
  failReviewNotice,
  finishPublishing,
  reviewConfession,
} from "./store";

export const maxConfessionLength = 1_500;
const allowedMentions = { parse: [] as [] };
const unavailable = "Confessions are currently unavailable in this server.";
const changedSettings =
  "Confession settings changed. Run /confess to open a new form.";

export async function openConfession(
  client: Client,
  interaction: Interaction,
  fromPost = false,
) {
  const { guildId } = interaction;
  const settings =
    guildId && confessionSecret()
      ? await readConfessionSettings(guildId)
      : null;
  const deny = (content: string) =>
    interaction.reply({ content, ephemeral: true, allowedMentions });
  if (!settings?.enabled || !settings.publicChannelId) return deny(unavailable);

  if (fromPost) {
    if (
      !interaction.isButton() ||
      interaction.message.author.id !== client.user?.id ||
      interaction.channelId !== settings.publicChannelId
    )
      return deny(
        "This confession button is no longer active. Use /confess to open a new form.",
      );
    const command = client.commands.get("confess");
    if (!command) return deny(unavailable);
    const access = await commandAccess(
      {
        guildId,
        channelId: interaction.channelId,
        channel: interaction.channel,
        member: interaction.member,
      },
      command.name,
      command.category,
      command.moduleId,
    );
    if (access.error) return deny(access.error);
    if (access.cooldown) {
      const expiry = client.useCooldown(
        `${guildId}:confess`,
        interaction.user.id,
        access.cooldown,
      );
      if (expiry)
        return deny(
          `You’re on cooldown. Try again <t:${Math.ceil(expiry / 1000)}:R>.`,
        );
    }
  }

  await interaction.showModal({
    custom_id: `confession:submit:${settings.revision}`,
    title:
      settings.mode === "APPROVAL"
        ? "Send for anonymous review"
        : "Post anonymously",
    components: [
      {
        type: ComponentType.Label,
        label: "Confession",
        component: {
          type: ComponentType.TextInput,
          custom_id: "text",
          style: TextInputStyle.Paragraph,
          required: true,
          max_length: maxConfessionLength,
        },
      },
    ],
  });
}

function rejectedByDiscord(error: unknown) {
  return (
    error instanceof DiscordAPIError &&
    error.status >= 400 &&
    error.status < 500
  );
}

async function availableChannel(guild: Guild, id: string | null) {
  if (!id) return null;
  try {
    const [channel, bot] = await Promise.all([
      guild.channels.fetch(id, { force: true }),
      guild.members.fetchMe({ force: true }),
    ]);
    if (
      channel?.type === ChannelType.GuildText &&
      botCanSendConfession(channel, bot)
    )
      return channel;
  } catch (error) {
    if (!rejectedByDiscord(error)) throw error;
  }
  return null;
}

function reviewButton(action: "review" | "approve" | "reject", id: string) {
  const buttons = {
    review: { label: "Review", style: ButtonStyle.Primary },
    approve: { label: "Approve", style: ButtonStyle.Success },
    reject: { label: "Reject", style: ButtonStyle.Danger },
  };
  return new ButtonBuilder({
    ...buttons[action],
    custom_id: `confession:${action}:${id}`,
  });
}

async function publish(
  client: Client,
  channel: TextChannel,
  record: Confession,
  text: string,
  createThreads: boolean,
) {
  let outcome: "PUBLISHED" | "FAILED" | "UNCERTAIN";
  let message: Message | undefined;
  try {
    message = await channel.send({
      content: `**Anonymous confession** · \`${record.id}\`\n\n>>> ${text}`,
      allowedMentions,
      flags: MessageFlags.SuppressEmbeds,
      nonce: `p${record.id}`,
      enforceNonce: true,
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId("confession:open")
            .setLabel("Submit anonymously")
            .setStyle(ButtonStyle.Secondary),
        ),
      ],
    });
    outcome = "PUBLISHED";
  } catch (error) {
    outcome = rejectedByDiscord(error) ? "FAILED" : "UNCERTAIN";
  }

  try {
    await finishPublishing(record, outcome);
  } catch {
    client.logger.warn(
      { confessionId: record.id },
      "Could not record confession delivery outcome",
    );
    // A persisted publishing claim blocks retries even when its final status could not be saved.
    if (outcome === "FAILED") outcome = "UNCERTAIN";
  }
  let threadFailed = false;
  if (message && createThreads && !message.hasThread) {
    try {
      await message.startThread({ name: `Confession ${record.id}` });
    } catch (error) {
      const alreadyCreated =
        error instanceof DiscordAPIError &&
        error.code === RESTJSONErrorCodes.ThreadAlreadyCreatedForMessage;
      if (!alreadyCreated) {
        threadFailed = true;
        client.logger.warn(
          { confessionId: record.id, channelId: channel.id },
          "Could not create the confession discussion thread",
        );
      }
    }
  }
  return { outcome, threadFailed };
}

function publicationMessage(
  { outcome, threadFailed }: Awaited<ReturnType<typeof publish>>,
  id: string,
  channelId: string,
) {
  if (outcome === "PUBLISHED") {
    const posted = `Confession posted in <#${channelId}>.`;
    return threadFailed
      ? `${posted} Samy couldn’t create its discussion thread.`
      : posted;
  }
  if (outcome === "FAILED")
    return "Discord declined the post. Check the public channel permissions before trying again.";
  return `Samy could not confirm delivery. Check <#${channelId}> for confession \`${id}\`.`;
}

export async function submitConfession(
  client: Client,
  interaction: Interaction,
  revision: string | undefined,
) {
  if (!interaction.isModal()) return;
  const { guild, user } = interaction;
  if (!guild || user.bot) {
    await interaction.reply({ content: unavailable, ephemeral: true });
    return;
  }
  await interaction.defer(true);
  const reply = (content: string) =>
    interaction.reply({ content, allowedMentions });
  const secret = confessionSecret();
  const settings = await readConfessionSettings(guild.id);
  if (!secret || !settings.enabled) return reply(unavailable);
  if (revision !== String(settings.revision)) return reply(changedSettings);

  const command = client.commands.get("confess");
  if (!command) return reply(unavailable);
  const access = await commandAccess(
    {
      guildId: guild.id,
      channelId: interaction.channelId,
      channel: interaction.channel,
      member: interaction.member,
    },
    command.name,
    command.category,
    command.moduleId,
  );
  if (access.error) return reply(access.error);

  const text = interaction.getModalValue("text")?.trim();
  if (!text || text.length > maxConfessionLength)
    return reply(
      `Enter a confession between 1 and ${maxConfessionLength} characters.`,
    );

  const [publicChannel, reviewChannel] = await Promise.all([
    availableChannel(guild, settings.publicChannelId),
    settings.mode === "APPROVAL"
      ? availableChannel(guild, settings.reviewChannelId)
      : null,
  ]);
  if (!publicChannel || (settings.mode === "APPROVAL" && !reviewChannel))
    return reply(
      "A confession channel is unavailable. Ask a server administrator to check the settings.",
    );

  const admission = await admitConfession(
    guild.id,
    settings.revision,
    confessionDigest(secret, guild.id, user.id),
    text,
  );
  if (!admission.record) return reply(admission.error);
  const { record } = admission;
  if (!reviewChannel)
    return reply(
      publicationMessage(
        await publish(
          client,
          publicChannel,
          record,
          text,
          admission.createThreads,
        ),
        record.id,
        publicChannel.id,
      ),
    );

  try {
    await reviewChannel.send({
      content: `A confession is ready for review. Reference \`${record.id}\`.`,
      allowedMentions,
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          reviewButton("review", record.id),
        ),
      ],
      nonce: `r${record.id}`,
      enforceNonce: true,
    });
  } catch (error) {
    if (rejectedByDiscord(error)) {
      await failReviewNotice(record.id);
      return reply(
        "Discord declined the review notice. Ask a server administrator to check the review channel.",
      );
    }
    client.logger.warn(
      { confessionId: record.id },
      "Could not confirm confession review notice delivery",
    );
    return reply(
      `Samy could not confirm delivery of the review notice. Reference \`${record.id}\`.`,
    );
  }
  return reply(
    `Your anonymous confession was sent for review. Reference \`${record.id}\`.`,
  );
}

export async function moderateConfession(
  client: Client,
  interaction: Interaction,
  action: "review" | "approve" | "reject",
  id: string | undefined,
) {
  if (!interaction.isButton()) return;
  const { guild, channelId, memberPermissions, message } = interaction;
  if (
    !id ||
    !/^[a-f0-9]{24}$/.test(id) ||
    !guild ||
    !memberPermissions?.has(PermissionFlagsBits.ViewChannel) ||
    message.author.id !== client.user?.id ||
    message.flags.has(MessageFlags.Ephemeral) !== (action !== "review")
  ) {
    await interaction.reply({
      content:
        "You need access to the review channel to review confessions.",
      ephemeral: true,
    });
    return;
  }

  await interaction.defer(true);
  const reply = (content: string) =>
    interaction.reply({ content, allowedMentions });
  if (!(await hasModerationPermission(
    { guild, guildId: guild.id, member: interaction.member, memberPermissions },
    PermissionFlagsBits.ManageMessages, true,
  )))
    return reply("You need Manage Messages in the review channel or a Moderator Role.");
  const settings = await readConfessionSettings(guild.id);
  if (
    settings.reviewChannelId !== channelId ||
    !(await availableChannel(guild, channelId))
  )
    return reply(
      "This review channel is unavailable. Check the confession settings and channel permissions.",
    );
  const publicChannel =
    action === "approve"
      ? await availableChannel(guild, settings.publicChannelId)
      : null;
  const decision = await reviewConfession(
    guild.id,
    channelId,
    id,
    action,
    publicChannel?.id,
  );
  if (!decision.record) return reply(decision.message);
  if (action === "reject") return reply("Confession rejected.");
  if (action === "approve" && publicChannel)
    return reply(
      publicationMessage(
        await publish(
          client,
          publicChannel,
          decision.record,
          decision.text,
          decision.createThreads,
        ),
        id,
        publicChannel.id,
      ),
    );
  await interaction.reply({
    content: `**Confession \`${id}\`**\n\n>>> ${decision.text}`,
    flags: MessageFlags.SuppressEmbeds,
    allowedMentions,
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        reviewButton("approve", id),
        reviewButton("reject", id),
      ),
    ],
  });
}
