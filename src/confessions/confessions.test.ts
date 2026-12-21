import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  ApplicationCommandType,
  ChannelType,
  Collection,
  ComponentType,
  DiscordAPIError,
  MessageFlags,
  MessageFlagsBitField,
  OverwriteType,
  PermissionFlagsBits,
  PermissionsBitField,
  type Interaction,
  type MessageCreateOptions,
} from "discord.js";
import { createWebsiteApi } from "@/api/server";
import type Client from "@/classes/Client";
import interactionEvent from "@/events/interactions";
import approve from "@/interaction/buttons/confession/approve";
import reject from "@/interaction/buttons/confession/reject";
import review from "@/interaction/buttons/confession/review";
import command from "@/interaction/commands/server/confess";
import submit from "@/interaction/modals/confession/submit";
import openConfession from "@/interaction/buttons/confession/open";
import reportCommand from "@/interaction/contexts/utility/reportMessage";
import reportSubmit from "@/interaction/modals/message-report/submit";
import reportView from "@/interaction/buttons/message-report/view";
import reportDismiss from "@/interaction/buttons/message-report/dismiss";
import reportDelete from "@/interaction/buttons/message-report/delete";
import { acceptReport, expireReports } from "@/reports/store";
import { analytics } from "@/libs/Analytics";
import { isModuleEnabled } from "@/modules/settings";
import prisma from "@/libs/Prisma";
import { readConfessionSettings } from "./settings";
import { admitConfession, confessionDigest, expireConfessions } from "./store";

const databaseUrl = process.env.SAMY_CONFESSIONS_TEST_DATABASE_URL;
const secret = "test-confessions-private-api-secret";
const guildId = "410000000000000001";
const authorId = "410000000000000002";
const moderatorId = "410000000000000003";
const botId = "410000000000000004";
const publicId = "410000000000000005";
const reviewId = "410000000000000006";
const otherId = "410000000000000007";
const staffRoleId = "410000000000000009";
const staffRole = { id: staffRoleId, name: "Moderators" };
const confessionText = "An example confession with @everyone.";
const reviewerPermissions = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.ManageMessages,
];

test("cooldown digests are stable, scoped to the guild, and omit member IDs", () => {
  const digest = confessionDigest(secret, guildId, authorId);
  expect(digest).toMatch(/^[a-f0-9]{64}$/);
  expect(digest).not.toContain(authorId);
  expect(confessionDigest(secret, guildId, authorId)).toBe(digest);
  expect(confessionDigest(secret, otherId, authorId)).not.toBe(digest);
  expect(confessionDigest(secret, guildId, moderatorId)).not.toBe(digest);
});

function fixture() {
  const notices: MessageCreateOptions[] = [];
  const posts: MessageCreateOptions[] = [];
  const threads: {
    name: string;
    parentNonce: MessageCreateOptions["nonce"];
  }[] = [];
  const logs: string[] = [];
  const botPermissions = new PermissionsBitField(
    PermissionFlagsBits.Administrator,
  );
  const bot = {
    id: botId,
    permissions: botPermissions,
    permissionsIn: () => botPermissions,
  };
  const everyone = {};
  const channels = new Collection<string, ReturnType<typeof channel>>();
  let admin = true;
  let publicError: Error | undefined;
  let threadError: Error | undefined;
  let deleteError: Error | undefined;
  let hideSourceFromModerator = false;
  const deletedMessages: string[] = [];
  const channelCreations: Record<string, unknown>[] = [];
  const messageIds = new Set([
    "410000000000000101",
    "410000000000000102",
    "410000000000000103",
  ]);
  const reportNotices: MessageCreateOptions[] = [];
  const createdChannelId = "410000000000000008";
  const roles = new Collection([[staffRoleId, staffRole]]);

  const guild = {
    id: guildId,
    name: "Confessions test",
    iconURL: () => null,
    bannerURL: () => null,
    roles: {
      everyone,
      cache: roles,
      fetch: async () => roles,
    },
    channels: {
      fetch: async (id?: string) => (id ? channels.get(id) : channels),
      async create(
        options: Record<string, unknown>,
      ): Promise<{ id: string; name: string }> {
        channelCreations.push(options);
        const created = {
          ...channel(createdChannelId, false),
          name: "reports",
        };
        channels.set(created.id, created);
        return created;
      },
    },
    members: {
      fetchMe: async () => bot,
      fetch: async ({ user }: { user: string }) => ({
        id: user,
        roles: { cache: user === moderatorId ? roles : new Collection() },
        permissions: new PermissionsBitField(
          admin
            ? PermissionFlagsBits.Administrator
            : PermissionFlagsBits.ManageGuild,
        ),
      }),
    },
  };

  function channel(id: string, publiclyVisible: boolean) {
    return {
      id,
      guild,
      name: id,
      type: ChannelType.GuildText,
      isTextBased: () => true,
      isThread: () => false,
      permissionsFor(subject: { id?: string }) {
        if (
          id === publicId &&
          subject.id === moderatorId &&
          hideSourceFromModerator
        )
          return new PermissionsBitField(0n);
        return new PermissionsBitField(
          subject === everyone
            ? publiclyVisible
              ? PermissionFlagsBits.ViewChannel
              : 0n
            : subject.id === moderatorId
              ? PermissionFlagsBits.ViewChannel |
                PermissionFlagsBits.ReadMessageHistory
              : bot.permissions.bitfield,
        );
      },
      async send(payload: MessageCreateOptions) {
        if (id === publicId && publicError) throw publicError;
        (id === reviewId
          ? notices
          : id === publicId || id === otherId
            ? posts
            : reportNotices
        ).push(payload);
        return {
          async startThread({ name }: { name: string }) {
            if (threadError) throw threadError;
            threads.push({ name, parentNonce: payload.nonce });
          },
        };
      },
      messages: {
        async fetch({ message }: { message: string }) {
          if (!messageIds.has(message)) throw discordMessageError(10008, 404);
          return { id: message, channelId: id, guildId };
        },
        async delete(message: string) {
          if (deleteError) throw deleteError;
          if (!messageIds.delete(message))
            throw discordMessageError(10008, 404);
          deletedMessages.push(message);
        },
      },
    };
  }
  channels.set(publicId, channel(publicId, true));
  channels.set(reviewId, channel(reviewId, true));
  channels.set(otherId, channel(otherId, true));
  const log = (...args: unknown[]) =>
    logs.push(
      JSON.stringify(args, (_key, value) =>
        value instanceof Error ? value.stack : value,
      ),
    );
  const client = {
    guilds: { cache: new Map([[guildId, guild]]) },
    logger: { debug: log, info: log, warn: log, error: log },
    user: { id: botId },
    startInteraction: () => true,
    finishInteraction() {},
    commands: new Map([[command.name, command]]),
    contextCommands: new Map([
      [`${ApplicationCommandType.Message}:Report Message`, reportCommand],
    ]),
    useCooldown() {},
    interactionHandlers: {
      buttons: new Map(
        [
          openConfession,
          review,
          approve,
          reject,
          reportView,
          reportDismiss,
          reportDelete,
        ].map((handler) => [handler.key, handler]),
      ),
      modals: new Map([
        [submit.key, submit],
        [reportSubmit.key, reportSubmit],
      ]),
    },
  } as unknown as Client;
  const api = createWebsiteApi(client, "http://localhost");

  async function save(
    changes: Record<string, unknown>,
    token = secret,
    section = "confessions",
    key?: string,
  ) {
    return api.request(`/internal/v1/guilds/${guildId}/settings`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${token}`,
        "x-samy-user-id": moderatorId,
      },
      body: JSON.stringify(
        key ? { section, key, ...changes } : { section, changes },
      ),
    });
  }

  async function act(
    type: "command" | "modal" | "button" | "context",
    customId?: string,
    options: {
      userId?: string;
      authorized?: boolean;
      roleOnly?: boolean;
      text?: string;
      channelId?: string;
      messageId?: string;
      reason?: string;
      ephemeral?: boolean;
    } = {},
  ) {
    const replies: Record<string, unknown>[] = [];
    const modals: { custom_id: string; title: string }[] = [];
    const addReply = async (data: Record<string, unknown>) => {
      replies.push(data);
    };
    const raw = {
      id: crypto.randomUUID(),
      ...(type === "command"
        ? {
            commandName: "confess",
            options: { data: [], getBoolean: () => null },
          }
        : {}),
      ...(type === "context"
        ? {
            commandName: "Report Message",
            commandType: ApplicationCommandType.Message,
            targetId: options.messageId,
            targetMessage: {
              id: options.messageId,
              channelId: publicId,
              guildId,
            },
          }
        : {}),
      guild,
      guildId,
      channelId: options.channelId ?? (type === "button" ? reviewId : publicId),
      user: {
        id: options.userId ?? (type === "button" ? moderatorId : authorId),
        bot: false,
      },
      member: {
        roles:
          (options.userId ?? (type === "button" ? moderatorId : authorId)) ===
          moderatorId
            ? [staffRoleId]
            : [],
      },
      customId,
      componentType: ComponentType.Button,
      memberPermissions: new PermissionsBitField(
        options.authorized === false || options.roleOnly
          ? [PermissionFlagsBits.ViewChannel]
          : reviewerPermissions,
      ),
      fields: {
        getTextInputValue: () => options.text ?? confessionText,
        getStringSelectValues: () => [options.reason ?? "Harassment"],
      },
      message: {
        author: { id: botId },
        flags: new MessageFlagsBitField(
          options.ephemeral === false ||
            customId?.startsWith("confession:review:")
            ? 0
            : MessageFlags.Ephemeral,
        ),
      },
      isChatInputCommand: () => type === "command",
      isModalSubmit: () => type === "modal",
      isMessageComponent: () => type === "button",
      isAnySelectMenu: () => false,
      isAutocomplete: () => false,
      isContextMenuCommand: () => type === "context",
      isMessageContextMenuCommand: () => type === "context",
      isCommand: () => type === "command" || type === "context",
      isRepliable: () => true,
      reply: addReply,
      followUp: addReply,
      editReply: addReply,
      deferReply: addReply,
      showModal: async (modal: { custom_id: string; title: string }) => {
        modals.push(modal);
      },
    } as unknown as Interaction;
    await interactionEvent.execute(client, raw);
    return { replies, modal: modals[0], last: replies.at(-1) };
  }

  return {
    channels,
    roles,
    notices,
    posts,
    reportNotices,
    deletedMessages,
    channelCreations,
    threads,
    logs,
    save,
    features: (change?: Record<string, unknown>) =>
      api.request(`/internal/v1/guilds/${guildId}/features`, {
        method: change ? "PATCH" : "GET",
        headers: {
          authorization: `Bearer ${secret}`,
          "x-samy-user-id": moderatorId,
        },
        ...(change && {
          body: JSON.stringify({ target: "module", ...change }),
        }),
      }),
    setup: (body: Record<string, unknown>) =>
      api.request(`/internal/v1/guilds/${guildId}/reports-setup`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${secret}`,
          "x-samy-user-id": moderatorId,
        },
        body: JSON.stringify(body),
      }),
    act,
    setAdmin(value: boolean) {
      admin = value;
    },
    setPublicError(value: Error | undefined) {
      publicError = value;
    },
    setThreadError(value: Error) {
      threadError = value;
    },
    setDeleteError(value?: Error) {
      deleteError = value;
    },
    setBotCanDelete(value: boolean) {
      botPermissions.bitfield = value
        ? PermissionFlagsBits.Administrator
        : PermissionFlagsBits.ViewChannel;
    },
    hideSource() {
      hideSourceFromModerator = true;
    },
  };
}

function discordMessageError(code: number, status: number) {
  return new DiscordAPIError(
    { code, message: "Discord denied the operation" },
    code,
    status,
    "DELETE",
    "https://discord.test",
    { files: [], body: undefined },
  );
}

describe.skipIf(!databaseUrl || databaseUrl !== process.env.DATABASE_URL)(
  "confessions with isolated PostgreSQL",
  () => {
    const previousSecret = process.env.WEBSITE_API_SECRET;
    async function clean() {
      await prisma.$transaction([
        prisma.messageReport.deleteMany({ where: { guildId } }),
        prisma.moderationConfig.deleteMany({ where: { guildId } }),
        prisma.guildFeatureSetting.deleteMany({ where: { guildId } }),
        prisma.guildFeatureAudit.deleteMany({ where: { guildId } }),
        prisma.confession.deleteMany({ where: { guildId } }),
        prisma.confessionCooldown.deleteMany({ where: { guildId } }),
        prisma.guildEvent.deleteMany({ where: { guildId } }),
        prisma.guildConfig.deleteMany({ where: { guildId } }),
      ]);
    }
    beforeAll(() => {
      process.env.WEBSITE_API_SECRET = secret;
    });
    beforeEach(clean);
    afterAll(async () => {
      try {
        await clean();
      } finally {
        if (previousSecret === undefined) delete process.env.WEBSITE_API_SECRET;
        else process.env.WEBSITE_API_SECRET = previousSecret;
      }
    });

    test("dashboard requires authenticated administrators and valid channels", async () => {
      const app = fixture();
      expect((await app.save({ enabled: true }, "bad-token")).status).toBe(401);
      app.setAdmin(false);
      expect((await app.save({ enabled: true })).status).toBe(403);
      app.setAdmin(true);
      expect((await app.save({ enabled: true })).status).toBe(400);
      expect(
        (
          await app.save({
            enabled: true,
            publicChannelId: publicId,
            reviewChannelId: publicId,
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await app.save({
            enabled: true,
            publicChannelId: publicId,
            reviewChannelId: "410000000000000008",
          })
        ).status,
      ).toBe(400);
      expect((await app.save({ cooldownSeconds: 1 })).status).toBe(400);
      const saved = await app.save({
        enabled: true,
        publicChannelId: publicId,
        reviewChannelId: reviewId,
      });
      if (!saved.ok) throw new Error(app.logs.join("\n"));
      expect(saved.status).toBe(200);
      expect(await saved.json()).toMatchObject({
        data: {
          config: {
            confessions: {
              enabled: true,
              mode: "APPROVAL",
              publicChannelId: publicId,
              reviewChannelId: reviewId,
              cooldownSeconds: 300,
              createThreads: false,
            },
          },
        },
      });
    });

    test("Modules toggles use the same settings as feature editors", async () => {
      const app = fixture();
      const toggle = (id: string, enabled: boolean) =>
        app.features({ id, enabled });
      const initial = await (await app.features()).json();
      expect(initial).toMatchObject({
        data: {
          modules: expect.arrayContaining([
            expect.objectContaining({ id: "welcome", enabled: true }),
            expect.objectContaining({ id: "leave", enabled: true }),
            expect.objectContaining({ id: "server-logs", enabled: true }),
            expect.objectContaining({ id: "analytics", enabled: true }),
            expect.objectContaining({ id: "showcase", enabled: false }),
            expect.objectContaining({ id: "confessions", enabled: false }),
            expect.objectContaining({ id: "reports", enabled: false }),
          ]),
        },
      });
      for (const id of ["welcome", "leave", "server-logs"] as const) {
        expect((await toggle(id, false)).status).toBe(200);
        expect(await isModuleEnabled(guildId, id)).toBe(false);
        expect((await toggle(id, true)).status).toBe(200);
        expect(await isModuleEnabled(guildId, id)).toBe(true);
      }
      expect((await toggle("analytics", false)).status).toBe(200);
      expect((await toggle("showcase", true)).status).toBe(400);
      expect((await toggle("confessions", true)).status).toBe(400);
      expect((await toggle("reports", true)).status).toBe(400);
      await app.save({ publicChannelId: publicId, reviewChannelId: reviewId });
      await app.save({ reportChannelId: reviewId }, secret, "reports");
      app.setAdmin(false);
      expect((await toggle("confessions", true)).status).toBe(403);
      expect((await toggle("reports", true)).status).toBe(403);
      app.setAdmin(true);
      for (const id of ["confessions", "reports"]) {
        expect((await toggle(id, true)).status).toBe(200);
        expect((await toggle(id, false)).status).toBe(200);
        expect((await toggle(id, true)).status).toBe(200);
      }
      expect(
        await prisma.guildConfig.findUnique({ where: { guildId } }),
      ).toMatchObject({
        analyticsEnabled: false,
        confessionEnabled: true,
        confessionPublicChannelId: publicId,
        confessionReviewChannelId: reviewId,
        reportsEnabled: true,
        reportChannelId: reviewId,
      });
    });

    test("command, modal and concurrent moderation preserve author anonymity", async () => {
      const app = fixture();
      await app.save({
        enabled: true,
        publicChannelId: publicId,
        reviewChannelId: reviewId,
      });
      const prompt = await app.act("command");
      expect(prompt.modal?.title).toBe("Send for anonymous review");
      const submitted = await app.act("modal", prompt.modal?.custom_id);
      expect(submitted.replies[0]?.flags).toBe(MessageFlags.Ephemeral);
      expect(submitted.last?.content).toContain("sent for review");
      const pending = await prisma.confession.findFirstOrThrow({
        where: { guildId },
      });
      expect(JSON.stringify(pending)).not.toContain(authorId);
      expect(JSON.stringify(app.notices)).not.toContain(confessionText);
      expect(app.posts).toHaveLength(0);
      expect(app.threads).toHaveLength(0);
      const denied = await app.act(
        "button",
        `confession:review:${pending.id}`,
        { authorized: false },
      );
      expect(denied.last?.content).toContain("Manage Messages");
      expect(JSON.stringify(denied.replies)).not.toContain(confessionText);
      const viewed = await app.act("button", `confession:review:${pending.id}`);
      expect(viewed.replies[0]?.flags).toBe(MessageFlags.Ephemeral);
      expect(viewed.last?.content).toContain(confessionText);
      expect((await app.save({ createThreads: true })).status).toBe(200);
      await Promise.all([
        app.act("button", `confession:approve:${pending.id}`),
        app.act("button", `confession:approve:${pending.id}`),
      ]);
      expect(app.posts).toHaveLength(1);
      expect(app.threads).toEqual([
        { name: `Confession ${pending.id}`, parentNonce: `p${pending.id}` },
      ]);
      expect(app.posts[0]).toMatchObject({
        content: expect.stringContaining(confessionText),
        flags: MessageFlags.SuppressEmbeds,
        allowedMentions: { parse: [] },
        enforceNonce: true,
      });
      expect(JSON.stringify(app.posts)).not.toContain(authorId);
      expect(app.logs.join(" ")).not.toContain(authorId);
      expect(app.logs.join(" ")).not.toContain(confessionText);
      await analytics.flush();
      expect(
        await prisma.guildEvent.count({
          where: { guildId, actorId: authorId },
        }),
      ).toBe(0);
      expect(
        await prisma.confession.findUnique({ where: { id: pending.id } }),
      ).toMatchObject({ text: null, status: "PUBLISHED" });
    });

    test("a saved Moderator Role can approve confessions and is checked again at approval", async () => {
      const app = fixture();
      const saveRoles = (ids: string[]) =>
        app.save(
          { moderatorRoleIds: ids },
          secret,
          "moderation",
          "moderatorRoleIds",
        );
      expect((await saveRoles([guildId])).status).toBe(400);
      expect((await saveRoles([otherId])).status).toBe(400);
      app.setAdmin(false);
      expect((await saveRoles([staffRoleId])).status).toBe(403);
      app.setAdmin(true);
      const saved = await saveRoles([staffRoleId, staffRoleId]);
      expect(saved.status).toBe(200);
      expect(await saved.json()).toMatchObject({
        data: { config: { moderation: { moderatorRoleIds: [staffRoleId] } } },
      });
      await app.save({
        enabled: true,
        publicChannelId: publicId,
        reviewChannelId: reviewId,
      });
      const prompt = await app.act("command");
      await app.act("modal", prompt.modal?.custom_id);
      const pending = await prisma.confession.findFirstOrThrow({
        where: { guildId },
      });
      const options = { roleOnly: true };
      expect(
        (await app.act("button", `confession:review:${pending.id}`, options))
          .last?.content,
      ).toContain(confessionText);
      app.roles.delete(staffRoleId);
      expect(
        (await app.act("button", `confession:approve:${pending.id}`, options))
          .last?.content,
      ).toContain("Moderator Role");
      expect(app.posts).toHaveLength(0);
      app.roles.set(staffRoleId, staffRole);
      expect(
        (await app.act("button", `confession:approve:${pending.id}`, options))
          .last?.content,
      ).toContain("Confession posted");
      expect(app.posts).toHaveLength(1);
    });

    test("automatic posts respect the thread setting and stay published if thread creation fails", async () => {
      const app = fixture();
      await app.save({
        enabled: true,
        mode: "AUTOMATIC",
        publicChannelId: publicId,
      });
      const prompt = (await app.act("command")).modal!;
      await app.act("modal", prompt.custom_id);
      expect(app.posts).toHaveLength(1);
      expect(app.threads).toHaveLength(0);

      const saved = await app.save({ createThreads: true });
      expect(await saved.json()).toMatchObject({
        data: { config: { confessions: { createThreads: true } } },
      });
      await app.act("modal", prompt.custom_id, { userId: moderatorId });
      expect(app.posts).toHaveLength(2);
      expect(app.threads).toHaveLength(1);
      expect(app.threads[0]?.parentNonce).toBe(app.posts[1]?.nonce);

      app.setThreadError(new Error(confessionText));
      const result = await app.act("modal", prompt.custom_id, {
        userId: otherId,
      });
      expect(result.last?.content).toContain("Confession posted");
      expect(result.last?.content).toContain(
        "couldn’t create its discussion thread",
      );
      expect(app.posts).toHaveLength(3);
      expect(app.threads).toHaveLength(1);
      expect(
        await prisma.confession.count({
          where: { guildId, status: "PUBLISHED" },
        }),
      ).toBe(3);
      expect(app.logs.join(" ")).not.toContain(confessionText);
    });

    test("published confessions offer the same private form and submission cooldown as /confess", async () => {
      const app = fixture();
      await app.save({
        enabled: true,
        mode: "AUTOMATIC",
        publicChannelId: publicId,
      });
      const commandPrompt = (await app.act("command")).modal!;
      await app.act("modal", commandPrompt.custom_id);
      const row = JSON.parse(JSON.stringify(app.posts[0]?.components))[0];
      expect(row.components[0]).toMatchObject({
        custom_id: "confession:open",
        label: "Submit anonymously",
      });
      const options = {
        channelId: publicId,
        userId: authorId,
        ephemeral: false,
      };
      const button = await app.act(
        "button",
        row.components[0].custom_id,
        options,
      );
      expect(button.modal).toEqual(commandPrompt);
      expect(
        (await app.act("modal", button.modal!.custom_id)).last?.content,
      ).toContain("another confession");
      await app.save({
        publicChannelId: otherId,
        mode: "APPROVAL",
        reviewChannelId: reviewId,
      });
      expect(
        (await app.act("button", "confession:open", options)).last?.content,
      ).toContain("no longer active");
      const approval = await app.act("button", "confession:open", {
        ...options,
        channelId: otherId,
      });
      expect(approval.modal?.title).toBe("Send for anonymous review");
      await app.save({ enabled: false });
      expect(
        (
          await app.act("button", "confession:open", {
            ...options,
            channelId: otherId,
          })
        ).last?.content,
      ).toContain("unavailable");
    });

    test("administrators can create a private reports channel and send a test while reporting is disabled", async () => {
      const app = fixture();
      const channelId = "410000000000000008";
      const roleId = "410000000000000009";
      app.setAdmin(false);
      expect(
        (await app.setup({ action: "create", roleIds: [roleId] })).status,
      ).toBe(403);
      app.setAdmin(true);
      expect(
        (await app.setup({ action: "create", roleIds: [guildId] })).status,
      ).toBe(400);
      expect(
        (await app.save({ reportsEnabled: true }, secret, "reports")).status,
      ).toBe(400);
      const created = await app.setup({ action: "create", roleIds: [roleId] });
      expect(await created.json()).toMatchObject({
        data: { channel: { id: channelId, name: "reports" } },
      });
      expect(app.channelCreations[0]?.permissionOverwrites).toEqual([
        {
          id: guildId,
          type: OverwriteType.Role,
          deny: [PermissionFlagsBits.ViewChannel],
        },
        {
          id: botId,
          type: OverwriteType.Member,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
          ],
        },
        {
          id: roleId,
          type: OverwriteType.Role,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.ManageMessages,
          ],
        },
      ]);
      expect(
        await prisma.guildConfig.findUnique({ where: { guildId } }),
      ).toBeNull();
      expect(
        (await app.save({ reportChannelId: channelId }, secret, "reports"))
          .status,
      ).toBe(200);
      expect((await app.setup({ action: "test" })).status).toBe(200);
      expect(app.reportNotices[0]?.content).toContain("test notice");
      expect(await prisma.messageReport.count({ where: { guildId } })).toBe(0);
    });

    test("message context reports group submissions, preserve privacy, and support moderation decisions", async () => {
      const app = fixture();
      const regular = "410000000000000101";
      const confession = "410000000000000102";
      expect(
        (await app.act("context", undefined, { messageId: regular })).last
          ?.content,
      ).toContain("unavailable");
      const channelId = "410000000000000008";
      await app.setup({ action: "create", roleIds: [] });
      await app.save(
        { reportsEnabled: true, reportChannelId: channelId },
        secret,
        "reports",
      );
      const report = async (
        messageId: string,
        userId: string,
        reason?: string,
      ) => {
        const prompt = await app.act("context", undefined, {
          messageId,
          userId,
        });
        expect(prompt.modal?.title).toBe("Report Message");
        return app.act("modal", prompt.modal!.custom_id, { userId, reason });
      };
      expect(
        (await report(regular, authorId, "made up")).last?.content,
      ).toContain("Choose a reason");
      await Promise.all([report(regular, authorId), report(regular, otherId)]);
      const duplicate = await report(regular, authorId);
      expect(duplicate.last?.content).toContain("already reported");
      expect(app.reportNotices).toHaveLength(1);
      const first = await prisma.messageReport.findFirstOrThrow({
        where: { messageId: regular },
      });
      expect(
        await prisma.messageReportSubmission.count({
          where: { reportId: first.id },
        }),
      ).toBe(2);
      expect(JSON.stringify(app.reportNotices)).not.toContain(confessionText);
      expect(JSON.stringify(app.reportNotices)).not.toContain(authorId);
      expect(
        (
          await app.save(
            { moderatorRoleIds: [staffRoleId] },
            secret,
            "moderation",
            "moderatorRoleIds",
          )
        ).status,
      ).toBe(200);
      const options = { channelId, userId: moderatorId, roleOnly: true };
      const view = await app.act(
        "button",
        `message-report:view:${first.id}.0`,
        { ...options, ephemeral: false },
      );
      expect(JSON.stringify(view.last)).toContain(regular);
      expect(JSON.stringify(view.last)).toContain("Harassment");
      expect(JSON.stringify(view.last)).not.toContain(authorId);
      const dismissal = await app.act(
        "button",
        `message-report:dismiss:${first.id}.0`,
        options,
      );
      expect(dismissal.last?.content).toBe("Report dismissed.");
      expect(app.deletedMessages).toEqual([]);

      await app.save({
        enabled: true,
        mode: "AUTOMATIC",
        publicChannelId: publicId,
      });
      const prompt = (await app.act("command")).modal!;
      await app.act("modal", prompt.custom_id);
      expect(app.posts).toHaveLength(1);
      await report(confession, authorId);
      const second = await prisma.messageReport.findFirstOrThrow({
        where: { messageId: confession },
      });
      const action = `message-report:delete:${second.id}.0`;
      app.setBotCanDelete(false);
      expect(
        (await app.act("button", action, options)).last?.content,
      ).toContain("Samy needs access and Manage Messages");
      app.setBotCanDelete(true);
      app.setDeleteError(discordMessageError(50013, 403));
      expect(
        (await app.act("button", action, options)).last?.content,
      ).toContain("still open");
      app.setDeleteError();
      await Promise.all([
        app.act("button", action, options),
        app.act("button", action, options),
      ]);
      expect(app.deletedMessages).toEqual([confession]);
      expect(
        await prisma.messageReport.findUnique({ where: { id: second.id } }),
      ).toMatchObject({ status: "REMOVED" });

      const gone = "410000000000000103";
      await report(gone, authorId);
      const third = await prisma.messageReport.findFirstOrThrow({
        where: { messageId: gone },
      });
      app.setDeleteError(discordMessageError(10008, 404));
      expect(
        (
          await app.act(
            "button",
            `message-report:delete:${third.id}.0`,
            options,
          )
        ).last?.content,
      ).toBe("Reported message removed.");
      app.hideSource();
      expect(
        (await app.act("button", `message-report:view:${third.id}.0`, options))
          .last?.content,
      ).toContain("don’t have access");
      await prisma.messageReport.updateMany({
        where: { guildId },
        data: { expiresAt: new Date(0) },
      });
      await expireReports();
      expect(
        await prisma.messageReportSubmission.count({ where: { guildId } }),
      ).toBe(0);
    });

    test("message report rate limits survive requests and moderator notices stay with the original channel", async () => {
      const app = fixture();
      await app.save(
        { reportsEnabled: true, reportChannelId: reviewId },
        secret,
        "reports",
      );
      const input = {
        guildId,
        sourceChannelId: publicId,
        reportChannelId: reviewId,
        reporter: "test-reporter",
        reason: "Other",
        details: null,
      };
      for (let index = 0; index < 5; index++) {
        expect(
          (
            await acceptReport({
              ...input,
              messageId: `41000000000000100${index}`,
            })
          ).report,
        ).toBeDefined();
      }
      expect(
        (await acceptReport({ ...input, messageId: "410000000000001005" }))
          .error,
      ).toContain("five reports");
      const report = await prisma.messageReport.findFirstOrThrow({
        where: { messageId: "410000000000001000" },
      });
      await prisma.messageReport.update({
        where: { id: report.id },
        data: { notice: "SENT" },
      });
      await app.save({ reportChannelId: otherId }, secret, "reports");
      const accepted = await acceptReport({
        ...input,
        reporter: "second-reporter",
        reportChannelId: otherId,
        messageId: report.messageId,
      });
      expect(accepted.sendNotice).toBe(false);
      expect(accepted.report?.reportChannelId).toBe(reviewId);
    });

    test("rejects stale forms and unavailable channels and expires reviews when routes change", async () => {
      const app = fixture();
      await app.save({
        enabled: true,
        publicChannelId: publicId,
        reviewChannelId: reviewId,
      });
      const old = (await app.act("command")).modal!;
      await app.save({ mode: "AUTOMATIC" });
      expect((await app.act("modal", old.custom_id)).last?.content).toContain(
        "settings changed",
      );
      const automatic = (await app.act("command")).modal!;
      expect(automatic.title).toBe("Post anonymously");
      expect(
        (await app.act("modal", automatic.custom_id)).last?.content,
      ).toContain("posted");
      expect(app.posts).toHaveLength(1);
      await app.save({ mode: "APPROVAL" });
      const pendingPrompt = (await app.act("command")).modal!;
      await app.act("modal", pendingPrompt.custom_id, { userId: otherId });
      const pending = await prisma.confession.findFirstOrThrow({
        where: { guildId, status: "PENDING" },
      });
      await app.save({ enabled: false });
      expect(
        (await app.act("button", `confession:approve:${pending.id}`)).last
          ?.content,
      ).toContain("paused");
      await app.save({ enabled: true, publicChannelId: otherId });
      expect(
        await prisma.confession.findUnique({ where: { id: pending.id } }),
      ).toMatchObject({ status: "EXPIRED", text: null });
      app.channels.delete(otherId);
      const unavailable = (await app.act("command")).modal!;
      expect(
        (await app.act("modal", unavailable.custom_id, { userId: moderatorId }))
          .last?.content,
      ).toContain("channel is unavailable");
      expect(app.notices).toHaveLength(1);
    });

    test("confirmed posting failures can retry, while uncertain deliveries remain blocked", async () => {
      const app = fixture();
      await app.save({
        enabled: true,
        publicChannelId: publicId,
        reviewChannelId: reviewId,
      });
      const prompt = (await app.act("command")).modal!;
      await app.act("modal", prompt.custom_id);
      const pending = await prisma.confession.findFirstOrThrow({
        where: { guildId },
      });
      app.setPublicError(
        new DiscordAPIError(
          { code: 50013, message: "Missing permissions" },
          50013,
          403,
          "POST",
          "https://discord.test",
          { body: { confessionText }, files: [] },
        ),
      );
      const action = `confession:approve:${pending.id}`;
      expect((await app.act("button", action)).last?.content).toContain(
        "declined",
      );
      expect(
        await prisma.confession.findUnique({ where: { id: pending.id } }),
      ).toMatchObject({ status: "PENDING" });
      app.setPublicError(new Error(confessionText));
      expect((await app.act("button", action)).last?.content).toContain(
        "could not confirm",
      );
      expect(
        await prisma.confession.findUnique({ where: { id: pending.id } }),
      ).toMatchObject({ status: "UNCERTAIN", text: null });
      app.setPublicError(undefined);
      expect((await app.act("button", action)).last?.content).toContain(
        "Publishing was started",
      );
      expect(app.posts).toHaveLength(0);
      expect(app.logs.join(" ")).not.toContain(confessionText);
    });

    test("enforces persistent cooldowns, server and queue limits, and expiry", async () => {
      const app = fixture();
      await app.save({
        enabled: true,
        publicChannelId: publicId,
        reviewChannelId: reviewId,
        cooldownSeconds: 60,
      });
      const { revision } = await readConfessionSettings(guildId);
      const digest = confessionDigest(secret, guildId, authorId);
      const sameMember = await Promise.all([
        admitConfession(guildId, revision, digest, confessionText),
        admitConfession(guildId, revision, digest, confessionText),
      ]);
      expect(sameMember.filter((result) => result.record)).toHaveLength(1);
      const cooldown = await prisma.confessionCooldown.findFirstOrThrow({
        where: { guildId },
      });
      expect(cooldown.digest).toBe(digest);
      const bulk = await Promise.all(
        Array.from({ length: 23 }, (_, index) =>
          admitConfession(
            guildId,
            revision,
            `different-${index}`,
            confessionText,
          ),
        ),
      );
      expect(bulk.filter((result) => result.record)).toHaveLength(19);
      expect(bulk.find((result) => result.error)?.error).toContain(
        "submission limit",
      );
      const earlier = new Date(Date.now() - 11 * 60_000);
      await prisma.confession.updateMany({
        where: { guildId },
        data: { createdAt: earlier },
      });
      await prisma.confession.createMany({
        data: Array.from({ length: 80 }, () => ({
          id: crypto.randomUUID(),
          guildId,
          publicChannelId: publicId,
          reviewChannelId: reviewId,
          status: "PENDING",
          text: confessionText,
          createdAt: earlier,
        })),
      });
      expect(
        (await admitConfession(guildId, revision, "new-digest", confessionText))
          .error,
      ).toContain("queue is full");
      const result = await app.act(
        "button",
        `confession:reject:${sameMember.find((item) => item.record)!.record!.id}`,
      );
      expect(result.last?.content).toBe("Confession rejected.");
      expect(
        (await admitConfession(guildId, revision, "new-digest", confessionText))
          .record?.status,
      ).toBe("PENDING");
      const expired = new Date(Date.now() - 8 * 24 * 60 * 60_000);
      await prisma.confession.updateMany({
        where: { guildId },
        data: { createdAt: expired },
      });
      await prisma.confessionCooldown.updateMany({
        where: { guildId },
        data: { expiresAt: expired },
      });
      await expireConfessions();
      expect(await prisma.confession.count({ where: { guildId } })).toBe(0);
      expect(
        await prisma.confessionCooldown.count({ where: { guildId } }),
      ).toBe(0);
    });
  },
);
