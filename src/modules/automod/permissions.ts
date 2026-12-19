import {
  PermissionFlagsBits as P,
  type Guild,
  type GuildMember,
} from "discord.js";
import prisma from "@/libs/Prisma";
import type { Action } from "./model";

export function protectedReason(guild: Guild, member: GuildMember) {
  if (member.user.bot) return "Bot account";
  if (member.id === guild.ownerId) return "Server owner";
  if (member.permissions.has(P.ManageGuild)) return "Member has Manage Server";
  if (
    !guild.members.me ||
    member.roles.highest.comparePositionTo(guild.members.me.roles.highest) >= 0
  )
    return "Member is at or above Samy’s role";
  return undefined;
}

const requiredPermission = {
  warn: null,
  log: null,
  delete: P.ManageMessages,
  timeout: P.ModerateMembers,
  kick: P.KickMembers,
  ban: P.BanMembers,
  jail: P.ManageRoles,
};

export async function actionProblem(guild: Guild, action: Action) {
  const me = guild.members.me;
  if (!me) return "Samy’s server membership is unavailable";
  const permission = requiredPermission[action.kind];
  if (permission && !me.permissions.has(permission))
    return `Samy lacks the server permission for ${action.kind}`;
  if (action.kind === "jail") {
    const config = await prisma.moderationConfig.findUnique({
      where: { guildId: guild.id },
    });
    const role = config?.jailRoleId
      ? guild.roles.cache.get(config.jailRoleId)
      : null;
    const channel = config?.jailChannelId
      ? guild.channels.cache.get(config.jailChannelId)
      : null;
    if (!role?.editable || !channel?.isTextBased())
      return "Configure a jail channel and an assignable jail role below Samy’s role";
  }
  return null;
}
