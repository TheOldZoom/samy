import { AuditLogEvent, Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";
import { actorFields, findAuditActorId, targetMatches } from "@/libs/AuditLog";
import { icons } from "@/utils/icons";

export default new Event({
  name: Events.GuildEmojiDelete,
  execute: async (client, emoji) => {
    const actorId = await findAuditActorId(
      emoji.guild,
      AuditLogEvent.EmojiDelete,
      targetMatches(emoji.id),
    );
    await sendServerLog(client, emoji.guild, {
      category: "server",
      action: "delete",
      title: "Emoji deleted",
      icon: icons.deleteemoji,
      actorId: actorId ?? undefined,
      fields: [
        { label: "Emoji", value: `${emoji.name} (${emoji.id})` },
        ...actorFields("Deleted by", actorId),
      ],
    });
  },
});
