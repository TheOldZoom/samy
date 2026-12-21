import { automodService } from "@/modules/automod/service";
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
import { guildFeatures } from "./guild-features";
import { isModuleEnabled } from "@/modules/settings";
import { guildCases } from "./guild-cases";
import { guildData, invalidateGuildData } from "./guild-data";
import { guildModerationRecords } from "./guild-moderation-records";
import { changeLockdown } from "./lockdown-action";
import { getModerationJob, queueModerationJob } from "./moderation-jobs";
import { sendVerificationPanel, updateGuildSettings } from "./guild-settings";
import { memberModuleScript } from "@/modules/messages";
import { previewMemberMessage } from "./member-message-preview";
import { previewBirthdayMessage, sendBirthdayTest } from "./birthday-settings";
import { previewInvokeMessage, sendInvokeTest } from "./invoke-message";
import { publishMessage } from "./publish-message";
import {
  authorizeCommandSync,
  syncModeratorCommands,
} from "./moderator-command-sync";
import { reportsSetup } from "@/reports/settings";
import { listVerificationFlags, reviewVerificationFlag } from "./verification";
import {
  guildLogsSettings,
  guildRecentLogs,
  guildInviteStats,
  guildAnalyticsSettings,
  guildAnalyticsSummary,
} from "./guild-logs-analytics";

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
  if (
    action.method === "PUT" &&
    action.resource === "settings" &&
    action.body.section === "lockdown"
  )
    return withModerationLock(guild.id, guild.id, "lockdown", () =>
      executeForGuild(client, guild, action),
    );
  if (
    (action.method === "PUT" &&
      action.resource === "settings" &&
      action.body.section === "verification") ||
    (action.method === "POST" && action.resource === "verification-panel")
  )
    return withModerationLock(guild.id, guild.id, "verification-setup", () =>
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
  const body = action.body;
  if (!member || !member.permissions.has(PermissionFlagsBits.ManageGuild))
    return fail(403, "Manage Server permission is required");
  if (
    action.method === "GET" &&
    ["cases", "warnings", "notes"].includes(action.resource)
  ) {
    if (!member.permissions.has(PermissionFlagsBits.ModerateMembers))
      return fail(
        403,
        "Timeout Members permission is required to review moderation records",
      );
    if (action.resource === "cases") return guildCases(guild.id, action.body);
    if (action.resource === "warnings" || action.resource === "notes")
      return guildModerationRecords(guild.id, action.resource, action.body);
  }
  if (action.resource === "automod") {
    if (!process.env.WEBSITE_API_SECRET)
      return fail(503, "AutoMod requires private API authentication");
    return automodService(guild, member, action.method, body);
  }
  if (action.resource === "features")
    return guildFeatures(client, guild, member, action.method, body);
  const isAdmin = member.permissions.has(PermissionFlagsBits.Administrator);
  if (action.method === "POST" && action.resource === "command-sync") {
    if (!process.env.WEBSITE_API_SECRET)
      return fail(503, "Discord command sync requires private API authentication");
    if (!isAdmin) return fail(403, "Administrator permission is required");
    const authorization = await authorizeCommandSync(client, member.id, body);
    if (!("accessToken" in authorization)) return authorization;
    const job = queueModerationJob(
      client,
      guild.id,
      "Discord command sync",
      async (report) => {
        const current = await guild.members.fetch({
          user: member.id,
          force: true,
        });
        if (!current.permissions.has(PermissionFlagsBits.Administrator))
          throw new Error("Administrator permission is required");
        return {
          result: await syncModeratorCommands(client, guild, authorization, report),
        };
      },
    );
    return { status: 202, data: job };
  }
  if (action.method === "GET" && action.resource === "guild")
    return okay(await guildData(guild, isAdmin));
  if (
    [
      "logs",
      "log-activity",
      "invites",
      "analytics",
      "analytics-summary",
    ].includes(action.resource)
  ) {
    if (action.resource === "logs") {
      if (action.method === "POST") {
        if (!member.permissions.has(PermissionFlagsBits.ManageChannels))
          return fail(
            403,
            "Manage Channels permission is required to create log channels",
          );
        return guildLogsSettings(guild, "POST", body);
      }
      if (action.method === "GET" || action.method === "PATCH")
        return guildLogsSettings(guild, action.method, body);
      return fail(405, "Method not allowed");
    }
    if (action.resource === "log-activity")
      return action.method === "GET"
        ? guildRecentLogs(guild.id, body)
        : fail(405, "Method not allowed");
    if (action.resource === "invites")
      return action.method === "GET"
        ? guildInviteStats(guild.id)
        : fail(405, "Method not allowed");
    if (action.resource === "analytics")
      return guildAnalyticsSettings(
        guild,
        action.method === "PATCH" ? "PATCH" : "GET",
        body,
      );
    if (action.resource === "analytics-summary")
      return action.method === "GET"
        ? guildAnalyticsSummary(guild, body)
        : fail(405, "Method not allowed");
  }
  if (action.method === "GET" && action.resource === "moderation-jobs") {
    const job = getModerationJob(guild.id, str(body.jobId));
    return job ? okay(job) : fail(404, "Moderation job was not found");
  }
  if (action.method === "GET" && action.resource === "verification-flags")
    return listVerificationFlags(guild.id);
  if (action.method === "PUT" && action.resource === "verification-flags")
    return reviewVerificationFlag(guild.id, action.userId, body);
  if (action.method === "POST" && action.resource === "verification-panel") {
    if (!isAdmin)
      return fail(
        403,
        "Administrator permission is required to send a verification panel",
      );
    if (!(await isModuleEnabled(guild.id, "verification")))
      return fail(409, "Enable the Verification module before sending a panel");
    return sendVerificationPanel(client, guild);
  }
  if (action.method === "POST" && action.resource === "lockdown") {
    if (!isAdmin)
      return fail(
        403,
        "Administrator permission is required to change server lockdown",
      );
    if (typeof body.active !== "boolean")
      return fail(400, "Choose whether to enable or lift lockdown");
    const active = body.active;
    if (active && !(await isModuleEnabled(guild.id, "moderation")))
      return fail(
        409,
        "Enable the Moderation module before locking the server",
      );
    const reason = typeof body.reason === "string" ? body.reason.trim() : null;
    if (reason && reason.length > 500)
      return fail(400, "Use 500 characters or fewer for the reason");
    const job = queueModerationJob(
      client,
      guild.id,
      active ? "Lockdown" : "Restore permissions",
      async (report) => {
        const result = await changeLockdown(
          client,
          guild,
          member.user,
          active,
          reason,
          (completed, total) => report({ completed, total }),
        );
        if (!result.ok) throw new Error(result.message);
        invalidateGuildData(guild);
        const notices = [
          result.failed
            ? `${result.failed} channel${result.failed === 1 ? "" : "s"} could not be updated; check Samy's permissions.`
            : null,
          result.noticesMissed
            ? `Samy could not post a notice in ${result.noticesMissed} channel${result.noticesMissed === 1 ? "" : "s"}.`
            : null,
          result.bypassed
            ? `Other role or member-specific allows may still permit messages in ${result.bypassed} channel${result.bypassed === 1 ? "" : "s"}.`
            : null,
        ].filter(Boolean);
        return notices.length ? notices.join(" ") : undefined;
      },
    );
    return { status: 202, data: job };
  }
  if (action.method === "POST" && action.resource === "preview") {
    const script = str(body.script);
    return previewMemberMessage(
      guild,
      body.memberModule === "welcome-dms" ||
        body.memberModule === "boost-thanks"
        ? memberModuleScript(script)
        : script,
    );
  }
  if (action.method === "POST" && action.resource === "invoke-preview")
    return previewInvokeMessage(guild, body, member.user);
  if (action.method === "POST" && action.resource === "invoke-test")
    return sendInvokeTest(client, guild, member, body);
  if (action.method === "POST" && action.resource === "messages")
    return publishMessage(client, guild, body, member.user);
  if (action.method === "POST" && action.resource === "birthdays-preview")
    return previewBirthdayMessage(guild, body);
  if (action.method === "POST" && action.resource === "birthdays-test")
    return sendBirthdayTest(client, guild, member, body);
  if (action.method === "POST" && action.resource === "reports-setup") {
    if (!process.env.WEBSITE_API_SECRET)
      return fail(503, "Report setup requires private API authentication");
    if (!isAdmin) return fail(403, "Administrator permission is required");
    const result = await reportsSetup(guild, body);
    if (body.action === "create") invalidateGuildData(guild);
    return result;
  }
  if (action.method === "PUT" && action.resource === "settings")
    return saveSettings(client, guild, isAdmin, body, member);
  return fail(405, "Method not allowed");
}

async function saveSettings(
  client: Client,
  guild: Guild,
  isAdmin: boolean,
  body: Body,
  member: GuildMember,
): Promise<Result> {
  let error: Result | undefined;
  try {
    error = await updateGuildSettings(client, guild, isAdmin, body, member);
  } finally {
    invalidateGuildData(guild);
  }
  return error ?? okay(await guildData(guild, isAdmin));
}
