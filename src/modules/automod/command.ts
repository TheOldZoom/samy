import {
  ApplicationCommandOptionType as O,
  PermissionFlagsBits as P,
  escapeMarkdown,
} from "discord.js";
import Command, { Subcommand, type CommandExecute } from "@/classes/Command";
import { automodService } from "./service";
import { configuration, readPolicy } from "./config";

export default function automodCommand() {
  const execute: CommandExecute = async (_client, interaction) => {
    if (!interaction.guild) return;
    await interaction.defer(true);
    const member = await interaction.guild.members.fetch({
      user: interaction.user.id,
      force: true,
    });
    if (!member.permissions.has(P.ManageGuild)) {
      await interaction.reply({
        content: "Manage Server permission is required.",
      });
      return;
    }
    const guild = interaction.guild;
    const options = interaction.options;
    const name = options.getSubcommand();
    const reply = (content: string) =>
      interaction.reply({
        content: content.slice(0, 1950),
        allowedMentions: { parse: [] },
      });
    if (name === "rules") {
      const data = await configuration(guild, member);
      const managed = data.rules.map(
        (row) =>
          `**${escapeMarkdown(row.definition.name)}** · ${row.definition.enabled ? "Enabled" : "Draft"} · ${row.definition.engine} · \`${row.id}\``,
      );
      const external = data.external.map(
        (row) => `**${escapeMarkdown(row.name)}** · Discord · Read only`,
      );
      const website = (
        process.env.WEBSITE_URL ?? "https://samy.zoomhub.xyz"
      ).replace(/\/$/, "");
      await reply(
        [
          `[AutoMod dashboard](${website}/dashboard/${guild.id}/automod)`,
          data.enabled ? "Enforcement enabled" : "Enforcement paused",
          data.discovery.error,
          ...[...managed, ...external].slice(0, 12),
          managed.length + external.length > 12
            ? "See the dashboard for all rules."
            : null,
          !managed.length && !external.length ? "No rules yet." : null,
        ]
          .filter(Boolean)
          .join("\n"),
      );
      return;
    }
    const policy = await readPolicy(guild.id);
    const id = options.getString("rule");
    const rule = id ? policy.rules.find((row) => row.id === id) : undefined;
    let result;
    if (name === "strikes") {
      const user = options.getUser("member", true);
      result = await automodService(guild, member, "GET", {
        view: "strikes",
        userId: user.id,
      });
      await reply(
        result.error?.message ??
          `<@${user.id}> has ${(result.data as { weight: number }).weight} active strike points.`,
      );
      return;
    }
    if (name === "exempt") {
      const targets = [
        options.getUser("member")?.id,
        options.getRole("role")?.id,
        options.getChannel("channel")?.id,
      ];
      const selected = targets.findIndex(Boolean);
      if (targets.filter(Boolean).length !== 1) {
        await reply("Choose one member, role, or channel.");
        return;
      }
      result = await automodService(guild, member, "PATCH", {
        operation: "exempt",
        revision: policy.config.revision,
        group: ["users", "roles", "channels"][selected],
        targetId: targets[selected],
        remove: options.getBoolean("remove") ?? false,
      });
      await reply(result.error?.message ?? "Global exemptions updated.");
      return;
    }
    if (!rule) {
      await reply("Rule not found. Use an ID from /automod rules.");
      return;
    }
    if (name === "test") {
      result = await automodService(guild, member, "POST", {
        operation: "test",
        rule: rule.definition,
        exceptions: rule.exceptions,
        ruleId: id,
        sample: {
          content: options.getString("message", true),
          userId: options.getUser("member")?.id,
          channelId: options.getChannel("channel")?.id ?? interaction.channelId,
        },
      });
      if (result.error) {
        await reply(result.error.message);
        return;
      }
      const data = result.data as {
        reason: string | null;
        exempt: string | null;
        proprietary: boolean;
        actions: string[];
        weight: number;
        nativeWarning?: string;
      };
      await reply(
        [
          data.exempt ??
            (data.reason
              ? escapeMarkdown(data.reason)
              : data.proprietary
                ? "Discord decides whether this matches."
                : "No match"),
          data.proprietary
            ? "The local tester cannot reproduce Discord’s proprietary detector."
            : null,
          data.nativeWarning,
          ...data.actions,
          `Strike impact: +${data.weight}`,
        ]
          .filter(Boolean)
          .join("\n"),
      );
      return;
    }
    result = await automodService(guild, member, "PATCH", {
      operation: "toggle",
      id,
      ruleRevision: rule.revision,
      revision: policy.config.revision,
      enabled: name === "enable",
    });
    const updated = (
      result.data as Awaited<ReturnType<typeof configuration>> | undefined
    )?.rules.find((row) => row.id === id);
    await reply(
      result.error?.message ??
        updated?.native?.error ??
        (name === "enable" ? "Rule enabled." : "Rule disabled."),
    );
  };
  const member = {
    name: "member",
    description: "Server member",
    type: O.User as const,
  };
  const channel = {
    name: "channel",
    description: "Server channel",
    type: O.Channel as const,
  };
  const rule = {
    name: "rule",
    description: "Rule ID from /automod rules",
    type: O.String as const,
    required: true,
  };
  return new Command({
    category: "moderation",
    name: "automod",
    description: "Configure and test automatic moderation",
    defaultMemberPermissions: P.ManageGuild,
    subcommands: [
      new Subcommand({
        name: "rules",
        description: "List AutoMod rules",
        execute,
      }),
      new Subcommand({
        name: "enable",
        description: "Enable a saved rule",
        options: [rule],
        execute,
      }),
      new Subcommand({
        name: "disable",
        description: "Disable a saved rule",
        options: [rule],
        execute,
      }),
      new Subcommand({
        name: "exempt",
        description: "Add or remove a global exemption",
        options: [
          member,
          { type: O.Role, name: "role", description: "Server role" },
          channel,
          {
            type: O.Boolean,
            name: "remove",
            description: "Remove this exemption",
          },
        ],
        execute,
      }),
      new Subcommand({
        name: "strikes",
        description: "Look up a member’s active strikes",
        options: [{ ...member, required: true }],
        execute,
      }),
      new Subcommand({
        name: "test",
        description: "Test a saved rule privately",
        options: [
          rule,
          {
            type: O.String,
            name: "message",
            description: "Example text",
            required: true,
            max_length: 4000,
          },
          member,
          channel,
        ],
        execute,
      }),
    ],
  });
}
