import {
  DiscordAPIError,
  PermissionFlagsBits as P,
  type Guild,
} from "discord.js";
import type Client from "@/classes/Client";
import prisma from "@/libs/Prisma";
import type {
  AutoModActionAttempt,
  AutoModIncident,
  Prisma,
} from "@/libs/prisma/client";
import { createCaseInTransaction, notify } from "@/utils/moderation";
import { sendServerLog } from "@/libs/ServerLogging";
import { jailMember } from "@/utils/jailMember";
import { sendJailChannelInvokeMessage } from "@/utils/invokeResponses";
import { msToHuman } from "@/utils/duration";
import { fail, okay } from "@/api/http/private-response";
import { exemption } from "./evaluate";
import { readPolicy, strikeExpiry, strikeTotal } from "./config";
import {
  highestCrossed,
  observationMs,
  retentionMs,
  severe,
  severity,
  type Action,
  type Match,
  type NativeAction,
  type Step,
} from "./model";
import { actionProblem, protectedReason } from "./permissions";

type Observation = {
  guildId: string;
  userId: string;
  channelId: string | null;
  messageId: string | null;
  content: string | null;
  matches: Match[];
  native?: NativeAction;
};

const memberLock = (
  tx: Prisma.TransactionClient,
  guildId: string,
  userId: string,
) =>
  tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${`automod:${guildId}:${userId}`}))`;

const nativeSlot = (action: NativeAction) =>
  `discord:${action.ruleId}:${action.kind}`;

export async function observeIncident(input: Observation) {
  await prisma.$transaction(async (tx) => {
    await memberLock(tx, input.guildId, input.userId);
    const now = new Date();
    const recent = { gte: new Date(now.getTime() - observationMs) };
    let row = input.messageId
      ? await tx.autoModIncident.findUnique({
          where: {
            guildId_messageId: {
              guildId: input.guildId,
              messageId: input.messageId,
            },
          },
        })
      : null;
    // A missing message ID never identifies a standalone message by proximity alone.
    // The whole ambiguous group is kept as one observation of this member.
    if (!row && !input.messageId)
      row = await tx.autoModIncident.findFirst({
        where: {
          guildId: input.guildId,
          userId: input.userId,
          createdAt: recent,
          messageId: null,
        },
        orderBy: { createdAt: "desc" },
      });
    if (!row && input.messageId && input.content) {
      const candidate = await tx.autoModIncident.findFirst({
        where: {
          guildId: input.guildId,
          userId: input.userId,
          createdAt: recent,
          channelId: input.channelId,
          content: input.content,
          messageId: null,
          processedAt: null,
        },
      });
      // Discord blocked events represent a message that never existed.
      if (
        candidate &&
        !(candidate.native as NativeAction[]).some(
          (action) => action.kind === "block",
        )
      )
        row = candidate;
    }
    const matches = new Map(
      ((row?.matches as Match[]) ?? []).map((match) => [match.ruleId, match]),
    );
    let newMatch = false;
    for (const match of input.matches) {
      const old = matches.get(match.ruleId);
      if (
        !old ||
        match.weight > old.weight ||
        (match.revision ?? 0) > (old.revision ?? 0)
      ) {
        newMatch = true;
        matches.set(match.ruleId, {
          ...match,
          weight: Math.max(old?.weight ?? 0, match.weight),
        });
      }
    }
    const native = new Map(
      ((row?.native as NativeAction[]) ?? []).map((action) => [
        nativeSlot(action),
        action,
      ]),
    );
    if (input.native) native.set(nativeSlot(input.native), input.native);
    const evidence = new Set((row?.evidence as string[]) ?? []);
    if (row?.content != null) evidence.add(row.content);
    if (input.content != null) evidence.add(input.content);
    const data = {
      evidence: [...evidence],
      matches: [...matches.values()],
      native: [...native.values()],
      content: input.content ?? row?.content ?? null,
    };
    const incident = row
      ? await tx.autoModIncident.update({
          where: { id: row.id },
          data: {
            ...data,
            messageId: row.messageId ?? input.messageId,
            ...(newMatch && input.messageId && row.processedAt
              ? {
                  processedAt: null,
                  dueAt: new Date(now.getTime() + observationMs),
                }
              : {}),
          },
        })
      : await tx.autoModIncident.create({
          data: {
            ...data,
            guildId: input.guildId,
            userId: input.userId,
            channelId: input.channelId,
            messageId: input.messageId,
            dueAt: new Date(now.getTime() + observationMs),
          },
        });
    if (input.native)
      await tx.autoModActionAttempt.upsert({
        where: {
          incidentId_slot: {
            incidentId: incident.id,
            slot: nativeSlot(input.native),
          },
        },
        create: {
          incidentId: incident.id,
          slot: nativeSlot(input.native),
          action: input.native.kind,
          status: "completed",
          payload: input.native,
        },
        update: {},
      });
  });
}

type Payload = { action?: Action; step?: Step; ruleIds?: string[] };

async function prepare(guild: Guild, incident: AutoModIncident) {
  return prisma.$transaction(async (tx) => {
    await memberLock(tx, incident.guildId, incident.userId);
    const row = await tx.autoModIncident.findUnique({
      where: { id: incident.id },
    });
    if (!row || row.processedAt) return;
    // Process this member's observations in order even when multiple workers are active.
    const older = await tx.autoModIncident.findFirst({
      where: {
        guildId: row.guildId,
        userId: row.userId,
        processedAt: null,
        OR: [
          { createdAt: { lt: row.createdAt } },
          { createdAt: row.createdAt, id: { lt: row.id } },
        ],
      },
      select: { id: true },
    });
    if (older) return;
    const policy = await tx.autoModConfig.findUnique({
      where: { guildId: guild.id },
    });
    const now = new Date();
    const native = row.native as NativeAction[];
    const savedStrike = await tx.autoModStrike.findUnique({
      where: { incidentId: row.id },
    });
    const matches =
      policy?.enabled === false
        ? []
        : (row.matches as Match[]).filter(
            (match) => match.engine !== "external",
          );
    const actions = matches.map((match) => match.action);
    const weight = Math.max(0, ...matches.map((match) => match.weight));
    const available = await tx.autoModStrike.aggregate({
      where: {
        guildId: row.guildId,
        userId: row.userId,
        expiresAt: { gt: now },
        reversedAt: null,
      },
      _sum: { weight: true },
    });
    const before = available._sum.weight ?? 0;
    const expiresAt =
      savedStrike?.expiresAt ??
      strikeExpiry(row.createdAt, policy?.expiryDays ?? 30);
    const increase =
      expiresAt > now && !savedStrike?.reversedAt
        ? Math.max(0, weight - (savedStrike?.weight ?? 0))
        : 0;
    const step = increase
      ? highestCrossed(
          (policy?.steps as Step[]) ?? [],
          before,
          before + increase,
          !row.messageId,
        )
      : undefined;
    if (increase)
      await tx.autoModStrike.upsert({
        where: { incidentId: row.id },
        create: {
          incidentId: row.id,
          guildId: row.guildId,
          userId: row.userId,
          weight,
          expiresAt,
        },
        update: { weight },
      });
    const requests: Prisma.AutoModActionAttemptCreateManyInput[] = [];
    const add = (slot: string, action: string, payload: Payload = {}) =>
      requests.push({ incidentId: row.id, slot, action, payload });
    const timeout = native.find((action) => action.kind === "timeout");
    const blocked = native.some((action) => action.kind === "block");
    const deletes = matches
      .filter((match) => match.action.kind === "delete")
      .map((match) => match.ruleId);
    if (!blocked && row.messageId && deletes.length)
      add("delete", "delete", {
        action: { kind: "delete", dm: false },
        ruleIds: deletes,
      });
    const selected = matches
      .filter(
        ({ action }) =>
          action.kind !== "delete" &&
          action.kind !== "log" &&
          (!severe(action) || row.messageId),
      )
      .sort(
        (a, b) =>
          severity[b.action.kind] - severity[a.action.kind] ||
          (b.action.seconds ?? 0) - (a.action.seconds ?? 0),
      )[0];
    const member = step?.action ?? selected?.action;
    if (!timeout && member && member.kind !== "log")
      add("member", member.kind, {
        action: member,
        step,
        ruleIds: step ? undefined : selected && [selected.ruleId],
      });
    if (actions.some((action) => action.dm) || step?.action.dm) add("dm", "dm");
    add("log", "log");
    await tx.autoModActionAttempt.createMany({
      data: requests,
      skipDuplicates: true,
    });
    await tx.autoModIncident.update({
      where: { id: row.id },
      data: { processedAt: now },
    });
  });
}

function errorMessage(error: unknown) {
  if (error instanceof DiscordAPIError)
    return `Discord rejected the action (code ${error.code})`;
  if (error instanceof ActionError) return error.message;
  return "The action failed before completion could be confirmed";
}
class ActionError extends Error {}

async function liveTarget(
  guild: Guild,
  row: AutoModIncident,
  payload: Payload,
) {
  const member = await guild.members.fetch({ user: row.userId, force: true });
  const policy = await readPolicy(guild.id);
  if (!policy.config.enabled) throw new ActionError("AutoMod was disabled");
  const channel = row.channelId
    ? await guild.channels.fetch(row.channelId).catch(() => null)
    : null;
  const subject = {
    userId: row.userId,
    roleIds: [...member.roles.cache.keys()],
    channelId: row.channelId ?? undefined,
    parentId: channel?.isThread() ? channel.parentId : null,
    protectedReason: protectedReason(guild, member),
  };
  if (exemption(subject, policy.exemptions))
    throw new ActionError("Member or channel is now exempt");
  const matched = (row.matches as Match[]).filter(
    (match) =>
      match.engine !== "external" &&
      (!payload.ruleIds || payload.ruleIds.includes(match.ruleId)),
  );
  const eligible = matched.some((match) =>
    policy.rules.some(
      (rule) =>
        rule.id === match.ruleId &&
        rule.revision === match.revision &&
        rule.definition.enabled &&
        !exemption(subject, rule.exceptions),
    ),
  );
  if (!eligible)
    throw new ActionError("The matching rules have changed or no longer apply");
  if (
    payload.step &&
    !policy.config.steps.some(
      (step) =>
        step.id === payload.step?.id &&
        step.threshold === payload.step?.threshold &&
        JSON.stringify(step.action) === JSON.stringify(payload.step?.action) &&
        step.approvedAt === payload.step?.approvedAt,
    )
  )
    throw new ActionError("The escalation step has changed");
  if (payload.step) {
    const trigger = await prisma.autoModStrike.findUnique({
      where: { incidentId: row.id },
    });
    if (
      !trigger ||
      trigger.reversedAt ||
      trigger.expiresAt <= new Date() ||
      (await strikeTotal(row.guildId, row.userId)) < payload.step.threshold
    )
      throw new ActionError("The strike threshold is no longer active");
  }
  return { member, channel };
}

const reason = "AutoMod rule matched";

async function applyAction(
  guild: Guild,
  row: AutoModIncident,
  payload: Payload,
) {
  const action = payload.action!;
  const { member, channel } = await liveTarget(guild, row, payload);
  const problem = await actionProblem(guild, action);
  if (problem) throw new ActionError(problem);
  const me = guild.members.me!;
  switch (action.kind) {
    case "delete":
      if (
        !row.messageId ||
        !channel?.isTextBased() ||
        !channel.permissionsFor(me).has(P.ManageMessages)
      )
        throw new ActionError("Samy cannot delete messages in this channel");
      if ((row.native as NativeAction[]).some((item) => item.kind === "block"))
        throw new ActionError("Discord already blocked the message");
      await channel.messages.delete(row.messageId);
      break;
    case "warn":
      break; // The warning is inserted atomically with the case and attempt.
    case "timeout":
      if (!member.moderatable)
        throw new ActionError("Samy cannot time out this member");
      if (
        (member.communicationDisabledUntilTimestamp ?? 0) <
        Date.now() + action.seconds! * 1000 - 1000
      )
        await member.timeout(action.seconds! * 1000, reason);
      break;
    case "kick":
      if (!row.messageId || !payload.step?.approvedBy || !member.kickable)
        throw new ActionError(
          "Kick requires an identifiable message, approval, and a kickable member",
        );
      await member.kick(reason);
      break;
    case "ban":
      if (!row.messageId || !payload.step?.approvedBy || !member.bannable)
        throw new ActionError(
          "Ban requires an identifiable message, approval, and a bannable member",
        );
      await member.ban({ reason });
      break;
    case "jail": {
      if (!row.messageId || !payload.step?.approvedBy || !member.manageable)
        throw new ActionError(
          "Jail requires an identifiable message, approval, and an assignable member",
        );
      const config = await prisma.moderationConfig.findUniqueOrThrow({
        where: { guildId: guild.id },
      });
      const role = config.jailRoleId
        ? await guild.roles.fetch(config.jailRoleId)
        : null;
      if (!role?.editable || !config.jailChannelId)
        throw new ActionError("The jail setup is unavailable");
      await jailMember(member, role, config.jailChannelId, reason, null);
      break;
    }
  }
}

async function ensureCase(
  tx: Prisma.TransactionClient,
  guild: Guild,
  row: AutoModIncident,
  type: string,
  seconds?: number,
) {
  const current = await tx.autoModIncident.findUniqueOrThrow({
    where: { id: row.id },
  });
  if (current.caseNumber !== null) {
    if (current.caseId && !type.startsWith("automod"))
      await tx.moderationCase.updateMany({
        where: {
          id: current.caseId,
          type: { in: ["automod", "automod_delete"] },
        },
        data: {
          type,
          durationMs: seconds ? BigInt(seconds * 1000) : null,
          expiresAt: seconds ? new Date(Date.now() + seconds * 1000) : null,
        },
      });
    return current.caseNumber;
  }
  const record = await createCaseInTransaction(tx, {
    guildId: guild.id,
    type,
    moderator: guild.client.user!,
    user: row.userId,
    reason,
    durationMs: seconds ? seconds * 1000 : null,
    expiresAt: seconds ? new Date(Date.now() + seconds * 1000) : null,
  });
  await tx.autoModIncident.update({
    where: { id: row.id },
    data: { caseId: record.id, caseNumber: record.number },
  });
  return record.number;
}

async function finishAction(
  guild: Guild,
  row: AutoModIncident,
  attempt: AutoModActionAttempt,
  payload: Payload,
) {
  await prisma.$transaction(async (tx) => {
    await memberLock(tx, row.guildId, row.userId);
    if (attempt.slot === "member") {
      const type = attempt.action === "timeout" ? "mute" : attempt.action;
      await ensureCase(tx, guild, row, type, payload.action?.seconds);
      if (attempt.action === "warn")
        await tx.warning.create({
          data: {
            guildId: guild.id,
            userId: row.userId,
            moderatorId: guild.client.user!.id,
            reason,
          },
        });
    }
    await tx.autoModActionAttempt.update({
      where: { incidentId_slot: { incidentId: row.id, slot: attempt.slot } },
      data: { status: "completed" },
    });
  });
}

async function caseAndSummary(guild: Guild, row: AutoModIncident) {
  return prisma.$transaction(async (tx) => {
    await memberLock(tx, row.guildId, row.userId);
    const attempts = await tx.autoModActionAttempt.findMany({
      where: { incidentId: row.id },
    });
    const done = attempts.filter(
      (item) =>
        item.status === "completed" && !["dm", "log"].includes(item.slot),
    );
    const timeout = done.find((item) => item.action === "timeout");
    const type = timeout
      ? "mute"
      : done.some((item) => item.action === "delete")
        ? "automod_delete"
        : "automod";
    const number = await ensureCase(
      tx,
      guild,
      row,
      type,
      (timeout?.payload as NativeAction | undefined)?.seconds,
    );
    return {
      attempts,
      number,
      summary:
        done
          .map((item) =>
            item.slot.startsWith("discord:")
              ? `Discord ${item.action}`
              : item.action,
          )
          .join(", ") || "Logged",
    };
  });
}

async function runAttempt(
  client: Client,
  guild: Guild,
  row: AutoModIncident,
  attempt: AutoModActionAttempt,
) {
  const where = { incidentId: row.id, slot: attempt.slot };
  const claim = await prisma.autoModActionAttempt.updateMany({
    where: { ...where, status: "pending" },
    data: { status: "running" },
  });
  if (!claim.count) return false;
  const payload = attempt.payload as Payload;
  let performed = false;
  try {
    if (attempt.slot === "log") {
      const { number, summary, attempts } = await caseAndSummary(guild, row);
      const website = (
        process.env.WEBSITE_URL ?? "https://samy.zoomhub.xyz"
      ).replace(/\/$/, "");
      const failureCount = attempts.filter(
        (item) => item.status === "failed" || item.status === "uncertain",
      ).length;
      await sendServerLog(
        client,
        guild,
        {
          category: "moderation",
          action: "update",
          title: "AutoMod incident",
          targetId: row.userId,
          channelId: row.channelId ?? undefined,
          description: `[Case #${number}](${website}/dashboard/${guild.id}/cases?q=%23${number}) · ${summary}${failureCount ? ` · ${failureCount} action failures` : ""}`,
        },
        { reportFailure: true },
      );
    } else if (attempt.slot === "dm") {
      const { attempts, number } = await caseAndSummary(guild, row);
      const done = attempts.find(
        (item) =>
          (item.slot === "member" || item.action === "timeout") &&
          item.status === "completed",
      );
      const action =
        done?.action === "warn"
          ? "warning"
          : (done?.action ?? "AutoMod notice");
      const seconds =
        (done?.payload as Payload | undefined)?.action?.seconds ??
        (done?.payload as NativeAction | undefined)?.seconds;
      const config = await prisma.autoModConfig.findUnique({
        where: { guildId: guild.id },
      });
      if (config?.enabled === false)
        throw new ActionError("AutoMod was disabled");
      // A kicked or banned member may no longer be fetchable as a guild member.
      if (!done) await liveTarget(guild, row, payload);
      await notify(
        await client.users.fetch(row.userId),
        guild,
        action,
        reason,
        number,
        seconds ? msToHuman(seconds * 1000) : undefined,
        {
          type: done?.action === "warn" ? "warn" : "automod",
          reportFailure: true,
        },
      );
    } else {
      const current = await prisma.autoModIncident.findUniqueOrThrow({
        where: { id: row.id },
      });
      if (
        attempt.slot === "member" &&
        (current.native as NativeAction[]).some(
          (action) => action.kind === "timeout",
        )
      )
        throw new ActionError("Discord already timed out the member");
      await applyAction(guild, current, payload);
    }
    performed = true;
    await finishAction(guild, row, attempt, payload);
    if (attempt.action === "jail") {
      const config = await prisma.moderationConfig.findUnique({
        where: { guildId: guild.id },
      });
      const recorded = await prisma.autoModIncident.findUnique({
        where: { id: row.id },
      });
      if (config?.jailChannelId && recorded?.caseNumber)
        await client.users
          .fetch(row.userId)
          .then((user) =>
            sendJailChannelInvokeMessage(client, guild, config.jailChannelId!, {
              user,
              reason,
              caseNumber: recorded.caseNumber,
              action: "jail",
            }),
          )
          .catch(() => null);
    }
  } catch (error) {
    await prisma.autoModActionAttempt.updateMany({
      where: { ...where, status: "running" },
      data: {
        status:
          performed ||
          (error instanceof DiscordAPIError
            ? error.status >= 500
            : !(error instanceof ActionError))
            ? "uncertain"
            : "failed",
        detail: errorMessage(error),
      },
    });
  }
  return true;
}

export async function processIncidents(client: Client, guildIds: string[]) {
  const pending = await prisma.autoModIncident.findMany({
    where: {
      guildId: { in: guildIds },
      dueAt: { lte: new Date() },
      processedAt: null,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 100,
  });
  for (const row of pending) {
    const guild = client.guilds.cache.get(row.guildId);
    if (guild?.available) await prepare(guild, row);
  }
  const actionable = await prisma.autoModIncident.findMany({
    where: {
      guildId: { in: guildIds },
      processedAt: { not: null },
      attempts: { some: { status: "pending" } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 100,
    include: { attempts: true },
  });
  for (const row of actionable) {
    const guild = client.guilds.cache.get(row.guildId);
    if (!guild?.available) continue;
    const order = ["delete", "member", "dm", "log"];
    for (const slot of order) {
      if (
        row.attempts.some(
          (attempt) =>
            attempt.status === "running" &&
            order.indexOf(attempt.slot) < order.indexOf(slot),
        )
      )
        break;
      const attempt = row.attempts.find(
        (item) => item.slot === slot && item.status === "pending",
      );
      if (attempt && !(await runAttempt(client, guild, row, attempt))) break;
    }
  }
}

export async function purgeIncidents() {
  const now = Date.now();
  await prisma.autoModActionAttempt.updateMany({
    where: {
      status: "running",
      updatedAt: { lt: new Date(now - 10 * 60_000) },
    },
    data: {
      status: "uncertain",
      detail: "The worker stopped before recording the action result",
    },
  });
  await prisma.autoModIncident.deleteMany({
    where: { createdAt: { lte: new Date(now - retentionMs) } },
  });
}

export async function listIncidents(guildId: string, cursor?: string) {
  const rows = await prisma.autoModIncident.findMany({
    where: { guildId, createdAt: { gt: new Date(Date.now() - retentionMs) } },
    include: { strike: true, attempts: { orderBy: { slot: "asc" } } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    cursor: cursor ? { id: cursor, guildId } : undefined,
    skip: cursor ? 1 : 0,
    take: 26,
  });
  return {
    rows: rows.slice(0, 25),
    next: rows.length === 26 ? rows[24]?.id : null,
  };
}

export async function reverseStrike(
  guildId: string,
  incidentId: string,
  actorId: string,
  reason: string,
) {
  return prisma.$transaction(async (tx) => {
    const incident = await tx.autoModIncident.findFirst({
      where: { guildId, id: incidentId },
    });
    if (!incident) return fail(404, "Incident not found");
    await memberLock(tx, guildId, incident.userId);
    const result = await tx.autoModStrike.updateMany({
      where: { guildId, incidentId, reversedAt: null },
      data: {
        reversedAt: new Date(),
        reversedBy: actorId,
        reversalReason: reason,
      },
    });
    return result.count
      ? okay({ reversed: true })
      : fail(409, "This strike is missing or already reversed");
  });
}
