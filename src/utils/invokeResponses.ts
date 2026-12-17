import {
  ChannelType,
  type ChatInputCommandInteraction,
  type Guild,
  type InteractionReplyOptions,
} from "discord.js";
import type Client from "@/classes/Client";
import type { Interaction } from "@/classes/Interaction";
import {
  getInvokeMessage,
  renderInvokeMessage,
  type InvokeMessageContext,
  type InvokeMessageType,
} from "@/libs/invokeMessages";
import { response } from "./moderation";

type InvokeContext = Omit<InvokeMessageContext, "type">;

export async function replyWithInvokeMessage(
  interaction: Interaction<ChatInputCommandInteraction>,
  type: InvokeMessageType,
  context: InvokeContext,
  fallback: string,
) {
  const custom = await getInvokeMessage(
    context.guild.id,
    "message",
    type,
  ).catch(() => null);
  const built = renderInvokeMessage(custom, type, { ...context, type });
  if (!built.success) return interaction.reply(response(fallback));

  await interaction.reply({
    ...built.message.body,
    allowedMentions: { parse: [] },
  } as InteractionReplyOptions);
}

export async function sendJailChannelInvokeMessage(
  client: Client,
  guild: Guild,
  channelId: string,
  context: Omit<InvokeContext, "guild">,
) {
  const type: InvokeMessageType = "jailchannel";
  const [custom, channel] = await Promise.all([
    getInvokeMessage(guild.id, "message", type).catch(() => null),
    guild.channels.fetch(channelId).catch(() => null),
  ]);
  if (!channel || channel.type !== ChannelType.GuildText) return;

  const built = renderInvokeMessage(
    custom,
    type,
    { ...context, guild, type },
    { dmFooter: false },
  );
  if (!built.success) return;

  await channel
    .send({
      ...built.message.body,
      allowedMentions: { parse: [] },
    })
    .catch((error: unknown) => {
      client.logger.warn(
        { err: error, guildId: guild.id, channelId },
        "Could not send jail channel invoke message",
      );
    });
}
