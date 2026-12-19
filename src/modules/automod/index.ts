import {
  AutoModerationActionType as A,
  Events,
  type AutoModerationActionExecution,
  type Guild,
  type Message,
} from "discord.js";
import type Client from "@/classes/Client";
import Event from "@/classes/Event";
import { getCachedMessageContent } from "@/libs/ServerLogging";
import type { ModuleRegistry } from "../runtime";
import automodCommand from "./command";
import { readPolicy } from "./config";
import { evaluate, exemption, SpamWindows } from "./evaluate";
import { observeIncident, processIncidents, purgeIncidents } from "./incidents";
import type { NativeAction } from "./model";
import {
  forgetNative,
  nativeDiscovery,
  nativeLock,
  reconcileNative,
} from "./native";
import { protectedReason } from "./permissions";

async function checkMessage(
  windows: SpamWindows,
  message: Message,
  edited: boolean,
) {
  const { guild, author } = message;
  if (!guild || author.bot || message.webhookId || message.system) return;
  const policy = await readPolicy(guild.id);
  if (!policy.config.enabled) return;
  const rules = policy.rules.filter(
    (row) => row.definition.enabled && row.definition.engine === "samy",
  );
  if (!rules.length) return;
  const member = message.member;
  if (!member) return;
  const subject = {
    userId: author.id,
    roleIds: [...member.roles.cache.keys()],
    channelId: message.channelId,
    parentId: message.channel.isThread() ? message.channel.parentId : null,
    protectedReason: protectedReason(guild, member),
  };
  if (exemption(subject, policy.exemptions)) return;
  const input = {
    id: message.id,
    at: message.editedTimestamp ?? message.createdTimestamp,
    content: message.content,
    channelId: message.channelId,
    parentId: subject.parentId,
    everyone: message.mentions.everyone,
    attachments: message.attachments.size,
    stickers: message.stickers.size,
    mentions: message.mentions.users.size + message.mentions.roles.size,
  };
  const scopes = new Set(
    rules.flatMap(({ definition }) =>
      definition.detector.kind === "rate" ||
      definition.detector.kind === "duplicate"
        ? [definition.detector.scope]
        : [],
    ),
  );
  const previous = new Map(
    [...scopes].map((scope) => [
      scope,
      windows.observe(
        `${guild.id}:${author.id}:${scope === "server" ? "all" : message.channelId}`,
        input,
        edited,
      ),
    ]),
  );
  const matches = rules.flatMap((rule) => {
    if (
      exemption(subject, rule.exceptions) ||
      (edited && rule.definition.detector.kind === "rate")
    )
      return [];
    const detector = rule.definition.detector;
    const history =
      detector.kind === "rate" || detector.kind === "duplicate"
        ? previous
            .get(detector.scope)
            ?.filter(
              (entry) =>
                !exemption(
                  {
                    ...subject,
                    channelId: entry.channelId,
                    parentId: entry.parentId,
                  },
                  policy.exemptions,
                  rule.exceptions,
                ),
            )
        : undefined;
    const reason = evaluate(detector, input, history);
    return reason
      ? [
          {
            ruleId: rule.id,
            revision: rule.revision,
            name: rule.definition.name,
            reason,
            engine: "samy" as const,
            weight: rule.definition.weight,
            action: rule.definition.action,
          },
        ]
      : [];
  });
  if (matches.length)
    await observeIncident({
      guildId: guild.id,
      userId: author.id,
      content: message.content,
      channelId: message.channelId,
      messageId: message.id,
      matches,
    });
}

async function nativeExecution(event: AutoModerationActionExecution) {
  const policy = await readPolicy(event.guild.id);
  const local = policy.rules.find(
    (row) => row.native?.discordId === event.ruleId,
  );
  if (!policy.config.enabled && !local) return;
  const remote = nativeDiscovery(event.guild.id)?.rules.find(
    (row) => row.id === event.ruleId,
  );
  const member =
    event.member ??
    (await event.guild.members.fetch(event.userId).catch(() => null));
  const subject = {
    userId: event.userId,
    roleIds: member ? [...member.roles.cache.keys()] : [],
    protectedReason: member
      ? protectedReason(event.guild, member)
      : "Member unavailable",
    channelId: event.channelId ?? undefined,
    parentId: event.channel?.isThread() ? event.channel.parentId : null,
  };
  const exempt = exemption(
    subject,
    policy.exemptions,
    local?.exceptions ?? { users: [], roles: [], channels: [] },
  );
  const managed =
    local &&
    policy.config.enabled &&
    local.definition.enabled &&
    local.definition.engine === "discord" &&
    local.native?.state === "synced" &&
    !exempt
      ? local
      : null;
  const nativeKinds: Partial<Record<A, NativeAction["kind"]>> = {
    [A.BlockMessage]: "block",
    [A.SendAlertMessage]: "alert",
    [A.Timeout]: "timeout",
    [A.BlockMemberInteraction]: "interaction-block",
  };
  const kind = nativeKinds[event.action.type];
  if (!kind) return;
  const seconds = event.action.metadata?.durationSeconds;
  await observeIncident({
    guildId: event.guild.id,
    userId: event.userId,
    channelId: event.channelId,
    messageId: event.messageId,
    content: event.content || null,
    matches: [
      {
        ruleId: managed?.id ?? event.ruleId,
        revision: managed?.revision,
        name:
          local?.definition.name ??
          remote?.name ??
          event.autoModerationRule?.name ??
          `Discord rule ${event.ruleId}`,
        reason: event.matchedKeyword
          ? `Discord matched ${event.matchedKeyword}`
          : "Discord detected a violation",
        engine: managed ? "discord" : "external",
        weight: managed?.definition.weight ?? 0,
        action: managed?.definition.action ?? { kind: "log", dm: false },
      },
    ],
    native: { ruleId: event.ruleId, kind, ...(seconds ? { seconds } : {}) },
  });
}

export function registerAutoMod(registry: ModuleRegistry, client: Client) {
  registry.register(
    "automod",
    ({ registerCommand, registerEvent, onCleanup }) => {
      registerCommand(automodCommand());
      const windows = new SpamWindows();
      const sync = (guild: Guild) =>
        nativeLock(guild, () => reconcileNative(guild));
      const syncGuilds = async (shardId?: number) => {
        const guilds = [...client.guilds.cache.values()].filter(
          (guild) =>
            guild.available &&
            (shardId === undefined || guild.shardId === shardId),
        );
        for (const guild of guilds)
          await sync(guild).catch(() =>
            client.logger.warn(
              { guildId: guild.id },
              "AutoMod Discord sync failed",
            ),
          );
      };
      registerEvent(
        new Event({
          name: Events.MessageCreate,
          execute: (_, message) => checkMessage(windows, message, false),
        }),
      );
      registerEvent(
        new Event({
          name: Events.MessageUpdate,
          async execute(_, before, after) {
            if (!after.guild || (after.partial && after.content === null))
              return;
            const previous =
              before.content ??
              getCachedMessageContent(after.guild.id, after.id);
            const current = after.partial
              ? await after.fetch().catch(() => null)
              : after;
            if (current && previous !== current.content)
              await checkMessage(windows, current, true);
          },
        }),
      );
      registerEvent(
        new Event({
          name: Events.AutoModerationActionExecution,
          execute: (_, event) => nativeExecution(event),
        }),
      );
      registerEvent(
        new Event({
          name: Events.AutoModerationRuleCreate,
          execute: (_, rule) => sync(rule.guild),
        }),
      );
      registerEvent(
        new Event({
          name: Events.AutoModerationRuleUpdate,
          execute: (_, _old, rule) => sync(rule.guild),
        }),
      );
      registerEvent(
        new Event({
          name: Events.AutoModerationRuleDelete,
          execute: (_, rule) => sync(rule.guild),
        }),
      );
      registerEvent(
        new Event({
          name: Events.GuildRoleCreate,
          execute: (_, role) => sync(role.guild),
        }),
      );
      registerEvent(
        new Event({
          name: Events.GuildRoleUpdate,
          execute: (_, _old, role) => sync(role.guild),
        }),
      );
      registerEvent(
        new Event({
          name: Events.GuildRoleDelete,
          execute: (_, role) => sync(role.guild),
        }),
      );
      registerEvent(
        new Event({
          name: Events.GuildMemberUpdate,
          async execute(_, before, after) {
            if (
              after.id === client.user?.id &&
              !before.roles.cache.equals(after.roles.cache)
            )
              await sync(after.guild);
          },
        }),
      );
      registerEvent(
        new Event({
          name: Events.GuildCreate,
          execute: (_, guild) => sync(guild),
        }),
      );
      registerEvent(
        new Event({
          name: Events.GuildDelete,
          execute: (_, guild) => {
            forgetNative(guild.id);
          },
        }),
      );
      registerEvent(
        new Event({
          name: Events.ShardResume,
          execute: (_, id) => syncGuilds(id),
        }),
      );
      registerEvent(
        new Event({
          name: Events.ShardReady,
          execute: (_, id) => (client.isReady() ? syncGuilds(id) : undefined),
        }),
      );
      let worker: ReturnType<typeof setInterval> | undefined;
      let maintenance: ReturnType<typeof setInterval> | undefined;
      let processing: Promise<void> | undefined;
      let cleaning: Promise<void> | undefined;
      const tick = () => {
        processing ??= processIncidents(
          client,
          [...client.guilds.cache.values()]
            .filter((guild) => guild.available)
            .map((guild) => guild.id),
        )
          .catch(() =>
            client.logger.error("AutoMod incident processing failed"),
          )
          .finally(() => {
            processing = undefined;
          });
      };
      const clean = () => {
        windows.prune();
        cleaning ??= purgeIncidents()
          .catch(() =>
            client.logger.error("AutoMod incident maintenance failed"),
          )
          .finally(() => {
            cleaning = undefined;
          });
      };
      registerEvent(
        new Event({
          name: Events.ClientReady,
          once: true,
          async execute() {
            tick();
            clean();
            worker = setInterval(tick, 1000).unref();
            maintenance = setInterval(clean, 60_000).unref();
            await syncGuilds();
          },
        }),
      );
      onCleanup(async () => {
        clearInterval(worker);
        clearInterval(maintenance);
        await Promise.all([processing, cleaning]);
      });
    },
  );
}
