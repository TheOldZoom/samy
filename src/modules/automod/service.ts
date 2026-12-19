import {
  PermissionFlagsBits as P,
  type Guild,
  type GuildMember,
} from "discord.js";
import { z } from "zod";
import { fail, okay, type Body } from "@/api/http/private-response";
import {
  changeConfiguration,
  configuration,
  strikeTotal,
  testRule,
} from "./config";
import { listIncidents, reverseStrike } from "./incidents";
import { snowflake } from "./model";

export async function automodService(
  guild: Guild,
  member: GuildMember,
  method: string,
  body: Body,
) {
  if (!member.permissions.has(P.ManageGuild))
    return fail(403, "Manage Server permission is required");
  if (method === "PATCH") return changeConfiguration(guild, member, body);
  if (method === "POST" && body.operation === "test")
    return testRule(guild, member, body);
  if (method === "GET" && !body.view)
    return okay(await configuration(guild, member));
  if (
    (method === "GET" &&
      ["incidents", "strikes"].includes(String(body.view))) ||
    (method === "POST" && body.operation === "reverse")
  ) {
    if (!member.permissions.has(P.ModerateMembers))
      return fail(
        403,
        "Timeout Members permission is required to review AutoMod evidence",
      );
    if (method === "POST") {
      const parsed = z
        .object({
          incidentId: z.uuid(),
          reason: z.string().trim().min(1).max(500),
        })
        .safeParse(body);
      if (!parsed.success)
        return fail(400, "Enter a reversal reason of up to 500 characters");
      return reverseStrike(
        guild.id,
        parsed.data.incidentId,
        member.id,
        parsed.data.reason,
      );
    }
    if (body.view === "strikes") {
      const parsed = snowflake.safeParse(body.userId);
      if (!parsed.success) return fail(400, "Choose a member");
      return okay({ weight: await strikeTotal(guild.id, parsed.data) });
    }
    const cursor = body.cursor ? z.uuid().safeParse(body.cursor) : null;
    if (cursor && !cursor.success) return fail(400, "Invalid incident page");
    return okay(await listIncidents(guild.id, cursor?.data));
  }
  return fail(405, "Method not allowed");
}
