import {
  AutoModerationActionType as A,
  AutoModerationRuleTriggerType as T,
  DiscordAPIError,
  HTTPError,
  PermissionFlagsBits as P,
  Routes,
  type APIAutoModerationRule,
  type Guild,
  type RESTPostAPIAutoModerationRuleJSONBody,
} from "discord.js";
import type Client from "@/classes/Client";
import prisma from "@/libs/Prisma";
import { withModerationLock } from "@/utils/moderationLocks";
import type { AutoModException, Prisma } from "@/libs/prisma/client";
import {
  emptyExceptions,
  type Detector,
  type Exceptions,
  type Rule,
} from "./model";

export const nativeLimits = {
  keyword: 6,
  discordSpam: 1,
  preset: 1,
  mentionSpam: 1,
};
export const triggers = {
  keyword: T.Keyword,
  discordSpam: T.Spam,
  preset: T.KeywordPreset,
  mentionSpam: T.MentionSpam,
};
export type NativeKind = keyof typeof triggers;

export function exceptionsFor(
  rows: AutoModException[],
  ruleId = "",
): Exceptions {
  const result: Exceptions = { users: [], roles: [], channels: [] };
  for (const row of rows) {
    if (row.ruleId === ruleId && Object.hasOwn(emptyExceptions, row.kind))
      result[row.kind as keyof Exceptions].push(row.targetId);
  }
  for (const ids of Object.values(result)) ids.sort();
  return result;
}

export function nativeProtection(
  guild: Guild,
  global: Exceptions,
  local: Exceptions,
) {
  const me = guild.members.me;
  if (!me || !me.permissions.has(P.ManageGuild))
    throw new AutoModError(
      "Samy needs Manage Server to manage Discord rules",
      "permission-blocked",
    );
  if (global.users.length || local.users.length)
    throw new AutoModError(
      "Discord cannot exempt individual users. Choose Samy enforcement.",
    );
  const roles = new Set([...global.roles, ...local.roles]);
  for (const role of guild.roles.cache.values()) {
    if (role.comparePositionTo(me.roles.highest) >= 0) roles.add(role.id);
  }
  if (roles.has(guild.id) || roles.size > 20)
    throw new AutoModError(
      "Discord cannot represent the required role exemptions. Choose Samy enforcement.",
    );
  const channels = [...new Set([...global.channels, ...local.channels])];
  if (
    channels.length > 50 ||
    channels.some((id) => guild.channels.cache.get(id)?.isThread())
  )
    throw new AutoModError(
      "Discord cannot represent these channel exemptions. Choose Samy enforcement.",
    );
  return { exempt_roles: [...roles].sort(), exempt_channels: channels.sort() };
}

export class AutoModError extends Error {
  constructor(
    message: string,
    readonly state = "out-of-sync",
  ) {
    super(message);
  }
}

export function nativeBody(
  guild: Guild,
  rule: Rule,
  global: Exceptions,
  local: Exceptions,
) {
  const detector = rule.detector;
  const trigger = triggers[detector.kind as NativeKind];
  if (!trigger)
    throw new AutoModError("This detector requires Samy enforcement.");
  const exemptions = nativeProtection(guild, global, local);
  const actions: RESTPostAPIAutoModerationRuleJSONBody["actions"] = [];
  if (rule.native?.block)
    actions.push({
      type: A.BlockMessage,
      metadata: rule.native.blockMessage
        ? { custom_message: rule.native.blockMessage }
        : undefined,
    });
  if (rule.native?.timeoutSeconds) {
    if (!guild.members.me?.permissions.has(P.ModerateMembers))
      throw new AutoModError(
        "Samy needs Timeout Members for Discord timeouts",
        "permission-blocked",
      );
    actions.push({
      type: A.Timeout,
      metadata: { duration_seconds: rule.native.timeoutSeconds },
    });
  }
  const metadata =
    detector.kind === "keyword"
      ? {
          keyword_filter: detector.words,
          regex_patterns: detector.patterns,
          allow_list: detector.allow,
        }
      : detector.kind === "preset"
        ? {
            presets: detector.presets,
            allow_list: detector.allow,
          }
        : detector.kind === "mentionSpam"
          ? {
              mention_total_limit: detector.count,
              mention_raid_protection_enabled: detector.raidProtection,
            }
          : {};
  return {
    name: rule.name,
    event_type: 1,
    trigger_type: trigger,
    trigger_metadata: metadata,
    actions,
    ...exemptions,
  } satisfies RESTPostAPIAutoModerationRuleJSONBody;
}

export function importedRule(remote: APIAutoModerationRule): Rule {
  const meta = remote.trigger_metadata;
  const detectors: Partial<Record<T, Detector>> = {
    [T.Keyword]: {
      kind: "keyword",
      words: [...(meta.keyword_filter ?? [])],
      patterns: [...(meta.regex_patterns ?? [])],
      allow: [...(meta.allow_list ?? [])],
    },
    [T.Spam]: { kind: "discordSpam" },
    [T.KeywordPreset]: {
      kind: "preset",
      presets: [...(meta.presets ?? [])],
      allow: [...(meta.allow_list ?? [])],
    },
    [T.MentionSpam]: {
      kind: "mentionSpam",
      count: meta.mention_total_limit ?? 5,
      raidProtection: meta.mention_raid_protection_enabled ?? false,
    },
  };
  const detector = detectors[remote.trigger_type];
  if (!detector || remote.event_type !== 1)
    throw new AutoModError("This Discord rule type cannot be adopted");
  const block = remote.actions.find((action) => action.type === A.BlockMessage);
  const timeout = remote.actions.find((action) => action.type === A.Timeout);
  return {
    name: remote.name,
    engine: "discord",
    enabled: false,
    detector,
    native: {
      block: Boolean(block) || !timeout,
      blockMessage: block?.metadata?.custom_message ?? "",
      timeoutSeconds: timeout?.metadata?.duration_seconds,
    },
    action: { kind: "log", dm: false },
    weight: 0,
  };
}

type NativeOperation = "list" | "create" | "update" | "disable" | "delete";

function safeDiscordMessage(message: string) {
  return message
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/\b(?:Bot|Bearer)\s+[\w.-]{16,}/gi, "[credential]")
    .replace(/\b[\w-]{20,}\.[\w-]{5,}\.[\w-]{15,}\b/g, "[credential]")
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .trim()
    .slice(0, 240);
}

async function nativeRequest<T>(
  guild: Guild,
  operation: NativeOperation,
  request: () => Promise<T>,
  rule?: { ruleId: string; discordId?: string },
): Promise<T> {
  try {
    return await request();
  } catch (error) {
    const apiError = error instanceof DiscordAPIError ? error : undefined;
    const message =
      apiError && "message" in apiError.rawError
        ? apiError.rawError.message
        : undefined;
    (guild.client as Client).logger?.warn(
      {
        guildId: guild.id,
        operation,
        ...rule,
        httpStatus:
          apiError?.status ??
          (error instanceof HTTPError ? error.status : undefined),
        discordCode: apiError?.code,
        discordMessage:
          typeof message === "string" ? safeDiscordMessage(message) : undefined,
        errorName: error instanceof Error ? error.name : undefined,
      },
      "Discord AutoMod request failed",
    );
    throw error;
  }
}

export const nativeList = (guild: Guild) =>
  nativeRequest(
    guild,
    "list",
    () =>
      guild.client.rest.get(
        Routes.guildAutoModerationRules(guild.id),
      ) as Promise<APIAutoModerationRule[]>,
  );

export const nativeLock = <T>(guild: Guild, work: () => Promise<T>) =>
  withModerationLock(guild.id, guild.id, "automod-config", work);

const cache = new Map<
  string,
  { rules: APIAutoModerationRule[]; error?: string; state: string }
>();
export function nativeDiscovery(guildId: string) {
  return cache.get(guildId);
}
export function forgetNative(guildId: string) {
  cache.delete(guildId);
}

function failure(error: unknown) {
  if (error instanceof AutoModError)
    return { state: error.state, error: error.message };
  if (error instanceof DiscordAPIError)
    return {
      state: error.status === 403 ? "permission-blocked" : "out-of-sync",
      error: `Discord rejected the update (code ${error.code}).`,
    };
  return {
    state: "out-of-sync",
    error: "Could not reach Discord. Try syncing again.",
  };
}

function sameRule(
  current: APIAutoModerationRule,
  desired: ReturnType<typeof nativeBody>,
  enabled: boolean,
) {
  const ordered = (values: readonly (number | string)[]) =>
    JSON.stringify([...values].sort());
  const actionDetails = (
    actions: RESTPostAPIAutoModerationRuleJSONBody["actions"],
  ) =>
    actions
      .map((action) =>
        JSON.stringify([
          action.type,
          action.metadata?.custom_message ?? "",
          action.metadata?.duration_seconds ?? 0,
          action.metadata?.channel_id ?? "",
        ]),
      )
      .sort()
      .join("|");
  const metadata = desired.trigger_metadata;
  const remote = current.trigger_metadata;
  return (
    current.name === desired.name &&
    current.enabled === enabled &&
    ordered(current.exempt_roles) === ordered(desired.exempt_roles) &&
    ordered(current.exempt_channels) === ordered(desired.exempt_channels) &&
    actionDetails(current.actions) === actionDetails(desired.actions) &&
    ordered(remote.keyword_filter ?? []) ===
      ordered(metadata.keyword_filter ?? []) &&
    ordered(remote.allow_list ?? []) === ordered(metadata.allow_list ?? []) &&
    ordered(remote.regex_patterns ?? []) ===
      ordered(metadata.regex_patterns ?? []) &&
    ordered(remote.presets ?? []) === ordered(metadata.presets ?? []) &&
    (remote.mention_total_limit ?? 0) === (metadata.mention_total_limit ?? 0) &&
    Boolean(remote.mention_raid_protection_enabled) ===
      Boolean(metadata.mention_raid_protection_enabled)
  );
}

// The caller holds the guild configuration lock across Discord writes.
export async function reconcileNative(guild: Guild) {
  const [config, ownership, exemptions] = await Promise.all([
    prisma.autoModConfig.findUnique({ where: { guildId: guild.id } }),
    prisma.autoModNativeRule.findMany({
      where: { guildId: guild.id },
      include: { rule: true },
    }),
    prisma.autoModException.findMany({ where: { guildId: guild.id } }),
  ]);
  let remote: APIAutoModerationRule[];
  try {
    remote = await nativeList(guild);
  } catch (error) {
    const status = failure(error);
    cache.set(guild.id, { rules: cache.get(guild.id)?.rules ?? [], ...status });
    await prisma.autoModNativeRule.updateMany({
      where: { guildId: guild.id },
      data: status,
    });
    return;
  }

  const available = new Map(remote.map((row) => [row.id, row]));
  const global = exceptionsFor(exemptions);
  for (const owner of ownership) {
    const rule = owner.rule.definition as Rule;
    const marker = `Samy pending ${owner.ruleId}`;
    let actual =
      (owner.discordId ? available.get(owner.discordId) : undefined) ??
      [...available.values()].find(
        (row) =>
          row.creator_id === guild.client.user?.id && row.name === marker,
      );
    const persist = (data: { state: string; error: string | null }) =>
      prisma.autoModNativeRule.update({
        where: { ruleId: owner.ruleId },
        data: {
          ...data,
          discordId: actual?.id ?? null,
          snapshot: actual as unknown as Prisma.InputJsonObject | undefined,
        },
      });
    const patch = async (
      row: APIAutoModerationRule,
      operation: "update" | "disable",
      body: object,
    ) => {
      actual = (await nativeRequest(
        guild,
        operation,
        () =>
          guild.client.rest.patch(
            Routes.guildAutoModerationRule(guild.id, row.id),
            { body },
          ),
        { ruleId: owner.ruleId, discordId: row.id },
      )) as APIAutoModerationRule;
      available.set(row.id, actual);
    };
    const remove = async (row: APIAutoModerationRule, release = false) => {
      try {
        await nativeRequest(
          guild,
          "delete",
          () =>
            guild.client.rest.delete(
              Routes.guildAutoModerationRule(guild.id, row.id),
            ),
          { ruleId: owner.ruleId, discordId: row.id },
        );
      } catch (error) {
        if (
          !(error instanceof DiscordAPIError || error instanceof HTTPError) ||
          error.status !== 404
        )
          throw error;
        const stillListed = (await nativeList(guild)).find(
          ({ id }) => id === row.id,
        );
        if (stillListed) {
          actual = stillListed;
          available.set(row.id, stillListed);
          if (!release)
            throw new AutoModError(
              "Discord still lists the previous rule. Remove it in Discord, then sync again.",
            );
          if (stillListed.enabled) {
            const message =
              "Discord still has this rule enabled. Turn it off in Discord, then sync again.";
            try {
              await patch(stillListed, "disable", { enabled: false });
            } catch (disableError) {
              throw new AutoModError(message, failure(disableError).state);
            }
            if (actual?.enabled !== false) throw new AutoModError(message);
          }
          return;
        }
      }
      available.delete(row.id);
      actual = undefined;
    };
    try {
      if (owner.rule.deleted || rule.engine !== "discord") {
        if (actual) await remove(actual, true);
        await prisma.autoModNativeRule.delete({
          where: { ruleId: owner.ruleId },
        });
        continue;
      }
      if (config?.enabled === false || !rule.enabled) {
        if (actual?.enabled) await patch(actual, "disable", { enabled: false });
        await persist({ state: "synced", error: null });
        continue;
      }
      let desired;
      try {
        desired = nativeBody(
          guild,
          rule,
          global,
          exceptionsFor(exemptions, owner.ruleId),
        );
      } catch (error) {
        if (actual?.enabled) await patch(actual, "disable", { enabled: false });
        throw error;
      }
      if (actual && actual.trigger_type !== desired.trigger_type)
        await remove(actual);
      if (!actual) {
        const count = [...available.values()].filter(
          (row) => row.trigger_type === desired.trigger_type,
        ).length;
        if (count >= nativeLimits[rule.detector.kind as NativeKind])
          throw new AutoModError(
            "Discord has no remaining slots for this detector",
          );
        actual = (await nativeRequest(
          guild,
          "create",
          () =>
            guild.client.rest.post(Routes.guildAutoModerationRules(guild.id), {
              body: { ...desired, name: marker, enabled: false },
            }),
          { ruleId: owner.ruleId },
        )) as APIAutoModerationRule;
        available.set(actual.id, actual);
        await persist({ state: "pending", error: null });
      }
      const { trigger_type: _trigger, ...editable } = desired;
      if (!sameRule(actual, desired, true))
        await patch(actual, "update", { ...editable, enabled: true });
      await persist({ state: "synced", error: null });
    } catch (error) {
      await persist(failure(error));
    }
  }
  cache.set(guild.id, { rules: [...available.values()], state: "synced" });
}
