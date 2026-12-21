import {
  afterAll,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import {
  ApplicationCommandType,
  ChannelType,
  ComponentType,
  DiscordAPIError,
  PermissionFlagsBits,
  PermissionsBitField,
  Routes,
  type Guild,
  type Interaction,
} from "discord.js";
import type Client from "@/classes/Client";
import Command from "@/classes/Command";
import prisma from "@/libs/Prisma";
import { routeInteraction } from "@/interaction/Router";
import nuke from "@/interaction/commands/moderation/nuke";
import nukeConfirm from "@/interaction/buttons/nuke/confirm";
import kick from "@/interaction/commands/moderation/kick";
import {
  authorizeCommandSync,
  planRoleGrants,
  syncModeratorCommands,
} from "@/api/services/moderator-command-sync";

const guildId = "560000000000000001";
const userId = "560000000000000002";
const staff = "560000000000000003";
const manual = "560000000000000004";
const denied = "560000000000000005";
const channelId = "560000000000000006";
const otherChannelId = "560000000000000007";
const appId = "560000000000000008";
const commandId = "560000000000000009";
const kickId = "560000000000000010";
const nukeId = "560000000000000011";
const role = (id: string, permission = true) => ({
  id,
  type: 1 as const,
  permission,
});

test("sync adds eligible roles, preserves manual overrides, and only removes owned allows", () => {
  const current = [role(staff), role(manual), role(denied, false)];
  const plan = planRoleGrants({
    guildId,
    current,
    inherited: [],
    owned: [staff],
    requested: [manual, denied, userId],
  });
  expect(plan.next).toEqual([role(manual), role(denied, false), role(userId)]);
  expect(plan.roleIds).toEqual([userId]);
  expect(plan.reasons).toHaveLength(1);
});

test("sync respects inherited overrides and existing channel allowlists", () => {
  const options = {
    guildId,
    current: [],
    inherited: [],
    owned: [],
    requested: [staff],
  };
  expect(
    planRoleGrants({ ...options, inherited: [role(denied, false)] }).next,
  ).toEqual([]);
  expect(planRoleGrants({ ...options, channelIds: [channelId] }).next).toEqual(
    [],
  );
  const scoped = [
    {
      id: (BigInt(guildId) - 1n).toString(),
      type: 3 as const,
      permission: false,
    },
    { id: channelId, type: 3 as const, permission: true },
  ];
  expect(
    planRoleGrants({ ...options, current: scoped, channelIds: [channelId] })
      .next,
  ).toEqual([...scoped, role(staff)]);
});

const databaseUrl = process.env.SAMY_CONFESSIONS_TEST_DATABASE_URL;
describe.skipIf(!databaseUrl || databaseUrl !== process.env.DATABASE_URL)(
  "moderator access and Discord sync with isolated PostgreSQL",
  () => {
    async function clean() {
      await prisma.$transaction([
        prisma.moderationConfig.deleteMany({ where: { guildId } }),
        prisma.moderatorCommandGrant.deleteMany({ where: { guildId } }),
        prisma.guildFeatureSetting.deleteMany({ where: { guildId } }),
      ]);
    }
    beforeEach(clean);
    afterAll(clean);

    const roleCache = () =>
      new Map([
        [staff, { id: staff }],
        [manual, { id: manual }],
      ]);
    const grant = (moderatorRoleIds = [staff]) =>
      prisma.moderationConfig.upsert({
        where: { guildId },
        create: { guildId, moderatorRoleIds },
        update: { moderatorRoleIds },
      });
    const restrict = (key: string, enabled: boolean | null, config = {}) =>
      prisma.guildFeatureSetting.upsert({
        where: { guildId_key: { guildId, key } },
        create: { guildId, key, enabled, config },
        update: { enabled, config },
      });

    function runtime() {
      const runs = mock();
      const followup = mock();
      const nukeTarget = mock();
      const command = new Command({
        name: "warnings",
        description: "Test command",
        category: "moderation",
        defaultMemberPermissions: PermissionFlagsBits.ModerateMembers,
        execute: () => {
          runs();
        },
        autocomplete: async (_client, interaction) => {
          await interaction.autocomplete({
            choices: [{ name: "sample", value: "sample" }],
          });
        },
      });
      const targetMember = {
        id: denied,
        kickable: true,
        kick: mock(),
        roles: { highest: { position: 10 } },
      };
      const member = {
        id: userId,
        permissions: new PermissionsBitField(PermissionFlagsBits.ViewChannel),
        roles: {
          cache: roleCache(),
          highest: { comparePositionTo: () => -1 },
        },
      };
      const guild = {
        id: guildId,
        roles: { cache: roleCache() },
        members: {
          fetch: async (entry: unknown) =>
            entry === denied ? targetMember : { ...member, guild },
        },
        channels: {
          fetch: async (id: string) => (id === channelId ? channel : target),
        },
      };
      const channel = { id: channelId, guild, isThread: () => false };
      const permissions = new PermissionsBitField(
        PermissionFlagsBits.ViewChannel,
      );
      const membership = mock(async () => ({}));
      const target = {
        id: otherChannelId,
        guild,
        parentId: channelId,
        type: ChannelType.PrivateThread,
        isThread: () => true,
        permissionsFor: () => permissions,
        members: { fetch: membership },
        clone: nukeTarget,
      };
      kick.setCategoryFromDirectory("moderation");
      nuke.setCategoryFromDirectory("moderation");
      const client = {
        user: { id: appId },
        startInteraction: () => true,
        finishInteraction() {},
        useCooldown() {},
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        commands: new Map([
          [command.name, command],
          [kick.name, kick],
          [nuke.name, nuke],
        ]),
        interactionHandlers: {
          buttons: new Map<
            string,
            { key: string; execute: (...args: any[]) => unknown }
          >([
            ["warnings:page", { key: "warnings:page", execute: followup }],
            [nukeConfirm.key, nukeConfirm],
          ]),
        },
      } as unknown as Client;
      async function act(
        kind: "slash" | "autocomplete" | "button",
        commandName: string,
        roleIds: string[],
        permissions: bigint,
        targetId?: string,
      ) {
        const reply = mock(async () => {});
        const respond = mock(async () => {});
        const raw = {
          id: crypto.randomUUID(),
          guildId,
          guild,
          channelId,
          channel,
          client,
          user: { id: userId, username: "Moderator", avatar: null },
          member: { roles: roleIds },
          memberPermissions: new PermissionsBitField(permissions),
          commandName,
          customId:
            commandName === "nuke"
              ? `nuke:confirm:${userId}.${otherChannelId}`
              : `${commandName}:page:${userId}`,
          componentType: ComponentType.Button,
          options: {
            data:
              commandName === "kick"
                ? [{ name: "user", type: 6, value: denied }]
                : [],
            getFocused: () => ({ name: "user" }),
            getChannel: () => (targetId ? { id: targetId } : null),
            getBoolean: () => null,
          },
          isAutocomplete: () => kind === "autocomplete",
          isChatInputCommand: () => kind === "slash",
          isButton: () => kind === "button",
          isMessageComponent: () => kind === "button",
          isContextMenuCommand: () => false,
          isModalSubmit: () => false,
          isRepliable: () => kind !== "autocomplete",
          reply,
          respond,
          deferReply: async () => {},
          deferUpdate: async () => {},
          followUp: reply,
          editReply: reply,
        };
        await routeInteraction(client, raw as unknown as Interaction);
        return { reply, respond };
      }
      return {
        act,
        runs,
        followup,
        nukeTarget,
        guild,
        membership,
        targetMember,
      };
    }

    test("slash commands, autocomplete and follow-ups use the same role and permission checks", async () => {
      const app = runtime();
      const view = PermissionFlagsBits.ViewChannel;
      const native = view | PermissionFlagsBits.ModerateMembers;
      await grant();
      await app.act("slash", "warnings", [], view);
      expect(app.runs).not.toHaveBeenCalled();
      await app.act("slash", "warnings", [staff], view);
      await app.act("slash", "warnings", [], native);
      await app.act("slash", "warnings", [], PermissionFlagsBits.Administrator);
      expect(app.runs).toHaveBeenCalledTimes(3);
      expect(
        (await app.act("autocomplete", "warnings", [staff], view)).respond,
      ).toHaveBeenCalledWith([{ name: "sample", value: "sample" }]);
      await app.act("button", "warnings", [staff], view);
      expect(app.followup).toHaveBeenCalledTimes(1);
      app.guild.roles.cache.delete(staff);
      expect(
        (await app.act("autocomplete", "warnings", [staff], view)).respond,
      ).toHaveBeenCalledWith([]);
      await app.act("button", "warnings", [staff], view);
      expect(app.followup).toHaveBeenCalledTimes(1);
      await restrict("command:warnings", null, { roleIds: [manual] });
      await app.act("slash", "warnings", [], native);
      expect(app.runs).toHaveBeenCalledTimes(3);
      await restrict("command:warnings", false);
      await app.act("button", "warnings", [], native);
      await restrict("command:warnings", null);
      await restrict("module:moderation", false);
      expect(
        (await app.act("autocomplete", "warnings", [], native)).respond,
      ).toHaveBeenCalledWith([]);
      expect(app.followup).toHaveBeenCalledTimes(1);
    });

    test("target channel restrictions and private thread membership still apply", async () => {
      const app = runtime();
      const view = PermissionFlagsBits.ViewChannel;
      await grant();
      await restrict("command:warnings", null, { channelIds: [channelId] });
      app.membership.mockRejectedValueOnce(
        new DiscordAPIError(
          { code: 10007, message: "Unknown Member" },
          10007,
          404,
          "GET",
          "https://discord.test",
          { files: [], body: undefined },
        ),
      );
      await app.act("slash", "warnings", [staff], view, otherChannelId);
      expect(app.runs).not.toHaveBeenCalled();
      await app.act("slash", "warnings", [staff], view, otherChannelId);
      expect(app.runs).toHaveBeenCalledTimes(1);
      await restrict("command:warnings", null, {
        channelIds: [otherChannelId],
      });
      await app.act("slash", "warnings", [staff], view, otherChannelId);
      await restrict("command:warnings", null);
      await app.act(
        "slash",
        "warnings",
        [],
        view | PermissionFlagsBits.ModerateMembers,
        otherChannelId,
      );
      expect(app.runs).toHaveBeenCalledTimes(1);
    });

    test("Moderator Roles cannot kick above their hierarchy or use nuke confirmation", async () => {
      const app = runtime();
      await grant();
      const kickResult = await app.act(
        "slash",
        "kick",
        [staff],
        PermissionFlagsBits.ViewChannel,
      );
      expect(JSON.stringify(kickResult.reply.mock.calls)).toContain(
        "role hierarchy",
      );
      expect(app.targetMember.kick).not.toHaveBeenCalled();
      await app.act("button", "nuke", [staff], PermissionFlagsBits.ViewChannel);
      await app.act(
        "button",
        "nuke",
        [staff],
        PermissionFlagsBits.Administrator,
      );
      expect(app.nukeTarget).not.toHaveBeenCalled();
    });

    test("sync verifies consent and account, recovers from a lost response, and handles partial failures", async () => {
      const previous = {
        id: process.env.DISCORD_CLIENT_ID,
        secret: process.env.DISCORD_CLIENT_SECRET,
      };
      process.env.DISCORD_CLIENT_ID = appId;
      process.env.DISCORD_CLIENT_SECRET = "test-client-secret";
      const scope = "applications.commands.permissions.update";
      let tokenScopes = ["identify"];
      let tokenUser = userId;
      let putFails = true;
      let kickBlocked = true;
      let kickRateLimited = true;
      const progress = mock();
      const writes = mock();
      const existing = new Map([
        [commandId, [role(manual)]],
        [kickId, []],
      ]);
      const permissions = Routes.guildApplicationCommandsPermissions(
        appId,
        guildId,
      );
      const grantRoute = (id: string) =>
        Routes.applicationCommandPermissions(appId, guildId, id);
      const fetch = spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(
          async (input: string | URL | Request, init?: RequestInit) => {
            const url = new URL(String(input));
            if (url.pathname.endsWith("/oauth2/@me"))
              return Response.json({
                application: { id: appId },
                scopes: tokenScopes,
                user: { id: tokenUser },
              });
            expect(init?.headers).toMatchObject({
              Authorization: "Bearer consent-token",
            });
            writes(url.pathname);
            const id = url.pathname.split("/").at(-2)!;
            if (id === kickId && kickRateLimited) {
              kickRateLimited = false;
              return Response.json({ retry_after: 0.01 }, { status: 429 });
            }
            if (id === kickId && kickBlocked)
              return Response.json({}, { status: 403 });
            const updated = JSON.parse(init?.body as string).permissions;
            existing.set(id, updated);
            if (putFails) {
              putFails = false;
              throw new Error("Discord response lost");
            }
            return Response.json({ permissions: updated });
          },
          { preconnect: globalThis.fetch.preconnect },
        ),
      );
      const command = new Command({
        name: "warnings",
        category: "moderation",
        description: "Warnings",
        defaultMemberPermissions: PermissionFlagsBits.ModerateMembers,
      });
      const client = {
        user: { id: appId },
        commands: new Map([
          ["warnings", command],
          ["kick", kick],
          ["nuke", nuke],
        ]),
        rest: {
          async get(route: string) {
            if (route === Routes.applicationCommands(appId))
              return [
                [commandId, "warnings"],
                [kickId, "kick"],
                [nukeId, "nuke"],
              ].map(([id, name]) => ({
                id,
                name,
                type: ApplicationCommandType.ChatInput,
              }));
            if (route === permissions) return [];
            if (route === grantRoute(commandId))
              return { id: commandId, permissions: existing.get(commandId) };
            if (route === grantRoute(kickId))
              return { id: kickId, permissions: existing.get(kickId) };
            throw new Error("Unexpected API route");
          },
        },
      } as unknown as Client;
      const guild = {
        id: guildId,
        roles: { fetch: async () => roleCache() },
      } as unknown as Guild;
      const authorize = () =>
        authorizeCommandSync(client, userId, { accessToken: "consent-token" });
      const sync = async () => {
        const authorization = await authorize();
        if (!("accessToken" in authorization))
          throw new Error("Test authorization failed");
        return syncModeratorCommands(client, guild, authorization, progress);
      };
      kick.setCategoryFromDirectory("moderation");
      nuke.setCategoryFromDirectory("moderation");
      try {
        await grant();
        expect(((await authorize()) as { status: number }).status).toBe(401);
        tokenScopes = ["identify", scope];
        tokenUser = denied;
        expect(((await authorize()) as { status: number }).status).toBe(403);
        expect(writes).not.toHaveBeenCalled();
        tokenUser = userId;
        expect(await sync()).toMatchObject({
          results: [
            { command: "warnings", status: "error" },
            {
              command: "kick",
              status: "error",
              detail: expect.stringContaining("Discord denied"),
            },
          ],
        });
        expect(progress).toHaveBeenCalledWith({
          completed: 1,
          total: 2,
          detail: "Waiting for Discord’s rate limit to reset.",
        });
        expect(existing.get(commandId)).toEqual([role(manual), role(staff)]);
        expect(
          await prisma.moderatorCommandGrant.findMany({ where: { guildId } }),
        ).toHaveLength(1);
        kickBlocked = false;
        kickRateLimited = true;
        expect(await sync()).toMatchObject({
          results: [
            { command: "warnings", status: "unchanged" },
            { command: "kick", status: "updated" },
          ],
        });
        await restrict("command:kick", false);
        expect(await sync()).toMatchObject({
          results: [
            { command: "warnings", status: "unchanged" },
            { command: "kick", status: "updated" },
          ],
        });
        await grant([]);
        await sync();
        expect(existing.get(commandId)).toEqual([role(manual)]);
        expect(existing.get(kickId)).toEqual([]);
        expect(
          await prisma.moderatorCommandGrant.count({ where: { guildId } }),
        ).toBe(0);
        expect(
          writes.mock.calls.every(([path]) => !path.includes(nukeId)),
        ).toBe(true);
      } finally {
        fetch.mockRestore();
        if (previous.id === undefined) delete process.env.DISCORD_CLIENT_ID;
        else process.env.DISCORD_CLIENT_ID = previous.id;
        if (previous.secret === undefined)
          delete process.env.DISCORD_CLIENT_SECRET;
        else process.env.DISCORD_CLIENT_SECRET = previous.secret;
      }
    });
  },
);
