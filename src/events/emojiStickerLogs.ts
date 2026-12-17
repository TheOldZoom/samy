import { AuditLogEvent, Events } from "discord.js";
import Event from "@/classes/Event";
import { sendServerLog } from "@/libs/ServerLogging";
import { actorFields, findAuditActorId, targetMatches } from "@/libs/AuditLog";
import { icons } from "@/utils/icons";

export default new Event({
  name: Events.GuildEmojiCreate,
  execute: async (client, emoji) => {
    const actorId = await findAuditActorId(
      emoji.guild,
      AuditLogEvent.EmojiCreate,
      targetMatches(emoji.id),
    );
    await sendServerLog(client, emoji.guild, {
      category: "server",
      action: "create",
      title: "Emoji created",
      icon: icons.createemoji,
      actorId: actorId ?? undefined,
      thumbnailUrl: emoji.imageURL({ size: 128 }),
      fields: [
        { label: "Emoji", value: `${emoji.name} (${emoji.id})` },
        ...actorFields("Created by", actorId),
      ],
    });
  },
});
