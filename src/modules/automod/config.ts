import {
  PermissionFlagsBits as P,
  type Guild,
  type GuildMember,
} from "discord.js";
import { z } from "zod";
import prisma from "@/libs/Prisma";
import type { Prisma } from "@/libs/prisma/client";
import { fail, okay, type Body } from "@/api/http/private-response";
import { evaluate, exemption } from "./evaluate";
import {
  dayMs,
  emptyExceptions,
  escalation,
  exceptions,
  highestCrossed,
  maxRules,
  rule,
  sample,
  severe,
  snowflake,
  type Exceptions,
  type Rule,
  type Step,
} from "./model";
import {
  AutoModError,
  exceptionsFor,
  importedRule,
  nativeBody,
  nativeDiscovery,
  nativeLimits,
  nativeList,
  nativeLock,
  reconcileNative,
  triggers,
  type NativeKind,
} from "./native";
import { actionProblem, protectedReason } from "./permissions";

const defaults = {
  enabled: true,
  revision: 0,
  expiryDays: 30,
  steps: [] as Step[],
};
const revision = z.number().int().nonnegative();
const ruleId = z.uuid();
const withRevision = { revision };
const activation = z.object({
  id: ruleId,
  ruleRevision: revision,
  enabled: z.boolean(),
});
const change = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("module"),
    enabled: z.boolean(),
    ...withRevision,
  }),
  z.object({
    operation: z.literal("save"),
    id: ruleId.optional(),
    ruleRevision: revision.optional(),
    rule,
    exceptions,
    ...withRevision,
  }),
  z.object({
    operation: z.literal("toggle"),
    ...activation.shape,
    ...withRevision,
  }),
  z.object({
    operation: z.literal("toggle-many"),
    rules: z.array(activation).min(1).max(maxRules),
    ...withRevision,
  }),
  z.object({
    operation: z.literal("remove"),
    id: ruleId,
    ruleRevision: revision,
    ...withRevision,
  }),
  z.object({
    operation: z.literal("adopt"),
    discordId: snowflake,
    ...withRevision,
  }),
  z.object({ operation: z.literal("exceptions"), exceptions, ...withRevision }),
  z.object({
    operation: z.literal("exempt"),
    group: z.enum(["users", "roles", "channels"]),
    targetId: snowflake,
    remove: z.boolean(),
    ...withRevision,
  }),
  z.object({
    operation: z.literal("steps"),
    expiryDays: z.number().int().min(1).max(90),
    steps: z.array(escalation).max(25),
    ...withRevision,
  }),
  z.object({ operation: z.literal("approve"), id: ruleId, ...withRevision }),
  z.object({ operation: z.literal("sync") }),
]);

export async function readPolicy(guildId: string) {
  const [config, rules, rows] = await Promise.all([
    prisma.autoModConfig.findUnique({ where: { guildId } }),
    prisma.autoModRule.findMany({
      where: { guildId, deleted: false },
      include: { native: true },
      orderBy: { id: "asc" },
    }),
    prisma.autoModException.findMany({ where: { guildId } }),
  ]);
  return {
    config: config ? { ...config, steps: config.steps as Step[] } : defaults,
    exemptions: exceptionsFor(rows),
    rules: rules.map((row) => ({
      ...row,
      definition: row.definition as Rule,
      exceptions: exceptionsFor(rows, row.id),
    })),
  };
}

function slots(guildId: string) {
  const discovered = nativeDiscovery(guildId);
  return Object.fromEntries(
    Object.entries(nativeLimits).map(([kind, max]) => [
      kind,
      {
        max,
        remaining:
          discovered?.state === "synced"
            ? max -
              discovered.rules.filter(
                (row) => row.trigger_type === triggers[kind as NativeKind],
              ).length
            : null,
      },
    ]),
  );
}

export async function configuration(guild: Guild, member: GuildMember) {
  if (!nativeDiscovery(guild.id))
    await nativeLock(guild, () => reconcileNative(guild));
  const [policy, ownership] = await Promise.all([
    readPolicy(guild.id),
    prisma.autoModNativeRule.findMany({ where: { guildId: guild.id } }),
  ]);
  const discovery = nativeDiscovery(guild.id);
  const owned = new Set(ownership.map((item) => item.discordId));
  return {
    revision: policy.config.revision,
    maxRules,
    enabled: policy.config.enabled,
    expiryDays: policy.config.expiryDays,
    steps: policy.config.steps,
    exemptions: policy.exemptions,
    rules: policy.rules.map(
      ({ id, revision, definition, exceptions, native }) => ({
        id,
        revision,
        definition,
        exceptions,
        native: native && {
          discordId: native.discordId,
          adopted: native.adopted,
          state: native.state,
          error: native.error,
        },
      }),
    ),
    external: (discovery?.rules ?? []).filter((row) => !owned.has(row.id)),
    syncIssues: ownership
      .filter(
        (row) =>
          !policy.rules.some((rule) => rule.id === row.ruleId) && row.error,
      )
      .map((row) => ({ id: row.ruleId, state: row.state, error: row.error })),
    discovery: { state: discovery?.state, error: discovery?.error },
    slots: slots(guild.id),
    nativeActions: {
      block: true,
      timeout: guild.members.me?.permissions.has(P.ModerateMembers) ?? false,
    },
    canReview: member.permissions.has(P.ModerateMembers),
    isAdmin: member.permissions.has(P.Administrator),
  };
}

function validateExceptions(guild: Guild, list: Exceptions) {
  if (list.roles.some((id) => !guild.roles.cache.has(id)))
    throw new AutoModError("Choose roles from this server");
  if (list.channels.some((id) => !guild.channels.cache.has(id)))
    throw new AutoModError("Choose channels from this server");
}

async function saveExceptions(
  tx: Prisma.TransactionClient,
  guildId: string,
  id: string,
  list: Exceptions,
) {
  await tx.autoModException.deleteMany({ where: { guildId, ruleId: id } });
  const data = Object.entries(list).flatMap(([kind, values]) =>
    [...new Set(values)].map((targetId) => ({
      guildId,
      ruleId: id,
      kind,
      targetId,
    })),
  );
  if (data.length) await tx.autoModException.createMany({ data });
}

async function validateEnabled(
  guild: Guild,
  definition: Rule,
  global: Exceptions,
  local: Exceptions,
) {
  const error = await actionProblem(guild, definition.action);
  if (error) throw new AutoModError(error);
  return definition.engine === "discord"
    ? nativeBody(guild, definition, global, local)
    : null;
}

export async function changeConfiguration(
  guild: Guild,
  member: GuildMember,
  body: Body,
) {
  if (!member.permissions.has(P.ManageGuild))
    return fail(403, "Manage Server permission is required");
  const parsed = change.safeParse(body);
  if (!parsed.success)
    return fail(
      400,
      parsed.error.issues
        .map((issue) => `${issue.path.join(".")} ${issue.message}`.trim())
        .join(". "),
    );
  const input = parsed.data;
  return nativeLock(guild, async () => {
    try {
      if (input.operation === "sync") {
        await reconcileNative(guild);
        return okay(await configuration(guild, member));
      }
      const policy = await readPolicy(guild.id);
      if (policy.config.revision !== input.revision)
        return fail(409, "AutoMod settings changed. Reload before saving.");
      if (
        (input.operation === "adopt" || input.operation === "approve") &&
        !member.permissions.has(P.Administrator)
      )
        return fail(403, "Administrator permission is required");
      const existing =
        "id" in input
          ? policy.rules.find((row) => row.id === input.id)
          : undefined;
      if (
        input.operation === "remove" ||
        (input.operation === "save" && input.id)
      ) {
        if (!existing) return fail(404, "AutoMod rule not found");
        if ("ruleRevision" in input && input.ruleRevision !== existing.revision)
          return fail(409, "This rule changed. Reload before saving.");
      }
      const toggles =
        input.operation === "toggle-many"
          ? input.rules
          : input.operation === "toggle"
            ? [input]
            : [];
      if (new Set(toggles.map(({ id }) => id)).size !== toggles.length)
        return fail(400, "Change each rule once per save.");
      const activations = [];
      for (const toggle of toggles) {
        const row = policy.rules.find(({ id }) => id === toggle.id);
        if (!row) return fail(404, "AutoMod rule not found");
        if (row.revision !== toggle.ruleRevision)
          return fail(
            409,
            `“${row.definition.name}” changed. Reload before saving.`,
          );
        activations.push({
          existing: row,
          definition: { ...row.definition, enabled: toggle.enabled },
          exceptions: undefined,
          discordId: undefined,
        });
      }
      let definition = input.operation === "save" ? input.rule : null;
      let local =
        input.operation === "save"
          ? input.exceptions
          : (existing?.exceptions ?? emptyExceptions);
      let discordId: string | undefined;
      let global: Exceptions | undefined;
      if (input.operation === "exceptions") global = input.exceptions;
      if (input.operation === "exempt") {
        const { group, remove, targetId } = input;
        global = {
          ...policy.exemptions,
          [group]: remove
            ? policy.exemptions[group].filter((id) => id !== targetId)
            : [...new Set([...policy.exemptions[group], targetId])],
        };
      }
      if (global) {
        if (Object.values(global).some((values) => values.length > 100))
          throw new AutoModError(
            "Each exemption list supports up to 100 entries",
          );
        validateExceptions(guild, global);
        for (const row of policy.rules)
          if (row.definition.enabled && row.definition.engine === "discord")
            nativeBody(guild, row.definition, global, row.exceptions);
      }
      if (input.operation === "adopt") {
        const remote = (await nativeList(guild)).find(
          (row) => row.id === input.discordId,
        );
        if (!remote) return fail(404, "Discord rule not found");
        if (policy.rules.some((row) => row.native?.discordId === remote.id))
          return fail(409, "This rule is already managed by Samy");
        definition = importedRule(remote);
        local = {
          users: [],
          roles: [...remote.exempt_roles],
          channels: [...remote.exempt_channels],
        };
        discordId = remote.id;
      }
      if (input.operation === "save") validateExceptions(guild, local);
      const updates = definition
        ? [
            ...activations,
            { existing, definition, exceptions: local, discordId },
          ]
        : activations;
      const nativeActivations = [];
      for (const update of updates) {
        if (!update.definition.enabled) continue;
        try {
          const native = await validateEnabled(
            guild,
            update.definition,
            policy.exemptions,
            update.exceptions ?? update.existing?.exceptions ?? emptyExceptions,
          );
          if (native)
            nativeActivations.push({
              id: update.existing?.native?.discordId,
              kind: update.definition.detector.kind as NativeKind,
              name: update.definition.name,
              trigger: native.trigger_type,
            });
        } catch (error) {
          if (
            error instanceof AutoModError &&
            input.operation === "toggle-many"
          )
            throw new AutoModError(
              `Check “${update.definition.name}”. ${error.message}`,
              error.state,
            );
          throw error;
        }
      }
      if (nativeActivations.length) {
        const remote = await nativeList(guild);
        const reserved = new Map<NativeKind, number>();
        for (const activation of nativeActivations) {
          if (
            remote.some(
              (row) =>
                row.id === activation.id &&
                row.trigger_type === activation.trigger,
            )
          )
            continue;
          const count =
            reserved.get(activation.kind) ??
            remote.filter((row) => row.trigger_type === activation.trigger)
              .length;
          if (count >= nativeLimits[activation.kind])
            return fail(
              409,
              `Discord has no available slot for “${activation.name}”.`,
            );
          reserved.set(activation.kind, count + 1);
        }
      }
      if (input.operation === "module" && input.enabled) {
        for (const row of policy.rules)
          if (row.definition.enabled)
            await validateEnabled(
              guild,
              row.definition,
              policy.exemptions,
              row.exceptions,
            );
      }
      let steps: Step[] | undefined;
      if (input.operation === "steps") {
        if (
          new Set(input.steps.map((step) => step.id)).size !==
            input.steps.length ||
          new Set(input.steps.map((step) => step.threshold)).size !==
            input.steps.length ||
          input.steps.some((step) => step.action.kind === "delete")
        )
          return fail(
            400,
            "Each escalation step needs a distinct threshold and a member action",
          );
        steps = [];
        for (const step of input.steps.sort(
          (a, b) => a.threshold - b.threshold,
        )) {
          const old = policy.config.steps.find(
            (item) =>
              item.id === step.id &&
              item.threshold === step.threshold &&
              JSON.stringify(item.action) === JSON.stringify(step.action),
          );
          if (!severe(step.action) || old?.approvedBy) {
            const error = await actionProblem(guild, step.action);
            if (error) return fail(400, error);
          }
          steps.push(old ?? step);
        }
      }
      if (input.operation === "approve") {
        const target = policy.config.steps.find((step) => step.id === input.id);
        if (!target || !severe(target.action))
          return fail(404, "Approval step not found");
        const error = await actionProblem(guild, target.action);
        if (error) return fail(400, error);
        steps = policy.config.steps.map((step) =>
          step.id === input.id
            ? {
                ...step,
                approvedBy: member.id,
                approvedAt: new Date().toISOString(),
              }
            : step,
        );
      }
      if (definition && !existing && policy.rules.length >= maxRules)
        return fail(400, `This server has reached the ${maxRules}-rule limit`);
      const saved = await prisma.$transaction(async (tx) => {
        await tx.autoModConfig.upsert({
          where: { guildId: guild.id },
          create: { guildId: guild.id },
          update: {},
        });
        const update = await tx.autoModConfig.updateMany({
          where: { guildId: guild.id, revision: input.revision },
          data: {
            revision: { increment: 1 },
            enabled: input.operation === "module" ? input.enabled : undefined,
            expiryDays:
              input.operation === "steps" ? input.expiryDays : undefined,
            steps,
          },
        });
        if (!update.count) return false;
        if (global) await saveExceptions(tx, guild.id, "", global);
        if (input.operation === "remove" && existing) {
          const row = await tx.autoModRule.update({
            where: { id: existing.id },
            data: { deleted: true, revision: { increment: 1 } },
          });
          await tx.autoModRuleRevision.create({
            data: {
              ruleId: row.id,
              revision: row.revision,
              definition: { ...existing.definition, deleted: true },
              actorId: member.id,
            },
          });
          await saveExceptions(tx, guild.id, row.id, emptyExceptions);
        }
        for (const { existing, definition, exceptions, discordId } of updates) {
          const row = existing
            ? await tx.autoModRule.update({
                where: { id: existing.id },
                data: { definition, revision: { increment: 1 } },
              })
            : await tx.autoModRule.create({
                data: { guildId: guild.id, definition },
              });
          await tx.autoModRuleRevision.create({
            data: {
              ruleId: row.id,
              revision: row.revision,
              definition,
              actorId: member.id,
            },
          });
          if (exceptions)
            await saveExceptions(tx, guild.id, row.id, exceptions);
          if (definition.engine === "discord")
            await tx.autoModNativeRule.upsert({
              where: { ruleId: row.id },
              create: {
                ruleId: row.id,
                guildId: guild.id,
                discordId,
                adopted: Boolean(discordId),
              },
              update: { state: "pending", error: null },
            });
        }
        const touchesDiscord =
          global ||
          input.operation === "module" ||
          input.operation === "remove" ||
          updates.length > 0;
        if (touchesDiscord)
          await tx.autoModNativeRule.updateMany({
            where: { guildId: guild.id },
            data: { state: "pending", error: null },
          });
        return true;
      });
      if (!saved)
        return fail(409, "AutoMod settings changed. Reload before saving.");
      await reconcileNative(guild);
      return okay(await configuration(guild, member));
    } catch (error) {
      if (error instanceof AutoModError)
        return fail(
          error.state === "permission-blocked" ? 403 : 400,
          error.message,
        );
      throw error;
    }
  });
}

const testInput = z.object({
  rule,
  exceptions,
  sample,
  ruleId: ruleId.optional(),
});
export async function testRule(guild: Guild, actor: GuildMember, body: Body) {
  const parsed = testInput.safeParse(body);
  if (!parsed.success)
    return fail(
      400,
      parsed.error.issues
        .map((issue) => `${issue.path.join(".")} ${issue.message}`.trim())
        .join(". "),
    );
  const { rule, exceptions, sample, ruleId } = parsed.data;
  const policy = await readPolicy(guild.id);
  const now = Date.now();
  const member = sample.userId
    ? await guild.members
        .fetch({ user: sample.userId, force: true })
        .catch(() => null)
    : null;
  if (sample.userId && !member)
    return fail(400, "Choose a member of this server");
  const channel = sample.channelId
    ? await guild.channels.fetch(sample.channelId).catch(() => null)
    : null;
  if (sample.channelId && !channel)
    return fail(400, "Choose a channel from this server");
  const exempt = exemption(
    {
      userId: sample.userId,
      roleIds: member ? [...member.roles.cache.keys()] : [],
      channelId: sample.channelId,
      parentId: channel?.isThread() ? channel.parentId : null,
      protectedReason: member ? protectedReason(guild, member) : undefined,
    },
    policy.exemptions,
    exceptions,
  );
  let nativeWarning: string | undefined;
  if (rule.engine === "discord") {
    try {
      nativeBody(guild, rule, policy.exemptions, exceptions);
    } catch (error) {
      if (error instanceof AutoModError) nativeWarning = error.message;
      else throw error;
    }
  }
  const proprietary =
    ["discordSpam", "preset"].includes(rule.detector.kind) ||
    (rule.detector.kind === "mentionSpam" && rule.detector.raidProtection);
  const reason = evaluate(
    rule.detector,
    {
      ...sample,
      id: "sample",
      at: now,
      channelId: sample.channelId ?? "",
    },
    sample.previous.map((entry, i) => ({
      id: String(i),
      at: now - entry.secondsAgo * 1000,
      content: entry.content,
      channelId: sample.channelId ?? "",
    })),
  );
  const activeWeight =
    sample.userId && actor.permissions.has(P.ModerateMembers)
      ? await strikeTotal(guild.id, sample.userId)
      : null;
  const weight = reason && !exempt ? rule.weight : 0;
  const before = activeWeight ?? 0;
  const blocked = rule.engine === "discord" && Boolean(rule.native?.block);
  const step = highestCrossed(
    policy.config.steps,
    before,
    before + weight,
    blocked,
  );
  const actions: string[] = [];
  if (reason && !exempt) {
    if (rule.engine === "discord" && rule.native?.block)
      actions.push("Discord blocks the message");
    if (rule.engine === "discord" && rule.native?.timeoutSeconds)
      actions.push("Discord times out the member");
    const action = step?.action ?? rule.action;
    if (rule.engine !== "discord" || !rule.native?.timeoutSeconds) {
      if (blocked && severe(action))
        actions.push(
          "Samy needs an identifiable message for kick, ban, or jail",
        );
      else if (action.kind !== "delete" || !blocked)
        actions.push(`Samy: ${action.kind}`);
    }
    if (rule.action.dm || step?.action.dm) actions.push("Samy sends a DM");
  }
  return okay({
    reason,
    exempt,
    proprietary,
    nativeWarning,
    actions,
    weight,
    activeWeight,
    escalation: step?.threshold,
    expiryDays: policy.config.expiryDays,
    draft: !ruleId || !rule.enabled,
    enabled: policy.config.enabled,
  });
}

export async function strikeTotal(guildId: string, userId: string) {
  const result = await prisma.autoModStrike.aggregate({
    where: { guildId, userId, expiresAt: { gt: new Date() }, reversedAt: null },
    _sum: { weight: true },
  });
  return result._sum.weight ?? 0;
}

export function strikeExpiry(at: Date, expiryDays: number) {
  return new Date(at.getTime() + expiryDays * dayMs);
}
