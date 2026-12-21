import {
  ApplicationCommandPermissionType,
  ApplicationCommandType,
  DiscordAPIError,
  RESTJSONErrorCodes,
  Routes,
  type APIApplicationCommandPermission,
  type Guild,
  type RESTGetAPIApplicationCommandsResult,
  type RESTGetAPIGuildApplicationCommandsPermissionsResult,
} from "discord.js";
import { z } from "zod";
import type Client from "@/classes/Client";
import prisma from "@/libs/Prisma";
import { Prisma } from "@/libs/prisma/client";
import { commandStatus, readFeatureSettings } from "@/modules/settings";
import { moduleForCommand } from "@/modules/catalog";
import {
  allowsModeratorRole,
  moderatorRoleIds,
} from "@/utils/moderationAccess";
import { setTimeout as wait } from "node:timers/promises";
import type { ModerationProgress } from "./moderation-jobs";
import { fail, str, type Body } from "../http/private-response";
import { verifyDiscordCommandSession } from "./discord-website";

const roleType = ApplicationCommandPermissionType.Role;
const channelType = ApplicationCommandPermissionType.Channel;
const maxPermissions = 100;

const permissionsSchema = z.array(
  z.object({
    id: z.string(),
    type: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    permission: z.boolean(),
  }),
);
const pendingWrite = z.object({
  before: permissionsSchema,
  after: permissionsSchema,
  roleIds: z.array(z.string()),
});
type PendingWrite = z.infer<typeof pendingWrite>;
type Permission = APIApplicationCommandPermission;
type SyncResult = {
  command: string;
  status: "updated" | "unchanged" | "skipped" | "error";
  detail: string;
};

function permissionSnapshotsMatch(left: Permission[], right: Permission[]) {
  const entries = (items: Permission[]) =>
    items
      .map(({ type, id, permission }) => `${type}:${id}:${permission}`)
      .sort()
      .join(",");
  return entries(left) === entries(right);
}

export function planRoleGrants({
  current,
  inherited,
  owned,
  requested,
  channelIds,
  guildId,
}: {
  current: Permission[];
  inherited: Permission[];
  owned: string[];
  requested: string[];
  channelIds?: string[];
  guildId: string;
}) {
  const reasons: string[] = [];
  const entries = new Map(
    current
      .filter(({ type }) => type === roleType)
      .map((entry) => [entry.id, entry]),
  );
  const retained = owned.filter((id) => entries.get(id)?.permission === true);
  const allChannels = (BigInt(guildId) - 1n).toString();
  const channelOverrides = current.filter(({ type }) => type === channelType);
  // A role grant is server-wide. An existing channel allowlist can scope it
  // without changing where native moderators can see the command.
  const channelsMatch =
    !channelIds?.length ||
    (channelOverrides.some(
      ({ id, permission }) => id === allChannels && !permission,
    ) &&
      channelOverrides.every(
        ({ id, permission }) => !permission || channelIds.includes(id),
      ));
  let desired = requested;
  if (requested.length && !current.length && inherited.length) {
    reasons.push("This command inherits app-wide Discord overrides.");
    desired = [];
  } else if (requested.length && !channelsMatch) {
    reasons.push(
      "The saved channel allowlist cannot be applied without changing Discord visibility for other members.",
    );
    desired = [];
  } else if (requested.length && entries.get(guildId)?.permission === false) {
    reasons.push("Discord has an explicit deny for @everyone.");
    desired = [];
  }

  const manualDenies = desired.filter(
    (id) => entries.get(id)?.permission === false,
  );
  if (manualDenies.length)
    reasons.push(
      `Discord has manual role denies for ${manualDenies.map((id) => `<@&${id}>`).join(", ")}.`,
    );

  const roleIds = retained.filter((id) => desired.includes(id));
  const next = current.filter(
    ({ type, id }) =>
      type !== roleType || !retained.includes(id) || roleIds.includes(id),
  );
  const additions = desired.filter((id) => !entries.has(id));
  if (next.length + additions.length > maxPermissions) {
    reasons.push(
      "There is not enough space for the new roles in Discord’s 100-override limit.",
    );
  } else {
    for (const id of additions)
      next.push({ id, type: roleType, permission: true });
    roleIds.push(...additions);
  }

  return { next, roleIds, reasons };
}

async function saveTracking(
  guildId: string,
  commandId: string,
  roleIds: string[],
  pending?: PendingWrite,
) {
  if (!roleIds.length && !pending) {
    await prisma.moderatorCommandGrant.deleteMany({
      where: { guildId, commandId },
    });
    return;
  }
  await prisma.moderatorCommandGrant.upsert({
    where: { guildId_commandId: { guildId, commandId } },
    create: { guildId, commandId, roleIds, pending: pending ?? Prisma.DbNull },
    update: { roleIds, pending: pending ?? Prisma.DbNull },
  });
}

function delayMs(value: unknown) {
  const seconds =
    typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0
    ? Math.ceil(seconds * 1_000) + 100
    : null;
}

async function updateCommand(
  client: Client,
  guildId: string,
  applicationId: string,
  commandId: string,
  accessToken: string,
  inherited: Permission[],
  requested: string[],
  channelIds?: string[],
): Promise<
  Omit<SyncResult, "command"> & { retryAfterMs?: number; resetAfterMs?: number }
> {
  const route = Routes.applicationCommandPermissions(
    applicationId,
    guildId,
    commandId,
  );
  const tracking = await prisma.moderatorCommandGrant.findUnique({
    where: { guildId_commandId: { guildId, commandId } },
  });
  const current = await client.rest
    .get(route)
    .then((data) => {
      const snapshot = data as { id: string; permissions: unknown };
      if (snapshot.id === applicationId) return [];
      return permissionsSchema.parse(snapshot.permissions);
    })
    .catch((error: unknown) => {
      if (
        error instanceof DiscordAPIError &&
        error.code === RESTJSONErrorCodes.UnknownApplicationCommandPermissions
      )
        return [];
      throw error;
    });

  let owned = tracking?.roleIds ?? [];
  if (tracking?.pending) {
    const attempt = pendingWrite.parse(tracking.pending);
    if (permissionSnapshotsMatch(current, attempt.after))
      owned = attempt.roleIds;
    else if (!permissionSnapshotsMatch(current, attempt.before)) {
      return {
        status: "skipped",
        detail:
          "Discord overrides changed during an earlier sync. Contact an administrator to review this command’s permissions in Server Settings → Integrations.",
      };
    }
  }

  const { next, roleIds, reasons } = planRoleGrants({
    current,
    inherited,
    owned,
    requested,
    channelIds,
    guildId,
  });
  if (permissionSnapshotsMatch(current, next)) {
    if (tracking) await saveTracking(guildId, commandId, roleIds);
    return reasons.length
      ? { status: "skipped", detail: reasons.join(" ") }
      : {
          status: "unchanged",
          detail: requested.length
            ? "The eligible role grants are already in place."
            : "No role grants are needed.",
        };
  }

  // Save the intended update before Discord's full replacement so retries can
  // reconcile a lost response or a restart without taking over manual allows.
  await saveTracking(guildId, commandId, owned, {
    before: current,
    after: next,
    roleIds,
  });
  const response = await fetch(`https://discord.com/api/v10${route}`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ permissions: next }),
    cache: "no-store",
    signal: AbortSignal.timeout(7_000),
  });
  if (!response.ok) {
    if (response.status < 500 && response.status !== 408)
      await saveTracking(guildId, commandId, owned);
    if (response.status === 429) {
      const body = (await response.json().catch(() => null)) as {
        retry_after?: unknown;
      } | null;
      return {
        status: "error",
        detail: discordPermissionError(429),
        retryAfterMs:
          delayMs(response.headers.get("retry-after")) ??
          delayMs(body?.retry_after) ??
          1_000,
      };
    }
    return { status: "error", detail: discordPermissionError(response.status) };
  }

  const applied = permissionsSchema.parse(
    ((await response.json()) as { permissions: unknown }).permissions,
  );
  if (!permissionSnapshotsMatch(applied, next))
    return {
      status: "error",
      detail:
        "Discord returned different overrides than requested. Review its permissions in Server Settings → Integrations.",
    };
  await saveTracking(guildId, commandId, roleIds);
  return {
    status: "updated",
    detail: ["Discord permissions updated.", ...reasons].join(" "),
    resetAfterMs:
      response.headers.get("x-ratelimit-remaining") === "0"
        ? (delayMs(response.headers.get("x-ratelimit-reset-after")) ??
          undefined)
        : undefined,
  };
}

function discordPermissionError(status: number) {
  if (status === 403)
    return "Discord denied this update. Your Discord account must be able to run the command and manage the server, roles, and affected resources.";
  if (status === 401)
    return "Discord rejected your session. Sign in again and retry.";
  if (status === 429)
    return "Discord rate-limited this command. Try syncing again shortly.";
  if (status >= 400 && status < 500 && status !== 408)
    return "Discord rejected this command’s overrides. Review them in Server Settings → Integrations.";
  return "Samy could not confirm this command’s Discord permissions. Try syncing again.";
}

export async function authorizeCommandSync(
  client: Client,
  userId: string,
  body: Body,
) {
  const applicationId = client.user?.id;
  if (!applicationId || applicationId !== process.env.DISCORD_CLIENT_ID)
    return fail(503, "Discord command sync is not configured for this bot");
  const accessToken = str(body.accessToken);
  const error = await verifyDiscordCommandSession(
    accessToken,
    applicationId,
    userId,
  );
  return error ?? { applicationId, accessToken };
}

export async function syncModeratorCommands(
  client: Client,
  guild: Guild,
  {
    applicationId,
    accessToken,
  }: { applicationId: string; accessToken: string },
  report: (progress: ModerationProgress) => void,
) {
  const commands = [...client.commands.values()].filter(allowsModeratorRole);
  const [registered, overrides, settings, savedRoles, roles] =
    await Promise.all([
      client.rest.get(
        Routes.applicationCommands(applicationId),
      ) as Promise<RESTGetAPIApplicationCommandsResult>,
      client.rest.get(
        Routes.guildApplicationCommandsPermissions(applicationId, guild.id),
      ) as Promise<RESTGetAPIGuildApplicationCommandsPermissionsResult>,
      readFeatureSettings(guild.id),
      moderatorRoleIds(guild.id),
      guild.roles.fetch(),
    ]);
  const inherited =
    overrides.find(({ id }) => id === applicationId)?.permissions ?? [];
  const configured = savedRoles.filter(
    (id) => id !== guild.id && roles.has(id),
  );
  const remote = new Map(
    registered
      .filter(({ type }) => type === ApplicationCommandType.ChatInput)
      .map((entry) => [entry.name, entry.id]),
  );
  const automodId = remote.get("automod");
  const automod = client.commands.get("automod");
  if (
    automodId &&
    automod &&
    (await prisma.moderatorCommandGrant.findUnique({
      where: { guildId_commandId: { guildId: guild.id, commandId: automodId } },
    }))
  )
    commands.push(automod);

  const results: SyncResult[] = [];
  let nextWriteAt = 0;
  const total = commands.length;
  report({ completed: 0, total });
  for (const command of commands) {
    const name = command.name;
    const commandId = remote.get(name);
    const record = (result: SyncResult) => {
      results.push(result);
      report({ completed: results.length, total });
    };
    if (!commandId) {
      record({
        command: name,
        status: "skipped",
        detail: "Discord has not registered this command yet.",
      });
      continue;
    }
    const status = commandStatus(
      settings,
      name,
      command.category,
      command.moduleId ?? moduleForCommand(name, command.category),
    );
    const { roleIds, channelIds } = status.config;
    const requested =
      allowsModeratorRole(command) &&
      status.enabled &&
      status.categoryEnabled &&
      status.moduleEnabled
        ? configured.filter((id) => !roleIds?.length || roleIds.includes(id))
        : [];
    try {
      for (let attempt = 0; ; attempt++) {
        const remainingMs = nextWriteAt - Date.now();
        if (remainingMs > 0) {
          report({
            completed: results.length,
            total,
            detail: "Waiting for Discord’s rate limit to reset.",
          });
          await wait(remainingMs);
        }
        report({ completed: results.length, total });
        const result = await updateCommand(
          client,
          guild.id,
          applicationId,
          commandId,
          accessToken,
          inherited,
          requested,
          channelIds,
        );
        const { retryAfterMs, resetAfterMs, status, detail } = result;
        nextWriteAt = Date.now() + (retryAfterMs ?? resetAfterMs ?? 0);
        if (retryAfterMs !== undefined && attempt < 3) continue;
        record({ command: name, status, detail });
        break;
      }
    } catch (error) {
      record({
        command: name,
        status: "error",
        detail: discordPermissionError(
          error instanceof DiscordAPIError ? error.status : 503,
        ),
      });
    }
  }
  return { results };
}
