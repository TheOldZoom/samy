import {
  ChannelType,
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
  type User,
} from "discord.js";

import {
  buildBirthdayMessage,
  DEFAULT_BIRTHDAY_MESSAGE,
  sampleBirthdayMember,
  sampleBirthdayUser,
} from "@/libs/birthday-message";
import prisma from "@/libs/Prisma";
import {
  fail,
  okay,
  snowflake,
  str,
  type Body,
  type Result,
} from "../http/private-response";

export type BirthdayChanges = {
  enabled?: boolean;
  channelId?: string | null;
  roleId?: string | null;
  message?: string | null;
};

export type BirthdayUpdateResult =
  | { ok: true }
  | { ok: false; status: number; message: string };

export function parseBirthdayChanges(body: unknown): BirthdayChanges | string {
  if (!body || typeof body !== "object" || Array.isArray(body))
    return "Invalid birthday settings";

  const changes: BirthdayChanges = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === "enabled") {
      if (typeof value !== "boolean") return "Invalid birthday setting";
      changes.enabled = value;
    } else if (key === "channelId") {
      if (
        value !== null &&
        (typeof value !== "string" || !snowflake(value))
      )
        return "Invalid birthday channel";
      changes.channelId = value;
    } else if (key === "roleId") {
      if (
        value !== null &&
        (typeof value !== "string" || !snowflake(value))
      )
        return "Invalid birthday role";
      changes.roleId = value;
    } else if (key === "message") {
      if (
        value !== null &&
        (typeof value !== "string" || value.length > 16000)
      )
        return "Birthday message must be 16000 characters or fewer";
      changes.message = value;
    } else {
      return "Unknown birthday setting";
    }
  }
  if (!Object.keys(changes).length) return "Choose at least one birthday setting";
  return changes;
}

export async function updateBirthdaySettings(
  guild: Guild,
  changes: BirthdayChanges,
): Promise<BirthdayUpdateResult> {
  const current = await prisma.guildConfig.findUnique({
    where: { guildId: guild.id },
    select: {
      birthdayEnabled: true,
      birthdayChannelId: true,
      birthdayRoleId: true,
      birthdayMessage: true,
    },
  });

  const channelId =
    changes.channelId !== undefined ? changes.channelId : current?.birthdayChannelId ?? null;
  const roleId = changes.roleId !== undefined ? changes.roleId : current?.birthdayRoleId ?? null;
  const enabled =
    changes.enabled !== undefined ? changes.enabled : current?.birthdayEnabled ?? false;
  const message =
    changes.message !== undefined ? changes.message : current?.birthdayMessage ?? null;

  if (enabled && !channelId)
    return {
      ok: false,
      status: 400,
      message: "Choose an announcement channel before enabling birthdays.",
    };

  const bot = await guild.members.fetchMe({ force: true });
  if (roleId && !bot.permissions.has(PermissionFlagsBits.ManageRoles))
    return {
      ok: false,
      status: 403,
      message: "Samy needs Manage Roles to assign birthday roles.",
    };

  if (channelId) {
    const channel = await guild.channels.fetch(channelId, { force: true });
    if (!channel || channel.type !== ChannelType.GuildText)
      return {
        ok: false,
        status: 400,
        message: "Choose a text channel for birthday announcements.",
      };
    const perms = channel.permissionsFor(bot);
    if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]))
      return {
        ok: false,
        status: 400,
        message: "Samy needs View Channel and Send Messages in the announcement channel.",
      };

    const role = roleId ? await guild.roles.fetch(roleId, { force: true }) : null;
    const built = buildBirthdayMessage(message ?? DEFAULT_BIRTHDAY_MESSAGE, {
      guild,
      user: sampleBirthdayUser,
      member: sampleBirthdayMember,
      roleId,
      roleName: role?.name ?? null,
    });
    if (!built.success)
      return {
        ok: false,
        status: 400,
        message: built.error ?? "Invalid birthday message.",
      };
    if (built.message.body.embeds?.length && !perms.has(PermissionFlagsBits.EmbedLinks))
      return {
        ok: false,
        status: 400,
        message: "Samy needs Embed Links in the announcement channel.",
      };
  } else if (roleId) {
    const role = await guild.roles.fetch(roleId, { force: true });
    if (!role || !role.editable)
      return {
        ok: false,
        status: 400,
        message: "Choose a birthday role Samy can manage.",
      };
  }

  await prisma.guildConfig.upsert({
    where: { guildId: guild.id },
    create: {
      guildId: guild.id,
      birthdayEnabled: enabled,
      birthdayChannelId: channelId,
      birthdayRoleId: roleId,
      birthdayMessage: message,
    },
    update: {
      birthdayEnabled: enabled,
      birthdayChannelId: channelId,
      birthdayRoleId: roleId,
      birthdayMessage: message,
    },
  });
  return { ok: true };
}

export async function previewBirthdayMessage(
  guild: Guild,
  body: Body,
): Promise<Result> {
  const script = str(body.script);
  if (!script.trim()) return fail(400, "Enter a birthday message to preview");
  if (script.length > 16000)
    return fail(400, "Birthday message must be 16000 characters or fewer");

  const roleId = snowflake(body.roleId) ? (body.roleId as string) : null;
  const role = roleId ? await guild.roles.fetch(roleId, { force: true }) : null;
  const built = buildBirthdayMessage(script, {
    guild,
    user: sampleBirthdayUser,
    member: sampleBirthdayMember,
    roleId,
    roleName: role?.name ?? null,
  });
  if (!built.success) return fail(400, built.error ?? "Invalid birthday message.");
  return okay(built.message);
}

export async function sendBirthdayTest(
  client: { useCooldown(name: string, key: string, seconds: number): number | null },
  guild: Guild,
  member: GuildMember,
  body: Body,
): Promise<Result> {
  const saved = await prisma.guildConfig.findUnique({
    where: { guildId: guild.id },
    select: {
      birthdayChannelId: true,
      birthdayRoleId: true,
      birthdayMessage: true,
    },
  });

  const script =
    typeof body.script === "string"
      ? body.script
      : saved?.birthdayMessage ?? DEFAULT_BIRTHDAY_MESSAGE;
  const channelId = snowflake(body.channelId)
    ? (body.channelId as string)
    : saved?.birthdayChannelId ?? null;
  const roleId =
    body.roleId === null
      ? null
      : snowflake(body.roleId)
        ? (body.roleId as string)
        : saved?.birthdayRoleId ?? null;

  if (!script.trim()) return fail(400, "Enter a birthday message to test");
  if (script.length > 16000)
    return fail(400, "Birthday message must be 16000 characters or fewer");
  if (!channelId) return fail(400, "Choose an announcement channel before testing");

  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel || channel.type !== ChannelType.GuildText)
    return fail(400, "Choose a text channel for the test message");
  const bot = await guild.members.fetchMe().catch(() => null);
  if (!bot || !channel.permissionsFor(bot)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]))
    return fail(403, "Samy cannot send messages in that channel");

  const role = roleId ? await guild.roles.fetch(roleId, { force: true }) : null;
  const built = buildBirthdayMessage(script, {
    guild,
    user: sampleBirthdayUser,
    member: sampleBirthdayMember,
    roleId,
    roleName: role?.name ?? null,
  });
  if (!built.success) return fail(400, built.error ?? "Invalid birthday message.");
  if (
    built.message.body.embeds?.length &&
    !channel.permissionsFor(bot)?.has(PermissionFlagsBits.EmbedLinks)
  )
    return fail(403, "Samy needs Embed Links in that channel");

  const activeUntil = client.useCooldown("website:birthday-test", guild.id, 5);
  if (activeUntil !== null) {
    return {
      ...fail(
        429,
        "Wait a few seconds before sending another test message.",
      ),
      headers: {
        "Retry-After": String(
          Math.max(1, Math.ceil((activeUntil - Date.now()) / 1000)),
        ),
      },
    };
  }

  try {
    await channel.send({
      ...built.message.body,
      allowedMentions: { parse: [] },
    });
  } catch {
    return fail(502, "Discord could not send the test message.");
  }

  return okay({ retryAfterSeconds: 5 });
}
