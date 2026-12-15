import {
  DiscordAPIError,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  type Guild,
  type GuildMember,
} from "discord.js";
import type Client from "@/classes/Client";
import { withModerationLock } from "@/utils/moderationLocks";
import {
  fail,
  okay,
  str,
  type Body,
  type Result,
} from "../http/private-response";
import { guildCases } from "./guild-cases";
import { guildData, invalidateGuildData } from "./guild-data";
import { updateGuildSettings } from "./guild-settings";
import { previewMemberMessage } from "./member-message-preview";
import { publishMessage } from "./publish-message";

export type GuildAction = {
  guildId: string;
  userId: string;
  method: string;
  resource: string;
  body: Body;
};

export async function executeGuildAction(
  client: Client,
  action: GuildAction,
): Promise<Result | null> {
  const guild = client.guilds.cache.get(action.guildId);
  if (!guild) return null;
  if (guild.available === false)
    return fail(503, "This server is temporarily unavailable on Discord");
  if (
    action.method === "PUT" &&
    action.resource === "settings" &&
    action.body.section === "moderation"
  )
    return withModerationLock(guild.id, guild.id, "dashboard-setup", () =>
      executeForGuild(client, guild, action),
    );
  return executeForGuild(client, guild, action);
}

async function executeForGuild(
  client: Client,
  guild: Guild,
  action: GuildAction,
): Promise<Result> {
  const member = await guild.members
    .fetch({ user: action.userId, force: true })
    .catch((error: unknown) => {
      if (
        error instanceof DiscordAPIError &&
        error.code === RESTJSONErrorCodes.UnknownMember
      )
        return null;
      throw error;
    });
  if (!member || !member.permissions.has(PermissionFlagsBits.ManageGuild))
    return fail(403, "Manage Server permission is required");
  if (action.method === "GET" && action.resource === "cases") {
    if (!member.permissions.has(PermissionFlagsBits.ModerateMembers))
      return fail(
        403,
        "Timeout Members permission is required to review cases",
      );
    return guildCases(guild.id, action.body);
  }
  const isAdmin = member.permissions.has(PermissionFlagsBits.Administrator);
  if (action.method === "GET" && action.resource === "guild")
    return okay(await guildData(guild, isAdmin));
  const body = action.body;
  if (action.method === "POST" && action.resource === "preview")
    return previewMemberMessage(guild, str(body.script));
  if (action.method === "POST" && action.resource === "messages")
    return publishMessage(client, guild, body);
  if (action.method === "PUT" && action.resource === "settings")
    return saveSettings(guild, isAdmin, body, member);
  return fail(405, "Method not allowed");
}

async function saveSettings(
  guild: Guild,
  isAdmin: boolean,
  body: Body,
  member: GuildMember,
): Promise<Result> {
  let error: Result | undefined;
  try {
    error = await updateGuildSettings(guild, isAdmin, body, member);
  } finally {
    invalidateGuildData(guild);
  }
  return error ?? okay(await guildData(guild, isAdmin));
}
