import {
  ButtonStyle,
  ComponentType,
  MessageFlags,
  type APIMessageTopLevelComponent,
  type Guild,
  type User,
} from "discord.js";
import prisma from "@/libs/Prisma";
import {
  buildScriptMessage,
  replaceVariables,
  type BuildScriptMessageResult,
  type ScriptMessage,
} from "@/libs/scripting";
import {
  toVariableGuild,
  type VariableSource,
} from "@/libs/scripting/variables";
import { icons } from "@/utils/icons";
import { ActionRow, Button, Container, Text, v2 } from "@/utils/ui/components";

export const invokeDmTypes = [
  "automod",
  "ban",
  "jail",
  "kick",
  "mute",
  "unban",
  "unjail",
  "unmute",
  "warn",
] as const;

export const invokeMessageTypes = [
  "ban",
  "jail",
  "jailchannel",
  "kick",
  "mute",
  "unban",
  "unjail",
  "unmute",
  "warn",
] as const;

export type InvokeDmType = (typeof invokeDmTypes)[number];
export type InvokeMessageType = (typeof invokeMessageTypes)[number];
export type InvokeTarget = "dm" | "message";
export type InvokeType = InvokeDmType | InvokeMessageType;

export const invokeTargets: readonly InvokeTarget[] = ["dm", "message"];

export interface InvokeTypeInfo {
  label: string;
  action: string;
  icon: string;
  description: string;
}

export const invokeTypeInfo: Record<InvokeType, InvokeTypeInfo> = {
  automod: {
    label: "AutoMod",
    action: "automatic moderation",
    icon: icons.hammer,
    description: "AutoMod notice",
  },
  ban: { label: "Ban", action: "ban", icon: icons.ban, description: "ban" },
  jail: {
    label: "Jail",
    action: "jail",
    icon: icons.locked,
    description: "jail",
  },
  jailchannel: {
    label: "Jail channel",
    action: "jail",
    icon: icons.locked,
    description: "jail channel",
  },
  kick: {
    label: "Kick",
    action: "kick",
    icon: icons.kick,
    description: "kick",
  },
  mute: {
    label: "Mute",
    action: "mute",
    icon: icons.timeout,
    description: "mute",
  },
  unban: {
    label: "Unban",
    action: "unban",
    icon: icons.hammer,
    description: "unban",
  },
  unjail: {
    label: "Unjail",
    action: "unjail",
    icon: icons.hammer,
    description: "unjail",
  },
  unmute: {
    label: "Unmute",
    action: "unmute",
    icon: icons.hammer,
    description: "unmute",
  },
  warn: {
    label: "Warn",
    action: "warn",
    icon: icons.warning,
    description: "warn",
  },
};

export function isInvokeTarget(value: unknown): value is InvokeTarget {
  return value === "dm" || value === "message";
}

export function isInvokeTypeForTarget(
  target: InvokeTarget,
  type: string,
): type is InvokeType {
  return target === "dm"
    ? (invokeDmTypes as readonly string[]).includes(type)
    : (invokeMessageTypes as readonly string[]).includes(type);
}

export function invokeGroupName(target: InvokeTarget, type: InvokeType) {
  return `${target}-${type}`;
}

export function invokeTargetLabel(target: InvokeTarget) {
  return target === "dm" ? "direct messages" : "command responses";
}

export function invokeTypeLabel(type: InvokeType) {
  return invokeTypeInfo[type].label;
}

export function invokeTypeFromAction(action: string): InvokeDmType | null {
  const normalized = action.toLowerCase();
  if (
    normalized.includes("removed") &&
    (normalized.includes("mute") || normalized.includes("timeout"))
  )
    return "unmute";
  if (normalized.includes("unban")) return "unban";
  if (normalized.includes("unjail")) return "unjail";
  if (normalized.includes("unmute")) return "unmute";
  if (normalized.includes("ban")) return "ban";
  if (normalized.includes("kick")) return "kick";
  if (normalized.includes("jail")) return "jail";
  if (normalized.includes("mute") || normalized.includes("timeout"))
    return "mute";
  if (normalized.includes("warn")) return "warn";
  return null;
}

export interface InvokeMessageContext {
  type: InvokeType;
  guild: Guild;
  user: User;
  member?: VariableSource["member"];
  reason: string;
  caseNumber?: number | null;
  duration?: string | null;
  action?: string | null;
  moderator?: User | null;
}

const sampleUser = {
  id: "100000000000000000",
  username: "mika",
  globalName: "Mika",
  discriminator: "0",
  bot: false,
  displayAvatarURL: () => "https://cdn.discordapp.com/embed/avatars/0.png",
} as unknown as User;

const sampleModerator = {
  id: "100000000000000001",
  username: "moderator",
  globalName: "Moderator",
  discriminator: "0",
  bot: false,
  displayAvatarURL: () => "https://cdn.discordapp.com/embed/avatars/1.png",
} as unknown as User;

export function sampleInvokeContext(
  guild: Guild,
  type: InvokeType,
  moderator?: User,
): InvokeMessageContext {
  return {
    type,
    guild,
    user: sampleUser,
    member: {
      nick: "Mika",
      roles: [],
      joined_at: "2026-01-01T12:00:00.000Z",
      premium_since: null,
    },
    reason: "Example reason",
    caseNumber: 1234,
    duration: "1 day",
    action: invokeTypeInfo[type].action,
    moderator: moderator ?? sampleModerator,
  };
}

export async function getInvokeMessage(
  guildId: string,
  target: InvokeTarget,
  type: InvokeType,
) {
  const row = await prisma.invokeMessage.findUnique({
    where: { guildId_target_type: { guildId, target, type } },
    select: { message: true },
  });
  return row?.message ?? null;
}

export async function listInvokeMessages(guildId: string) {
  return prisma.invokeMessage.findMany({
    where: { guildId },
    select: { target: true, type: true, message: true },
    orderBy: [{ target: "asc" }, { type: "asc" }],
  });
}

export function saveInvokeMessage(
  guildId: string,
  target: InvokeTarget,
  type: InvokeType,
  message: string,
) {
  return prisma.invokeMessage.upsert({
    where: { guildId_target_type: { guildId, target, type } },
    create: { guildId, target, type, message },
    update: { message },
  });
}

export function removeInvokeMessage(
  guildId: string,
  target: InvokeTarget,
  type: InvokeType,
) {
  return prisma.invokeMessage.deleteMany({ where: { guildId, target, type } });
}

function titleCase(value: string) {
  return value.length ? value[0]!.toUpperCase() + value.slice(1) : value;
}

function variableSource(context: InvokeMessageContext): VariableSource {
  const action = context.action ?? invokeTypeInfo[context.type].action;
  const caseNumber = context.caseNumber ?? null;
  return {
    user: context.user,
    guild: toVariableGuild(context.guild),
    member: context.member ?? null,
    extra: {
      "{reason}": context.reason,
      "{case}": caseNumber == null ? "" : `#${caseNumber}`,
      "{case.number}": caseNumber == null ? "" : caseNumber,
      "{duration}": context.duration ?? "",
      "{action}": action,
      "{action.label}": titleCase(action),
      "{moderator}": context.moderator ? `<@${context.moderator.id}>` : "",
      "{moderator.username}": context.moderator?.username ?? "",
      "{moderator.displayname}":
        context.moderator?.globalName ?? context.moderator?.username ?? "",
    },
  };
}

export function buildInvokeMessage(
  script: string,
  context: InvokeMessageContext,
  options: { dmFooter?: boolean } = {},
): BuildScriptMessageResult {
  const built = buildScriptMessage(
    replaceVariables(script, variableSource(context)),
  );
  if (!built.success) return built;
  return options.dmFooter
    ? appendDmSourceFooter(built.message, context.guild)
    : built;
}

function dmSourceLabel(guild: Guild) {
  const name = guild.name || "this server";
  const shortened = name.length > 69 ? `${name.slice(0, 68)}…` : name;
  return `Sent from ${shortened}`;
}

function lastActionRowWithSpace(
  components: unknown[],
): { components: unknown[] } | null {
  let found: { components: unknown[] } | null = null;
  for (const item of components) {
    if (!item || typeof item !== "object") continue;
    const component = item as { type?: number; components?: unknown[] };
    if (
      component.type === ComponentType.ActionRow &&
      Array.isArray(component.components) &&
      component.components.length < 5
    ) {
      found = component as { components: unknown[] };
    } else if (
      component.type === ComponentType.Container &&
      Array.isArray(component.components)
    ) {
      const nested = lastActionRowWithSpace(component.components);
      if (nested) found = nested;
    }
  }
  return found;
}

function countActionRows(components: unknown[]): number {
  let count = 0;
  for (const item of components) {
    if (!item || typeof item !== "object") continue;
    const component = item as { type?: number; components?: unknown[] };
    if (component.type === ComponentType.ActionRow) count += 1;
    else if (
      component.type === ComponentType.Container &&
      Array.isArray(component.components)
    )
      count += countActionRows(component.components);
  }
  return count;
}

export function appendDmSourceFooter(
  message: ScriptMessage,
  guild: Guild,
): BuildScriptMessageResult {
  const footer = Button({
    label: dmSourceLabel(guild),
    customId: "invoke:source",
    style: ButtonStyle.Secondary,
    disabled: true,
  });
  const components = [...(message.body.components ?? [])] as unknown[];
  const row = lastActionRowWithSpace(components);

  if (row) {
    row.components.push(footer.toJSON());
  } else {
    if (countActionRows(components) >= 5)
      return {
        success: false,
        error:
          "DM messages must leave room for the “Sent from” button. Remove a row of buttons and try again.",
      };
    components.push(ActionRow(footer) as APIMessageTopLevelComponent);
  }

  if (
    message.body.flags === MessageFlags.IsComponentsV2 &&
    components.length > 40
  )
    return {
      success: false,
      error:
        "DM messages must leave room for the “Sent from” button. Use fewer top-level components.",
    };

  return {
    success: true,
    message: {
      ...message,
      body: {
        ...message.body,
        components: components as APIMessageTopLevelComponent[],
      },
    },
  };
}

export function buildDefaultInvokeMessage(
  type: InvokeType,
  context: Omit<InvokeMessageContext, "type"> & { type?: InvokeType },
  options: { dmFooter?: boolean } = {},
): BuildScriptMessageResult {
  const info = invokeTypeInfo[type];
  const action = context.action ?? info.action;
  const label = titleCase(action);
  const detailLines = [
    context.guild ? `> Server: **${context.guild.name}**` : null,
    context.caseNumber != null ? `> Case: **#${context.caseNumber}**` : null,
    context.duration ? `> Duration: **${context.duration}**` : null,
    `> Reason: ${context.reason}`,
  ].filter((line): line is string => Boolean(line));

  const body = v2(
    new Container().text(
      Text(`-# ${info.icon} · Moderation action · **${label}**`),
      Text(detailLines.join("\n")),
    ),
  );
  const message: ScriptMessage = { kind: "cv2", body };
  return options.dmFooter
    ? appendDmSourceFooter(message, context.guild)
    : { success: true, message };
}

export function renderInvokeMessage(
  script: string | null | undefined,
  type: InvokeType,
  context: InvokeMessageContext,
  options: { dmFooter?: boolean } = {},
): BuildScriptMessageResult {
  if (script?.trim()) {
    const custom = buildInvokeMessage(script, context, options);
    if (custom.success) return custom;
  }
  return buildDefaultInvokeMessage(type, context, options);
}
