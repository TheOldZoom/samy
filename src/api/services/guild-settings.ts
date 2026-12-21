import {
  ChannelType,
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
  type TextChannel,
} from "discord.js";
import type Client from "@/classes/Client";
import { setMentionLinksEnabled } from "@/libs/GuildConfig";
import prisma from "@/libs/Prisma";
import { Prisma } from "@/libs/prisma/client";
import { icons } from "@/utils/icons";
import {
  ActionRow,
  Buttons,
  Container,
  Separator,
  Text,
  v2,
} from "@/utils/ui/components";
import { withModerationLock } from "@/utils/moderationLocks";
import { previewMemberMessage } from "./member-message-preview";
import {
  parseBirthdayChanges,
  updateBirthdaySettings,
} from "./birthday-settings";
import {
  buildInvokeMessage,
  isInvokeTarget,
  isInvokeTypeForTarget,
  removeInvokeMessage,
  sampleInvokeContext,
  saveInvokeMessage,
} from "@/libs/invokeMessages";
import { ensureJailPermissions, muteRole } from "./moderation-setup";
import { fail, snowflake, str, type Body } from "../http/private-response";
import { queueModerationJob } from "./moderation-jobs";
import { updateShowcase } from "./showcase";
import { invalidateGuildData } from "./guild-data";
import { updateConfessionSettings } from "@/confessions/settings";
import { updateReportSettings } from "@/reports/settings";

function verificationPanelPayload() {
  return {
    ...v2(
      new Container()
        .text(
          Text(`-# ${icons.verified} · Verification`),
          Text("## Verify to get access"),
          Text(
            "Click below and complete a quick check in your browser. Your role is added automatically.",
          ),
        )
        .separator(Separator())
        .text(Text("-# No account needed. Your link expires in 10 minutes."))
        .actionRow(ActionRow(Buttons.primary("Verify", "verification:start"))),
    ),
    allowedMentions: { parse: [] },
  };
}

function discordErrorCode(error: unknown) {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "number"
  )
    return error.code;
  return null;
}

async function findVerificationPanel(
  guild: Guild,
  channelId: string,
  messageId: string,
) {
  let channel;
  try {
    channel = await guild.channels.fetch(channelId);
  } catch (error) {
    if (discordErrorCode(error) === 10003) return null;
    throw error;
  }
  if (!channel || channel.type !== ChannelType.GuildText) return null;
  try {
    return await channel.messages.fetch(messageId);
  } catch (error) {
    if (discordErrorCode(error) === 10008) return null;
    throw error;
  }
}

async function removeVerificationPanel(
  guild: Guild,
  channelId: string | null,
  messageId: string | null,
) {
  if (!channelId || !messageId) return;
  try {
    const message = await findVerificationPanel(guild, channelId, messageId);
    if (message) await message.delete();
  } catch (error) {
    (guild.client as Client).logger.warn(
      { err: error, guildId: guild.id, channelId, messageId },
      "Could not remove previous verification panel",
    );
  }
}

export async function sendVerificationPanel(client: Client, guild: Guild) {
  const config = await prisma.guildConfig.findUnique({
    where: { guildId: guild.id },
  });
  if (!config?.verificationEnabled)
    return fail(400, "Enable membership verification before sending a panel");
  if (!config.verificationPanelChannelId)
    return fail(400, "Choose a verification panel channel first");

  const bot = await guild.members.fetchMe({ force: true });
  const channel = await guild.channels.fetch(
    config.verificationPanelChannelId,
    { force: true },
  );
  if (
    !channel ||
    channel.type !== ChannelType.GuildText ||
    !channel
      .permissionsFor(bot)
      ?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])
  )
    return fail(
      403,
      "Samy needs View Channel and Send Messages permission in the selected channel",
    );

  const previousMessageId = config.verificationPanelMessageId;
  const message = await channel.send(verificationPanelPayload());

  try {
    await prisma.guildConfig.update({
      where: { guildId: guild.id },
      data: { verificationPanelMessageId: message.id },
    });
  } catch (error) {
    await message.delete().catch((cleanupError: unknown) => {
      client.logger.warn(
        { err: cleanupError, guildId: guild.id, messageId: message.id },
        "Could not remove untracked verification panel",
      );
    });
    throw error;
  }

  if (previousMessageId)
    await removeVerificationPanel(guild, channel.id, previousMessageId);
  invalidateGuildData(guild);
  return {
    status: 200,
    data: { messageId: message.id, channelId: channel.id },
  };
}

export async function updateGuildSettings(
  client: Client,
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

    const { publicShowcaseEnabled, mentionLinksEnabled } =
      Object.fromEntries(entries);
    if (publicShowcaseEnabled !== undefined) {
      const result = await updateShowcase(guild, member, {
        enabled: publicShowcaseEnabled,
      });
      if (result.status !== 200) return result;
    }
    if (typeof mentionLinksEnabled === "boolean")
      await setMentionLinksEnabled(guild.id, mentionLinksEnabled, member.id);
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
  } else if (section === "invoke") {
    const targetValue = str(body.target);
    const typeValue = str(body.type);
    const action = str(body.action);
    const message = str(body.message).trim();
    if (
      !isInvokeTarget(targetValue) ||
      !isInvokeTypeForTarget(targetValue, typeValue) ||
      (action !== "upsert" && action !== "remove")
    )
      return fail(400, "Invalid invoke message setting");
    if (action === "remove") {
      await removeInvokeMessage(guild.id, targetValue, typeValue);
    } else {
      if (!message || message.length > 16000)
        return fail(
          400,
          "Enter a message script between 1 and 16,000 characters",
        );
      const built = buildInvokeMessage(
        message,
        sampleInvokeContext(guild, typeValue, member.user),
        { dmFooter: targetValue === "dm" },
      );
      if (!built.success) return fail(400, built.error);
      await saveInvokeMessage(guild.id, targetValue, typeValue, message);
    }
  } else if (section === "moderation") {
    if (!isAdmin) return fail(403, "Administrator permission is required");
    if (body.key === "moderatorRoleIds") {
      if (!process.env.WEBSITE_API_SECRET)
        return fail(503, "Moderator Roles require private API authentication");
      const ids = body.moderatorRoleIds;
      if (!Array.isArray(ids) || !ids.every(snowflake))
        return fail(400, "Choose valid roles from this server");
      const moderatorRoleIds = [...new Set<string>(ids)].sort();
      if (moderatorRoleIds.length) {
        const roles = await guild.roles.fetch();
        if (moderatorRoleIds.some((id) => id === guild.id || !roles.has(id)))
          return fail(
            400,
            "Choose existing server roles other than @everyone",
          );
      }
      await prisma.moderationConfig.upsert({
        where: { guildId: guild.id },
        create: { guildId: guild.id, moderatorRoleIds },
        update: { moderatorRoleIds },
      });
      return;
    }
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
      const role = chosenRole
        ? await guild.roles.fetch(chosenRole, { force: true })
        : null;
      const fetchedChannel = chosenChannel
        ? await guild.channels.fetch(chosenChannel, { force: true })
        : null;
      if ((roleId && !role) || (role && !role.editable))
        return fail(400, "Choose a jail role Samy can manage");
      if (
        (channelId && !fetchedChannel) ||
        (fetchedChannel && fetchedChannel.type !== ChannelType.GuildText)
      )
        return fail(400, "Choose a text channel for jail");
      const channel: TextChannel | null =
        fetchedChannel?.type === ChannelType.GuildText ? fetchedChannel : null;
      if (!channel && !bot.permissions.has(PermissionFlagsBits.ManageChannels))
        return fail(
          403,
          "Samy needs Manage Channels to create the jail channel",
        );
      const job = queueModerationJob(
        client,
        guild.id,
        "Jail setup",
        async (report) => {
          await withModerationLock(
            guild.id,
            guild.id,
            "dashboard-setup",
            async () => {
              const latest = await prisma.moderationConfig.findUnique({
                where: { guildId: guild.id },
              });
              let setupRole = roleId
                ? await guild.roles.fetch(roleId, { force: true })
                : latest?.jailRoleId
                  ? await guild.roles.fetch(latest.jailRoleId, {
                      force: true,
                    })
                  : null;
              const setupChannelResult = channelId
                ? await guild.channels.fetch(channelId, { force: true })
                : latest?.jailChannelId
                  ? await guild.channels.fetch(latest.jailChannelId, {
                      force: true,
                    })
                  : null;
              let setupChannel: TextChannel | null =
                setupChannelResult?.type === ChannelType.GuildText
                  ? setupChannelResult
                  : null;
              if (roleId && !setupRole)
                throw new Error("The selected jail role no longer exists.");
              if (setupRole && !setupRole.editable)
                throw new Error("Samy cannot manage the selected jail role.");
              if (channelId && !setupChannel)
                throw new Error(
                  "The selected jail channel is no longer available.",
                );
              const createdRole = !setupRole;
              const createdChannel = !setupChannel;
              try {
                setupRole ??= await guild.roles.create({
                  name: "Jailed",
                  permissions: [],
                  reason: "Jail setup from Samy dashboard",
                });
                if (!setupChannel) {
                  const created = await guild.channels.create({
                    name: "jail",
                    type: ChannelType.GuildText,
                    topic: "Jail room for restricted members.",
                  });
                  if (created.type !== ChannelType.GuildText)
                    throw new Error("Discord did not create a text channel.");
                  setupChannel = created;
                }
                await ensureJailPermissions(
                  guild,
                  setupRole,
                  setupChannel,
                  bot,
                  async (completed, total) => report({ completed, total }),
                );
                await prisma.moderationConfig.upsert({
                  where: { guildId: guild.id },
                  create: {
                    guildId: guild.id,
                    jailRoleId: setupRole.id,
                    jailChannelId: setupChannel.id,
                  },
                  update: {
                    jailRoleId: setupRole.id,
                    jailChannelId: setupChannel.id,
                  },
                });
                invalidateGuildData(guild);
              } catch (error) {
                if (createdChannel && setupChannel)
                  await setupChannel
                    .delete("Incomplete jail setup")
                    .catch((cleanupError: unknown) =>
                      client.logger.warn(
                        { err: cleanupError, guildId: guild.id },
                        "Could not remove incomplete jail channel",
                      ),
                    );
                if (createdRole && setupRole)
                  await setupRole
                    .delete("Incomplete jail setup")
                    .catch((cleanupError: unknown) =>
                      client.logger.warn(
                        { err: cleanupError, guildId: guild.id },
                        "Could not remove incomplete jail role",
                      ),
                    );
                throw error;
              }
            },
          );
        },
      );
      return { status: 202, data: job };
    } else return fail(400, "Unknown moderation setting");
  } else if (section === "verification") {
    if (!isAdmin) return fail(403, "Administrator permission is required");
    const changes = body.changes;
    if (!changes || typeof changes !== "object" || Array.isArray(changes))
      return fail(400, "Invalid verification settings");

    const fields = {
      enabled: "verificationEnabled",
      accountAgeEnabled: "verificationAccountAgeEnabled",
      accountAgeDays: "verificationAccountAgeDays",
      joinBurstEnabled: "verificationJoinBurstEnabled",
      joinBurstCount: "verificationJoinBurstCount",
      joinBurstWindowMinutes: "verificationJoinBurstWindowMinutes",
    } as const;
    const booleanSettings = new Set([
      "enabled",
      "accountAgeEnabled",
      "joinBurstEnabled",
    ]);
    const updates: Record<string, boolean | number | string | null> = {};
    for (const [key, value] of Object.entries(changes)) {
      if (Object.hasOwn(fields, key)) {
        if (booleanSettings.has(key)) {
          if (typeof value !== "boolean")
            return fail(400, "Invalid verification setting");
        } else {
          if (typeof value !== "number" || !Number.isInteger(value))
            return fail(400, "Invalid verification setting");
          if (
            (key === "accountAgeDays" && (value < 1 || value > 3650)) ||
            (key === "joinBurstCount" && (value < 2 || value > 100)) ||
            (key === "joinBurstWindowMinutes" && (value < 1 || value > 60))
          )
            return fail(
              400,
              "Verification thresholds are outside allowed limits",
            );
        }
        updates[fields[key as keyof typeof fields]] = value;
      } else if (
        key === "roleId" ||
        key === "panelChannelId" ||
        key === "logChannelId"
      ) {
        if (value !== null && (typeof value !== "string" || !snowflake(value)))
          return fail(400, "Invalid verification role or channel");
        updates[
          key === "roleId"
            ? "verificationRoleId"
            : key === "panelChannelId"
              ? "verificationPanelChannelId"
              : "verificationLogChannelId"
        ] = value;
      } else {
        return fail(400, "Unknown verification setting");
      }
    }
    if (!Object.keys(updates).length)
      return fail(400, "Choose at least one verification setting");

    const bot = await guild.members.fetchMe({ force: true });
    if (!bot.permissions.has(PermissionFlagsBits.ManageRoles))
      return fail(403, "Samy needs Manage Roles to configure verification");
    const current = await prisma.guildConfig.findUnique({
      where: { guildId: guild.id },
    });
    const roleId =
      "verificationRoleId" in updates
        ? updates.verificationRoleId
        : current?.verificationRoleId;
    const enabled =
      "verificationEnabled" in updates
        ? updates.verificationEnabled
        : (current?.verificationEnabled ?? false);
    if (enabled === true && !roleId)
      return fail(
        400,
        "Choose a verification role before enabling verification",
      );
    if (typeof roleId === "string") {
      const role = await guild.roles.fetch(roleId, { force: true });
      if (!role || !role.editable)
        return fail(400, "Choose a verification role Samy can manage");
    }
    if (typeof updates.verificationLogChannelId === "string") {
      const channel = await guild.channels.fetch(
        updates.verificationLogChannelId,
        { force: true },
      );
      if (
        !channel ||
        channel.type !== ChannelType.GuildText ||
        !channel
          .permissionsFor(bot)
          ?.has([
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
          ])
      )
        return fail(
          400,
          "Choose a text channel where Samy can view and send messages",
        );
    }
    const panelSettingsChanged =
      "verificationPanelChannelId" in updates ||
      "verificationEnabled" in updates;
    const panelChannelId =
      typeof updates.verificationPanelChannelId === "string"
        ? updates.verificationPanelChannelId
        : updates.verificationPanelChannelId === null
          ? null
          : (current?.verificationPanelChannelId ?? null);
    const panelEnabled =
      typeof updates.verificationEnabled === "boolean"
        ? updates.verificationEnabled
        : (current?.verificationEnabled ?? false);
    let panelMessageId = current?.verificationPanelMessageId ?? null;

    if (panelSettingsChanged) {
      if (
        panelChannelId &&
        ("verificationPanelChannelId" in updates || panelEnabled)
      ) {
        const channel = await guild.channels.fetch(panelChannelId, {
          force: true,
        });
        if (
          !channel ||
          channel.type !== ChannelType.GuildText ||
          !channel
            .permissionsFor(bot)
            ?.has([
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
            ])
        )
          return fail(
            400,
            "Choose a text channel where Samy can send messages",
          );
      }
      if (
        !panelEnabled ||
        !panelChannelId ||
        panelChannelId !== current?.verificationPanelChannelId
      )
        panelMessageId = null;
      updates.verificationPanelChannelId = panelChannelId;
      updates.verificationPanelMessageId = panelMessageId;
    }

    await prisma.guildConfig.upsert({
      where: { guildId: guild.id },
      create: { guildId: guild.id, ...updates },
      update: updates,
    });
    if (
      panelSettingsChanged &&
      current?.verificationPanelMessageId &&
      current.verificationPanelMessageId !== panelMessageId
    )
      await removeVerificationPanel(
        guild,
        current.verificationPanelChannelId,
        current.verificationPanelMessageId,
      );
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
  } else if (section === "birthdays") {
    if (!isAdmin) return fail(403, "Administrator permission is required");
    const changes = parseBirthdayChanges(body.changes);
    if (typeof changes === "string") return fail(400, changes);
    const result = await updateBirthdaySettings(guild, changes);
    if (!result.ok) return fail(result.status, result.message);
  } else if (section === "reports") {
    if (!process.env.WEBSITE_API_SECRET)
      return fail(503, "Report settings require private API authentication");
    if (!isAdmin) return fail(403, "Administrator permission is required");
    return updateReportSettings(guild, body.changes);
  } else if (section === "confessions") {
    if (!process.env.WEBSITE_API_SECRET)
      return fail(503, "Confession settings require private API authentication");
    if (!isAdmin) return fail(403, "Administrator permission is required");
    return updateConfessionSettings(guild, body.changes);
  } else return fail(400, "Unknown setting");
}
