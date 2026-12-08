import {
  DiscordAPIError,
  PermissionFlagsBits,
  type Guild,
  type GuildChannel,
} from "discord.js";
import prisma from "@/libs/Prisma";

const mask = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages;

function key(channel: GuildChannel, userId: string) {
  return {
    kind_guildId_channelId_roleId: {
      kind: "jail",
      guildId: channel.guild.id,
      channelId: channel.id,
      roleId: userId,
    },
  };
}

export async function applyJailOverwrite(
  channel: GuildChannel,
  userId: string,
  jailChannelId: string,
) {
  const existing = await prisma.permissionLockSnapshot.findUnique({
    where: key(channel, userId),
  });
  if (!existing) {
    const overwrite = channel.permissionOverwrites.cache.get(userId);
    await prisma.permissionLockSnapshot.create({
      data: {
        kind: "jail",
        guildId: channel.guild.id,
        channelId: channel.id,
        roleId: userId,
        allow: (overwrite?.allow.bitfield ?? 0n) & mask,
        deny: (overwrite?.deny.bitfield ?? 0n) & mask,
      },
    });
  }
  try {
    await channel.permissionOverwrites.edit(
      userId,
      channel.id === jailChannelId
        ? { ViewChannel: true, SendMessages: true }
        : { ViewChannel: false },
      { reason: "Jail isolation" },
    );
  } catch (error) {
    if (!existing)
      await prisma.permissionLockSnapshot.delete({
        where: key(channel, userId),
      });
    throw error;
  }
}

export async function applyJailPermissions(
  guild: Guild,
  userId: string,
  jailChannelId: string,
) {
  const channels = await guild.channels.fetch();
  for (const channel of channels.values()) {
    if (channel && "permissionOverwrites" in channel)
      await applyJailOverwrite(channel, userId, jailChannelId);
  }
}

export async function restoreJailPermissions(guild: Guild, userId: string) {
  const snapshots = await prisma.permissionLockSnapshot.findMany({
    where: { kind: "jail", guildId: guild.id, roleId: userId },
  });
  for (const snapshot of snapshots) {
    let channel;
    try {
      channel = await guild.channels.fetch(snapshot.channelId);
    } catch (error) {
      if (!(error instanceof DiscordAPIError && error.code === 10003))
        throw error;
    }
    if (channel && "permissionOverwrites" in channel) {
      await channel.permissionOverwrites.edit(
        userId,
        {
          ViewChannel:
            snapshot.allow & PermissionFlagsBits.ViewChannel
              ? true
              : snapshot.deny & PermissionFlagsBits.ViewChannel
                ? false
                : null,
          SendMessages:
            snapshot.allow & PermissionFlagsBits.SendMessages
              ? true
              : snapshot.deny & PermissionFlagsBits.SendMessages
                ? false
                : null,
        },
        { reason: "Jail ended" },
      );
    }
    await prisma.permissionLockSnapshot.delete({
      where: {
        kind_guildId_channelId_roleId: {
          kind: "jail",
          guildId: guild.id,
          channelId: snapshot.channelId,
          roleId: userId,
        },
      },
    });
  }
}
