import {
  ChannelType,
  Events,
  PermissionFlagsBits,
  type Guild,
} from "discord.js";

import Event from "@/classes/Event";
import type Client from "@/classes/Client";
import prisma from "@/libs/Prisma";
import { dateInTimeZone } from "@/utils/birthday";
import {
  buildBirthdayMessage,
  DEFAULT_BIRTHDAY_MESSAGE,
  sampleBirthdayUser,
} from "@/libs/birthday-message";
import { toVariableMember } from "@/libs/scripting/variables";

function isUniqueViolation(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: string }).code === "P2002"
  );
}

function todayPairs(now = new Date()) {
  const dayMs = 24 * 60 * 60 * 1000;
  const offsets = [-dayMs, 0, dayMs];
  const pairs = new Array<{ month: number; day: number }>();
  for (const offset of offsets) {
    const today = dateInTimeZone("UTC", new Date(now.getTime() + offset));
    pairs.push({ month: today.month, day: today.day });
  }
  return pairs;
}

async function announceBirthdayInGuild(
  client: Client,
  guild: Guild,
  channelId: string,
  roleId: string | null,
  message: string,
  birthday: { userId: string; timezone: string | null },
) {
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel || channel.type !== ChannelType.GuildText) return;

  const bot = guild.members.me;
  if (!bot || !channel.permissionsFor(bot)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]))
    return;

  const member = await guild.members.fetch({ user: birthday.userId, force: true }).catch(() => null);
  if (!member) return;

  let announcementId: string;
  try {
    const announcement = await prisma.birthdayAnnouncement.create({
      data: { guildId: guild.id, userId: birthday.userId, date: dateInTimeZone(birthday.timezone ?? "UTC").dateKey },
      select: { id: true },
    });
    announcementId = announcement.id;
  } catch (error) {
    if (isUniqueViolation(error)) return;
    client.logger.warn({ err: error, guildId: guild.id, userId: birthday.userId }, "Could not record birthday announcement");
    return;
  }

  try {
    const role = roleId ? await guild.roles.fetch(roleId, { force: true }).catch(() => null) : null;
    const built = buildBirthdayMessage(message, {
      guild,
      user: member.user,
      member: toVariableMember(member),
      roleId,
      roleName: role?.name ?? null,
    });
    if (!built.success) {
      client.logger.warn({ err: built.error, guildId: guild.id, userId: birthday.userId }, "Invalid birthday message");
      await prisma.birthdayAnnouncement.delete({ where: { id: announcementId } }).catch(() => undefined);
      return;
    }

    await channel.send({
      ...built.message.body,
      allowedMentions: { parse: ["users"], roles: roleId ? [roleId] : [] },
    });

    if (roleId && bot.permissions.has(PermissionFlagsBits.ManageRoles) && !member.roles.cache.has(roleId)) {
      await member.roles.add(roleId, "Birthday").catch((error: unknown) => {
        client.logger.warn({ err: error, guildId: guild.id, userId: birthday.userId }, "Could not add birthday role");
      });
    }
  } catch (error) {
    await prisma.birthdayAnnouncement.delete({ where: { id: announcementId } }).catch(() => undefined);
    client.logger.warn({ err: error, guildId: guild.id, userId: birthday.userId }, "Could not announce birthday");
  }
}

export async function announceBirthdays(client: Client) {
  const configs = await prisma.guildConfig.findMany({
    where: {
      birthdayEnabled: true,
      birthdayChannelId: { not: null },
    },
    select: {
      guildId: true,
      birthdayChannelId: true,
      birthdayRoleId: true,
      birthdayMessage: true,
    },
  });

  if (!configs.length) return;

  const pairs = todayPairs();
  const birthdays = await prisma.birthday.findMany({
    where: { OR: pairs },
    include: {
      user: { select: { id: true, username: true, avatar: true, timezone: true } },
    },
  });

  const guilds = new Map<string, Guild>();
  for (const config of configs) {
    const guild = client.guilds.cache.get(config.guildId);
    if (guild) guilds.set(config.guildId, guild);
  }

  for (const birthday of birthdays) {
    const timeZone = birthday.timezone ?? "UTC";
    const today = dateInTimeZone(timeZone);
    if (!pairs.some((pair) => pair.month === birthday.month && pair.day === birthday.day)) continue;
    if (today.month !== birthday.month || today.day !== birthday.day) continue;

    for (const config of configs) {
      const guild = guilds.get(config.guildId);
      if (!guild) continue;
      await announceBirthdayInGuild(client, guild, config.birthdayChannelId!, config.birthdayRoleId, config.birthdayMessage ?? DEFAULT_BIRTHDAY_MESSAGE, birthday);
    }
  }
}

export default new Event({
  name: Events.ClientReady,
  once: true,
  async execute(client) {
    await announceBirthdays(client).catch((error: unknown) =>
      client.logger.error({ err: error }, "Birthday check failed"),
    );

    let running = false;
    setInterval(() => {
      if (running) return;
      running = true;
      void announceBirthdays(client)
        .catch((error: unknown) =>
          client.logger.error({ err: error }, "Birthday check failed"),
        )
        .finally(() => {
          running = false;
        });
    }, 60_000).unref();
  },
});
