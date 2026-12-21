import prisma from "@/libs/Prisma";
import type { Prisma } from "@/libs/prisma/client";
import {
  commandCategory,
  moduleForCommand,
  moduleDependencies,
  modules,
  type CommandCategory,
  type ModuleId,
} from "./catalog";

export type FeatureSetting = {
  key: string;
  enabled: boolean | null;
  config: Prisma.JsonValue;
};
export type FeatureSettings = Map<string, FeatureSetting>;
export type CommandOptions = {
  roleIds?: string[];
  channelIds?: string[];
  cooldown?: number;
};

export const moduleKey = (id: ModuleId) => `module:${id}`;
export const categoryKey = (id: CommandCategory) => `category:${id}`;
export const commandKey = (id: string) => `command:${id}`;
export const essentialCommands = new Set(["config"]);

export async function readFeatureSettings(
  guildId: string,
  keys?: string[],
): Promise<FeatureSettings> {
  const rows = await prisma.guildFeatureSetting.findMany({
    where: { guildId, ...(keys ? { key: { in: keys } } : {}) },
  });
  return new Map(rows.map((row) => [row.key, row]));
}

export function settingConfig(setting?: FeatureSetting) {
  const config = setting?.config;
  return config && typeof config === "object" && !Array.isArray(config)
    ? config
    : {};
}

export function moduleRequested(
  settings: FeatureSettings,
  id: ModuleId,
  mentionLinksEnabled = false,
) {
  if (id === "mention-links") return mentionLinksEnabled;
  return settings.get(moduleKey(id))?.enabled ?? modules[id].defaultEnabled;
}

export function moduleAvailable(
  settings: FeatureSettings,
  id: ModuleId,
  mentionLinksEnabled = false,
) {
  return (
    moduleRequested(settings, id, mentionLinksEnabled) &&
    [...moduleDependencies(id)].every((dependency) =>
      moduleRequested(settings, dependency, mentionLinksEnabled),
    )
  );
}

export async function readModule(guildId: string, id: ModuleId) {
  const keys = [id, ...moduleDependencies(id)];
  const [settings, guildConfig] = await Promise.all([
    readFeatureSettings(guildId, keys.map(moduleKey)),
    keys.includes("mention-links")
      ? prisma.guildConfig.findUnique({
          where: { guildId },
          select: { mentionLinksEnabled: true },
        })
      : null,
  ]);
  return {
    enabled: moduleAvailable(settings, id, guildConfig?.mentionLinksEnabled),
    config: settingConfig(settings.get(moduleKey(id))),
  };
}

export async function isModuleEnabled(guildId: string, id: ModuleId) {
  return (await readModule(guildId, id)).enabled;
}

export function commandStatus(
  settings: FeatureSettings,
  id: string,
  category: CommandCategory,
  owner?: ModuleId,
  mentionLinksEnabled = false,
) {
  const row = settings.get(commandKey(id));
  const essential = essentialCommands.has(id);
  const enabled = essential || row?.enabled !== false;
  const categoryEnabled =
    essential || settings.get(categoryKey(category))?.enabled !== false;
  const moduleEnabled =
    essential ||
    !owner ||
    moduleAvailable(settings, owner, mentionLinksEnabled);
  return {
    enabled,
    categoryEnabled,
    moduleEnabled,
    essential,
    config: settingConfig(row) as CommandOptions,
  };
}

export type CommandTarget = {
  guildId: string | null;
  channelId: string | null;
  channel?: { parentId?: string | null; isThread(): boolean } | null;
  member?: {
    roles: readonly string[] | { cache: { has(id: string): boolean } };
  } | null;
};

function commandChannelAllowed(
  channelIds: readonly string[] | undefined,
  target: Pick<CommandTarget, "channel" | "channelId">,
) {
  return (
    !channelIds?.length ||
    channelIds.some(
      (id) =>
        id === target.channelId ||
        (target.channel?.isThread() && id === target.channel.parentId),
    )
  );
}

export async function commandAccess(
  target: CommandTarget,
  id: string,
  categoryName: string,
  owner?: ModuleId,
  additionalChannels: readonly Pick<
    CommandTarget,
    "channel" | "channelId"
  >[] = [],
) {
  if (!target.guildId || essentialCommands.has(id)) return { error: null };
  const category = commandCategory(categoryName);
  const moduleId = owner ?? moduleForCommand(id, category);
  if (moduleId && modules[moduleId].userScoped) return { error: null };
  const keys = [commandKey(id), categoryKey(category)];
  if (moduleId)
    keys.push(...[moduleId, ...moduleDependencies(moduleId)].map(moduleKey));
  const [settings, guildConfig] = await Promise.all([
    readFeatureSettings(target.guildId, keys),
    keys.includes(moduleKey("mention-links"))
      ? prisma.guildConfig.findUnique({
          where: { guildId: target.guildId },
          select: { mentionLinksEnabled: true },
        })
      : null,
  ]);
  const status = commandStatus(
    settings,
    id,
    category,
    moduleId,
    guildConfig?.mentionLinksEnabled,
  );
  if (!status.moduleEnabled)
    return {
      error: `The ${modules[moduleId!].name} module is disabled in this server.`,
    };
  if (!status.enabled || !status.categoryEnabled)
    return { error: "This command is disabled in this server." };

  const { channelIds, roleIds, cooldown } = status.config;
  if (
    ![target, ...additionalChannels].every((entry) =>
      commandChannelAllowed(channelIds, entry),
    )
  ) {
    return { error: "This command is unavailable in this channel." };
  }
  const roles = target.member?.roles;
  if (
    roleIds?.length &&
    !roleIds.some(
      (role) =>
        roles &&
        ("cache" in roles ? roles.cache.has(role) : roles.includes(role)),
    )
  ) {
    return { error: "You need an allowed role to use this command." };
  }
  return { error: null, cooldown };
}
