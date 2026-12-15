import type { Guild } from "discord.js";
import { buildScriptMessage, replaceVariables } from "@/libs/scripting";
import { toVariableGuild } from "@/libs/scripting/variables";
import { fail, okay } from "../http/private-response";

export function previewMemberMessage(guild: Guild, script: string) {
  if (!script.trim() || script.length > 16000)
    return fail(400, "Message must be between 1 and 16000 characters");

  const built = buildScriptMessage(
    replaceVariables(script, {
      user: {
        id: "100000000000000000",
        username: "mika",
        globalName: "Mika",
        discriminator: "0",
        bot: false,
        displayAvatarURL: () =>
          "https://cdn.discordapp.com/embed/avatars/0.png",
      },
      guild: toVariableGuild(guild),
      member: {
        nick: "Mika",
        roles: [],
        joined_at: "2026-01-01T12:00:00.000Z",
        premium_since: null,
      },
    }),
  );
  return built.success ? okay(built.message) : fail(400, built.error);
}
