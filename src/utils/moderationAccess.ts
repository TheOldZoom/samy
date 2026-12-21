import {
  ChannelType,
  DiscordAPIError,
  PermissionFlagsBits,
  type Guild,
  type GuildBasedChannel,
  type GuildMember,
  type PermissionResolvable,
  type PermissionsBitField,
} from "discord.js";
import type Command from "@/classes/Command";
import prisma from "@/libs/Prisma";
import { commandAccess, type CommandTarget } from "@/modules/settings";

type Moderator = Pick<CommandTarget, "member" | "guildId"> & {
  guild: Guild | null;
  memberPermissions: Readonly<PermissionsBitField> | null;
};

export function allowsModeratorRole(
  command: Pick<Command, "name" | "category" | "defaultMemberPermissions">,
) {
  const permission = command.defaultMemberPermissions;
  return (
    command.category === "moderation" &&
    command.name !== "nuke" &&
    command.name !== "automod" &&
    permission !== undefined &&
    permission !== 0n &&
    !(permission & PermissionFlagsBits.Administrator)
  );
}

export async function moderatorRoleIds(guildId: string) {
  const config = await prisma.moderationConfig.findUnique({
    where: { guildId },
    select: { moderatorRoleIds: true },
  });
  return config?.moderatorRoleIds ?? [];
}

export function hasModeratorRole(
  target: Pick<Moderator, "guild" | "member">,
  roleIds: readonly string[],
) {
  const { guild } = target;
  const roles = target.member?.roles;
  return Boolean(
    guild &&
    roles &&
    roleIds.some(
      (id) =>
        id !== guild.id &&
        guild.roles.cache.has(id) &&
        ("cache" in roles ? roles.cache.has(id) : roles.includes(id)),
    ),
  );
}

export async function hasModerationPermission(
  target: Moderator,
  permission: PermissionResolvable,
  allowRole: boolean,
  otherPermissions: readonly Readonly<PermissionsBitField>[] = [],
) {
  if (!target.guildId) return false;
  if (
    target.memberPermissions?.has(permission) &&
    otherPermissions.every((entry) => entry.has(permission))
  )
    return true;
  return (
    allowRole &&
    hasModeratorRole(target, await moderatorRoleIds(target.guildId))
  );
}

export async function interactionCommandAccess(
  interaction: Moderator & CommandTarget,
  command: Pick<
    Command,
    "name" | "category" | "moduleId" | "defaultMemberPermissions"
  >,
  targets: readonly {
    channel: GuildBasedChannel;
    permissions: Readonly<PermissionsBitField>;
  }[] = [],
  checkPermission = true,
) {
  if (
    checkPermission &&
    command.defaultMemberPermissions !== undefined &&
    !(await hasModerationPermission(
      interaction,
      command.defaultMemberPermissions,
      allowsModeratorRole(command),
      targets.map(({ permissions }) => permissions),
    ))
  )
    return { error: "You don't have permission to use this command." };

  return commandAccess(
    interaction,
    command.name,
    command.category,
    command.moduleId,
    targets.map(({ channel }) => ({ channel, channelId: channel.id })),
  );
}

function unavailable(error: unknown) {
  return error instanceof DiscordAPIError && [403, 404].includes(error.status);
}

export async function channelPermissionsFor(
  channel: GuildBasedChannel,
  member: GuildMember,
  required: PermissionResolvable = PermissionFlagsBits.ViewChannel,
) {
  try {
    if (
      channel.isThread() &&
      (!channel.parentId ||
        !(await channel.guild.channels.fetch(channel.parentId, {
          force: true,
        })))
    )
      return null;

    const permissions = channel.permissionsFor(member);
    if (!permissions?.has(required)) return null;
    if (
      channel.type === ChannelType.PrivateThread &&
      !permissions.has(PermissionFlagsBits.ManageThreads)
    )
      await channel.members.fetch({
        member: member.id,
        force: true,
        cache: false,
      });
    return permissions;
  } catch (error) {
    if (unavailable(error)) return null;
    throw error;
  }
}

export async function accessibleGuildChannel(
  guild: Guild,
  channelId: string,
  member: GuildMember,
  required?: PermissionResolvable,
) {
  const channel = await guild.channels
    .fetch(channelId, { force: true })
    .catch((error: unknown) => {
      if (unavailable(error)) return null;
      throw error;
    });
  if (!channel) return null;
  const permissions = await channelPermissionsFor(channel, member, required);
  return permissions ? { channel, permissions } : null;
}
