import { afterAll, describe, expect, spyOn, test } from "bun:test";
import {
  DiscordAPIError,
  PermissionFlagsBits as P,
  PermissionsBitField,
  type Guild,
  type GuildMember,
} from "discord.js";
import type Client from "@/classes/Client";
import prisma from "@/libs/Prisma";
import { configuration, readPolicy, strikeTotal } from "./config";
import { observeIncident, processIncidents, purgeIncidents } from "./incidents";
import { emptyExceptions, retentionMs, type Match, type Rule } from "./model";
import { nativeLock, reconcileNative } from "./native";
import { automodService } from "./service";

const databaseUrl = process.env.SAMY_AUTOMOD_TEST_DATABASE_URL;
const guildPrefix = String(Date.now());
const actorId = "100000000000000121";
const botId = "100000000000000122";
const memberId = "100000000000000123";
const channelId = "100000000000000124";
const messageId = "100000000000000125";
const samyRule: Rule = {
  name: "First rule",
  enabled: true,
  engine: "samy",
  detector: { kind: "words", words: ["sample"] },
  action: { kind: "warn", dm: false },
  weight: 2,
};

function fixture(guildId: string) {
  const roles = [
    { id: "100000000000000127", position: 5 },
    { id: "100000000000000128", position: 1 },
  ].map(({ id, position }) => ({
    id,
    position,
    comparePositionTo: (role: { position: number }) => position - role.position,
  }));
  const guildRoles = new Map(roles.map((role) => [role.id, role]));
  const channel = { id: channelId, isThread: () => false };
  const member = {
    id: memberId,
    user: { bot: false },
    permissions: new PermissionsBitField(0n),
    roles: { highest: roles[1], cache: new Map([[roles[1]!.id, roles[1]!]]) },
    kickable: true,
    kick: async () => {
      kicks++;
    },
  };
  const actor = {
    id: actorId,
    permissions: new PermissionsBitField(P.Administrator),
  } as GuildMember;
  const manager = {
    id: actorId,
    permissions: new PermissionsBitField(P.ManageGuild),
  } as GuildMember;
  let kicks = 0;
  let unavailable = false;
  let writes = 0;
  const warnings: { fields: object; message: string }[] = [];
  const remote = new Map<string, Record<string, unknown>>();
  const user = { id: botId };
  const guild = {
    id: guildId,
    ownerId: actorId,
    available: true,
    roles: { cache: guildRoles },
    channels: {
      cache: new Map([[channelId, channel]]),
      fetch: async () => channel,
    },
    members: {
      me: {
        id: botId,
        user: { ...user, bot: true },
        permissions: new PermissionsBitField(P.Administrator),
        roles: { highest: roles[0] },
      },
      fetch: async () => member,
    },
    client: {
      user,
      logger: {
        warn: (fields: object, message: string) =>
          warnings.push({ fields, message }),
      },
      rest: {
        get: async () => [...remote.values()],
        post: async (_route: string, { body }: { body: object }) => {
          writes++;
          if (unavailable) throw new Error("Discord unavailable");
          const id = String(BigInt(guildId) * 1000n + BigInt(writes));
          const rule = { id, guild_id: guildId, creator_id: botId, ...body };
          remote.set(id, rule);
          return rule;
        },
        patch: async (route: string, { body }: { body: object }) => {
          writes++;
          if (unavailable) throw new Error("Discord unavailable");
          const id = route.split("/").at(-1)!;
          const rule = { ...remote.get(id), ...body };
          remote.set(id, rule);
          return rule;
        },
        delete: async (route: string) => {
          remote.delete(route.split("/").at(-1)!);
        },
      },
    },
  } as unknown as Guild;
  const client = {
    guilds: { cache: new Map([[guildId, guild]]) },
  } as unknown as Client;
  return {
    guild,
    actor,
    manager,
    client,
    remote,
    warnings,
    member,
    kicks: () => kicks,
    unavailable: (value: boolean) => {
      unavailable = value;
    },
  };
}

async function tick(client: Client, guildId: string) {
  await prisma.autoModIncident.updateMany({
    where: { guildId, processedAt: null },
    data: { dueAt: new Date(0) },
  });
  await processIncidents(client, [guildId]);
}

async function save(
  guild: Guild,
  actor: GuildMember,
  revision: number,
  rule: Rule,
) {
  const result = await automodService(guild, actor, "PATCH", {
    operation: "save",
    rule,
    revision,
    exceptions: emptyExceptions,
  });
  expect(result.status).toBe(200);
  return result.data as Awaited<ReturnType<typeof configuration>>;
}

describe.skipIf(!databaseUrl || process.env.DATABASE_URL !== databaseUrl)(
  "AutoMod with isolated PostgreSQL",
  () => {
    test("combines matches and duplicate deliveries, records one warning and case, and reverses strikes", async () => {
      const guildId = `${guildPrefix}131`;
      const { guild, actor, manager, client } = fixture(guildId);
      const first = await save(guild, actor, 0, samyRule);
      const saved = await save(guild, actor, first.revision, {
        ...samyRule,
        name: "Second rule",
        weight: 4,
      });
      const matches: Match[] = saved.rules.map((row) => ({
        engine: "samy",
        name: row.definition.name,
        weight: row.definition.weight,
        action: row.definition.action,
        ruleId: row.id,
        revision: row.revision,
        reason: "Banned word",
      }));
      const observation = {
        guildId,
        userId: memberId,
        channelId,
        messageId,
        content: "sample",
        matches,
      };
      await Promise.all([
        observeIncident(observation),
        observeIncident(observation),
      ]);
      await tick(client, guildId);
      await tick(client, guildId);
      const row = await prisma.autoModIncident.findFirstOrThrow({
        where: { guildId },
        include: { strike: true, attempts: true },
      });
      expect(row.matches).toHaveLength(2);
      expect(row.strike?.weight).toBe(4);
      expect(row.caseNumber).toBe(1);
      expect(await prisma.warning.count({ where: { guildId } })).toBe(1);
      expect(await prisma.moderationCase.count({ where: { guildId } })).toBe(1);
      expect(
        (
          await prisma.moderationCase.findUniqueOrThrow({
            where: { id: row.caseId! },
          })
        ).reason,
      ).toBe("AutoMod rule matched");
      expect(
        (await automodService(guild, manager, "GET", { view: "incidents" }))
          .status,
      ).toBe(403);
      expect(
        (
          await automodService(guild, manager, "POST", {
            operation: "reverse",
            incidentId: row.id,
            reason: "mistake",
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await automodService(guild, actor, "POST", {
            operation: "reverse",
            incidentId: row.id,
            reason: "mistake",
          })
        ).status,
      ).toBe(200);
      expect(await strikeTotal(guildId, memberId)).toBe(0);
      expect(
        (
          await prisma.autoModStrike.findUniqueOrThrow({
            where: { incidentId: row.id },
          })
        ).reversalReason,
      ).toBe("mistake");
      await prisma.autoModIncident.update({
        where: { id: row.id },
        data: { createdAt: new Date(Date.now() - retentionMs - 1000) },
      });
      await purgeIncidents();
      expect(
        await prisma.autoModStrike.findUnique({
          where: { incidentId: row.id },
        }),
      ).toBeNull();
      expect(
        await prisma.autoModActionAttempt.count({
          where: { incidentId: row.id },
        }),
      ).toBe(0);
      expect(await prisma.moderationCase.count({ where: { guildId } })).toBe(1);
    });

    test("coalesces missing IDs, applies approved thresholds, and restores eligibility after expiry", async () => {
      const guildId = `${guildPrefix}132`;
      const { guild, actor, manager, client, kicks, member } = fixture(guildId);
      const data = await save(guild, actor, 0, {
        ...samyRule,
        action: { kind: "log", dm: false },
      });
      const id = crypto.randomUUID();
      const step = { id, threshold: 2, action: { kind: "kick", dm: false } };
      expect(
        (
          await automodService(guild, actor, "PATCH", {
            operation: "steps",
            revision: data.revision,
            expiryDays: 1,
            steps: [step],
          })
        ).status,
      ).toBe(200);
      const approve = { operation: "approve", revision: 2, id };
      expect(
        (await automodService(guild, manager, "PATCH", approve)).status,
      ).toBe(403);
      expect(
        (await automodService(guild, actor, "PATCH", approve)).status,
      ).toBe(200);
      const rule = data.rules[0]!;
      const match: Match = {
        engine: "discord",
        ruleId: rule.id,
        revision: rule.revision,
        name: rule.definition.name,
        reason: "test",
        weight: 2,
        action: { kind: "log", dm: false },
      };
      const obs = {
        guildId,
        userId: memberId,
        channelId,
        content: "sample",
        matches: [match],
      };
      await observeIncident({
        ...obs,
        messageId: null,
        native: { ruleId: "discord-rule", kind: "block" },
      });
      await observeIncident({
        ...obs,
        messageId: null,
        native: { ruleId: "discord-rule", kind: "timeout" },
      });
      await tick(client, guildId);
      expect(kicks()).toBe(0);
      expect(await strikeTotal(guildId, memberId)).toBe(2);
      expect(await prisma.autoModIncident.count({ where: { guildId } })).toBe(
        1,
      );
      await prisma.autoModStrike.updateMany({
        where: { guildId },
        data: { expiresAt: new Date(0) },
      });
      await observeIncident({ ...obs, messageId });
      await tick(client, guildId);
      await tick(client, guildId);
      expect(kicks()).toBe(1);
      await prisma.autoModStrike.updateMany({
        where: { guildId },
        data: { expiresAt: new Date(0) },
      });
      await observeIncident({ ...obs, messageId: "100000000000000229" });
      member.permissions.add(P.ManageGuild);
      await tick(client, guildId);
      expect(kicks()).toBe(1);
      expect(
        await prisma.autoModActionAttempt.count({
          where: { action: "kick", status: "failed", incident: { guildId } },
        }),
      ).toBe(1);
      expect(
        (
          await automodService(guild, actor, "PATCH", {
            operation: "steps",
            revision: 3,
            expiryDays: 1,
            steps: [{ ...step, threshold: 3 }],
          })
        ).status,
      ).toBe(200);
      expect(
        (await readPolicy(guildId)).config.steps[0]?.approvedBy,
      ).toBeUndefined();
    });

    test("discovers and adopts native rules, reports failed disables, and rejects stale revisions and unrepresentable exceptions", async () => {
      const guildId = `${guildPrefix}133`;
      const { guild, actor, manager, remote, unavailable } = fixture(guildId);
      const id = `${guildPrefix}230`;
      remote.set(id, {
        id,
        guild_id: guildId,
        name: "Discord rule",
        creator_id: actorId,
        event_type: 1,
        trigger_type: 1,
        trigger_metadata: { keyword_filter: ["sample"] },
        actions: [{ type: 1 }],
        exempt_channels: [],
        exempt_roles: [],
        enabled: true,
      });
      const discovered = await configuration(guild, actor);
      expect(discovered.external[0]?.id).toBe(id);
      expect(discovered.slots.keyword?.remaining).toBe(5);
      const adopt = { operation: "adopt", revision: 0, discordId: id };
      expect(
        (await automodService(guild, manager, "PATCH", adopt)).status,
      ).toBe(403);
      expect((await automodService(guild, actor, "PATCH", adopt)).status).toBe(
        200,
      );
      expect(remote.get(id)?.enabled).toBe(false);
      const adopted = (await readPolicy(guildId)).rules[0]!;
      const enable = {
        operation: "toggle",
        id: adopted.id,
        ruleRevision: adopted.revision,
        revision: 1,
        enabled: true,
      };
      expect(
        (await automodService(guild, manager, "PATCH", enable)).status,
      ).toBe(200);
      expect(
        (await automodService(guild, manager, "PATCH", enable)).status,
      ).toBe(409);
      expect(remote.get(id)?.enabled).toBe(true);
      expect(remote.get(id)?.exempt_roles).toContain("100000000000000127");
      expect(
        (
          await automodService(guild, actor, "PATCH", {
            operation: "exceptions",
            revision: 2,
            exceptions: { ...emptyExceptions, users: [memberId] },
          })
        ).status,
      ).toBe(400);
      remote.set(id, { ...remote.get(id), name: "Changed in Discord" });
      await nativeLock(guild, () => reconcileNative(guild));
      expect(remote.get(id)?.name).toBe("Discord rule");
      unavailable(true);
      expect(
        (
          await automodService(guild, actor, "PATCH", {
            operation: "module",
            revision: 2,
            enabled: false,
          })
        ).status,
      ).toBe(200);
      expect((await readPolicy(guildId)).rules[0]?.native?.state).toBe(
        "out-of-sync",
      );
      expect(remote.get(id)?.enabled).toBe(true);
      unavailable(false);
      await nativeLock(guild, () => reconcileNative(guild));
      expect((await readPolicy(guildId)).rules[0]?.native?.state).toBe(
        "synced",
      );
      expect(remote.get(id)?.enabled).toBe(false);
    });

    test("saves mixed activation changes in one revision and rejects a stale batch", async () => {
      const guildId = `${guildPrefix}134`;
      const { guild, actor } = fixture(guildId);
      const first = await save(guild, actor, 0, samyRule);
      const second = await save(guild, actor, first.revision, {
        ...samyRule,
        name: "Off initially",
        enabled: false,
      });
      const changes = second.rules.map((rule) => ({
        id: rule.id,
        ruleRevision: rule.revision,
        enabled: !rule.definition.enabled,
      }));
      const toggle = (rules: typeof changes) =>
        automodService(guild, actor, "PATCH", {
          operation: "toggle-many",
          revision: second.revision,
          rules,
        });
      expect(
        (await toggle([changes[0]!, { ...changes[1]!, ruleRevision: 0 }]))
          .status,
      ).toBe(409);
      expect((await readPolicy(guildId)).config.revision).toBe(second.revision);
      expect((await toggle(changes)).status).toBe(200);
      const saved = await readPolicy(guildId);
      expect(saved.config.revision).toBe(second.revision + 1);
      expect(
        saved.rules.map((rule) => [
          rule.id,
          rule.revision,
          rule.definition.enabled,
        ]),
      ).toEqual(
        changes.map((change) => [
          change.id,
          change.ruleRevision + 1,
          change.enabled,
        ]),
      );
      expect(
        await prisma.autoModRuleRevision.count({
          where: { rule: { guildId } },
        }),
      ).toBe(4);
    });

    test("checks Discord slots for the whole batch before saving any activations", async () => {
      const guildId = `${guildPrefix}135`;
      const { guild, actor, remote } = fixture(guildId);
      const draft: Rule = {
        ...samyRule,
        engine: "discord",
        enabled: false,
        detector: { kind: "discordSpam" },
        native: { block: true, blockMessage: "" },
      };
      const first = await save(guild, actor, 0, draft);
      const second = await save(guild, actor, first.revision, {
        ...draft,
        name: "Another spam draft",
      });
      const changes = second.rules.map((rule) => ({
        id: rule.id,
        ruleRevision: rule.revision,
        enabled: true,
      }));
      const toggle = (rules: typeof changes) =>
        automodService(guild, actor, "PATCH", {
          operation: "toggle-many",
          revision: second.revision,
          rules,
        });
      expect((await toggle(changes)).status).toBe(409);
      expect(remote.size).toBe(0);
      expect(
        (await readPolicy(guildId)).rules.every(
          (rule) => !rule.definition.enabled,
        ),
      ).toBe(true);
      expect((await toggle(changes.slice(0, 1))).status).toBe(200);
      expect([...remote.values()].filter((rule) => rule.enabled)).toHaveLength(
        1,
      );
    });

    test("logs safe Discord details when deleting or listing rules fails", async () => {
      const guildId = `${guildPrefix}136`;
      const { guild, actor, warnings } = fixture(guildId);
      const saved = await save(guild, actor, 0, {
        ...samyRule,
        engine: "discord",
        detector: { kind: "mentionSpam", count: 5, raidProtection: false },
        native: { block: true, blockMessage: "" },
      });
      const rule = saved.rules[0]!;
      const discordId = rule.native?.discordId;
      expect(discordId).toBeDefined();
      const secret = "example-sensitive-token";
      const deletionError = new DiscordAPIError(
        {
          code: 0,
          message: `Cannot delete this rule.\nBearer ${secret} https://example.test/private`,
        },
        0,
        400,
        "DELETE",
        "https://example.test/delete",
        { body: { keyword_filter: ["private keyword"] }, files: [] },
      );
      spyOn(guild.client.rest, "delete").mockRejectedValueOnce(deletionError);
      const removed = await automodService(guild, actor, "PATCH", {
        operation: "remove",
        id: rule.id,
        ruleRevision: rule.revision,
        revision: saved.revision,
      });
      expect(removed.status).toBe(200);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatchObject({
        message: "Discord AutoMod request failed",
        fields: {
          guildId,
          operation: "delete",
          ruleId: rule.id,
          discordId,
          httpStatus: 400,
          discordCode: 0,
          discordMessage: "Cannot delete this rule. [credential] [url]",
        },
      });
      expect(JSON.stringify(warnings)).not.toContain(secret);
      expect(JSON.stringify(warnings)).not.toContain("private keyword");
      expect(
        (removed.data as Awaited<ReturnType<typeof configuration>>)
          .syncIssues[0]?.error,
      ).toBe("Discord rejected the update (code 0).");

      const listingError = new DiscordAPIError(
        { code: 50013, message: "Missing Permissions" },
        50013,
        403,
        "GET",
        "https://example.test/list",
        { body: undefined, files: [] },
      );
      spyOn(guild.client.rest, "get").mockRejectedValueOnce(listingError);
      await nativeLock(guild, () => reconcileNative(guild));
      expect(warnings).toHaveLength(2);
      expect(warnings[1]?.fields).toMatchObject({
        guildId,
        operation: "list",
        httpStatus: 403,
        discordCode: 50013,
        discordMessage: "Missing Permissions",
      });
    });

    for (const [index, outcome] of [
      "disabled",
      "already gone",
      "blocked",
    ].entries()) {
      test(`reconciles a Discord 404 when the removed rule is ${outcome}`, async () => {
        const guildId = `${guildPrefix}14${index}`;
        const { guild, actor, remote } = fixture(guildId);
        const saved = await save(guild, actor, 0, {
          ...samyRule,
          engine: "discord",
          detector: { kind: "mentionSpam", count: 5, raidProtection: false },
          native: { block: true, blockMessage: "" },
        });
        const rule = saved.rules[0]!;
        const discordId = rule.native!.discordId!;
        spyOn(guild.client.rest, "delete").mockImplementationOnce(async () => {
          if (outcome === "already gone") remote.delete(discordId);
          throw new DiscordAPIError(
            { code: 0, message: "404: Not Found" },
            0,
            404,
            "DELETE",
            "https://example.test/delete",
            { body: undefined, files: [] },
          );
        });
        const patch = spyOn(guild.client.rest, "patch");
        if (outcome === "blocked")
          patch.mockRejectedValueOnce(
            new DiscordAPIError(
              { code: 50013, message: "Missing Permissions" },
              50013,
              403,
              "PATCH",
              "https://example.test/update",
              { body: undefined, files: [] },
            ),
          );

        const result = await automodService(guild, actor, "PATCH", {
          operation: "remove",
          id: rule.id,
          ruleRevision: rule.revision,
          revision: saved.revision,
        });
        expect(result.status).toBe(200);
        const after = result.data as Awaited<ReturnType<typeof configuration>>;
        expect(after.rules).toHaveLength(0);
        expect(patch).toHaveBeenCalledTimes(outcome === "already gone" ? 0 : 1);
        if (outcome === "blocked") {
          expect(after.external).toHaveLength(0);
          expect(after.syncIssues[0]).toMatchObject({
            state: "permission-blocked",
            error:
              "Discord still has this rule enabled. Turn it off in Discord, then sync again.",
          });
          expect(remote.get(discordId)?.enabled).toBe(true);
        } else {
          expect(after.syncIssues).toHaveLength(0);
          expect(after.external[0]?.enabled).toBe(
            outcome === "disabled" ? false : undefined,
          );
          expect(after.slots.mentionSpam?.remaining).toBe(
            outcome === "disabled" ? 0 : 1,
          );
        }
      });
    }

    afterAll(async () => {
      await prisma.$disconnect();
    });
  },
);
