import {
  ChannelType,
  PermissionFlagsBits,
  type Guild,
  type TextChannel,
} from "discord.js";
import prisma from "@/libs/Prisma";
import { showcaseChannelAllowed } from "./showcase";
import { confessionSettings } from "@/confessions/settings";
import { reportSettings } from "@/reports/settings";

async function loadGuildData(guild: Guild) {
  const [
    channels,
    roles,
    bot,
    general,
    moderation,
    invokeMessages,
    welcome,
    leave,
    lockdownChannels,
    lockdownRoles,
    lockdown,
  ] = await Promise.all([
    guild.channels.fetch(),
    guild.roles.fetch(),
    guild.members.fetchMe({ force: true }),
    prisma.guildConfig.findUnique({ where: { guildId: guild.id } }),
    prisma.moderationConfig.findUnique({ where: { guildId: guild.id } }),
    prisma.invokeMessage.findMany({
      where: { guildId: guild.id },
      select: { target: true, type: true, message: true },
    }),
    prisma.welcome.findMany({ where: { guildId: guild.id } }),
    prisma.leave.findMany({ where: { guildId: guild.id } }),
    prisma.lockdownChannel.findMany({ where: { guildId: guild.id } }),
    prisma.lockdownRole.findMany({ where: { guildId: guild.id } }),
    prisma.lockdown.findUnique({ where: { guildId: guild.id } }),
  ]);
  const botCanManageRoles = bot.permissions.has(
    PermissionFlagsBits.ManageRoles,
  );
  const blockedChannel = channels.find(
    (channel) =>
      channel &&
      "permissionOverwrites" in channel &&
      !channel.permissionsFor(bot)?.has(PermissionFlagsBits.ManageRoles),
  );
  return {
    guild: {
      id: guild.id,
      name: guild.name,
      icon: guild.iconURL({ size: 128 }),
      banner: guild.bannerURL({ size: 512 }),
      description: guild.description,
      memberCount: guild.memberCount,
    },
    moderationBlocker: !botCanManageRoles
      ? "Samy needs Manage Roles to configure moderation."
      : blockedChannel
        ? `Samy needs Manage Roles in #${blockedChannel.name} to configure moderation.`
        : null,
    lockdownChannels: [...channels.values()]
      .filter((channel) => channel !== null)
      .filter((channel) => channel.type !== ChannelType.GuildCategory)
      .map((channel) => ({
        id: channel.id,
        name: channel.name,
        textBased: channel.isTextBased(),
        canManage:
          "permissionOverwrites" in channel &&
          Boolean(
            channel.permissionsFor(bot)?.has(PermissionFlagsBits.ManageRoles),
          ),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    categories: [...channels.values()]
      .filter(
        (channel) =>
          channel !== null && channel.type === ChannelType.GuildCategory,
      )
      .map((channel) => ({
        id: channel.id,
        name: channel.name,
        canManage:
          "permissionOverwrites" in channel &&
          Boolean(
            channel.permissionsFor(bot)?.has(PermissionFlagsBits.ManageRoles),
          ),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    channels: [...channels.values()]
      .filter((c): c is TextChannel => c?.type === ChannelType.GuildText)
      .map((c) => {
        const permissions = c.permissionsFor(bot);
        return {
          id: c.id,
          name: c.name,
          canSend: Boolean(
            permissions?.has([
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
            ]),
          ),
          canEmbed: Boolean(permissions?.has(PermissionFlagsBits.EmbedLinks)),
          canCreateShowcaseInvite: showcaseChannelAllowed(bot, c),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
    roles: [...roles.values()]
      .filter((r) => r !== null && r.id !== guild.id)
      .map((r) => ({ id: r.id, name: r.name, editable: r.editable }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    config: {
      mentionLinksEnabled: general?.mentionLinksEnabled ?? false,
      publicShowcaseEnabled: general?.publicShowcaseEnabled ?? false,
      analyticsEnabled: general?.analyticsEnabled ?? true,
      showcase: {
        tags: general?.showcaseTags ?? [],
        description: general?.showcaseDescription ?? null,
        channelId: general?.showcaseChannelId ?? null,
        joinAvailable: Boolean(
          general?.publicShowcaseEnabled && general.showcaseInviteCode,
        ),
        cleanupPending: Boolean(general?.showcaseInviteCleanup.length),
        bumpedAt: general?.showcaseBumpedAt?.toISOString() ?? null,
      },
      welcome: welcome.map((x) => ({
        channelId: x.channelId,
        message: x.message,
      })),
      leave: leave.map((x) => ({ channelId: x.channelId, message: x.message })),
      invoke: invokeMessages.map(({ target, type, message }) => ({
        target,
        type,
        message,
      })),
      moderation: {
        moderatorRoleIds: moderation?.moderatorRoleIds ?? [],
        imageMuteRoleId: moderation?.imageMuteRoleId ?? null,
        reactionMuteRoleId: moderation?.reactionMuteRoleId ?? null,
        jailRoleId: moderation?.jailRoleId ?? null,
        jailChannelId: moderation?.jailChannelId ?? null,
      },
      verification: {
        enabled: general?.verificationEnabled ?? false,
        roleId: general?.verificationRoleId ?? null,
        panelChannelId: general?.verificationPanelChannelId ?? null,
        logChannelId: general?.verificationLogChannelId ?? null,
        accountAgeEnabled: general?.verificationAccountAgeEnabled ?? true,
        accountAgeDays: general?.verificationAccountAgeDays ?? 7,
        joinBurstEnabled: general?.verificationJoinBurstEnabled ?? true,
        joinBurstCount: general?.verificationJoinBurstCount ?? 5,
        joinBurstWindowMinutes:
          general?.verificationJoinBurstWindowMinutes ?? 5,
      },
      birthday: {
        enabled: general?.birthdayEnabled ?? false,
        channelId: general?.birthdayChannelId ?? null,
        roleId: general?.birthdayRoleId ?? null,
        message: general?.birthdayMessage ?? null,
      },
      confessions: confessionSettings(general),
      reports: reportSettings(general),
      lockdownChannels: lockdownChannels
        .map((x) => x.channelId)
        .filter((id) => {
          const channel = channels.get(id);
          return channel?.type !== ChannelType.GuildCategory;
        }),
      lockdownCategories: lockdownChannels
        .map((x) => x.channelId)
        .filter((id) => channels.get(id)?.type === ChannelType.GuildCategory),
      lockdownRoles: lockdownRoles.map((x) => x.roleId),
      lockdownActive: lockdown?.active ?? false,
    },
  };
}

const cacheTtlMs = 15_000;
type GuildSnapshot = Awaited<ReturnType<typeof loadGuildData>>;
const snapshots = new WeakMap<
  Guild,
  { expiresAt: number; data: Promise<GuildSnapshot> }
>();

export function invalidateGuildData(guild: Guild) {
  snapshots.delete(guild);
}

export async function guildData(guild: Guild, isAdmin: boolean) {
  let entry = snapshots.get(guild);
  if (!entry || entry.expiresAt <= Date.now()) {
    const next = { expiresAt: Infinity, data: loadGuildData(guild) };
    snapshots.set(guild, next);
    void next.data.then(
      () => {
        next.expiresAt = Date.now() + cacheTtlMs;
      },
      () => {
        if (snapshots.get(guild) === next) snapshots.delete(guild);
      },
    );
    entry = next;
  }
  return { ...(await entry.data), isAdmin };
}
