import {
  ChannelType,
  PermissionFlagsBits,
  type Guild,
  type GuildBasedChannel,
  type User,
} from "discord.js";
import type Client from "@/classes/Client";
import prisma from "@/libs/Prisma";
import { invalidateGuildData } from "./guild-data";
import { createCase, DEFAULT_REASON } from "@/utils/moderation";
import { icons } from "@/utils/icons";
import {
  applyLock,
  hasSendAllowBypass,
  restoreLock,
} from "@/utils/permissionLocks";
import { withModerationLock } from "@/utils/moderationLocks";
import { runConcurrent } from "@/utils/runConcurrent";
import { Container, Text, v2 } from "@/utils/ui/components";

type LockdownResult =
  | {
      ok: true;
      active: boolean;
      changed: boolean;
      updated: number;
      failed: number;
      noticesMissed: number;
      bypassed: number;
      caseNumber: number | null;
    }
  | { ok: false; status: number; message: string };

const LOCKDOWN_CHANGES_PER_HOUR = 5;
const LOCKDOWN_RATE_WINDOW_MS = 60 * 60 * 1000;

export function lockdownRetryAt(
  recentChanges: readonly Date[],
  now = Date.now(),
) {
  if (recentChanges.length < LOCKDOWN_CHANGES_PER_HOUR) return null;
  const oldest = recentChanges.reduce((first, change) =>
    change < first ? change : first,
  );
  const retryAt = oldest.getTime() + LOCKDOWN_RATE_WINDOW_MS;
  return retryAt > now ? retryAt : null;
}

async function resolveTargets(guild: Guild, channelIds: string[]) {
  const targets = new Map<string, GuildBasedChannel>();
  const channels = await guild.channels.fetch();

  for (const channelId of channelIds) {
    const channel = channels.get(channelId);
    if (!channel) continue;

    targets.set(channel.id, channel);
    if (channel.type === ChannelType.GuildCategory)
      for (const child of channel.children.cache.values())
        targets.set(child.id, child);
  }

  return targets;
}

function announce(
  channel: { send: (options: object) => Promise<unknown> },
  lock: boolean,
  reason?: string,
) {
  const reasonLine = reason ? `\nReason: ${reason}` : "";
  return channel
    .send({
      ...v2(
        new Container().text(
          Text(`-# ${lock ? icons.locked : icons.unlock} · Server lockdown`),
          Text(
            lock
              ? `This channel has been locked by the moderation team.${reasonLine}`
              : `The lockdown has been lifted. You can send messages again.${reasonLine}`,
          ),
        ),
      ),
      allowedMentions: { parse: [] },
    })
    .catch(() => null);
}

export async function changeLockdown(
  client: Client,
  guild: Guild,
  moderator: User,
  requestedActive: boolean | undefined,
  reasonInput: string | null,
  onProgress?: (completed: number, total: number) => void | Promise<void>,
  authorizeTargets?: (channels: GuildBasedChannel[]) => Promise<string | null>,
): Promise<LockdownResult> {
  return withModerationLock(guild.id, guild.id, "lockdown", async () => {
    const stored = await prisma.lockdown.findUnique({
      where: { guildId: guild.id },
    });
    const wasActive = stored?.active ?? false;
    const lock = requestedActive ?? !wasActive;
    const reason = reasonInput?.trim() || DEFAULT_REASON;
    if (lock === wasActive)
      return {
        ok: true,
        active: wasActive,
        changed: false,
        updated: 0,
        failed: 0,
        noticesMissed: 0,
        bypassed: 0,
        caseNumber: null,
      };

    const now = Date.now();
    const recentChanges = await prisma.moderationCase.findMany({
      where: {
        guildId: guild.id,
        type: { in: ["lockdown-on", "lockdown-off"] },
        createdAt: { gte: new Date(now - LOCKDOWN_RATE_WINDOW_MS) },
      },
      orderBy: { createdAt: "desc" },
      take: LOCKDOWN_CHANGES_PER_HOUR,
      select: { createdAt: true },
    });
    const retryAt = lockdownRetryAt(
      recentChanges.map(({ createdAt }) => createdAt),
      now,
    );
    if (retryAt !== null)
      return {
        ok: false,
        status: 429,
        message: `This server has reached the lockdown limit of ${LOCKDOWN_CHANGES_PER_HOUR} changes per hour. Try again <t:${Math.ceil(retryAt / 1000)}:R>.`,
      };

    const [channels, roles, snapshots] = await Promise.all([
      prisma.lockdownChannel.findMany({ where: { guildId: guild.id } }),
      prisma.lockdownRole.findMany({ where: { guildId: guild.id } }),
      prisma.permissionLockSnapshot.findMany({
        where: { guildId: guild.id, kind: "lockdown" },
      }),
    ]);
    if (wasActive && !snapshots.length)
      return {
        ok: false,
        status: 409,
        message:
          "This lockdown has no permission snapshots, so Samy cannot safely restore the original permissions. Review channel overwrites manually.",
      };
    if (!channels.length && (lock || !snapshots.length))
      return {
        ok: false,
        status: 400,
        message:
          "Add at least one lockdown channel or category before locking the server.",
      };

    const targets = await resolveTargets(guild, [
      ...channels.map(({ channelId }) => channelId),
      ...(!lock ? snapshots.map(({ channelId }) => channelId) : []),
    ]);
    if (!targets.size)
      return {
        ok: false,
        status: 400,
        message: "None of the configured lockdown channels still exist.",
      };

    const roleIds = roles.length
      ? roles.map(({ roleId }) => roleId)
      : [guild.roles.everyone.id];
    let updated = 0;
    let failed = 0;
    let noticesMissed = 0;
    let bypassed = 0;

    const editableTargets = [...targets.values()].filter(
      (channel) => "permissionOverwrites" in channel,
    );
    const denied = await authorizeTargets?.(editableTargets);
    if (denied) return { ok: false, status: 403, message: denied };
    let completed = 0;
    await onProgress?.(completed, editableTargets.length);
    await runConcurrent(editableTargets, 4, async (channel) => {
      const targetRoles = lock
        ? roleIds
        : [
            ...new Set(
              snapshots
                .filter((snapshot) => snapshot.channelId === channel.id)
                .map((snapshot) => snapshot.roleId),
            ),
          ];
      const postable =
        channel.type === ChannelType.GuildText ||
        channel.type === ChannelType.GuildAnnouncement;

      let changed = false;
      let channelFailed = false;
      for (const roleId of targetRoles) {
        const denied =
          channel.permissionOverwrites.cache
            .get(roleId)
            ?.deny.has(PermissionFlagsBits.SendMessages) ?? false;
        if (lock && denied) continue;
        try {
          const didChange = lock
            ? await applyLock(
                "lockdown",
                channel,
                roleId,
                `${moderator.tag}: ${reason}`,
              )
            : await restoreLock(
                "lockdown",
                channel,
                roleId,
                `${moderator.tag}: ${reason}`,
              );
          changed ||= didChange;
        } catch (error) {
          channelFailed = true;
          client.logger.warn(
            {
              err: error,
              guildId: guild.id,
              channelId: channel.id,
              roleId,
            },
            "Lockdown permission edit failed",
          );
        }
      }
      if (channelFailed) failed++;
      if (changed) {
        updated++;
        if (lock && hasSendAllowBypass(channel, targetRoles)) bypassed++;
        if (
          postable &&
          !(await announce(channel, lock, reasonInput ?? undefined))
        )
          noticesMissed++;
      }
      completed++;
      await onProgress?.(completed, editableTargets.length);
    });

    const remaining = await prisma.permissionLockSnapshot.count({
      where: { guildId: guild.id, kind: "lockdown" },
    });
    const active = remaining > 0;
    await prisma.lockdown.upsert({
      where: { guildId: guild.id },
      create: { guildId: guild.id, active },
      update: { active },
    });
    invalidateGuildData(guild);

    let caseNumber: number | null = null;
    if (updated > 0) {
      try {
        const record = await createCase({
          guildId: guild.id,
          type: lock ? "lockdown-on" : "lockdown-off",
          user: moderator,
          moderator,
          reason: `${lock ? "Enabled" : "Lifted"} server lockdown. ${reason} (${updated} channels changed${failed ? `, ${failed} failed` : ""}).`,
        });
        caseNumber = record.number;
      } catch (error) {
        client.logger.error(
          { err: error, guildId: guild.id, moderatorId: moderator.id },
          "Could not create lockdown moderation case",
        );
        return {
          ok: false,
          status: 503,
          message: `Lockdown changed ${updated} channels, but Samy could not record the moderation case.`,
        };
      }
    }

    return {
      ok: true,
      active,
      changed: updated > 0,
      updated,
      failed,
      noticesMissed,
      bypassed,
      caseNumber,
    };
  });
}
