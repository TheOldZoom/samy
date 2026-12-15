import { AuditLogEvent, Events, PermissionFlagsBits } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";
import { recordGuildEvent } from "@/libs/Analytics";

export default new Event({
  name: Events.GuildBanRemove,
  execute: async (client, ban) => {
    let entry = null;
    if (
      ban.guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog)
    ) {
      const logs = await ban.guild
        .fetchAuditLogs({ type: AuditLogEvent.MemberBanRemove, limit: 5 })
        .catch(() => null);
      entry =
        logs?.entries.find(
          (item) => Date.now() - item.createdTimestamp < 15_000,
        ) ?? null;
    }
    await sendServerLog(
      client,
      ban.guild,
      "moderation",
      "Member unbanned",
      `**Member:** ${ban.user.tag} (<@${ban.user.id}>)\n**Moderator:** ${entry?.executor ? `<@${entry.executor.id}>` : "Unknown"}\n**Reason:** ${entry?.reason ?? "No reason provided."}`,
      { actorId: entry?.executor?.id, targetId: ban.user.id },
    );
    await recordGuildEvent({
      guildId: ban.guild.id,
      type: "moderation_action",
      actorId: entry?.executor?.id,
      targetId: ban.user.id,
      metadata: { action: "unban", caseId: null },
    });
  },
});
