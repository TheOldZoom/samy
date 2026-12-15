import {
  ChannelType,
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
} from "discord.js";
import prisma from "@/libs/Prisma";
import { Prisma } from "@/libs/prisma/client";
import { previewMemberMessage } from "./member-message-preview";
import {
  muteRole,
  ensureJailPermissions,
} from "@/interaction/config/moderation";
import { fail, snowflake, str, type Body } from "../http/private-response";
import { updateShowcase } from "./showcase";

export async function updateGuildSettings(
  guild: Guild,
  isAdmin: boolean,
  body: Body,
  member: GuildMember,
) {
  const section = str(body.section);
  if (section === "showcase") {
    const result = await updateShowcase(guild, member, body);
    if (result.status !== 200) return result;
  } else if (section === "general") {
    const changes = body.changes ?? { [str(body.key)]: body.value };
    if (!changes || typeof changes !== "object" || Array.isArray(changes))
      return fail(400, "Invalid general settings");
    const entries = Object.entries(changes);
    if (
      !entries.length ||
      entries.some(
        ([key, value]) =>
          !["mentionLinksEnabled", "publicShowcaseEnabled"].includes(key) ||
          typeof value !== "boolean",
      )
    )
      return fail(400, "Invalid general setting");

    const { publicShowcaseEnabled, ...values } = Object.fromEntries(entries);
    if (publicShowcaseEnabled !== undefined) {
      const result = await updateShowcase(guild, member, {
        enabled: publicShowcaseEnabled,
      });
      if (result.status !== 200) return result;
    }
    if (Object.keys(values).length)
      await prisma.guildConfig.upsert({
        where: { guildId: guild.id },
        create: { guildId: guild.id, ...values },
        update: values,
      });
  } else if (section === "message") {
    const kind = str(body.kind),
      channelId = str(body.channelId),
      mode = str(body.action),
      message = str(body.message),
      sourceChannelId = str(body.sourceChannelId);
    if (
      !["welcome", "leave"].includes(kind) ||
      !snowflake(channelId) ||
      (sourceChannelId && !snowflake(sourceChannelId)) ||
      !["upsert", "remove"].includes(mode)
    )
      return fail(400, "Invalid message setting");
    if (mode === "remove") {
      if (kind === "welcome")
        await prisma.welcome.deleteMany({
          where: { guildId: guild.id, channelId },
        });
      else
        await prisma.leave.deleteMany({
          where: { guildId: guild.id, channelId },
        });
    } else {
      const channel = await guild.channels.fetch(channelId).catch(() => null);
      if (!channel || channel.type !== ChannelType.GuildText)
        return fail(400, "Choose a text channel in this server");
      const preview = previewMemberMessage(guild, message);
      if (preview.status !== 200) return preview;
      const row = { guildId: guild.id, channelId, message };
      const destination = {
        guildId_channelId: { guildId: guild.id, channelId },
      };
      if (sourceChannelId && sourceChannelId !== channelId) {
        const source = {
          guildId_channelId: { guildId: guild.id, channelId: sourceChannelId },
        };
        try {
          if (kind === "welcome") {
            await prisma.$transaction([
              prisma.welcome.delete({ where: source }),
              prisma.welcome.create({ data: row }),
            ]);
          } else {
            await prisma.$transaction([
              prisma.leave.delete({ where: source }),
              prisma.leave.create({ data: row }),
            ]);
          }
        } catch (error) {
          if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            ["P2002", "P2025"].includes(error.code)
          )
            return fail(
              409,
              "The configured messages changed. Choose another channel or reopen the editor.",
            );
          throw error;
        }
      } else if (kind === "welcome") {
        await prisma.welcome.upsert({
          where: destination,
          create: row,
          update: { message },
        });
      } else {
        await prisma.leave.upsert({
          where: destination,
          create: row,
          update: { message },
        });
      }
    }
  } else if (section === "moderation") {
    if (!isAdmin) return fail(403, "Administrator permission is required");
    const bot = await guild.members.fetchMe({ force: true });
    if (!bot.permissions.has(PermissionFlagsBits.ManageRoles))
      return fail(403, "Samy needs Manage Roles to configure moderation");
    const key = str(body.key),
      roleId = body.roleId == null ? null : str(body.roleId),
      channelId = body.channelId == null ? null : str(body.channelId);
    if ((roleId && !snowflake(roleId)) || (channelId && !snowflake(channelId)))
      return fail(400, "Invalid role or channel");
    const blockedChannel = (await guild.channels.fetch()).find(
      (entry) =>
        entry &&
        "permissionOverwrites" in entry &&
        !entry.permissionsFor(bot)?.has(PermissionFlagsBits.ManageRoles),
    );
    if (blockedChannel)
      return fail(
        403,
        `Samy needs Manage Roles in #${blockedChannel.name} to update channel permissions`,
      );

    if (key === "imageMuteRoleId" || key === "reactionMuteRoleId") {
      if (roleId) {
        const role = await guild.roles.fetch(roleId, { force: true });
        if (!role?.editable) return fail(400, "Choose a role Samy can manage");
      }
      await muteRole(
        guild,
        key === "imageMuteRoleId" ? "imute" : "rmute",
        roleId || undefined,
      );
    } else if (key === "jail") {
      if (await prisma.jailedMember.count({ where: { guildId: guild.id } }))
        return fail(409, "Unjail current members before changing jail setup");
      const current = await prisma.moderationConfig.findUnique({
        where: { guildId: guild.id },
      });
      const chosenRole = roleId || current?.jailRoleId;
      const chosenChannel = channelId || current?.jailChannelId;
      let role = chosenRole
        ? await guild.roles.fetch(chosenRole, { force: true })
        : null;
      let channel = chosenChannel
        ? await guild.channels.fetch(chosenChannel, { force: true })
        : null;
      if ((roleId && !role) || (role && !role.editable))
        return fail(400, "Choose a jail role Samy can manage");
      if (
        (channelId && !channel) ||
        (channel && channel.type !== ChannelType.GuildText)
      )
        return fail(400, "Choose a text channel for jail");
      if (!channel && !bot.permissions.has(PermissionFlagsBits.ManageChannels))
        return fail(
          403,
          "Samy needs Manage Channels to create the jail channel",
        );
      const createdRole = !role;
      const createdChannel = !channel;
      try {
        role ??= await guild.roles.create({
          name: "Jailed",
          permissions: [],
          reason: "Jail setup from Samy dashboard",
        });
        channel ??= await guild.channels.create({
          name: "jail",
          type: ChannelType.GuildText,
          topic: "Jail room for restricted members.",
        });
        await ensureJailPermissions(guild, role, channel, bot);
        await prisma.moderationConfig.upsert({
          where: { guildId: guild.id },
          create: {
            guildId: guild.id,
            jailRoleId: role.id,
            jailChannelId: channel.id,
          },
          update: { jailRoleId: role.id, jailChannelId: channel.id },
        });
      } catch (error) {
        if (createdChannel)
          await channel?.delete("Incomplete jail setup").catch(() => undefined);
        if (createdRole)
          await role?.delete("Incomplete jail setup").catch(() => undefined);
        throw error;
      }
    } else return fail(400, "Unknown moderation setting");
  } else if (section === "lockdown") {
    if (!isAdmin) return fail(403, "Administrator permission is required");
    const changes = body.changes ?? [body];
    if (!Array.isArray(changes) || !changes.length || changes.length > 1000)
      return fail(400, "Invalid lockdown targets");

    const writes = [];
    for (const change of changes) {
      const {
        targetType: type,
        action: mode,
        targetId: id,
      } = (change as Body) ?? {};
      if (
        (type !== "channel" && type !== "category" && type !== "role") ||
        (mode !== "add" && mode !== "remove") ||
        typeof id !== "string" ||
        !snowflake(id)
      )
        return fail(400, "Invalid lockdown target");
      if (type === "channel" || type === "category") {
        if (mode === "add") {
          const channel = await guild.channels.fetch(id, { force: true });
          if (!channel) return fail(400, "Channel is unavailable");
          if (type === "category" && channel.type !== ChannelType.GuildCategory)
            return fail(400, "Category is unavailable");
          if (type === "channel" && channel.type === ChannelType.GuildCategory)
            return fail(400, "Channel is unavailable");
          writes.push(
            prisma.lockdownChannel.upsert({
              where: {
                guildId_channelId: { guildId: guild.id, channelId: id },
              },
              create: { guildId: guild.id, channelId: id },
              update: {},
            }),
          );
        } else {
          writes.push(
            prisma.lockdownChannel.deleteMany({
              where: { guildId: guild.id, channelId: id },
            }),
          );
        }
      } else if (mode === "add") {
        const role = await guild.roles.fetch(id, { force: true });
        if (!role || role.id === guild.id)
          return fail(400, "Role is unavailable");
        writes.push(
          prisma.lockdownRole.upsert({
            where: { guildId_roleId: { guildId: guild.id, roleId: id } },
            create: { guildId: guild.id, roleId: id },
            update: {},
          }),
        );
      } else {
        writes.push(
          prisma.lockdownRole.deleteMany({
            where: { guildId: guild.id, roleId: id },
          }),
        );
      }
    }
    await prisma.$transaction(writes);
  } else return fail(400, "Unknown setting");
}
