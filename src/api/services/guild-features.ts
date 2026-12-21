import {
  ChannelType,
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
} from "discord.js";
import type Client from "@/classes/Client";
import { clearInviteCache, refreshInviteCache } from "@/libs/InviteTracking";
import prisma from "@/libs/Prisma";
import type { Prisma } from "@/libs/prisma/client";
import {
  commandCategories,
  moduleDependencies,
  moduleForCommand,
  moduleIds,
  modules,
  type CommandCategory,
  type ModuleId,
} from "@/modules/catalog";
import {
  boostThanksDefault,
  memberModuleScript,
  welcomeDmDefault,
} from "@/modules/messages";
import { buildScriptMessage } from "@/libs/scripting";
import { previewMemberMessage } from "./member-message-preview";
import { discoverCommands, registeredCategories } from "@/modules/runtime";
import {
  categoryKey,
  commandKey,
  commandStatus,
  essentialCommands,
  moduleAvailable,
  moduleKey,
  moduleRequested,
  readFeatureSettings,
  settingConfig,
} from "@/modules/settings";
import { linkPlatforms } from "@/utils/links";
import {
  fail,
  okay,
  snowflake,
  str,
  type Body,
} from "../http/private-response";
import { invalidateGuildData } from "./guild-data";
import { invalidateLogConfig } from "@/libs/ServerLogging";
import { updateShowcase } from "./showcase";
import { guildAnalyticsSettings } from "./guild-logs-analytics";
import { updateConfessionSettings } from "@/confessions/settings";
import { updateReportSettings } from "@/reports/settings";

function commandEntries(client: Client) {
  return [
    ...discoverCommands(client).filter((command) => {
      const owner = command.moduleId ?? moduleForCommand(command.name, command.category);
      return !owner || !modules[owner].userScoped;
    }).map((command) => ({
      id: command.name,
      name: `/${command.name}`,
      description: command.data.description,
      category: command.category,
      module:
        command.moduleId ??
        moduleForCommand(command.name, command.category) ??
        null,
      cooldown: command.cooldown ?? null,
    })),
    ...[...client.contextCommands.values()].map((command) => ({
      id: `context:${command.key}`,
      name: command.name,
      description: "Message or user context menu action",
      category: command.category,
      module: null,
      cooldown: command.cooldown ?? null,
    })),
  ].sort((a, b) => a.name.localeCompare(b.name));
}

async function featureData(client: Client, guild: Guild, isAdmin: boolean) {
  const [settings, config, automod] = await Promise.all([
    readFeatureSettings(guild.id),
    prisma.guildConfig.findUnique({
      where: { guildId: guild.id },
      select: {
        mentionLinksEnabled: true,
        analyticsEnabled: true,
        publicShowcaseEnabled: true,
        confessionEnabled: true,
        reportsEnabled: true,
      },
    }),
    prisma.autoModConfig.findUnique({
      where: { guildId: guild.id },
      select: { enabled: true },
    }),
  ]);
  const storedActivation: Partial<Record<ModuleId, boolean>> = {
    automod: automod?.enabled ?? modules.automod.defaultEnabled,
    analytics: config?.analyticsEnabled ?? modules.analytics.defaultEnabled,
    showcase: config?.publicShowcaseEnabled ?? modules.showcase.defaultEnabled,
    confessions:
      config?.confessionEnabled ?? modules.confessions.defaultEnabled,
    reports: config?.reportsEnabled ?? modules.reports.defaultEnabled,
  };
  return {
    isAdmin,
    modules: moduleIds.filter((id) => !modules[id].userScoped).map((id) => ({
      id,
      name: modules[id].name,
      description: modules[id].description,
      icon: modules[id].icon,
      settings: modules[id].settings,
      requirements: modules[id].requirements,
      adminOnly: modules[id].adminOnly,
      related: modules[id].related,
      enabled:
        storedActivation[id] ??
        moduleRequested(settings, id, config?.mentionLinksEnabled),
      available:
        storedActivation[id] ??
        moduleAvailable(settings, id, config?.mentionLinksEnabled),
      dependencies: [...moduleDependencies(id)],
      config: {
        ...(id === "welcome-dms" ? { message: welcomeDmDefault } : {}),
        ...(id === "boost-thanks" ? { message: boostThanksDefault } : {}),
        ...settingConfig(settings.get(moduleKey(id))),
      },
    })),
    categories: registeredCategories().map((category) => ({
      ...category,
      enabled: settings.get(categoryKey(category.id))?.enabled !== false,
    })),
    commands: commandEntries(client).map((command) => ({
      ...command,
      ...commandStatus(
        settings,
        command.id,
        command.category,
        command.module ?? undefined,
        config?.mentionLinksEnabled,
      ),
    })),
  };
}

function dictionary(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function idList(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > 100 || !value.every(snowflake))
    return undefined;
  return [...new Set(value as string[])];
}

function messageTemplate(value: unknown) {
  const text = str(value).trim();
  return text.length > 0 && text.length <= 1900 ? text : undefined;
}

async function validRoles(guild: Guild, ids: string[]) {
  if (!ids.length) return true;
  const roles = await guild.roles.fetch();
  return ids.every((id) => id !== guild.id && roles.has(id));
}

async function validChannels(guild: Guild, ids: string[], sendable = false) {
  if (!ids.length) return true;
  const [channels, me] = await Promise.all([
    guild.channels.fetch(),
    sendable ? guild.members.fetchMe() : null,
  ]);
  return ids.every((id) => {
    const channel = channels.get(id);
    return (
      channel &&
      (!sendable ||
        (channel.type === ChannelType.GuildText &&
          me &&
          channel
            .permissionsFor(me)
            .has([
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
            ])))
    );
  });
}

async function moduleConfig(
  guild: Guild,
  id: ModuleId,
  config: unknown,
): Promise<Prisma.InputJsonObject | null> {
  if (!dictionary(config)) return null;
  if (id === "welcome-dms") {
    const message = str(config.message);
    return previewMemberMessage(guild, memberModuleScript(message)).status ===
      200
      ? { message, format: "builder" }
      : null;
  }
  if (id === "boost-thanks") {
    const message = str(config.message);
    const channelId = config.channelId;
    if (
      previewMemberMessage(guild, memberModuleScript(message)).status !== 200 ||
      (channelId !== null &&
        (!snowflake(channelId) ||
          !(await validChannels(guild, [channelId as string], true))))
    )
      return null;
    return {
      message,
      channelId: channelId as string | null,
      format: "builder",
    };
  }
  if (id === "sticky-messages") {
    const entries = config.messages;
    if (!Array.isArray(entries) || entries.length > 30) return null;
    const messages: { channelId: string; message: string }[] = [];
    for (const entry of entries) {
      if (!dictionary(entry) || !snowflake(entry.channelId)) return null;
      const message = messageTemplate(entry.message);
      if (!message) return null;
      messages.push({ channelId: entry.channelId as string, message });
    }
    const ids = messages.map((entry) => entry.channelId);
    if (
      new Set(ids).size !== ids.length ||
      !(await validChannels(guild, ids, true))
    )
      return null;
    return { messages };
  }
  if (id === "mention-links") {
    const { disabledPlatforms } = config;
    const userIds = idList(config.userIds);
    const roleIds = idList(config.roleIds);
    const channelIds = idList(config.channelIds);
    if (
      !userIds ||
      !roleIds ||
      !channelIds ||
      !Array.isArray(disabledPlatforms) ||
      disabledPlatforms.length > linkPlatforms.length ||
      !disabledPlatforms.every((platform) => linkPlatforms.includes(platform))
    )
      return null;
    const [rolesValid, channelsValid] = await Promise.all([
      validRoles(guild, roleIds),
      validChannels(guild, channelIds),
    ]);
    if (!rolesValid || !channelsValid) return null;
    return {
      disabledPlatforms: [...new Set<string>(disabledPlatforms)],
      userIds,
      roleIds,
      channelIds,
    };
  }
  return null;
}

async function commandConfig(
  guild: Guild,
  config: unknown,
): Promise<Prisma.InputJsonObject | null> {
  if (!dictionary(config)) return null;
  const channelIds = idList(config.channelIds);
  const roleIds = idList(config.roleIds);
  const { cooldown } = config;
  if (
    !channelIds ||
    !roleIds ||
    (cooldown !== null &&
      (typeof cooldown !== "number" ||
        !Number.isFinite(cooldown) ||
        cooldown < 0 ||
        cooldown > 3600))
  )
    return null;
  const [rolesValid, channelsValid] = await Promise.all([
    validRoles(guild, roleIds),
    validChannels(guild, channelIds),
  ]);
  return rolesValid && channelsValid
    ? {
        channelIds,
        roleIds,
        ...(typeof cooldown === "number" ? { cooldown } : {}),
      }
    : null;
}

type Change = {
  key: string;
  enabled?: boolean;
  config?: Prisma.InputJsonObject;
};

async function editStickyMessage(
  guild: Guild,
  member: GuildMember,
  edit: unknown,
) {
  if (!dictionary(edit) || !snowflake(edit.channelId))
    return fail(400, "Choose a valid text channel");
  const { action } = edit;
  const channelId = str(edit.channelId);
  const sourceChannelId = str(edit.sourceChannelId);
  const message = str(edit.message);
  if (action !== "upsert" && action !== "remove")
    return fail(400, "Choose how to update the sticky message");
  if (action === "upsert") {
    if (edit.sourceChannelId !== undefined && !snowflake(sourceChannelId))
      return fail(400, "Invalid original channel");
    if (message.length > 16_000)
      return fail(400, "Message must be 16000 characters or fewer");
    const built = buildScriptMessage(message);
    if (!built.success) return fail(400, built.error);
    if (!(await validChannels(guild, [channelId], true)))
      return fail(400, "Choose a text channel where Samy can post");
  }

  return prisma.$transaction(async (tx) => {
    const key = moduleKey("sticky-messages");
    await lockStickySettings(tx, guild.id);
    const where = { guildId_key: { guildId: guild.id, key } };
    const config = settingConfig(
      (await tx.guildFeatureSetting.findUnique({ where })) ?? undefined,
    );
    const messages = Array.isArray(config.messages)
      ? config.messages.flatMap((entry) => {
          if (
            !entry ||
            typeof entry !== "object" ||
            Array.isArray(entry) ||
            typeof entry.channelId !== "string" ||
            typeof entry.message !== "string"
          )
            return [];
          return [
            {
              channelId: entry.channelId,
              message: entry.message,
              ...(entry.format === "builder" ? { format: "builder" } : {}),
            },
          ];
        })
      : [];
    const existingId = action === "remove" ? channelId : sourceChannelId;
    const existingIndex = messages.findIndex(
      (entry) => entry.channelId === existingId,
    );
    if (action === "remove" && existingIndex === -1) return;
    if (action === "upsert") {
      if (sourceChannelId && existingIndex === -1)
        return fail(409, "This sticky message was already removed");
      if (
        messages.some(
          (entry, index) =>
            entry.channelId === channelId && index !== existingIndex,
        )
      )
        return fail(409, "That channel already has a sticky message");
      if (existingIndex === -1 && messages.length >= 30)
        return fail(400, "This server already has 30 sticky messages");
      const nextMessage = { channelId, message, format: "builder" };
      if (existingIndex === -1) messages.push(nextMessage);
      else messages[existingIndex] = nextMessage;
    } else messages.splice(existingIndex, 1);
    const next = { messages };
    await tx.guildFeatureSetting.upsert({
      where,
      create: { guildId: guild.id, key, config: next },
      update: { config: next },
    });
    await tx.guildFeatureAudit.create({
      data: {
        guildId: guild.id,
        actorId: member.id,
        changes: { target: "module", ids: [key], action, channelId },
      },
    });
  });
}

function lockStickySettings(tx: Prisma.TransactionClient, guildId: string) {
  return tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${"sticky-settings:" + guildId}))`;
}

export async function guildFeatures(
  client: Client,
  guild: Guild,
  member: GuildMember,
  method: string,
  body: Body,
) {
  const isAdmin = member.permissions.has(PermissionFlagsBits.Administrator);
  if (method === "GET") return okay(await featureData(client, guild, isAdmin));
  if (method !== "PATCH") return fail(405, "Method not allowed");
  const enabled = body.enabled;
  const reset = body.reset === true;
  if (
    (enabled !== undefined && typeof enabled !== "boolean") ||
    (reset && body.config !== undefined)
  )
    return fail(400, "Invalid change");
  const id = str(body.id);
  if (body.sticky !== undefined) {
    if (
      body.target !== "module" ||
      id !== "sticky-messages" ||
      enabled !== undefined ||
      reset ||
      body.config !== undefined
    )
      return fail(400, "Invalid sticky message change");
    const result = await editStickyMessage(guild, member, body.sticky);
    return result ?? okay(await featureData(client, guild, isAdmin));
  }
  const changes: Change[] = [];
  let mentionLinksEnabled: boolean | undefined;
  if (body.target === "module" && Object.hasOwn(modules, id)) {
    const moduleId = id as ModuleId;
    if (modules[moduleId].userScoped) return fail(404, "Server module not found");
    if (moduleId === "automod")
      return fail(400, "Use the AutoMod settings page");
    if (modules[moduleId].adminOnly && !isAdmin)
      return fail(
        403,
        "Administrator permission is required to change this module",
      );
    if (
      moduleId === "analytics" ||
      moduleId === "showcase" ||
      moduleId === "confessions" ||
      moduleId === "reports"
    ) {
      if (typeof enabled !== "boolean" || reset || body.config !== undefined)
        return fail(400, "Choose whether to enable this module");
      if (
        (moduleId === "confessions" || moduleId === "reports") &&
        !process.env.WEBSITE_API_SECRET
      )
        return fail(
          503,
          "Changing this module requires private API authentication",
        );
      let result;
      switch (moduleId) {
        case "analytics":
          result = await guildAnalyticsSettings(guild, "PATCH", { enabled });
          break;
        case "showcase":
          result = await updateShowcase(guild, member, { enabled });
          break;
        case "confessions":
          result = await updateConfessionSettings(guild, { enabled });
          break;
        case "reports":
          result = await updateReportSettings(guild, {
            reportsEnabled: enabled,
          });
          break;
      }
      if (result && result.status >= 400) return result;
      invalidateGuildData(guild);
      await prisma.guildFeatureAudit.create({
        data: {
          guildId: guild.id,
          actorId: member.id,
          changes: { target: "module", ids: [moduleKey(moduleId)], enabled },
        },
      });
      return okay(await featureData(client, guild, isAdmin));
    }
    if (
      moduleId === "moderation" &&
      enabled === false &&
      (await prisma.lockdown.findUnique({ where: { guildId: guild.id } }))
        ?.active
    ) {
      return fail(
        409,
        "Lift the active server lockdown before disabling moderation",
      );
    }
    const supportsConfig = [
      "mention-links",
      "welcome-dms",
      "boost-thanks",
      "sticky-messages",
    ].includes(moduleId);
    if ((reset || body.config !== undefined) && !supportsConfig)
      return fail(400, "Use the settings page for this module");
    const config = reset
      ? {}
      : body.config === undefined
        ? undefined
        : await moduleConfig(guild, moduleId, body.config);
    if (config === null)
      return fail(
        400,
        "Check the message, channel, or exclusion settings and try again",
      );
    if (moduleId === "mention-links" && typeof enabled === "boolean")
      mentionLinksEnabled = enabled;
    changes.push({
      key: moduleKey(moduleId),
      enabled:
        moduleId !== "mention-links" && typeof enabled === "boolean"
          ? enabled
          : undefined,
      config,
    });
  } else if (
    body.target === "category" &&
    Object.hasOwn(commandCategories, id) &&
    typeof enabled === "boolean" &&
    body.config === undefined &&
    !reset
  ) {
    if (id === "moderation" && !isAdmin)
      return fail(
        403,
        "Administrator permission is required to change moderation commands",
      );
    changes.push({ key: categoryKey(id as CommandCategory), enabled });
  } else if (body.target === "command") {
    const ids: unknown[] = Array.isArray(body.ids) ? body.ids : [id];
    if (
      !ids.length ||
      ids.length > 100 ||
      (ids.length > 1 && (reset || body.config !== undefined))
    )
      return fail(400, "Choose valid commands to update");
    const commands = new Map(
      commandEntries(client).map((command) => [command.id, command]),
    );
    for (const target of new Set(ids)) {
      const command = commands.get(str(target));
      if (!command) return fail(400, "Unknown command");
      if (essentialCommands.has(command.id))
        return fail(400, "This command is required for server configuration");
      if (command.module && modules[command.module].adminOnly && !isAdmin)
        return fail(
          403,
          "Administrator permission is required to change this command",
        );
      const config = reset
        ? {}
        : body.config === undefined
          ? undefined
          : await commandConfig(guild, body.config);
      if (config === null)
        return fail(
          400,
          "Choose valid roles, channels, and a cooldown between 0 and 3600 seconds",
        );
      changes.push({
        key: commandKey(command.id),
        enabled: typeof enabled === "boolean" ? enabled : undefined,
        config,
      });
    }
  } else return fail(400, "Choose a valid module, category, or command");

  if (
    mentionLinksEnabled === undefined &&
    changes.every(
      (change) => change.enabled === undefined && change.config === undefined,
    )
  )
    return fail(400, "No changes to save");
  await prisma.$transaction(async (tx) => {
    if (body.target === "module" && id === "sticky-messages")
      await lockStickySettings(tx, guild.id);
    if (mentionLinksEnabled !== undefined) {
      await tx.guildConfig.upsert({
        where: { guildId: guild.id },
        update: { mentionLinksEnabled },
        create: { guildId: guild.id, mentionLinksEnabled },
      });
    }
    for (const { key, enabled, config } of changes.sort((a, b) =>
      a.key.localeCompare(b.key),
    )) {
      if (enabled === undefined && config === undefined) continue;
      const values = {
        ...(enabled === undefined ? {} : { enabled }),
        ...(config === undefined ? {} : { config }),
      };
      await tx.guildFeatureSetting.upsert({
        where: { guildId_key: { guildId: guild.id, key } },
        create: { guildId: guild.id, key, ...values },
        update: values,
      });
    }
    await tx.guildFeatureAudit.create({
      data: {
        guildId: guild.id,
        actorId: member.id,
        changes: {
          target: String(body.target),
          ids: changes.map((change) => change.key),
          ...(typeof enabled === "boolean" ? { enabled } : {}),
          ...(reset ? { reset } : {}),
          ...(changes[0]?.config ? { config: changes[0].config } : {}),
        },
      },
    });
  });
  invalidateGuildData(guild);
  if (body.target === "module" && id === "server-logs")
    invalidateLogConfig(guild.id);
  if (
    body.target === "module" &&
    id === "invites" &&
    typeof enabled === "boolean"
  ) {
    clearInviteCache(guild.id);
    if (enabled)
      await refreshInviteCache(guild).catch((error) =>
        client.logger.warn(
          { err: error, guildId: guild.id },
          "Could not refresh invites after enabling tracking",
        ),
      );
  }
  return okay(await featureData(client, guild, isAdmin));
}
