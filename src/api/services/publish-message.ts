import { ChannelType, PermissionFlagsBits, type Guild } from "discord.js";
import type Client from "@/classes/Client";
import { buildScriptMessage } from "@/libs/scripting";
import { sendServerLog } from "@/libs/ServerLogging";
import { icons } from "@/utils/icons";
import {
  fail,
  okay,
  snowflake,
  str,
  type Body,
} from "../http/private-response";

const publishCooldownSeconds = 5;

export async function publishMessage(
  client: Client,
  guild: Guild,
  body: Body,
  userId?: string,
) {
  const channelId = str(body.channelId),
    script = str(body.script);
  if (!snowflake(channelId) || !script || script.length > 16000)
    return fail(400, "Choose a channel and enter a valid script");
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel || channel.type !== ChannelType.GuildText)
    return fail(400, "Choose a text channel in this server");
  const bot = await guild.members.fetchMe().catch(() => null);
  if (
    !bot
      ?.permissionsIn(channel)
      .has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])
  )
    return fail(403, "Samy cannot send messages in that channel");
  const built = buildScriptMessage(script);
  if (!built.success) return fail(400, built.error);
  if (
    built.message.body.embeds?.length &&
    !bot.permissionsIn(channel).has(PermissionFlagsBits.EmbedLinks)
  )
    return fail(403, "Samy needs Embed Links in that channel");

  const cooldownUntil = Date.now() + publishCooldownSeconds * 1000;
  const activeUntil = client.useCooldown(
    "website:publish",
    guild.id,
    publishCooldownSeconds,
  );
  if (activeUntil !== null) {
    return {
      ...fail(429, "This server is publishing too quickly. Try again shortly."),
      headers: {
        "Retry-After": String(
          Math.max(1, Math.ceil((activeUntil - Date.now()) / 1000)),
        ),
      },
    };
  }

  try {
    const sent = await channel.send({
      ...built.message.body,
      allowedMentions: { parse: [] },
    });

    if (userId) {
      await sendServerLog(client, guild, {
        category: "moderation",
        action: "info",
        title: "Bot message published from dashboard",
        icon: icons.bots,
        actorId: userId,
        channelId: channel.id,
        fields: [
          { label: "Source", value: "Website Dashboard", block: true },
          { label: "Kind", value: built.message.kind, block: true },
          { label: "Channel", value: `<#${channel.id}>`, block: true },
        ],
        botAction: true,
      });
    }

    return okay({
      id: sent.id,
      channelId,
      retryAfterSeconds: Math.max(
        0,
        Math.ceil((cooldownUntil - Date.now()) / 1000),
      ),
    });
  } catch {
    return fail(502, "Discord could not publish that message");
  }
}
