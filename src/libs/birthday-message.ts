import type { Guild, User } from "discord.js";

import {
  buildScriptMessage,
  replaceVariables,
  type BuildScriptMessageResult,
  type VariableMember,
  type VariableSource,
} from "@/libs/scripting";
import { toVariableGuild } from "@/libs/scripting/variables";

export const DEFAULT_BIRTHDAY_MESSAGE =
  "🎉 Happy birthday, {user}! Hope your day is as awesome as you are. {role}";

export const sampleBirthdayUser: User = {
  id: "100000000000000000",
  username: "mika",
  globalName: "Mika",
  discriminator: "0",
  bot: false,
  displayAvatarURL: () =>
    "https://cdn.discordapp.com/embed/avatars/0.png",
} as unknown as User;

export const sampleBirthdayMember: VariableMember = {
  nick: "Mika",
  roles: [],
  joined_at: "2026-01-01T12:00:00.000Z",
  premium_since: null,
};

export function birthdayVariableSource(params: {
  guild: Guild;
  user: User;
  member?: VariableSource["member"];
  roleId: string | null;
  roleName?: string | null;
}): VariableSource {
  const roleMention = params.roleId ? `<@&${params.roleId}>` : "";

  return {
    user: params.user,
    guild: toVariableGuild(params.guild),
    member: params.member ?? null,
    extra: {
      "{role}": roleMention,
      "{role.id}": params.roleId ?? "",
      "{role.name}": params.roleName ?? "",
      "{birthday.role}": roleMention,
      "{birthday.role.id}": params.roleId ?? "",
      "{birthday.role.name}": params.roleName ?? "",
    },
  };
}

export function buildBirthdayMessage(
  script: string,
  params: {
    guild: Guild;
    user: User;
    member?: VariableSource["member"];
    roleId: string | null;
    roleName?: string | null;
  },
): BuildScriptMessageResult {
  return buildScriptMessage(
    replaceVariables(script, birthdayVariableSource(params)),
  );
}

export function birthdayVariablesDoc(): Array<{
  variable: string;
  example: string;
  description: string;
}> {
  return [
    {
      variable: "{user}",
      example: "@Mika",
      description: "Mentions the birthday user.",
    },
    {
      variable: "{user.displayname}",
      example: "Mika",
      description: "Global name or username of the birthday user.",
    },
    {
      variable: "{server}",
      example: "My Community",
      description: "Name of the server where birthdays are announced.",
    },
    {
      variable: "{role}",
      example: "@Birthday",
      description: "Mentions the configured birthday role, if any.",
    },
    {
      variable: "{role.name}",
      example: "Birthday",
      description: "Name of the configured birthday role.",
    },
  ];
}
