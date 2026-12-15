import {
  ChannelType,
  DiscordAPIError,
  DiscordjsError,
  DiscordjsErrorCodes,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  Routes,
  type Client,
  type Guild,
  type GuildMember,
} from "discord.js";
import prisma from "@/libs/Prisma";
import type { GuildConfig } from "@/libs/prisma/client";
import { withModerationLock } from "@/utils/moderationLocks";
import {
  fail,
  okay,
  snowflake,
  type Body,
  type Result,
} from "../http/private-response";

const bumpCooldownMs = 2 * 60 * 60 * 1000;
const inviteCodePattern = /^[a-zA-Z0-9_-]+$/;
const maxDescriptionLength = 1_024;

export const showcaseListingSelect = {
  showcaseTags: true,
  showcaseDescription: true,
  showcaseInviteCode: true,
  showcaseBumpedAt: true,
  showcaseBumpCount: true,
} as const;

export function showcaseListingFields(
  listing: Pick<GuildConfig, keyof typeof showcaseListingSelect>,
) {
  return {
    tags: listing.showcaseTags,
    descriptionMarkdown: listing.showcaseDescription,
    joinAvailable: Boolean(listing.showcaseInviteCode),
    bumpedAt: listing.showcaseBumpedAt?.toISOString() ?? null,
    bumpCount: listing.showcaseBumpCount,
  };
}

export function showcaseChannelAllowed(
  bot: GuildMember,
  channel: Parameters<GuildMember["permissionsIn"]>[0],
) {
  const permissions = bot.permissionsIn(channel);
  return (
    permissions.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.CreateInstantInvite,
    ]) &&
    (permissions.has(PermissionFlagsBits.ManageChannels) ||
      bot.permissions.has(PermissionFlagsBits.ManageGuild))
  );
}

function discordMissing(error: unknown, ...codes: number[]) {
  return error instanceof DiscordAPIError && codes.includes(Number(error.code));
}

export async function unlistDeletedShowcaseChannel(
  guildId: string,
  channelId: string,
) {
  return withModerationLock(guildId, guildId, "showcase", () =>
    clearDeletedShowcaseChannel(guildId, channelId),
  );
}

async function clearDeletedShowcaseChannel(guildId: string, channelId: string) {
  const { count } = await prisma.guildConfig.updateMany({
    where: {
      guildId,
      publicShowcaseEnabled: true,
      showcaseChannelId: channelId,
    },
    data: {
      publicShowcaseEnabled: false,
      showcaseChannelId: null,
      showcaseInviteCode: null,
    },
  });
  return count > 0;
}

export async function reconcileShowcaseChannel(
  client: Client,
  guildId: string,
  channelId: string,
) {
  try {
    await client.rest.get(Routes.channel(channelId));
    return false;
  } catch (error) {
    if (discordMissing(error, RESTJSONErrorCodes.UnknownChannel))
      return unlistDeletedShowcaseChannel(guildId, channelId);
    if (
      discordMissing(
        error,
        RESTJSONErrorCodes.MissingAccess,
        RESTJSONErrorCodes.MissingPermissions,
      )
    )
      return false;
    throw error;
  }
}

async function revokeInvite(client: Client, code: string) {
  try {
    await client.rest.delete(Routes.invite(code), {
      reason: "Samy showcase invite cleanup",
    });
    return true;
  } catch (error) {
    return discordMissing(error, RESTJSONErrorCodes.UnknownInvite);
  }
}

async function createShowcaseInvite(
  guild: Guild,
  channelId: string,
  member?: GuildMember,
): Promise<{ code: string } | { error: Result; channelDeleted?: true }> {
  try {
    const [channel, bot] = await Promise.all([
      guild.channels.fetch(channelId, { force: true }),
      guild.members.fetchMe({ force: true }),
      guild.roles.fetch(),
    ]);
    if (
      channel?.type !== ChannelType.GuildText ||
      (member &&
        !member.permissionsIn(channel).has(PermissionFlagsBits.ViewChannel))
    )
      return {
        error: fail(400, "Choose a text channel you can view in this server."),
      };
    if (!showcaseChannelAllowed(bot, channel))
      return {
        error: fail(
          403,
          "In this channel, give Samy View Channel and Create Invite. Samy also needs Manage Channel or Manage Server to revoke its old invites.",
        ),
      };

    const invite = await channel.createInvite({
      maxAge: 0,
      maxUses: 0,
      unique: true,
      reason: "Public listing enabled in Samy Showcase",
    });
    return { code: invite.code };
  } catch (error) {
    if (
      error instanceof DiscordjsError &&
      error.code === DiscordjsErrorCodes.GuildChannelUnowned
    )
      return { error: fail(400, "Choose a text channel in this server.") };
    if (discordMissing(error, RESTJSONErrorCodes.UnknownChannel))
      return {
        channelDeleted: true,
        error: fail(
          400,
          "That channel was deleted. Choose another invite channel.",
        ),
      };
    if (
      discordMissing(
        error,
        RESTJSONErrorCodes.MissingAccess,
        RESTJSONErrorCodes.MissingPermissions,
      )
    )
      return {
        error: fail(
          403,
          "Samy lost access to this channel or permission to create invites. Check its channel permissions and try again.",
        ),
      };
    return {
      error: fail(
        502,
        "Discord could not create a showcase invite. Try again in a moment.",
      ),
    };
  }
}

export async function restoreShowcaseInvite(guild: Guild, channelId: string) {
  return withModerationLock(guild.id, guild.id, "showcase", async () => {
    const missingInvite = {
      guildId: guild.id,
      publicShowcaseEnabled: true,
      showcaseChannelId: channelId,
      showcaseInviteCode: null,
    };
    const listing = await prisma.guildConfig.findUnique({
      where: missingInvite,
      select: { guildId: true },
    });
    if (!listing) return false;

    const invite = await createShowcaseInvite(guild, channelId);
    if ("error" in invite)
      return invite.channelDeleted
        ? clearDeletedShowcaseChannel(guild.id, channelId)
        : false;

    let saved = false;
    try {
      const { count } = await prisma.guildConfig.updateMany({
        where: missingInvite,
        data: { showcaseInviteCode: invite.code },
      });
      saved = count > 0;
      return saved;
    } finally {
      if (!saved) await revokeInvite(guild.client, invite.code);
    }
  });
}

function normalizeTags(input: unknown) {
  if (!Array.isArray(input) || input.length > 5) return null;
  const tags = [];
  for (const value of input) {
    if (typeof value !== "string") return null;
    const tag = value.trim().replace(/\s+/g, " ").toLowerCase();
    if (!tag || tag.length > 24) return null;
    tags.push(tag);
  }
  return [...new Set(tags)];
}

export async function updateShowcase(
  guild: Guild,
  member: GuildMember,
  body: Body,
) {
  const {
    enabled,
    channelId,
    tags: inputTags,
    description,
    replaceInvite,
    retryCleanup,
  } = body;
  const tags = inputTags === undefined ? undefined : normalizeTags(inputTags);
  if (
    tags === null ||
    typeof enabled !== "boolean" ||
    (channelId !== undefined && channelId !== null && !snowflake(channelId)) ||
    (replaceInvite !== undefined && typeof replaceInvite !== "boolean") ||
    (retryCleanup !== undefined && typeof retryCleanup !== "boolean")
  )
    return fail(
      400,
      "Choose a text channel and enter up to five tags of 24 characters each.",
    );
  if (
    description != null &&
    (typeof description !== "string" ||
      description.length > maxDescriptionLength ||
      description.includes("\0"))
  )
    return fail(400, "Enter a description of 1,024 characters or fewer.");

  // Website mutations and slash commands run on the owning shard.
  return withModerationLock(guild.id, guild.id, "showcase", async () => {
    const current = await prisma.guildConfig.findUnique({
      where: { guildId: guild.id },
    });
    if (retryCleanup)
      return finishCleanup(guild, current?.showcaseInviteCleanup ?? []);
    const selected =
      channelId === null || typeof channelId === "string"
        ? channelId
        : (current?.showcaseChannelId ?? null);
    let newCode: string | undefined;

    if (
      enabled &&
      (!selected ||
        !current?.showcaseInviteCode ||
        !current.publicShowcaseEnabled ||
        current.showcaseChannelId !== selected ||
        replaceInvite)
    ) {
      if (!selected)
        return fail(400, "Choose an invite channel in the Showcase dashboard.");
      const invite = await createShowcaseInvite(guild, selected, member);
      if ("error" in invite) return invite.error;
      newCode = invite.code;
    }

    const oldCode = current?.showcaseInviteCode;
    const cleanup = [
      ...new Set([
        ...(current?.showcaseInviteCleanup ?? []),
        ...(oldCode && (!enabled || newCode) ? [oldCode] : []),
      ]),
    ];
    const data = {
      publicShowcaseEnabled: enabled,
      showcaseChannelId: selected,
      showcaseTags: tags,
      showcaseDescription:
        typeof description === "string"
          ? description.trim() || null
          : description,
      showcaseInviteCode: enabled ? newCode : null,
      showcaseInviteCleanup: cleanup,
    };
    try {
      if (enabled && !newCode) {
        const { count } = await prisma.guildConfig.updateMany({
          where: {
            guildId: guild.id,
            publicShowcaseEnabled: true,
            showcaseChannelId: selected,
            showcaseInviteCode: oldCode,
          },
          data,
        });
        if (!count)
          return fail(
            409,
            "The listing changed while you were saving. Reload Showcase and try again.",
          );
      } else {
        await prisma.guildConfig.upsert({
          where: { guildId: guild.id },
          create: { guildId: guild.id, ...data },
          update: data,
        });
      }
    } catch (error) {
      if (newCode) await revokeInvite(guild.client, newCode);
      throw error;
    }

    return finishCleanup(guild, cleanup);
  });
}

async function finishCleanup(guild: Guild, cleanup: string[]) {
  const remaining = [];
  for (const code of cleanup) {
    if (!(await revokeInvite(guild.client, code))) remaining.push(code);
  }
  if (remaining.length < cleanup.length)
    await prisma.guildConfig.update({
      where: { guildId: guild.id },
      data: { showcaseInviteCleanup: remaining },
    });
  return okay({ cleanupPending: remaining.length > 0 });
}

export async function bumpShowcase(guildId: string) {
  const now = new Date();
  const bumped = await prisma.$transaction(async (tx) => {
    const { count } = await tx.guildConfig.updateMany({
      where: {
        guildId,
        publicShowcaseEnabled: true,
        OR: [
          { showcaseBumpedAt: null },
          {
            showcaseBumpedAt: { lte: new Date(now.getTime() - bumpCooldownMs) },
          },
        ],
      },
      data: { showcaseBumpedAt: now, showcaseBumpCount: { increment: 1 } },
    });
    if (!count) return false;
    await tx.showcaseBump.create({ data: { guildId, bumpedAt: now } });
    return true;
  });
  if (bumped) return { kind: "bumped" } as const;

  const listing = await prisma.guildConfig.findUnique({
    where: { guildId },
    select: { publicShowcaseEnabled: true, showcaseBumpedAt: true },
  });
  if (!listing?.publicShowcaseEnabled || !listing.showcaseBumpedAt)
    return { kind: "hidden" } as const;
  return {
    kind: "cooldown",
    nextBumpAt: new Date(listing.showcaseBumpedAt.getTime() + bumpCooldownMs),
  } as const;
}

export async function showcaseJoin(client: Client, guildId: string) {
  const unavailable = () =>
    fail(404, "This server’s showcase invite is unavailable.");
  const retry = () =>
    fail(503, "Discord could not verify this invite. Try again in a moment.");
  const listing = await prisma.guildConfig.findUnique({
    where: { guildId },
    select: {
      publicShowcaseEnabled: true,
      showcaseInviteCode: true,
      showcaseChannelId: true,
    },
  });
  const code = listing?.showcaseInviteCode;
  const channelId = listing?.showcaseChannelId;
  if (!listing?.publicShowcaseEnabled || !code || !channelId)
    return unavailable();

  let valid = false;
  try {
    if (!client.guilds.cache.has(guildId))
      await client.guilds.fetch({ guild: guildId, force: true, cache: false });

    if (inviteCodePattern.test(code)) {
      const invite = await client.fetchInvite(code);
      valid =
        invite.guild?.id === guildId &&
        invite.channel?.id === channelId &&
        (invite.expiresTimestamp === null ||
          invite.expiresTimestamp > Date.now());
    }
  } catch (error) {
    if (
      discordMissing(
        error,
        RESTJSONErrorCodes.UnknownGuild,
        RESTJSONErrorCodes.MissingAccess,
      )
    )
      return unavailable();
    if (!discordMissing(error, RESTJSONErrorCodes.UnknownInvite))
      return retry();
  }

  const checkedListing = {
    guildId,
    publicShowcaseEnabled: true,
    showcaseChannelId: channelId,
    showcaseInviteCode: code,
  };
  if (!valid) {
    try {
      if (await reconcileShowcaseChannel(client, guildId, channelId))
        return unavailable();
      await prisma.guildConfig.updateMany({
        where: checkedListing,
        data: { showcaseInviteCode: null },
      });
    } catch {
      return retry();
    }
    return unavailable();
  }

  const stillPublic = await prisma.guildConfig.findFirst({
    where: checkedListing,
    select: { guildId: true },
  });
  return stillPublic
    ? okay({ url: `https://discord.gg/${code}` })
    : unavailable();
}

export async function showcaseDetails(client: Client, guildId: string) {
  const unavailable = () => fail(404, "This server is not listed.");
  const readListing = () =>
    prisma.guildConfig.findUnique({
      where: { guildId, publicShowcaseEnabled: true },
      select: showcaseListingSelect,
    });
  const listing = await readListing();
  if (!listing) return unavailable();

  try {
    const cached = client.guilds.cache.get(guildId);
    const guild =
      cached ??
      (await client.guilds.fetch({
        guild: guildId,
        force: true,
        cache: false,
        withCounts: true,
      }));
    if (guild.available === false)
      return fail(503, "This server is temporarily unavailable.");
    const current = cached ? listing : await readListing();
    if (!current) return unavailable();
    return okay({
      id: guild.id,
      name: guild.name,
      icon: guild.iconURL({ size: 128 }),
      banner: guild.bannerURL({ size: 512 }),
      description: guild.description,
      memberCount:
        (cached ? guild.memberCount : guild.approximateMemberCount) ??
        guild.memberCount,
      ...showcaseListingFields(current),
    });
  } catch (error) {
    if (
      discordMissing(
        error,
        RESTJSONErrorCodes.UnknownGuild,
        RESTJSONErrorCodes.MissingAccess,
      )
    )
      return unavailable();
    return fail(
      503,
      "Discord could not load this server. Try again in a moment.",
    );
  }
}
