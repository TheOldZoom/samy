import {
  PermissionFlagsBits,
  type GuildChannel,
  type PermissionOverwriteOptions,
} from "discord.js";
import prisma from "@/libs/Prisma";

const permissions = {
  SendMessages: PermissionFlagsBits.SendMessages,
  SendMessagesInThreads: PermissionFlagsBits.SendMessagesInThreads,
  AddReactions: PermissionFlagsBits.AddReactions,
  CreatePublicThreads: PermissionFlagsBits.CreatePublicThreads,
  CreatePrivateThreads: PermissionFlagsBits.CreatePrivateThreads,
} as const;

type LockChannel = GuildChannel;
type LockKind = "channel" | "lockdown";

export function hasSendAllowBypass(
  channel: LockChannel,
  deniedRoleIds: string[],
) {
  const denied = new Set(deniedRoleIds);
  return channel.permissionOverwrites.cache.some(
    (overwrite) =>
      !denied.has(overwrite.id) &&
      overwrite.allow.has(PermissionFlagsBits.SendMessages),
  );
}

function where(kind: LockKind, channel: LockChannel, roleId: string) {
  return {
    kind_guildId_channelId_roleId: {
      kind,
      guildId: channel.guild.id,
      channelId: channel.id,
      roleId,
    },
  };
}

export async function hasLockSnapshot(
  kind: LockKind,
  channel: LockChannel,
  roleId: string,
) {
  return Boolean(
    await prisma.permissionLockSnapshot.findUnique({
      where: where(kind, channel, roleId),
      select: { kind: true },
    }),
  );
}

export async function applyLock(
  kind: LockKind,
  channel: LockChannel,
  roleId: string,
  reason: string,
) {
  const existing = await hasLockSnapshot(kind, channel, roleId);
  const overwrite = channel.permissionOverwrites.cache.get(roleId);
  const mask = Object.values(permissions).reduce((bits, bit) => bits | bit, 0n);
  if (!existing)
    await prisma.permissionLockSnapshot.create({
      data: {
        kind,
        guildId: channel.guild.id,
        channelId: channel.id,
        roleId,
        allow: (overwrite?.allow.bitfield ?? 0n) & mask,
        deny: (overwrite?.deny.bitfield ?? 0n) & mask,
      },
    });

  try {
    await channel.permissionOverwrites.edit(
      roleId,
      Object.fromEntries(
        Object.keys(permissions).map((name) => [name, false]),
      ) as PermissionOverwriteOptions,
      { reason },
    );
  } catch (error) {
    if (!existing)
      await prisma.permissionLockSnapshot.delete({
        where: where(kind, channel, roleId),
      });
    throw error;
  }
  return true;
}

export async function restoreLock(
  kind: LockKind,
  channel: LockChannel,
  roleId: string,
  reason: string,
) {
  const snapshot = await prisma.permissionLockSnapshot.findUnique({
    where: where(kind, channel, roleId),
  });
  if (!snapshot) return false;

  const restored = Object.fromEntries(
    Object.entries(permissions).map(([name, bit]) => [
      name,
      snapshot.allow & bit ? true : snapshot.deny & bit ? false : null,
    ]),
  ) as PermissionOverwriteOptions;
  await channel.permissionOverwrites.edit(roleId, restored, { reason });
  await prisma.permissionLockSnapshot.delete({
    where: where(kind, channel, roleId),
  });
  return true;
}
