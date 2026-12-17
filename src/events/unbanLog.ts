import { AuditLogEvent, Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";
import { recordGuildEvent } from "@/libs/Analytics";
import {
  actorFields,
  findRecentAuditEntry,
  targetMatches,
} from "@/libs/AuditLog";
import { icons } from "@/utils/icons";

export default new Event({
  name: Events.GuildBanRemove,
  execute: async (client, ban) => {
    const entry = await findRecentAuditEntry(
      ban.guild,
      AuditLogEvent.MemberBanRemove,
      targetMatches(ban.user.id),
    );
    await sendServerLog(client, ban.guild, {
      category: "moderation",
      action: "unban",
      title: "Member unbanned",
      icon: icons.unbanmember,
      actorId: entry?.executorId ?? undefined,
      targetId: ban.user.id,
      fields: [
        { label: "Member", value: `${ban.user.tag} (<@${ban.user.id}>)` },
        ...actorFields("Moderator", entry?.executorId),
        { label: "Reason", value: entry?.reason ?? "No reason provided." },
      ],
    });
    await recordGuildEvent({
      guildId: ban.guild.id,
      type: "moderation_action",
      actorId: entry?.executorId,
      targetId: ban.user.id,
      metadata: { action: "unban", caseId: null },
    });
  },
});
