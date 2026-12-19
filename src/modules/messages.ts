import { Events, type Message } from "discord.js";
import type Client from "@/classes/Client";
import Event from "@/classes/Event";
import prisma from "@/libs/Prisma";
import {
  buildScriptMessage,
  getMemberVariableSource,
  replaceVariables,
  scheduleMessageDeletion,
} from "@/libs/scripting";
import {
  deliverMemberMessage,
  memberMessageFailureReason,
} from "@/utils/deliverMemberMessage";
import { readModule } from "./settings";

export const welcomeDmDefault = "Welcome to {server}, {username}!";
export const boostThanksDefault = "Thanks for boosting {server}, {member}!";

export function memberModuleScript(message: string) {
  return message
    .replaceAll("{username}", "{member.displayname}")
    .replaceAll("{member}", "{member.mention}");
}

function fillMessage(
  message: string,
  member: {
    id: string;
    displayName: string;
    guild: { name: string; memberCount: number };
  },
) {
  const values = {
    server: member.guild.name,
    username: member.displayName,
    member: `<@${member.id}>`,
    memberCount: String(member.guild.memberCount),
  };
  return message
    .replace(
      /\{(server|username|member|memberCount)\}/g,
      (_match, key: keyof typeof values) => values[key],
    )
    .slice(0, 2000);
}

export const welcomeDm = new Event({
  name: Events.GuildMemberAdd,
  async execute(client, member) {
    if (member.user.bot) return;
    const { enabled, config } = await readModule(
      member.guild.id,
      "welcome-dms",
    );
    if (!enabled) return;
    const template =
      typeof config.message === "string" ? config.message : welcomeDmDefault;
    const built =
      config.format === "builder"
        ? buildScriptMessage(
            replaceVariables(
              memberModuleScript(template),
              getMemberVariableSource(member, template),
            ),
          )
        : null;
    if (built && !built.success) {
      client.logger.warn(
        { guildId: member.guild.id, reason: built.error },
        "Invalid welcome DM",
      );
      return;
    }
    const body = built?.message.body ?? {
      content: fillMessage(template, member),
    };
    try {
      const sent = await member.send({
        ...body,
        allowedMentions: { parse: [] },
      });
      scheduleMessageDeletion(() => sent.delete(), built?.message.deleteMs);
    } catch (error) {
      client.logger.debug(
        { err: error, guildId: member.guild.id, userId: member.id },
        "Could not deliver welcome DM",
      );
    }
  },
});

export const boostThanks = new Event({
  name: Events.GuildMemberUpdate,
  async execute(client, oldMember, member) {
    if (
      oldMember.partial ||
      oldMember.premiumSinceTimestamp ||
      !member.premiumSinceTimestamp ||
      member.user.bot
    )
      return;
    const { enabled, config } = await readModule(
      member.guild.id,
      "boost-thanks",
    );
    if (!enabled || typeof config.channelId !== "string") return;
    const channel = await member.guild.channels
      .fetch(config.channelId)
      .catch(() => null);
    if (!channel?.isSendable()) return;
    const template =
      typeof config.message === "string" ? config.message : boostThanksDefault;
    if (config.format === "builder") {
      const result = await deliverMemberMessage(
        channel,
        memberModuleScript(template),
        member,
      );
      if (!result.success)
        client.logger.warn(
          {
            guildId: member.guild.id,
            channelId: channel.id,
            reason: memberMessageFailureReason(result.failure),
          },
          "Could not send boost thanks",
        );
      return;
    }
    await channel
      .send({
        content: fillMessage(template, member),
        allowedMentions: { users: [member.id] },
      })
      .catch((error) => {
        client.logger.warn(
          { err: error, guildId: member.guild.id, channelId: channel.id },
          "Could not send boost thanks",
        );
      });
  },
});

const stickyIntervalMs = 15_000;

type StickyActivity = {
  latest: Message<true>;
  timer?: ReturnType<typeof setTimeout>;
  running?: Promise<void>;
};

export function createStickyService(client: Client) {
  const activity = new Map<string, StickyActivity>();
  let stopping = false;

  async function post(activity: StickyActivity) {
    const { guildId, channelId, channel } = activity.latest;
    const { enabled, config } = await readModule(guildId, "sticky-messages");
    if (
      stopping ||
      !enabled ||
      !Array.isArray(config.messages) ||
      !channel.isSendable()
    )
      return;
    const sticky = config.messages.find(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        !Array.isArray(entry) &&
        entry.channelId === channelId,
    );
    if (
      !sticky ||
      typeof sticky !== "object" ||
      Array.isArray(sticky) ||
      typeof sticky.message !== "string"
    )
      return;
    const where = { guildId_channelId: { guildId, channelId } };
    const previous = await prisma.guildStickyMessage.findUnique({ where });
    if (
      stopping ||
      (previous &&
        activity.latest.createdTimestamp <= previous.postedAt.getTime())
    )
      return;
    const delay = previous
      ? previous.postedAt.getTime() + stickyIntervalMs - Date.now()
      : 0;
    if (delay > 0) {
      activity.timer = setTimeout(() => schedule(activity), delay).unref();
      return;
    }
    const built =
      sticky.format === "builder" ? buildScriptMessage(sticky.message) : null;
    if (built && !built.success) {
      client.logger.warn(
        { guildId, channelId, reason: built.error },
        "Invalid sticky message",
      );
      return;
    }
    const sent = await channel.send({
      ...(built?.message.body ?? { content: sticky.message }),
      allowedMentions: { parse: [] },
    });
    scheduleMessageDeletion(() => sent.delete(), built?.message.deleteMs);
    try {
      const data = { messageId: sent.id, postedAt: sent.createdAt };
      await prisma.guildStickyMessage.upsert({
        where,
        create: { ...data, guildId, channelId },
        update: data,
      });
    } catch (error) {
      await sent.delete().catch(() => {});
      throw error;
    }
    if (previous)
      await channel.messages.delete(previous.messageId).catch((error) => {
        client.logger.debug(
          { err: error, guildId, channelId },
          "Could not remove the previous sticky message",
        );
      });
    if (!stopping && activity.latest.createdTimestamp > sent.createdTimestamp) {
      activity.timer = setTimeout(
        () => schedule(activity),
        stickyIntervalMs,
      ).unref();
    }
  }

  function schedule(entry: StickyActivity) {
    entry.timer = undefined;
    const { guildId, channelId } = entry.latest;
    entry.running = post(entry)
      .catch((error) => {
        client.logger.warn(
          { err: error, guildId, channelId },
          "Could not repost sticky message",
        );
      })
      .finally(() => {
        entry.running = undefined;
        if (!entry.timer) activity.delete(channelId);
      });
  }

  return {
    event: new Event({
      name: Events.MessageCreate,
      execute(_, message) {
        if (
          stopping ||
          !message.inGuild() ||
          message.author.bot ||
          message.webhookId ||
          message.system
        )
          return;
        const existing = activity.get(message.channelId);
        if (existing) {
          if (message.createdTimestamp > existing.latest.createdTimestamp)
            existing.latest = message;
          return;
        }
        const entry = { latest: message };
        activity.set(message.channelId, entry);
        schedule(entry);
      },
    }),
    async stop() {
      stopping = true;
      await Promise.all(
        [...activity.values()].map((entry) => {
          clearTimeout(entry.timer);
          return entry.running;
        }),
      );
      activity.clear();
    },
  };
}
